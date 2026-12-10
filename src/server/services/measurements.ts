import "server-only";
import { asc, eq } from "drizzle-orm";
import { z } from "zod";
import { db, type DbOrTx } from "@/server/db";
import { areas, measurements, observations, photos, projects, scopeItems } from "@/server/db/schema";
import type { OrgContext } from "@/server/context";
import { assertCan, assertOwnCapture, assertRole, can } from "@/server/context";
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
const MEASUREMENT_SOURCES = ["manual", "spoken", "derived", "cutlist", "photo"] as const;
const optText = (max: number) => z.string().trim().max(max).nullable().optional().transform((v) => (v ? v : null));
const optId = z.string().uuid().nullable().optional().or(z.literal("")).transform((v) => v || null);

const Common = {
  label: z.string().trim().max(160).optional(),
  areaId: optId,
  scopeItemId: optId,
  observationId: optId,
  /** Photo the measurement was read from (photo markup dimension line). */
  photoId: optId,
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
export async function createMeasurement(
  ctx: OrgContext,
  projectId: string,
  input: MeasurementInputT,
  opts: { clientId?: string | null; tx?: DbOrTx } = {},
): Promise<MeasurementRow> {
  assertRole(ctx, "member");
  const tx = opts.tx ?? db;
  await owned(ctx, projects, projectId, "Project", tx);
  const d = MeasurementInput.parse(input);
  const area = await ownedOrNull(ctx, areas, d.areaId, "Area", tx);
  if (area && area.projectId !== projectId) throw notFound("Area");
  const item = await ownedOrNull(ctx, scopeItems, d.scopeItemId, "Scope item", tx);
  if (item && item.projectId !== projectId) throw notFound("Scope item");
  const obs = await ownedOrNull(ctx, observations, d.observationId, "Observation", tx);
  if (obs && obs.projectId !== projectId) throw notFound("Observation");
  const photo = await ownedOrNull(ctx, photos, d.photoId, "Photo", tx);
  if (photo && photo.projectId !== projectId) throw notFound("Photo");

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

  const [row] = await tx
    .insert(measurements)
    .values({
      orgId: ctx.orgId,
      projectId,
      areaId: area?.id ?? item?.areaId ?? null,
      scopeItemId: item?.id ?? null,
      observationId: obs?.id ?? null,
      photoId: photo?.id ?? null,
      label,
      value,
      unit,
      inputs,
      formula,
      source: d.source ?? (formula ? "derived" : "manual"),
      status: d.status,
      rawText: d.rawText,
      clientId: opts.clientId ?? null,
      createdBy: ctx.userId,
    })
    .returning();
  await audit(ctx, "measurement.create", { type: "measurement", id: row.id }, { projectId, formula, value, unit, ...(opts.clientId ? { clientId: opts.clientId } : {}), ...(photo ? { photoId: photo.id } : {}) }, tx);
  return row;
}

/* ─────────── offline queue capture (POST /api/capture/measurement) ─────────── */

/** Client idempotency keys from the offline queue: UUIDs or other short url-safe tokens. */
const QueueClientId = z.string().trim().min(8, "Invalid client id").max(100, "Invalid client id").regex(/^[A-Za-z0-9_-]+$/, "Invalid client id");

export const QueuedMeasurementInput = z.object({
  projectId: z.string().uuid("Invalid project"),
  clientId: QueueClientId,
  /** Current capture area (ignored when the measurement is applied to a scope item, like the capture screen). */
  areaId: optId,
  measurement: MeasurementInput,
  applyTo: z
    .object({ itemId: z.string().uuid("Invalid scope item"), wastePct: z.string().max(40).optional(), roundUpTo: z.string().max(40).optional() })
    .nullable()
    .optional(),
});
export type QueuedMeasurementInputT = z.input<typeof QueuedMeasurementInput>;

export interface QueuedMeasurementResult {
  measurement: MeasurementRow;
  item: ScopeItemRow | null;
  /** True when an `applyTo` was dropped because the person can't edit scope (field techs): saved unapplied. */
  applySkipped?: boolean;
  /** True when this clientId was already recorded (offline queue replay) — nothing new was written. */
  duplicate: boolean;
}

function isUniqueViolation(e: unknown): boolean {
  for (let cur: unknown = e, i = 0; cur && i < 4; i++) {
    if (typeof cur === "object" && cur !== null && (cur as { code?: unknown }).code === "23505") return true;
    cur = (cur as { cause?: unknown }).cause;
  }
  return false;
}

async function byClientId(ctx: OrgContext, clientId: string) {
  const [hit] = await db.select().from(measurements).where(inOrg(ctx, measurements, eq(measurements.clientId, clientId))).limit(1);
  return hit ?? null;
}

/** Fields of a replayed payload that differ materially from the row recorded for its clientId. */
export function queuedReplayMismatch(hit: MeasurementRow, d: z.output<typeof QueuedMeasurementInput>): string[] {
  const diff: string[] = [];
  const m = d.measurement;
  if ("formula" in m) {
    if (hit.formula !== m.formula) diff.push("formula");
    const want: Record<string, string> = {};
    for (const [k, v] of Object.entries(m.inputs)) if (v.trim() !== "") want[k] = v.trim();
    const have = (hit.inputs as Record<string, string> | null) ?? {};
    const keys = new Set([...Object.keys(want), ...Object.keys(have)]);
    if ([...keys].some((k) => want[k] !== have[k])) diff.push("inputs");
  } else {
    if (hit.formula) diff.push("formula");
    if (Number(hit.value) !== Number(m.value)) diff.push("value");
    if (hit.unit !== m.unit.toLowerCase()) diff.push("unit");
  }
  if (hit.status !== m.status) diff.push("status");
  if (d.applyTo && hit.scopeItemId !== d.applyTo.itemId) diff.push("applyTo");
  return diff;
}

/**
 * Records a measurement captured through the offline queue. Idempotent per (org, clientId),
 * enforced by the `measurements_client_uq` unique index: a replay returns the existing row with
 * `duplicate: true` and never re-applies it. The insert and the optional apply-to-item run in ONE
 * transaction, so a retry after a failure never finds a recorded-but-unapplied measurement. A
 * replay whose payload differs materially from the recorded one is still a duplicate (no second
 * write) but is logged and audited as `measurement.replay_mismatch`.
 */
export async function captureQueuedMeasurement(ctx: OrgContext, input: QueuedMeasurementInputT): Promise<QueuedMeasurementResult> {
  assertRole(ctx, "member");
  const parsed = QueuedMeasurementInput.parse(input);
  await owned(ctx, projects, parsed.projectId, "Project");
  // Field techs can't change priced scope items. Their queued "apply" is saved as a plain
  // measurement (tagged with the area) instead of being rejected, so nothing captured offline is lost.
  const applySkipped = !!parsed.applyTo && !can(ctx, "scope.edit");
  const d = applySkipped ? { ...parsed, applyTo: null } : parsed;
  const duplicate = async (hit: MeasurementRow): Promise<QueuedMeasurementResult> => {
    if (hit.projectId !== d.projectId) throw invalid("This measurement id was already used for a different project.");
    const diff = queuedReplayMismatch(hit, d);
    if (diff.length) {
      console.warn(`Offline measurement replay ${d.clientId} differs from the recorded capture (${diff.join(", ")}); keeping the original.`);
      await audit(ctx, "measurement.replay_mismatch", { type: "measurement", id: hit.id }, { projectId: hit.projectId, clientId: d.clientId, fields: diff });
    }
    return { measurement: hit, item: null, duplicate: true };
  };
  const hit = await byClientId(ctx, d.clientId);
  if (hit) return duplicate(hit);
  if (d.applyTo) {
    const target = await owned(ctx, scopeItems, d.applyTo.itemId, "Scope item");
    if (target.projectId !== d.projectId) throw notFound("Scope item");
    await assertItemEditable(ctx, target);
    ApplyMeasurementOptions.parse({ wastePct: d.applyTo.wastePct, roundUpTo: d.applyTo.roundUpTo });
  }
  try {
    const { m, item } = await db.transaction(async (tx) => {
      const m = await createMeasurement(ctx, d.projectId, { ...d.measurement, areaId: d.applyTo ? null : d.areaId, scopeItemId: d.applyTo?.itemId ?? null }, { clientId: d.clientId, tx });
      const item = d.applyTo ? await applyMeasurementToItem(ctx, m.id, d.applyTo.itemId, { wastePct: d.applyTo.wastePct, roundUpTo: d.applyTo.roundUpTo }, tx) : null;
      return { m, item };
    });
    if (applySkipped) await audit(ctx, "measurement.apply_skipped", { type: "measurement", id: m.id }, { projectId: m.projectId, scopeItemId: parsed.applyTo!.itemId, reason: "scope.edit" });
    return { measurement: item ? { ...m, scopeItemId: item.id } : m, item, duplicate: false, ...(applySkipped ? { applySkipped } : {}) };
  } catch (e) {
    if (isUniqueViolation(e)) {
      const again = await byClientId(ctx, d.clientId);
      if (again) return duplicate(again);
    }
    throw e;
  }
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
  assertOwnCapture(ctx, m.createdBy, "measurements");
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
  outer?: DbOrTx,
): Promise<ScopeItemRow> {
  assertRole(ctx, "member");
  assertCan(ctx, "scope.edit", "Only estimators and admins can apply measurements to scope items.");
  const m = await owned(ctx, measurements, measurementId, "Measurement", outer);
  const item = await owned(ctx, scopeItems, scopeItemId, "Scope item", outer);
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

  const [row] = await (outer ?? db).transaction(async (tx) => {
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
