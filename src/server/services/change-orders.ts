import "server-only";
import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/server/db";
import {
  acknowledgments,
  areas,
  changeOrders,
  documentRevisions,
  documents,
  estimates,
  organizations,
  photos,
  projects,
  scopeItemPhotos,
  scopeItems,
} from "@/server/db/schema";
import type { OrgContext } from "@/server/context";
import { assertRole } from "@/server/context";
import { inOrg, owned, ownedOrNull } from "@/server/tenancy";
import { audit } from "@/server/audit";
import { invalid, limitReached, notFound } from "@/server/errors";
import { planFor } from "@/lib/plans";
import { SCOPE_CATEGORIES, TRADES } from "@/lib/contracts/domain";
import type { TraceRef } from "@/lib/contracts/trace";
import { priceSignedDocument } from "@/lib/calc/signed";
import { QTY_RULE } from "@/lib/calc/validate";
import { computeProjectPricing, estimateToSettings, isPriceable, itemToPricingLine, zDecimal, zUnit, type ScopeItemRow } from "./estimates";

export const CHANGE_ORDER_REASONS = ["customer_request", "hidden_condition", "design_change", "code_requirement", "other"] as const;
export type ChangeOrderReason = (typeof CHANGE_ORDER_REASONS)[number];
export const CHANGE_ORDER_REASON_LABELS: Record<ChangeOrderReason, string> = {
  customer_request: "Customer request",
  hidden_condition: "Hidden / unforeseen condition",
  design_change: "Design change",
  code_requirement: "Code or inspector requirement",
  other: "Other",
};
export const CHANGE_ORDER_STATUSES = ["draft", "issued", "acknowledged", "declined", "void"] as const;
export type ChangeOrderStatus = (typeof CHANGE_ORDER_STATUSES)[number];

/**
 * Status workflow. "acknowledged"/"declined" may also come straight from draft because a
 * customer can respond to a shared change-order document (Lane I) before anyone clicked
 * "Issue". Same-status calls are no-ops (idempotent).
 */
export const CHANGE_ORDER_TRANSITIONS: Record<ChangeOrderStatus, ChangeOrderStatus[]> = {
  draft: ["issued", "acknowledged", "declined", "void"],
  issued: ["draft", "acknowledged", "declined", "void"],
  acknowledged: ["void"],
  declined: ["draft", "issued", "void"],
  void: [],
};

export type ChangeOrderRow = typeof changeOrders.$inferSelect;

function assertFeature(ctx: OrgContext) {
  const plan = planFor(ctx.plan);
  if (!plan.features.changeOrders) throw limitReached(`Change orders are not included in the ${plan.name} plan. They are available on Pro and Business.`);
}
export function changeOrdersEnabled(ctx: Pick<OrgContext, "plan">) {
  return planFor(ctx.plan).features.changeOrders;
}

async function ownedCo(ctx: OrgContext, coId: string) {
  return owned(ctx, changeOrders, coId, "Change order");
}
function assertDraft(co: ChangeOrderRow) {
  if (co.status !== "draft") throw invalid(`Change order #${co.number} is ${co.status}. Return it to draft to edit.`);
}
const optText = (max: number) => z.string().trim().max(max).nullable().optional().transform((v) => (v === undefined ? undefined : v ? v : null));

/* ─────────── Create / update ─────────── */

export const ChangeOrderInput = z.object({
  title: z.string().trim().min(1, "Title is required").max(200),
  reason: z.enum(CHANGE_ORDER_REASONS).nullable().optional(),
  reasonDetail: optText(2000),
  description: optText(8000),
  scheduleImpactDays: z.coerce.number().int().min(-365, "Schedule impact is out of range").max(730, "Schedule impact is out of range").nullable().optional(),
});
export type ChangeOrderInputT = z.input<typeof ChangeOrderInput>;

/** Creates a draft change order numbered sequentially per project (1, 2, 3…). */
export async function createChangeOrder(ctx: OrgContext, projectId: string, input: ChangeOrderInputT): Promise<ChangeOrderRow> {
  assertRole(ctx, "member");
  assertFeature(ctx);
  await owned(ctx, projects, projectId, "Project");
  const d = ChangeOrderInput.parse(input);
  return db.transaction(async (tx) => {
    // Serialize numbering per project.
    await tx.execute(sql`select id from projects where id = ${projectId} and org_id = ${ctx.orgId} for update`);
    const [{ max }] = await tx
      .select({ max: sql<number>`coalesce(max(${changeOrders.number}), 0)`.mapWith(Number) })
      .from(changeOrders)
      .where(inOrg(ctx, changeOrders, eq(changeOrders.projectId, projectId)));
    const [co] = await tx
      .insert(changeOrders)
      .values({
        orgId: ctx.orgId,
        projectId,
        number: max + 1,
        title: d.title,
        reason: d.reason ?? null,
        reasonDetail: d.reasonDetail ?? null,
        description: d.description ?? null,
        scheduleImpactDays: d.scheduleImpactDays ?? null,
        createdBy: ctx.userId,
      })
      .returning();
    await audit(ctx, "change_order.create", { type: "change_order", id: co.id }, { projectId, number: co.number }, tx);
    return co;
  });
}

export async function updateChangeOrder(ctx: OrgContext, coId: string, input: Partial<ChangeOrderInputT>): Promise<ChangeOrderRow> {
  assertRole(ctx, "member");
  const co = await ownedCo(ctx, coId);
  assertDraft(co);
  const d = ChangeOrderInput.partial().parse(input);
  const patch: Partial<typeof changeOrders.$inferInsert> = { updatedAt: new Date() };
  if (d.title !== undefined) patch.title = d.title;
  if (d.reason !== undefined) patch.reason = d.reason;
  if (d.reasonDetail !== undefined) patch.reasonDetail = d.reasonDetail;
  if (d.description !== undefined) patch.description = d.description;
  if (d.scheduleImpactDays !== undefined) patch.scheduleImpactDays = d.scheduleImpactDays;
  const [row] = await db.update(changeOrders).set(patch).where(inOrg(ctx, changeOrders, eq(changeOrders.id, coId))).returning();
  await audit(ctx, "change_order.update", { type: "change_order", id: coId }, { projectId: co.projectId, fields: Object.keys(input) });
  return row;
}

/**
 * Moves a change order through its workflow. Every transition is a mutation and requires
 * member+ (viewers are read-only — this function is reachable from a server action, so a
 * viewer must not be able to record a customer acknowledgment). The share-link flow
 * (Lane I) calls this with a member-level system context attributed to the link creator.
 */
export async function markChangeOrderStatus(ctx: OrgContext, changeOrderId: string, status: "issued" | "acknowledged" | "declined" | "void" | "draft"): Promise<ChangeOrderRow> {
  assertRole(ctx, "member");
  const next = z.enum(CHANGE_ORDER_STATUSES).parse(status);
  const co = await ownedCo(ctx, changeOrderId);
  const cur = co.status as ChangeOrderStatus;
  if (cur === next) return co;
  if (!(CHANGE_ORDER_TRANSITIONS[cur] ?? []).includes(next)) throw invalid(`A ${cur} change order cannot be marked ${next}.`);
  if (next === "issued") {
    const [{ n }] = await db.select({ n: sql<number>`count(*)`.mapWith(Number) }).from(scopeItems).where(inOrg(ctx, scopeItems, eq(scopeItems.changeOrderId, co.id)));
    if (n === 0) throw invalid("Add at least one line before issuing the change order.");
  }
  const [row] = await db
    .update(changeOrders)
    .set({ status: next, updatedAt: new Date() })
    .where(inOrg(ctx, changeOrders, eq(changeOrders.id, co.id), eq(changeOrders.status, cur)))
    .returning();
  if (!row) throw invalid("The change order was changed by someone else. Reload and try again.");
  await audit(ctx, `change_order.${next === "draft" ? "reopen" : next}`, { type: "change_order", id: co.id }, { projectId: co.projectId, from: cur, to: next });
  return row;
}

export async function deleteChangeOrder(ctx: OrgContext, coId: string) {
  assertRole(ctx, "member");
  const co = await ownedCo(ctx, coId);
  if (co.status !== "draft" && co.status !== "void") throw invalid("Only draft or void change orders can be deleted.");
  const [{ n }] = await db.select({ n: sql<number>`count(*)`.mapWith(Number) }).from(documents).where(inOrg(ctx, documents, eq(documents.changeOrderId, co.id)));
  if (n > 0) throw invalid("This change order has documents. Void it instead of deleting it.");
  await db.delete(changeOrders).where(inOrg(ctx, changeOrders, eq(changeOrders.id, co.id)));
  await audit(ctx, "change_order.delete", { type: "change_order", id: co.id }, { projectId: co.projectId, number: co.number });
}

/* ─────────── Reads ─────────── */

export interface ChangeOrderSummary {
  changeOrder: ChangeOrderRow;
  lineCount: number;
  total: string;
  hasUnpriced: boolean;
}

/** All change orders of a project with net totals (credits subtracted), newest first. */
export async function listChangeOrders(ctx: OrgContext, projectId: string): Promise<ChangeOrderSummary[]> {
  await owned(ctx, projects, projectId, "Project");
  const cos = await db.select().from(changeOrders).where(inOrg(ctx, changeOrders, eq(changeOrders.projectId, projectId))).orderBy(desc(changeOrders.number));
  if (cos.length === 0) return [];
  const [items, [est], [org]] = await Promise.all([
    db.select().from(scopeItems).where(inOrg(ctx, scopeItems, inArray(scopeItems.changeOrderId, cos.map((c) => c.id)))).orderBy(asc(scopeItems.sortOrder), asc(scopeItems.createdAt)),
    db.select().from(estimates).where(inOrg(ctx, estimates, eq(estimates.projectId, projectId))).limit(1),
    db.select().from(organizations).where(eq(organizations.id, ctx.orgId)).limit(1),
  ]);
  const settings = estimateToSettings(
    est ?? { taxRatePct: org?.defaultTaxRatePct ?? "0", defaultMarkupPct: org?.defaultMarkupPct ?? "0", defaultWastePct: org?.defaultWastePct ?? "0", discountType: "none", discountValue: "0", taxBasis: "taxable_items" },
  );
  return cos.map((co) => {
    const lines = items.filter((i) => i.changeOrderId === co.id);
    const priced = lines.filter(isPriceable);
    const r = priceSignedDocument(priced.map(itemToPricingLine), settings);
    return { changeOrder: co, lineCount: lines.length, total: r.total, hasUnpriced: lines.some((l) => l.status !== "excluded" && !l.pricingEnabled) };
  });
}

/** Customer responses recorded against documents generated for this change order. */
export async function getChangeOrderAcknowledgments(ctx: OrgContext, coId: string) {
  await ownedCo(ctx, coId);
  return db
    .select({
      id: acknowledgments.id,
      response: acknowledgments.response,
      signerName: acknowledgments.signerName,
      signerEmail: acknowledgments.signerEmail,
      comment: acknowledgments.comment,
      createdAt: acknowledgments.createdAt,
      revisionCode: documentRevisions.revisionCode,
      revisionId: documentRevisions.id,
      documentId: documents.id,
      documentNumber: documents.number,
    })
    .from(acknowledgments)
    .innerJoin(documentRevisions, and(eq(documentRevisions.id, acknowledgments.revisionId), eq(documentRevisions.orgId, ctx.orgId)))
    .innerJoin(documents, and(eq(documents.id, documentRevisions.documentId), eq(documents.orgId, ctx.orgId)))
    .where(inOrg(ctx, acknowledgments, eq(documents.changeOrderId, coId)))
    .orderBy(desc(acknowledgments.createdAt));
}

export async function getChangeOrder(ctx: OrgContext, coId: string) {
  const co = await ownedCo(ctx, coId);
  const [project, pricing, acks, docs, coAreas] = await Promise.all([
    owned(ctx, projects, co.projectId, "Project"),
    computeProjectPricing(ctx, co.projectId, { changeOrderId: co.id, includeUnpriced: true }),
    getChangeOrderAcknowledgments(ctx, co.id),
    db
      .select({ id: documents.id, number: documents.number, title: documents.title, createdAt: documents.createdAt })
      .from(documents)
      .where(inOrg(ctx, documents, eq(documents.changeOrderId, co.id)))
      .orderBy(desc(documents.createdAt)),
    db.select().from(areas).where(inOrg(ctx, areas, eq(areas.projectId, co.projectId))).orderBy(asc(areas.sortOrder), asc(areas.createdAt)),
  ]);
  const itemIds = pricing.items.map((x) => x.item.id);
  const linkedPhotos = itemIds.length
    ? await db
        .select({ scopeItemId: scopeItemPhotos.scopeItemId, photo: photos })
        .from(scopeItemPhotos)
        .innerJoin(photos, and(eq(photos.id, scopeItemPhotos.photoId), eq(photos.orgId, ctx.orgId)))
        .where(inOrg(ctx, scopeItemPhotos, inArray(scopeItemPhotos.scopeItemId, itemIds)))
    : [];
  return { changeOrder: co, project, pricing, acknowledgments: acks, documents: docs, areas: coAreas, photos: linkedPhotos };
}

/** Base-scope items that can be copied into a change order as adds or credits. */
export async function listBaseScopeItems(ctx: OrgContext, projectId: string) {
  await owned(ctx, projects, projectId, "Project");
  return db
    .select()
    .from(scopeItems)
    .where(inOrg(ctx, scopeItems, eq(scopeItems.projectId, projectId), isNull(scopeItems.changeOrderId)))
    .orderBy(asc(scopeItems.sortOrder), asc(scopeItems.createdAt));
}

/* ─────────── Lines ─────────── */

export const ChangeOrderLineInput = z.object({
  proposedAction: z.string().trim().min(1, "Describe the work").max(2000),
  areaId: z.string().uuid().nullable().optional(),
  locationLabel: optText(200),
  trade: z.enum(TRADES).optional(),
  category: z.enum(SCOPE_CATEGORIES).nullable().optional(),
  quantity: zDecimal({ ...QTY_RULE, label: "Quantity" }),
  unit: zUnit,
  notes: optText(4000),
  isCredit: z.boolean().optional(),
  pricingEnabled: z.boolean().optional(),
});
export type ChangeOrderLineInputT = z.input<typeof ChangeOrderLineInput>;

async function nextSort(coId: string, orgId: string) {
  const [{ m }] = await db
    .select({ m: sql<number>`coalesce(max(${scopeItems.sortOrder}), -1)`.mapWith(Number) })
    .from(scopeItems)
    .where(and(eq(scopeItems.orgId, orgId), eq(scopeItems.changeOrderId, coId)));
  return m + 1;
}

/** Adds a new manual line (a scope item with changeOrderId) to a draft change order. */
export async function addChangeOrderLine(ctx: OrgContext, coId: string, input: ChangeOrderLineInputT): Promise<ScopeItemRow> {
  assertRole(ctx, "member");
  assertFeature(ctx);
  const co = await ownedCo(ctx, coId);
  assertDraft(co);
  const d = ChangeOrderLineInput.parse(input);
  const area = await ownedOrNull(ctx, areas, d.areaId, "Area");
  if (area && area.projectId !== co.projectId) throw notFound("Area");
  const trace: TraceRef[] = [{ kind: "user_instruction", userId: ctx.userId, at: new Date().toISOString(), note: `Added to change order #${co.number}` }];
  const hasQty = d.quantity !== undefined && d.quantity !== null;
  const [row] = await db
    .insert(scopeItems)
    .values({
      orgId: ctx.orgId,
      projectId: co.projectId,
      changeOrderId: co.id,
      areaId: area?.id ?? null,
      locationLabel: d.locationLabel ?? area?.name ?? null,
      trade: d.trade ?? "general",
      category: d.category ?? null,
      proposedAction: d.proposedAction,
      quantity: d.quantity ?? null,
      unit: d.unit ?? null,
      quantityStatus: hasQty ? "confirmed" : "missing",
      notes: d.notes ?? null,
      status: "proposed",
      origin: "manual",
      trace,
      isCredit: d.isCredit ?? false,
      pricingEnabled: d.pricingEnabled ?? true,
      sortOrder: await nextSort(co.id, ctx.orgId),
      userConfirmedAt: new Date(),
      createdBy: ctx.userId,
      updatedBy: ctx.userId,
    })
    .returning();
  await audit(ctx, "change_order.line_add", { type: "scope_item", id: row.id }, { projectId: co.projectId, changeOrderId: co.id, isCredit: row.isCredit });
  return row;
}

/**
 * Copies base-scope items into a draft change order.
 *  - mode "add": the same work added again (e.g. extra quantity), pricing copied.
 *  - mode "credit": work removed from the contract; the line is a credit (subtracted).
 * Original items are never modified. Trace keeps the original evidence plus a note.
 */
export async function copyScopeItemsToChangeOrder(ctx: OrgContext, coId: string, itemIds: string[], mode: "add" | "credit"): Promise<ScopeItemRow[]> {
  assertRole(ctx, "member");
  assertFeature(ctx);
  const co = await ownedCo(ctx, coId);
  assertDraft(co);
  const ids = z.array(z.string().uuid()).min(1, "Pick at least one item").max(200).parse(itemIds);
  const m = z.enum(["add", "credit"]).parse(mode);
  const src = await db.select().from(scopeItems).where(inOrg(ctx, scopeItems, inArray(scopeItems.id, ids)));
  if (src.length !== new Set(ids).size || src.some((s) => s.projectId !== co.projectId || s.changeOrderId !== null)) throw notFound("Scope item");
  const order = new Map(ids.map((id, i) => [id, i]));
  src.sort((a, b) => order.get(a.id)! - order.get(b.id)!);
  let sort = await nextSort(co.id, ctx.orgId);
  return db.transaction(async (tx) => {
    const out: ScopeItemRow[] = [];
    for (const s of src) {
      const prevTrace = Array.isArray(s.trace) ? (s.trace as TraceRef[]) : [];
      const trace: TraceRef[] = [
        ...prevTrace,
        { kind: "user_instruction", userId: ctx.userId, at: new Date().toISOString(), note: `${m === "credit" ? "Credited" : "Copied"} from base scope item ${s.id} into change order #${co.number}` },
      ];
      const { id: _id, createdAt: _c, updatedAt: _u, ...rest } = s;
      void _id; void _c; void _u;
      const [row] = await tx
        .insert(scopeItems)
        .values({
          ...rest,
          changeOrderId: co.id,
          proposedAction: m === "credit" ? `Remove from scope: ${s.proposedAction}` : s.proposedAction,
          isCredit: m === "credit",
          pricingEnabled: true,
          status: "proposed",
          origin: "manual",
          trace,
          sortOrder: sort++,
          createdBy: ctx.userId,
          updatedBy: ctx.userId,
        })
        .returning();
      const ph = await tx.select({ photoId: scopeItemPhotos.photoId }).from(scopeItemPhotos).where(inOrg(ctx, scopeItemPhotos, eq(scopeItemPhotos.scopeItemId, s.id)));
      if (ph.length) await tx.insert(scopeItemPhotos).values(ph.map((p) => ({ scopeItemId: row.id, photoId: p.photoId, orgId: ctx.orgId }))).onConflictDoNothing();
      out.push(row);
    }
    await audit(ctx, "change_order.lines_copy", { type: "change_order", id: co.id }, { projectId: co.projectId, mode: m, count: out.length, sourceIds: ids }, tx);
    return out;
  });
}

async function ownedCoLine(ctx: OrgContext, itemId: string) {
  const item = await owned(ctx, scopeItems, itemId, "Line");
  if (!item.changeOrderId) throw notFound("Line");
  const co = await ownedCo(ctx, item.changeOrderId);
  return { item, co };
}

/** Edits the descriptive fields of a change-order line (pricing: updateScopeItemPricing). */
export async function updateChangeOrderLine(ctx: OrgContext, itemId: string, input: Partial<Pick<ChangeOrderLineInputT, "proposedAction" | "areaId" | "locationLabel" | "trade" | "category" | "notes">>) {
  assertRole(ctx, "member");
  const { item, co } = await ownedCoLine(ctx, itemId);
  assertDraft(co);
  const d = ChangeOrderLineInput.pick({ proposedAction: true, areaId: true, locationLabel: true, trade: true, category: true, notes: true }).partial().parse(input);
  if (d.areaId) {
    const a = await owned(ctx, areas, d.areaId, "Area");
    if (a.projectId !== co.projectId) throw notFound("Area");
  }
  const [row] = await db
    .update(scopeItems)
    .set({ ...d, updatedAt: new Date(), updatedBy: ctx.userId })
    .where(inOrg(ctx, scopeItems, eq(scopeItems.id, item.id)))
    .returning();
  await audit(ctx, "change_order.line_update", { type: "scope_item", id: item.id }, { projectId: co.projectId, changeOrderId: co.id, fields: Object.keys(input) });
  return row;
}

export async function removeChangeOrderLine(ctx: OrgContext, itemId: string) {
  assertRole(ctx, "member");
  const { item, co } = await ownedCoLine(ctx, itemId);
  assertDraft(co);
  await db.delete(scopeItems).where(inOrg(ctx, scopeItems, eq(scopeItems.id, item.id)));
  await audit(ctx, "change_order.line_remove", { type: "scope_item", id: item.id }, { projectId: co.projectId, changeOrderId: co.id });
}

/** Links a project photo to a change-order line (scope_item_photos). */
export async function linkChangeOrderLinePhoto(ctx: OrgContext, itemId: string, photoId: string) {
  assertRole(ctx, "member");
  const { item, co } = await ownedCoLine(ctx, itemId);
  assertDraft(co);
  const p = await owned(ctx, photos, photoId, "Photo");
  if (p.projectId !== co.projectId) throw notFound("Photo");
  await db.insert(scopeItemPhotos).values({ scopeItemId: item.id, photoId: p.id, orgId: ctx.orgId }).onConflictDoNothing();
  await audit(ctx, "change_order.photo_link", { type: "scope_item", id: item.id }, { projectId: co.projectId, photoId: p.id });
}
export async function unlinkChangeOrderLinePhoto(ctx: OrgContext, itemId: string, photoId: string) {
  assertRole(ctx, "member");
  const { item, co } = await ownedCoLine(ctx, itemId);
  assertDraft(co);
  await db.delete(scopeItemPhotos).where(inOrg(ctx, scopeItemPhotos, eq(scopeItemPhotos.scopeItemId, item.id), eq(scopeItemPhotos.photoId, photoId)));
  await audit(ctx, "change_order.photo_unlink", { type: "scope_item", id: item.id }, { projectId: co.projectId, photoId });
}

/** Project photos available to link (newest first). */
export async function listProjectPhotosForLinking(ctx: OrgContext, projectId: string, limit = 120) {
  await owned(ctx, projects, projectId, "Project");
  return db.select().from(photos).where(inOrg(ctx, photos, eq(photos.projectId, projectId))).orderBy(desc(photos.capturedAt)).limit(limit);
}
