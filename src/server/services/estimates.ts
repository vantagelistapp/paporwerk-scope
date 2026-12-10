import "server-only";
import { and, asc, eq, isNull, ne } from "drizzle-orm";
import { z } from "zod";
import { db, type DbOrTx } from "@/server/db";
import { areas, changeOrders, contractBaselines, estimates, measurements, organizations, projects, scopeItems } from "@/server/db/schema";
import { dec } from "@/lib/calc/decimal";
import type { OrgContext } from "@/server/context";
import { assertRole } from "@/server/context";
import { inOrg, owned } from "@/server/tenancy";
import { audit } from "@/server/audit";
import { invalid, notFound } from "@/server/errors";
import { QUANTITY_STATUSES, type QuantityStatus } from "@/lib/contracts/domain";
import type { ReviewFlag } from "@/lib/contracts/trace";
import type { PricedLine, PricingResult, PricingSettings } from "@/lib/calc/pricing";
import { priceSignedDocument, type SignedPricingResult } from "@/lib/calc/signed";
import { checkDecimal, normalizeDecimalInput, MARKUP_RULE, MONEY_RULE, PERCENT_RULE, QTY_RULE, type DecimalRule } from "@/lib/calc/validate";

/* ─────────── shared zod helpers (also used by measurements / change orders) ─────────── */

/**
 * Optional decimal field. `undefined` = not provided (leave unchanged), `null` = clear.
 * Accepts numbers or strings ("1,250.50", "12%"); output is a normalised decimal string.
 */
export function zDecimal(rule: DecimalRule) {
  return z
    .union([z.string(), z.number()])
    .nullable()
    .optional()
    .transform((v, c) => {
      if (v === undefined) return undefined;
      if (v === null) return null;
      const s = normalizeDecimalInput(typeof v === "number" ? String(v) : v);
      if (s === "") return null;
      const err = checkDecimal(s, rule);
      if (err) {
        c.addIssue({ code: "custom", message: err });
        return z.NEVER;
      }
      return s;
    });
}
/** Required decimal field (null/empty rejected). */
export function zDecimalRequired(rule: DecimalRule) {
  return zDecimal(rule).transform((v, c) => {
    if (v === undefined || v === null) {
      c.addIssue({ code: "custom", message: `${rule.label ?? "Value"} is required` });
      return z.NEVER;
    }
    return v;
  });
}
const optText = (max: number) => z.string().trim().max(max).nullable().optional().transform((v) => (v === undefined ? undefined : v ? v : null));

/** Free-text unit: known UnitCode or a short custom label ("bags", "sheets"). */
export const zUnit = z
  .string()
  .trim()
  .max(24, "Unit is too long")
  .nullable()
  .optional()
  .transform((v) => (v === undefined ? undefined : v ? v.toLowerCase() : null));

/* ─────────── Estimate settings ─────────── */

export type EstimateRow = typeof estimates.$inferSelect;
export type ScopeItemRow = typeof scopeItems.$inferSelect;

export const EstimateInput = z
  .object({
    taxRatePct: zDecimal({ ...PERCENT_RULE, label: "Tax rate" }),
    defaultMarkupPct: zDecimal({ ...MARKUP_RULE, label: "Default markup" }),
    defaultWastePct: zDecimal({ ...PERCENT_RULE, label: "Default waste" }),
    discountType: z.enum(["none", "percent", "amount"]).optional(),
    discountValue: zDecimal({ ...MONEY_RULE, label: "Discount" }),
    taxBasis: z.enum(["taxable_items", "materials_only"]).optional(),
    validDays: z.coerce.number().int().min(0, "Validity must be 0 or more days").max(365, "Validity can be at most 365 days").nullable().optional(),
    notes: optText(4000),
  })
  .partial();
export type EstimateInputT = z.input<typeof EstimateInput>;

async function orgDefaults(ctx: OrgContext) {
  const [o] = await db
    .select({ tax: organizations.defaultTaxRatePct, markup: organizations.defaultMarkupPct, waste: organizations.defaultWastePct, currency: organizations.currency })
    .from(organizations)
    .where(eq(organizations.id, ctx.orgId))
    .limit(1);
  if (!o) throw notFound("Organization");
  return o;
}

/** The organization's document currency (ISO code). */
export async function orgCurrency(ctx: OrgContext): Promise<string> {
  return (await orgDefaults(ctx)).currency;
}

/**
 * Returns the project's estimate settings row, creating it from the organization's
 * defaults (tax / markup / waste) the first time. Idempotent and race-safe.
 */
export async function getOrCreateEstimate(ctx: OrgContext, projectId: string): Promise<EstimateRow> {
  await owned(ctx, projects, projectId, "Project");
  const [hit] = await db.select().from(estimates).where(inOrg(ctx, estimates, eq(estimates.projectId, projectId))).limit(1);
  if (hit) return hit;
  const d = await orgDefaults(ctx);
  await db
    .insert(estimates)
    .values({ orgId: ctx.orgId, projectId, taxRatePct: d.tax ?? "0", defaultMarkupPct: d.markup ?? "0", defaultWastePct: d.waste ?? "0" })
    .onConflictDoNothing({ target: estimates.projectId });
  const [row] = await db.select().from(estimates).where(inOrg(ctx, estimates, eq(estimates.projectId, projectId))).limit(1);
  if (!row) throw notFound("Estimate");
  return row;
}

export async function updateEstimate(ctx: OrgContext, projectId: string, input: EstimateInputT): Promise<EstimateRow> {
  assertRole(ctx, "member");
  const cur = await getOrCreateEstimate(ctx, projectId);
  const d = EstimateInput.parse(input);
  const discountType = d.discountType ?? cur.discountType;
  const discountValue = d.discountValue === undefined ? cur.discountValue : (d.discountValue ?? "0");
  if (discountType === "percent") {
    const err = checkDecimal(discountValue, { ...PERCENT_RULE, label: "Discount" });
    if (err) throw invalid(err);
  }
  const patch: Partial<typeof estimates.$inferInsert> = { updatedAt: new Date() };
  if (d.taxRatePct !== undefined) patch.taxRatePct = d.taxRatePct ?? "0";
  if (d.defaultMarkupPct !== undefined) patch.defaultMarkupPct = d.defaultMarkupPct ?? "0";
  if (d.defaultWastePct !== undefined) patch.defaultWastePct = d.defaultWastePct ?? "0";
  if (d.discountType !== undefined) patch.discountType = d.discountType;
  if (d.discountValue !== undefined || d.discountType === "none") patch.discountValue = discountType === "none" ? "0" : discountValue;
  if (d.taxBasis !== undefined) patch.taxBasis = d.taxBasis;
  if (d.validDays !== undefined) patch.validDays = d.validDays;
  if (d.notes !== undefined) patch.notes = d.notes;
  const [row] = await db.update(estimates).set(patch).where(inOrg(ctx, estimates, eq(estimates.id, cur.id))).returning();
  await audit(ctx, "estimate.update", { type: "estimate", id: cur.id }, { projectId, fields: Object.keys(input) });
  return row;
}

export function estimateToSettings(e: Pick<EstimateRow, "taxRatePct" | "defaultMarkupPct" | "defaultWastePct" | "discountType" | "discountValue" | "taxBasis">): PricingSettings {
  return {
    taxRatePct: e.taxRatePct,
    defaultMarkupPct: e.defaultMarkupPct,
    defaultWastePct: e.defaultWastePct,
    discountType: (["none", "percent", "amount"].includes(e.discountType) ? e.discountType : "none") as PricingSettings["discountType"],
    discountValue: e.discountValue,
    taxBasis: e.taxBasis === "materials_only" ? "materials_only" : "taxable_items",
  };
}

/** Engine input for one scope item (isomorphic shape; the pricing UI builds the same). */
export function itemToPricingLine(i: Pick<ScopeItemRow, "id" | "quantity" | "unit" | "materialUnitCost" | "laborUnitCost" | "laborHours" | "laborRate" | "equipmentCost" | "wastePct" | "markupPct" | "taxable" | "isCredit">) {
  return {
    id: i.id,
    quantity: i.quantity,
    unit: i.unit,
    materialUnitCost: i.materialUnitCost,
    laborUnitCost: i.laborUnitCost,
    laborHours: i.laborHours,
    laborRate: i.laborRate,
    equipmentCost: i.equipmentCost,
    wastePct: i.wastePct,
    markupPct: i.markupPct,
    taxable: i.taxable,
    isCredit: i.isCredit,
  };
}

export const isPriceable = (i: Pick<ScopeItemRow, "pricingEnabled" | "status">) => i.pricingEnabled && i.status !== "excluded";

export interface ProjectPricing {
  settings: PricingSettings;
  /** Totals. Credit lines (change orders only) are already subtracted; see SignedPricingResult. */
  result: PricingResult & Pick<SignedPricingResult, "addsSubtotal" | "creditsSubtotal" | "creditsTotal" | "hasCredits">;
  items: Array<{ item: ScopeItemRow; priced: PricedLine | null }>;
  currency: string;
  estimate: EstimateRow | null;
}

/**
 * Pricing settings for CHANGE ORDERS: the contract's (active baseline's) settings, not the project's
 * current estimate settings, so later estimate edits don't re-price the contract's change orders.
 *  - a fixed-amount contract discount is NOT re-applied to each change order (adds get none);
 *    a percent discount keeps applying to added work;
 *  - credits are discounted by the contract's discount ratio (discount ÷ subtotal), so removed
 *    work is credited at the price the client actually agreed to.
 * Returns null when the project has no contract baseline (estimate settings are used then).
 */
export async function contractPricingSettings(ctx: Pick<OrgContext, "orgId">, projectId: string, q: DbOrTx = db): Promise<PricingSettings | null> {
  const [b] = await q
    .select({ settings: contractBaselines.settings, subtotal: contractBaselines.subtotal, discount: contractBaselines.discount })
    .from(contractBaselines)
    .where(inOrg(ctx, contractBaselines, eq(contractBaselines.projectId, projectId), eq(contractBaselines.status, "active")))
    .limit(1);
  if (!b || !b.settings || typeof b.settings !== "object") return null;
  const s = b.settings as PricingSettings;
  const subtotal = dec(b.subtotal);
  const ratioPct = subtotal.isPositive() && dec(b.discount).isPositive() ? dec(b.discount).dividedBy(subtotal).times(100).toDecimalPlaces(6) : null;
  return {
    taxRatePct: s.taxRatePct ?? "0",
    defaultMarkupPct: s.defaultMarkupPct ?? "0",
    defaultWastePct: s.defaultWastePct ?? "0",
    discountType: s.discountType === "percent" ? "percent" : "none",
    discountValue: s.discountType === "percent" ? (s.discountValue ?? "0") : "0",
    taxBasis: s.taxBasis === "materials_only" ? "materials_only" : "taxable_items",
    ...(ratioPct ? { creditDiscountPct: ratioPct.toString() } : {}),
  };
}

/**
 * Locks a change order row (FOR UPDATE) inside `tx` and asserts it is still a draft. Every
 * change-order line mutation takes this lock, and approval takes the same lock before pricing, so
 * lines can't change between pricing and locking the approved total.
 */
export async function lockDraftChangeOrder(ctx: OrgContext, tx: DbOrTx, coId: string) {
  const [co] = await tx.select().from(changeOrders).where(inOrg(ctx, changeOrders, eq(changeOrders.id, coId))).for("update");
  if (!co) throw notFound("Change order");
  if (co.status !== "draft") throw invalid(`Change order #${co.number} is ${co.status}; return it to draft to edit its lines.`);
  return co;
}

/**
 * Prices a project's scope deterministically.
 *  - `changeOrderId` undefined/null → base scope only (scope_items.change_order_id IS NULL);
 *    a change-order id → only that change order's lines.
 *  - Only items with pricingEnabled and status ≠ "excluded" are priced.
 *  - `includeUnpriced` → `items` also lists unpriced/excluded items with `priced: null`
 *    (in sort order), otherwise only priced items are returned.
 * Never writes: when no estimate row exists yet, organization defaults are used.
 * Change-order lines are priced with the contract's settings (contractPricingSettings) when the
 * project has a contract baseline.
 */
export async function computeProjectPricing(
  ctx: OrgContext,
  projectId: string,
  opts?: { changeOrderId?: string | null; includeUnpriced?: boolean; tx?: DbOrTx },
): Promise<ProjectPricing> {
  const q = opts?.tx ?? db;
  await owned(ctx, projects, projectId, "Project");
  const coId = opts?.changeOrderId ?? null;
  if (coId) {
    const co = await owned(ctx, changeOrders, coId, "Change order");
    if (co.projectId !== projectId) throw notFound("Change order");
  }
  const [[est], d, rows, coSettings] = await Promise.all([
    q.select().from(estimates).where(inOrg(ctx, estimates, eq(estimates.projectId, projectId))).limit(1),
    orgDefaults(ctx),
    q
      .select()
      .from(scopeItems)
      .where(inOrg(ctx, scopeItems, eq(scopeItems.projectId, projectId), coId ? eq(scopeItems.changeOrderId, coId) : isNull(scopeItems.changeOrderId)))
      .orderBy(asc(scopeItems.sortOrder), asc(scopeItems.createdAt)),
    coId ? contractPricingSettings(ctx, projectId, q) : Promise.resolve(null),
  ]);
  const settings =
    coSettings ??
    (est
      ? estimateToSettings(est)
      : estimateToSettings({ taxRatePct: d.tax ?? "0", defaultMarkupPct: d.markup ?? "0", defaultWastePct: d.waste ?? "0", discountType: "none", discountValue: "0", taxBasis: "taxable_items" }));
  const priceable = rows.filter(isPriceable);
  // Base scope never carries credits, even if a stray flag exists.
  const result = priceSignedDocument(
    priceable.map((i) => ({ ...itemToPricingLine(i), isCredit: coId ? i.isCredit : false })),
    settings,
  );
  const byId = new Map(result.lines.map((l) => [l.id, l]));
  const list = (opts?.includeUnpriced ? rows : priceable).map((item) => ({ item, priced: byId.get(item.id) ?? null }));
  return { settings, result, items: list, currency: d.currency, estimate: est ?? null };
}

/* ─────────── Scope item pricing fields ─────────── */

export const ScopeItemPricingInput = z
  .object({
    pricingEnabled: z.boolean(),
    quantity: zDecimal({ ...QTY_RULE, label: "Quantity" }),
    unit: zUnit,
    quantityStatus: z.enum(QUANTITY_STATUSES),
    quantityNote: optText(1000),
    materialUnitCost: zDecimal({ ...MONEY_RULE, label: "Material unit cost" }),
    laborUnitCost: zDecimal({ ...MONEY_RULE, label: "Labor unit cost" }),
    laborHours: zDecimal({ ...QTY_RULE, label: "Labor hours" }),
    laborRate: zDecimal({ ...MONEY_RULE, label: "Labor rate" }),
    equipmentCost: zDecimal({ ...MONEY_RULE, label: "Equipment cost" }),
    wastePct: zDecimal({ ...PERCENT_RULE, label: "Waste" }),
    markupPct: zDecimal({ ...MARKUP_RULE, label: "Markup" }),
    taxable: z.boolean(),
    isCredit: z.boolean(),
  })
  .partial();
export type ScopeItemPricingInputT = z.input<typeof ScopeItemPricingInput>;

/** Removes review flags whose code matches `pred`; returns the new flags + needsReview. */
export function dropReviewFlags(item: Pick<ScopeItemRow, "reviewFlags" | "needsReview">, pred: (f: ReviewFlag) => boolean) {
  const flags = Array.isArray(item.reviewFlags) ? (item.reviewFlags as ReviewFlag[]) : [];
  const remaining = flags.filter((f) => !pred(f));
  const changed = remaining.length !== flags.length;
  return { reviewFlags: remaining, needsReview: changed ? remaining.length > 0 : item.needsReview, changed };
}

/** Change-order lines are frozen once the change order leaves draft. */
export async function assertItemEditable(ctx: OrgContext, item: Pick<ScopeItemRow, "changeOrderId">) {
  if (!item.changeOrderId) return;
  const co = await owned(ctx, changeOrders, item.changeOrderId, "Change order");
  if (co.status !== "draft") throw invalid(`Change order #${co.number} is ${co.status}; return it to draft to edit its lines.`);
}

/**
 * Updates ONLY the pricing + quantity columns of a scope item (other content is owned by
 * the scope editor). Entering a quantity by hand counts as the user stating it: a missing
 * status becomes "confirmed" and the quantity_missing flag is cleared; marking a quantity
 * confirmed also clears quantity_uncertain.
 */
export async function updateScopeItemPricing(ctx: OrgContext, itemId: string, input: ScopeItemPricingInputT): Promise<ScopeItemRow> {
  assertRole(ctx, "member");
  const item = await owned(ctx, scopeItems, itemId, "Scope item");
  await assertItemEditable(ctx, item);
  const d = ScopeItemPricingInput.parse(input);
  if (d.isCredit !== undefined && !item.changeOrderId && d.isCredit) throw invalid("Only change order lines can be credits.");
  if (item.coChange === "modify" && (d.quantity !== undefined || d.isCredit !== undefined)) throw invalid("This line changes a contract quantity. Edit its new quantity instead.");

  const patch: Partial<typeof scopeItems.$inferInsert> = { updatedAt: new Date(), updatedBy: ctx.userId };
  for (const k of ["pricingEnabled", "quantity", "unit", "quantityNote", "materialUnitCost", "laborUnitCost", "laborHours", "laborRate", "equipmentCost", "wastePct", "markupPct", "taxable", "isCredit"] as const) {
    if (d[k] !== undefined) (patch as Record<string, unknown>)[k] = d[k];
  }
  let status: QuantityStatus | undefined = d.quantityStatus;
  if (d.quantity !== undefined) {
    if (d.quantity === null) status = status ?? "missing";
    else if (!status && item.quantityStatus === "missing") status = "confirmed";
  }
  if (status) patch.quantityStatus = status;
  const effectiveStatus = status ?? item.quantityStatus;
  const effectiveQty = d.quantity === undefined ? item.quantity : d.quantity;
  if (effectiveQty !== null && effectiveQty !== undefined) {
    const f = dropReviewFlags(item, (fl) => fl.code === "quantity_missing" || (effectiveStatus === "confirmed" && fl.code === "quantity_uncertain"));
    if (f.changed) {
      patch.reviewFlags = f.reviewFlags;
      patch.needsReview = f.needsReview;
    }
  }
  const [row] = await db.transaction(async (tx) => {
    // change-order lines: hold the change order's lock so an approval can't price around this edit
    if (item.changeOrderId) await lockDraftChangeOrder(ctx, tx, item.changeOrderId);
    return tx.update(scopeItems).set(patch).where(inOrg(ctx, scopeItems, eq(scopeItems.id, itemId))).returning();
  });
  await audit(ctx, "scope_item.pricing_update", { type: "scope_item", id: itemId }, { projectId: item.projectId, changeOrderId: item.changeOrderId, fields: Object.keys(input) });
  return row;
}

/** Turns pricing on/off for many base-scope items at once (e.g. "Price all"). */
export async function setPricingEnabledBulk(ctx: OrgContext, projectId: string, itemIds: string[], enabled: boolean) {
  assertRole(ctx, "member");
  await owned(ctx, projects, projectId, "Project");
  const ids = z.array(z.string().uuid()).max(2000).parse(itemIds);
  let n = 0;
  await db.transaction(async (tx) => {
    for (const id of ids) {
      const r = await tx
        .update(scopeItems)
        .set({ pricingEnabled: enabled, updatedAt: new Date(), updatedBy: ctx.userId })
        .where(and(inOrg(ctx, scopeItems, eq(scopeItems.id, id), eq(scopeItems.projectId, projectId), isNull(scopeItems.changeOrderId))))
        .returning({ id: scopeItems.id });
      n += r.length;
    }
    await audit(ctx, "scope_item.pricing_bulk", { type: "project", id: projectId }, { projectId, enabled, count: n }, tx);
  });
  return n;
}

/* ─────────── Pricing workspace (pricing tab) ─────────── */

export async function getPricingWorkspace(ctx: OrgContext, projectId: string) {
  const project = await owned(ctx, projects, projectId, "Project");
  const estimate = await getOrCreateEstimate(ctx, projectId);
  const [d, projectAreas, items, ms] = await Promise.all([
    orgDefaults(ctx),
    db.select().from(areas).where(inOrg(ctx, areas, eq(areas.projectId, projectId))).orderBy(asc(areas.sortOrder), asc(areas.createdAt)),
    db
      .select()
      .from(scopeItems)
      .where(inOrg(ctx, scopeItems, eq(scopeItems.projectId, projectId), isNull(scopeItems.changeOrderId), ne(scopeItems.status, "excluded")))
      .orderBy(asc(scopeItems.sortOrder), asc(scopeItems.createdAt)),
    db.select().from(measurements).where(inOrg(ctx, measurements, eq(measurements.projectId, projectId))).orderBy(asc(measurements.createdAt)),
  ]);
  return { project, estimate, areas: projectAreas, items, measurements: ms, currency: d.currency };
}
