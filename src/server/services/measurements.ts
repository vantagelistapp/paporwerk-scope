import "server-only";
import { asc, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/server/db";
import { areas, measurements, observations, projects, scopeItems } from "@/server/db/schema";
import type { OrgContext } from "@/server/context";
import { assertRole } from "@/server/context";
import { inOrg, owned, ownedOrNull } from "@/server/tenancy";
import { audit } from "@/server/audit";
import { invalid, notFound } from "@/server/errors";
import { FORMULAS, evaluateFormula, type FormulaId } from "@/lib/calc/measure";
import { applyWasteAndRounding, describeMeasurementApplication } from "@/lib/calc/measure-apply";
import { PERCENT_RULE, QTY_RULE } from "@/lib/calc/validate";
import type { TraceRef } from "@/lib/contracts/trace";
import { assertItemEditable, dropReviewFlags, zDecimal, zDecimalRequired, type ScopeItemRow } from "./estimates";

export type MeasurementRow = typeof measurements.$inferSelect;

const FORMULA_IDS = Object.keys(FORMULAS) as [FormulaId, ...FormulaId[]];
const MEASUREMENT_STATUSES = ["confirmed", "approximate", "needs_verification"] as const;
const MEASUREMENT_SOURCES = ["manual", "spoken", "derived", "cutlist"] as const;
const optText = (max: number) => z.string().trim().max(max).nullable().optional().transform((v) => (v ? v : null));
const optId = z.string().uuid().nullable().optional().or(z.literal("")).transform((v) => v || null);

const Common = {
  label: z.string().trim().max(160).optional(),
  areaId: optId,
  scopeItemId: optId,
  observationId: optId,
  status: z.enum(MEASUREMENT_STATUSES).default("confirmed"),
  source: z.enum(MEASUREMENT_SOURCES).optional(),
  rawText: optText(2000),
};

export const MeasurementInput = z.union([
  z.object({
    ...Common,
    formula: z.enum(FORMULA_IDS),
    // Raw strings exactly as typed / spoken (e.g. 12'6"). Stored verbatim.
    inputs: z.record(z.string(), z.string().max(40)),
  }),
  z.object({
    ...Common,
    value: zDecimalRequired({ ...QTY_RULE, label: "Value" }),
    unit: z.string().trim().min(1, "Unit is required").max(24, "Unit is too long"),
  }),
]);
export type MeasurementInputT = z.input<typeof MeasurementInput>;

/**
 * Records a measurement. With `formula`, the value is derived deterministically by
 * `evaluateFormula` and the user's raw inputs are preserved verbatim; otherwise the
 * direct value + unit (known UnitCode or a custom label) is stored.
 */
export async function createMeasurement(ctx: OrgContext, projectId: string, input: MeasurementInputT): Promise<MeasurementRow> {
  assertRole(ctx, "member");
  await owned(ctx, projects, projectId, "Project");
  const d = MeasurementInput.parse(input);
  const area = await ownedOrNull(ctx, areas, d.areaId, "Area");
  if (area && area.projectId !== projectId) throw notFound("Area");
  const item = await ownedOrNull(ctx, scopeItems, d.scopeItemId, "Scope item");
  if (item && item.projectId !== projectId) throw notFound("Scope item");
  const obs = await ownedOrNull(ctx, observations, d.observationId, "Observation");
  if (obs && obs.projectId !== projectId) throw notFound("Observation");

  let value: string, unit: string, formula: string | null = null, inputs: Record<string, string> | null = null, label: string;
  if ("formula" in d) {
    const f = FORMULAS[d.formula];
    const raw: Record<string, string> = {};
    for (const k of f.inputs) if (d.inputs[k] !== undefined && d.inputs[k].trim() !== "") raw[k] = d.inputs[k].trim();
    let r: ReturnType<typeof evaluateFormula>;
    try {
      r = evaluateFormula(d.formula, raw);
    } catch (e) {
      throw invalid(e instanceof Error ? e.message.replace(/_/g, " ") : "Invalid measurement");
    }
    value = r.value.toFixed(4);
    unit = r.unit;
    formula = d.formula;
    inputs = raw;
    label = d.label || f.label;
  } else {
    value = d.value;
    unit = d.unit.toLowerCase();
    label = d.label || "Measurement";
  }
  if (value.split(".")[0].length > 10) throw invalid("Measurement is too large");

  const [row] = await db
    .insert(measurements)
    .values({
      orgId: ctx.orgId,
      projectId,
      areaId: area?.id ?? item?.areaId ?? null,
      scopeItemId: item?.id ?? null,
      observationId: obs?.id ?? null,
      label,
      value,
      unit,
      inputs,
      formula,
      source: d.source ?? (formula ? "derived" : "manual"),
      status: d.status,
      rawText: d.rawText,
      createdBy: ctx.userId,
    })
    .returning();
  await audit(ctx, "measurement.create", { type: "measurement", id: row.id }, { projectId, formula, value, unit });
  return row;
}

export async function listMeasurements(ctx: OrgContext, projectId: string, filter: { areaId?: string | null; scopeItemId?: string | null } = {}) {
  await owned(ctx, projects, projectId, "Project");
  return db
    .select()
    .from(measurements)
    .where(
      inOrg(
        ctx,
        measurements,
        eq(measurements.projectId, projectId),
        filter.areaId ? eq(measurements.areaId, filter.areaId) : undefined,
        filter.scopeItemId ? eq(measurements.scopeItemId, filter.scopeItemId) : undefined,
      ),
    )
    .orderBy(asc(measurements.createdAt));
}

export async function getMeasurement(ctx: OrgContext, id: string) {
  return owned(ctx, measurements, id, "Measurement");
}

/**
 * Deletes a measurement. Quantities already applied to scope items keep their value and
 * note; their trace keeps the (now dangling) measurement id as historical evidence.
 */
export async function deleteMeasurement(ctx: OrgContext, id: string) {
  assertRole(ctx, "member");
  const m = await owned(ctx, measurements, id, "Measurement");
  await db.delete(measurements).where(inOrg(ctx, measurements, eq(measurements.id, id)));
  await audit(ctx, "measurement.delete", { type: "measurement", id }, { projectId: m.projectId, label: m.label, value: m.value, unit: m.unit });
}

export const ApplyMeasurementOptions = z.object({
  wastePct: zDecimal({ ...PERCENT_RULE, label: "Waste" }),
  roundUpTo: zDecimal({ ...QTY_RULE, label: "Round up to" }),
});

/**
 * Sets a scope item's quantity from a measurement (optionally + waste % and rounded up
 * to purchase units). Quantity status becomes "confirmed" — or mirrors the measurement
 * when it is approximate / needs verification. The quantity note explains the formula,
 * raw inputs and waste; a measurement TraceRef is appended and quantity_* review flags
 * are cleared.
 */
export async function applyMeasurementToItem(
  ctx: OrgContext,
  measurementId: string,
  scopeItemId: string,
  opts: { wastePct?: string | number | null; roundUpTo?: string | number | null } = {},
): Promise<ScopeItemRow> {
  assertRole(ctx, "member");
  const m = await owned(ctx, measurements, measurementId, "Measurement");
  const item = await owned(ctx, scopeItems, scopeItemId, "Scope item");
  if (item.projectId !== m.projectId) throw notFound("Scope item");
  await assertItemEditable(ctx, item);
  const o = ApplyMeasurementOptions.parse(opts);
  const q = applyWasteAndRounding(m.value, { wastePct: o.wastePct, roundUpTo: o.roundUpTo });
  if (q.greaterThan("9999999999.9999")) throw invalid("Resulting quantity is too large");
  const quantity = q.toFixed(4);
  const note = describeMeasurementApplication({
    label: m.label,
    formula: m.formula,
    inputs: (m.inputs as Record<string, string> | null) ?? null,
    value: m.value,
    unit: m.unit,
    wastePct: o.wastePct,
    roundUpTo: o.roundUpTo,
    result: quantity,
    status: m.status,
  });
  const quantityStatus = m.status === "approximate" ? "approximate" : m.status === "needs_verification" ? "needs_verification" : "confirmed";
  const prevTrace = Array.isArray(item.trace) ? (item.trace as TraceRef[]) : [];
  const trace: TraceRef[] = prevTrace.some((t) => t.kind === "measurement" && t.measurementId === m.id) ? prevTrace : [...prevTrace, { kind: "measurement", measurementId: m.id }];
  const flags = dropReviewFlags(item, (f) => f.code.startsWith("quantity_"));

  const [row] = await db.transaction(async (tx) => {
    const r = await tx
      .update(scopeItems)
      .set({
        quantity,
        unit: m.unit,
        quantityStatus,
        quantityNote: note,
        trace,
        reviewFlags: flags.reviewFlags,
        needsReview: flags.needsReview,
        updatedAt: new Date(),
        updatedBy: ctx.userId,
      })
      .where(inOrg(ctx, scopeItems, eq(scopeItems.id, item.id)))
      .returning();
    await tx.update(measurements).set({ scopeItemId: item.id }).where(inOrg(ctx, measurements, eq(measurements.id, m.id)));
    await audit(ctx, "measurement.apply", { type: "scope_item", id: item.id }, { projectId: item.projectId, measurementId: m.id, quantity, unit: m.unit, wastePct: o.wastePct ?? null, roundUpTo: o.roundUpTo ?? null }, tx);
    return r;
  });
  return row;
}
