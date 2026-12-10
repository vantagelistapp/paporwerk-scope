import "server-only";
import { and, asc, desc, eq, inArray, isNull, notInArray, or, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/server/db";
import {
  acknowledgments,
  areas,
  auditEvents,
  changeOrders,
  documentRevisions,
  documents,
  estimates,
  organizations,
  photos,
  projects,
  scopeItemPhotos,
  scopeItems,
  signatureRequests,
  users,
} from "@/server/db/schema";
import type { DbOrTx } from "@/server/db";
import type { DocumentSnapshot } from "@/lib/contracts/document";
import type { OrgContext } from "@/server/context";
import { assertRole } from "@/server/context";
import { inOrg, owned, ownedOrNull } from "@/server/tenancy";
import { audit } from "@/server/audit";
import { invalid, limitReached, notFound } from "@/server/errors";
import { planFor } from "@/lib/plans";
import { SCOPE_CATEGORIES, TRADES } from "@/lib/contracts/domain";
import { signatureDisplayState } from "@/lib/contracts/esign";
import type { TraceRef } from "@/lib/contracts/trace";
import { priceSignedDocument } from "@/lib/calc/signed";
import { csvCell, formatCoNumber, modifiedQuantity, quantityDelta, type BaselineItem } from "@/lib/calc/contract";
import { baselineItems, getContractBaseline } from "./contract";
import { QTY_RULE } from "@/lib/calc/validate";
import { dec, qtyStr } from "@/lib/calc/decimal";
import type { PricingSettings } from "@/lib/calc/pricing";
import { computeProjectPricing, contractPricingSettings, estimateToSettings, isPriceable, itemToPricingLine, lockDraftChangeOrder, zDecimal, zUnit, type ScopeItemRow } from "./estimates";

export const CHANGE_ORDER_REASONS = ["customer_request", "hidden_condition", "design_change", "code_requirement", "other"] as const;
export type ChangeOrderReason = (typeof CHANGE_ORDER_REASONS)[number];
export const CHANGE_ORDER_REASON_LABELS: Record<ChangeOrderReason, string> = {
  customer_request: "Customer request",
  hidden_condition: "Hidden / unforeseen condition",
  design_change: "Design change",
  code_requirement: "Code or inspector requirement",
  other: "Other",
};
export const CHANGE_ORDER_STATUSES = ["draft", "issued", "acknowledged", "approved", "declined", "void"] as const;
export type ChangeOrderStatus = (typeof CHANGE_ORDER_STATUSES)[number];
export const APPROVAL_METHODS = ["client_signature", "internal", "paper"] as const;
export type ApprovalMethod = (typeof APPROVAL_METHODS)[number];

/**
 * Status workflow (UI labels: issued = "Sent", acknowledged = "Client reviewed").
 *  - "acknowledged" is a share-link acknowledgment: a record of review, NOT approval of price.
 *    When it arrives from a completed client e-signature it is promoted to "approved".
 *  - "approved" (client signature, recorded paper signature, or internal owner/admin approval)
 *    locks the change order and its price; it then counts in the revised contract total.
 *    An approved change order can only be voided (with a reason).
 * Customer responses may arrive straight from draft (document shared before "Send").
 * Same-status calls are no-ops (idempotent).
 */
export const CHANGE_ORDER_TRANSITIONS: Record<ChangeOrderStatus, ChangeOrderStatus[]> = {
  draft: ["issued", "acknowledged", "approved", "declined", "void"],
  issued: ["draft", "acknowledged", "approved", "declined", "void"],
  acknowledged: ["draft", "approved", "declined", "void"],
  approved: ["void"],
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

const zReason = (label: string) => z.string().trim().min(3, `${label} is required`).max(2000);

async function lineCount(ctx: OrgContext, coId: string, q: DbOrTx = db) {
  const [{ n }] = await q.select({ n: sql<number>`count(*)`.mapWith(Number) }).from(scopeItems).where(inOrg(ctx, scopeItems, eq(scopeItems.changeOrderId, coId)));
  return n;
}

/** Locked totals of an approval. */
interface ApprovalTotals {
  subtotal: string;
  tax: string;
  total: string;
  /** Signed revision the totals come from (client e-signature approvals). */
  revisionId?: string;
  revisionCode?: string;
}

/**
 * The client-signed revision that approves this change order, or null. Only a signature on the
 * change-order document's CURRENT approved revision counts (an approval supersedes earlier
 * revisions): a stale signature on an earlier revision is ignored. The approval is locked at the
 * signed revision's own snapshot total — the price the client actually signed.
 */
async function signedApproval(ctx: OrgContext, coId: string): Promise<ApprovalTotals | null> {
  const rows = await db
    .select({ revisionId: documentRevisions.id, revisionCode: documentRevisions.revisionCode, snapshot: documentRevisions.snapshot, signedAt: signatureRequests.signedAt })
    .from(signatureRequests)
    .innerJoin(documents, and(eq(documents.id, signatureRequests.documentId), eq(documents.orgId, ctx.orgId)))
    .innerJoin(documentRevisions, and(eq(documentRevisions.id, signatureRequests.revisionId), eq(documentRevisions.orgId, ctx.orgId)))
    .where(
      inOrg(
        ctx,
        signatureRequests,
        eq(documents.changeOrderId, coId),
        eq(documents.kind, "change_order"),
        eq(signatureRequests.status, "signed"),
        eq(documentRevisions.status, "approved"), // = the document's latest approved revision
        eq(signatureRequests.snapshotSha256, documentRevisions.snapshotSha256),
      ),
    )
    .orderBy(desc(signatureRequests.signedAt))
    .limit(1);
  const r = rows[0];
  if (!r) return null;
  const snap = r.snapshot as DocumentSnapshot;
  const block = snap.sections?.flatMap((s) => s.blocks).find((b) => b.type === "pricing");
  if (block && block.type === "pricing") return { subtotal: block.pricing.subtotal, tax: block.pricing.tax, total: block.pricing.total, revisionId: r.revisionId, revisionCode: r.revisionCode };
  // the signed revision showed no price: lock the current computed price (lines are locked since "Sent")
  return { subtotal: "", tax: "", total: "", revisionId: r.revisionId, revisionCode: r.revisionCode };
}

/** Withdraws open signature links for this change order's documents (content is changing / void). */
async function revokeOpenSignatures(ctx: OrgContext, co: ChangeOrderRow, tx: DbOrTx) {
  const docIds = (await tx.select({ id: documents.id }).from(documents).where(inOrg(ctx, documents, eq(documents.changeOrderId, co.id)))).map((d) => d.id);
  if (!docIds.length) return;
  const revoked = await tx
    .update(signatureRequests)
    .set({ status: "revoked", revokedAt: new Date(), updatedAt: new Date() })
    .where(inOrg(ctx, signatureRequests, inArray(signatureRequests.documentId, docIds), inArray(signatureRequests.status, ["pending", "expired"])))
    .returning({ id: signatureRequests.id, documentId: signatureRequests.documentId, revisionId: signatureRequests.revisionId });
  for (const r of revoked)
    await audit(ctx, "signature.revoke", { type: "signature_request", id: r.id }, { projectId: co.projectId, documentId: r.documentId, revisionId: r.revisionId, changeOrderId: co.id, auto: true }, tx);
}

/**
 * Locks the price of a change order at approval (signed totals: credits negative). The change
 * order row is locked FOR UPDATE first and the price is computed inside the same transaction; every
 * line mutation takes the same lock (lockDraftChangeOrder), so no line can change in between.
 */
async function approve(ctx: OrgContext, coIn: ChangeOrderRow, method: ApprovalMethod, note: string | null, signed: ApprovalTotals | null = null) {
  const now = new Date();
  return db.transaction(async (tx) => {
    const [co] = await tx.select().from(changeOrders).where(inOrg(ctx, changeOrders, eq(changeOrders.id, coIn.id))).for("update");
    if (!co) throw notFound("Change order");
    if (co.status === "approved") return co;
    const cur = co.status as ChangeOrderStatus;
    if (!(CHANGE_ORDER_TRANSITIONS[cur] ?? []).includes("approved")) throw invalid(`A ${cur} change order cannot be approved.`);
    if ((await lineCount(ctx, co.id, tx)) === 0) throw invalid("Add at least one line before approving the change order.");
    const totals: ApprovalTotals =
      signed && signed.total !== ""
        ? signed
        : { ...(await computeProjectPricing(ctx, co.projectId, { changeOrderId: co.id, tx })).result, ...(signed ? { revisionId: signed.revisionId, revisionCode: signed.revisionCode } : {}) };
    const [row] = await tx
      .update(changeOrders)
      .set({
        status: "approved", approvalMethod: method, approvalNote: note, approvedAt: now, approvedBy: ctx.userId,
        approvedSubtotal: totals.subtotal, approvedTax: totals.tax, approvedTotal: totals.total, updatedAt: now,
      })
      .where(inOrg(ctx, changeOrders, eq(changeOrders.id, co.id), eq(changeOrders.status, cur)))
      .returning();
    if (!row) throw invalid("The change order was changed by someone else. Reload and try again.");
    await audit(ctx, "change_order.approve", { type: "change_order", id: co.id }, {
      projectId: co.projectId, from: cur, to: "approved", method, note, total: totals.total, ...(totals.revisionId ? { revisionId: totals.revisionId, revisionCode: totals.revisionCode } : {}),
    }, tx);
    return row;
  });
}

/**
 * Moves a change order through its workflow. Every transition is a mutation and requires
 * member+ (viewers are read-only — this function is reachable from a server action, so a
 * viewer must not be able to record a customer acknowledgment). The share-link and e-signature
 * flows call this with a member-level system context attributed to the link creator.
 *  - "acknowledged" after a completed client e-signature → approved (method client_signature).
 *  - "void" requires a reason; "draft"/"void" withdraw open signature links.
 */
export async function markChangeOrderStatus(
  ctx: OrgContext,
  changeOrderId: string,
  status: "issued" | "acknowledged" | "declined" | "void" | "draft",
  opts: { reason?: string | null } = {},
): Promise<ChangeOrderRow> {
  assertRole(ctx, "member");
  const next = z.enum(["draft", "issued", "acknowledged", "declined", "void"]).parse(status);
  const co = await ownedCo(ctx, changeOrderId);
  const cur = co.status as ChangeOrderStatus;
  if (next === "acknowledged") {
    const signed = await signedApproval(ctx, co.id);
    if (signed) {
      if (cur === "approved") return co;
      return approve(ctx, co, "client_signature", null, signed);
    }
  }
  if (cur === next) return co;
  if (cur === "approved" && next !== "void") throw invalid(`${formatCoNumber(co.number)} is approved and locked. Void it (with a reason) and create a new change order instead.`);
  if (!(CHANGE_ORDER_TRANSITIONS[cur] ?? []).includes(next)) throw invalid(`A ${cur} change order cannot be marked ${next}.`);
  const reason = next === "void" ? zReason("A reason for voiding").parse(opts.reason ?? "") : null;
  if (next === "issued" && (await lineCount(ctx, co.id)) === 0) throw invalid("Add at least one line before issuing the change order.");
  const now = new Date();
  const patch: Partial<typeof changeOrders.$inferInsert> = { status: next, updatedAt: now };
  if (next === "issued") patch.sentAt = now;
  if (next === "declined") patch.declinedAt = now;
  if (next === "void") Object.assign(patch, { voidReason: reason, voidedAt: now, voidedBy: ctx.userId });
  return db.transaction(async (tx) => {
    const [row] = await tx
      .update(changeOrders)
      .set(patch)
      .where(inOrg(ctx, changeOrders, eq(changeOrders.id, co.id), eq(changeOrders.status, cur)))
      .returning();
    if (!row) throw invalid("The change order was changed by someone else. Reload and try again.");
    if (next === "draft" || next === "void") await revokeOpenSignatures(ctx, co, tx);
    await audit(ctx, `change_order.${next === "draft" ? "reopen" : next}`, { type: "change_order", id: co.id }, { projectId: co.projectId, from: cur, to: next, ...(reason ? { reason } : {}) }, tx);
    return row;
  });
}

export const ApproveInput = z.object({
  method: z.enum(["internal", "paper"]),
  note: zReason("An approval note"),
});

/**
 * Approval without an in-app client signature:
 *  - "internal": owner/admin-approved internal change (no client signature needed) — admin+.
 *  - "paper": the client signed a paper copy; a member records it.
 * Both are clearly labeled in the UI, the log and the audit trail.
 */
export async function approveChangeOrder(ctx: OrgContext, coId: string, input: z.input<typeof ApproveInput>): Promise<ChangeOrderRow> {
  assertRole(ctx, "member");
  const d = ApproveInput.parse(input);
  if (d.method === "internal") assertRole(ctx, "admin");
  const co = await ownedCo(ctx, coId);
  if (co.status === "approved") return co;
  return approve(ctx, co, d.method, d.note);
}

export async function deleteChangeOrder(ctx: OrgContext, coId: string) {
  assertRole(ctx, "member");
  const co = await ownedCo(ctx, coId);
  if (co.status !== "draft" && co.status !== "void") throw invalid("Only draft or void change orders can be deleted.");
  if (co.approvedAt) throw invalid("This change order was approved once. Keep it on record (void) instead of deleting it.");
  const [{ n }] = await db.select({ n: sql<number>`count(*)`.mapWith(Number) }).from(documents).where(inOrg(ctx, documents, eq(documents.changeOrderId, co.id)));
  if (n > 0) throw invalid("This change order has documents. Void it instead of deleting it.");
  await db.delete(changeOrders).where(inOrg(ctx, changeOrders, eq(changeOrders.id, co.id)));
  await audit(ctx, "change_order.delete", { type: "change_order", id: co.id }, { projectId: co.projectId, number: co.number });
}

/* ─────────── Reads ─────────── */

export interface ChangeOrderSummary {
  changeOrder: ChangeOrderRow;
  lineCount: number;
  /** Effective total: the locked approved total for approved COs, else the current computed total. */
  total: string;
  /** Σ added work (≥ 0) and Σ credits (≤ 0), current pricing. */
  adds: string;
  credits: string;
  locked: boolean;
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
  // same settings as computeProjectPricing for change orders: the contract's, when there is one
  const settings =
    (await contractPricingSettings(ctx, projectId)) ??
    estimateToSettings(
      est ?? { taxRatePct: org?.defaultTaxRatePct ?? "0", defaultMarkupPct: org?.defaultMarkupPct ?? "0", defaultWastePct: org?.defaultWastePct ?? "0", discountType: "none", discountValue: "0", taxBasis: "taxable_items" },
    );
  return cos.map((co) => {
    const lines = items.filter((i) => i.changeOrderId === co.id);
    const priced = lines.filter(isPriceable);
    const r = priceSignedDocument(priced.map(itemToPricingLine), settings);
    const locked = co.status === "approved" && co.approvedTotal !== null;
    const credits = r.hasCredits ? `-${r.creditsTotal}`.replace(/^-0\.00$/, "0.00") : "0.00";
    const adds = r.hasCredits ? dec(r.total).plus(dec(r.creditsTotal)).toFixed(2) : r.total;
    return {
      changeOrder: co, lineCount: lines.length, total: locked ? dec(co.approvedTotal).toFixed(2) : r.total, adds, credits, locked,
      hasUnpriced: lines.some((l) => l.status !== "excluded" && !l.pricingEnabled),
    };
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
  const [signatures, history, baseline] = await Promise.all([
    getChangeOrderSignatures(ctx, co.id),
    getChangeOrderHistory(ctx, co),
    getContractBaseline(ctx, co.projectId),
  ]);
  return { changeOrder: co, project, pricing, acknowledgments: acks, documents: docs, areas: coAreas, photos: linkedPhotos, signatures, history, baseline };
}

/** Signature requests on this change order's documents (newest first). */
export async function getChangeOrderSignatures(ctx: OrgContext, coId: string) {
  const rows = await db
    .select({
      id: signatureRequests.id, status: signatureRequests.status, signerName: signatureRequests.signerName, signerEmail: signatureRequests.signerEmail,
      createdAt: signatureRequests.createdAt, signedAt: signatureRequests.signedAt, declinedAt: signatureRequests.declinedAt, declineReason: signatureRequests.declineReason,
      typedName: signatureRequests.typedName, expiresAt: signatureRequests.expiresAt, firstViewedAt: signatureRequests.firstViewedAt,
      revisionCode: documentRevisions.revisionCode, revisionStatus: documentRevisions.status, documentId: documents.id,
    })
    .from(signatureRequests)
    .innerJoin(documents, and(eq(documents.id, signatureRequests.documentId), eq(documents.orgId, ctx.orgId)))
    .innerJoin(documentRevisions, and(eq(documentRevisions.id, signatureRequests.revisionId), eq(documentRevisions.orgId, ctx.orgId)))
    .where(inOrg(ctx, signatureRequests, eq(documents.changeOrderId, coId)))
    .orderBy(desc(signatureRequests.createdAt));
  return rows.map((r) => ({ ...r, state: signatureDisplayState(r) }));
}

const HISTORY_ACTIONS: Record<string, string> = {
  "change_order.create": "Created",
  "change_order.issue": "Sent",
  "change_order.issued": "Sent",
  "change_order.acknowledged": "Client reviewed (acknowledged)",
  "change_order.approve": "Approved",
  "change_order.declined": "Declined",
  "change_order.void": "Voided",
  "change_order.reopen": "Returned to draft",
  "change_order.send_for_signature": "Sent for client signature",
  "change_order.baseline_changes": "Contract items changed",
  "change_order.lines_copy": "Lines added from scope",
  "change_order.line_add": "Line added",
  "change_order.line_remove": "Line removed",
  "signature.request": "Signature requested",
  "signature.view": "Opened by client",
  "signature.sign": "Signed by client",
  "signature.decline": "Declined by client",
  "signature.revoke": "Signature link withdrawn",
  "share.acknowledge": "Client responded on shared link",
};
const APPROVAL_LABELS: Record<string, string> = { client_signature: "client e-signature", internal: "internal approval (no client signature)", paper: "paper signature recorded" };

/** Audit trail of a change order: its own events + signature / share events of its documents. */
export async function getChangeOrderHistory(ctx: OrgContext, co: ChangeOrderRow) {
  const docIds = (await db.select({ id: documents.id }).from(documents).where(inOrg(ctx, documents, eq(documents.changeOrderId, co.id)))).map((d) => d.id);
  const reqIds = docIds.length
    ? (await db.select({ id: signatureRequests.id }).from(signatureRequests).where(inOrg(ctx, signatureRequests, inArray(signatureRequests.documentId, docIds)))).map((r) => r.id)
    : [];
  const conds = [and(eq(auditEvents.entityType, "change_order"), eq(auditEvents.entityId, co.id))];
  if (reqIds.length) conds.push(and(eq(auditEvents.entityType, "signature_request"), inArray(auditEvents.entityId, reqIds)));
  if (docIds.length) conds.push(and(eq(auditEvents.action, "share.acknowledge"), inArray(sql`${auditEvents.metadata}->>'documentId'`, docIds)));
  const rows = await db
    .select({ id: auditEvents.id, action: auditEvents.action, at: auditEvents.createdAt, metadata: auditEvents.metadata, userName: users.name })
    .from(auditEvents)
    .leftJoin(users, eq(users.id, auditEvents.userId))
    .where(and(eq(auditEvents.orgId, ctx.orgId), or(...conds)))
    .orderBy(desc(auditEvents.createdAt))
    .limit(100);
  return rows
    .filter((r) => HISTORY_ACTIONS[r.action])
    .map((r) => {
      const m = (r.metadata ?? {}) as Record<string, unknown>;
      let detail: string | null = null;
      if (r.action === "change_order.approve") detail = `via ${APPROVAL_LABELS[String(m.method)] ?? String(m.method)}${m.note ? ` — “${String(m.note)}”` : ""}`;
      if (r.action === "change_order.void" && m.reason) detail = `Reason: “${String(m.reason)}”`;
      if (r.action === "signature.request" && m.signerName) detail = `for ${String(m.signerName)}`;
      if (r.action === "signature.sign" && m.typedName) detail = `Typed name: ${String(m.typedName)}`;
      if (r.action === "signature.decline" && m.reason) detail = `Reason: “${String(m.reason)}”`;
      if (r.action === "share.acknowledge" && m.response) detail = `${String(m.signerName ?? "Client")}: ${String(m.response)}`;
      if (r.action === "change_order.baseline_changes" && m.count) detail = `${String(m.count)} item${m.count === 1 ? "" : "s"}`;
      return { id: r.id, label: HISTORY_ACTIONS[r.action], detail, at: r.at, by: r.action.startsWith("signature.") && r.action !== "signature.request" && r.action !== "signature.revoke" ? null : r.userName };
    });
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
  const sortOrder = await nextSort(co.id, ctx.orgId);
  const [row] = await db.transaction(async (tx) => {
    await lockDraftChangeOrder(ctx, tx, co.id);
    return tx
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
      coChange: d.isCredit ? "remove" : "add",
      pricingEnabled: d.pricingEnabled ?? true,
      sortOrder,
      userConfirmedAt: new Date(),
      createdBy: ctx.userId,
      updatedBy: ctx.userId,
    })
    .returning();
  });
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
  if (m === "credit") {
    // a contract item can only be removed once across all live change orders
    const baseline = await getContractBaseline(ctx, co.projectId);
    const inBaseline = new Set(baselineItems(baseline).map((i) => i.id));
    const eff = await effectiveQuantities(ctx, co.projectId, src.filter((x) => inBaseline.has(x.id)).map((x) => x.id));
    for (const x of src) if (eff.get(x.id)?.removedIn) throw invalid(`“${x.proposedAction}” was already removed from the contract in ${eff.get(x.id)!.removedIn}.`);
  }
  let sort = await nextSort(co.id, ctx.orgId);
  return db.transaction(async (tx) => {
    await lockDraftChangeOrder(ctx, tx, co.id);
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
          coChange: m === "credit" ? "remove" : "add",
          sourceItemId: s.id,
          baselineQuantity: null,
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
  const [row] = await db.transaction(async (tx) => {
    await lockDraftChangeOrder(ctx, tx, co.id);
    return tx
      .update(scopeItems)
      .set({ ...d, updatedAt: new Date(), updatedBy: ctx.userId })
      .where(inOrg(ctx, scopeItems, eq(scopeItems.id, item.id)))
      .returning();
  });
  await audit(ctx, "change_order.line_update", { type: "scope_item", id: item.id }, { projectId: co.projectId, changeOrderId: co.id, fields: Object.keys(input) });
  return row;
}

export async function removeChangeOrderLine(ctx: OrgContext, itemId: string) {
  assertRole(ctx, "member");
  const { item, co } = await ownedCoLine(ctx, itemId);
  assertDraft(co);
  await db.transaction(async (tx) => {
    await lockDraftChangeOrder(ctx, tx, co.id);
    await tx.delete(scopeItems).where(inOrg(ctx, scopeItems, eq(scopeItems.id, item.id)));
  });
  await audit(ctx, "change_order.line_remove", { type: "scope_item", id: item.id }, { projectId: co.projectId, changeOrderId: co.id });
}

/** Links a project photo to a change-order line (scope_item_photos). */
export async function linkChangeOrderLinePhoto(ctx: OrgContext, itemId: string, photoId: string) {
  assertRole(ctx, "member");
  const { item, co } = await ownedCoLine(ctx, itemId);
  assertDraft(co);
  const p = await owned(ctx, photos, photoId, "Photo");
  if (p.projectId !== co.projectId) throw notFound("Photo");
  await db.transaction(async (tx) => {
    await lockDraftChangeOrder(ctx, tx, co.id);
    await tx.insert(scopeItemPhotos).values({ scopeItemId: item.id, photoId: p.id, orgId: ctx.orgId }).onConflictDoNothing();
  });
  await audit(ctx, "change_order.photo_link", { type: "scope_item", id: item.id }, { projectId: co.projectId, photoId: p.id });
}
export async function unlinkChangeOrderLinePhoto(ctx: OrgContext, itemId: string, photoId: string) {
  assertRole(ctx, "member");
  const { item, co } = await ownedCoLine(ctx, itemId);
  assertDraft(co);
  await db.transaction(async (tx) => {
    await lockDraftChangeOrder(ctx, tx, co.id);
    await tx.delete(scopeItemPhotos).where(inOrg(ctx, scopeItemPhotos, eq(scopeItemPhotos.scopeItemId, item.id), eq(scopeItemPhotos.photoId, photoId)));
  });
  await audit(ctx, "change_order.photo_unlink", { type: "scope_item", id: item.id }, { projectId: co.projectId, photoId });
}

/** Project photos available to link (newest first). */
export async function listProjectPhotosForLinking(ctx: OrgContext, projectId: string, limit = 120) {
  await owned(ctx, projects, projectId, "Project");
  return db.select().from(photos).where(inOrg(ctx, photos, eq(photos.projectId, projectId))).orderBy(desc(photos.capturedAt)).limit(limit);
}

/* ─────────── Changes relative to the contract baseline ─────────── */

export const BaselineChangeInput = z.array(
  z.discriminatedUnion("action", [
    z.object({ action: z.literal("remove"), itemId: z.string().uuid() }),
    z.object({ action: z.literal("modify"), itemId: z.string().uuid(), newQuantity: zDecimal({ ...QTY_RULE, label: "New quantity" }) }),
  ]),
).min(1, "Pick at least one contract item").max(200);

function baselineTrace(ctx: OrgContext, co: ChangeOrderRow, b: BaselineItem, what: string, revisionCode: string | null): TraceRef[] {
  return [{ kind: "user_instruction", userId: ctx.userId, at: new Date().toISOString(), note: `${what} contract item ${b.ref ?? ""} (${revisionCode ?? "baseline"}) in ${formatCoNumber(co.number)}`.replace(/\s+/g, " ") }];
}

/** Effective contract state of a baseline item across live change orders. */
export interface EffectiveQuantity {
  /** baseline quantity ± every non-void, non-declined change-order line on the item (null = no contract quantity). */
  quantity: string | null;
  /** CO-00X that removed the item, when one did. */
  removedIn: string | null;
}

/**
 * Effective quantity of contract items = baseline quantity + all non-void, non-declined change
 * orders (drafts included, so two open change orders can't both remove the same item):
 *  - "remove" lines take the item out (removedIn),
 *  - "modify" lines add / subtract their |delta|,
 *  - lines copied from the item as extra work ("add") add their quantity.
 */
export async function effectiveQuantities(ctx: OrgContext, projectId: string, itemIds: string[], q: DbOrTx = db): Promise<Map<string, EffectiveQuantity>> {
  const out = new Map<string, EffectiveQuantity>();
  if (!itemIds.length) return out;
  const baseline = await getContractBaseline(ctx, projectId);
  const byId = new Map(baselineItems(baseline).map((i) => [i.id, i]));
  const lines = await q
    .select({ src: scopeItems.sourceItemId, coChange: scopeItems.coChange, isCredit: scopeItems.isCredit, quantity: scopeItems.quantity, number: changeOrders.number })
    .from(scopeItems)
    .innerJoin(changeOrders, and(eq(changeOrders.id, scopeItems.changeOrderId), eq(changeOrders.orgId, ctx.orgId)))
    .where(inOrg(ctx, scopeItems, eq(scopeItems.projectId, projectId), inArray(scopeItems.sourceItemId, itemIds), notInArray(changeOrders.status, ["void", "declined"])))
    .orderBy(asc(changeOrders.number));
  for (const id of itemIds) {
    const b = byId.get(id);
    let qty = b?.quantity != null ? dec(b.quantity) : null;
    let removedIn: string | null = null;
    for (const l of lines.filter((x) => x.src === id)) {
      const change = l.coChange ?? (l.isCredit ? "remove" : "add");
      if (change === "remove") removedIn ??= formatCoNumber(l.number);
      else if (l.quantity !== null && qty !== null) qty = change === "modify" && l.isCredit ? qty.minus(dec(l.quantity)) : qty.plus(dec(l.quantity));
    }
    out.set(id, { quantity: qty === null ? null : qtyStr(qty), removedIn });
  }
  return out;
}

/**
 * Adds lines that remove or change the quantity of items in the contract baseline. Lines are
 * priced with the BASELINE unit costs and settings (the price the client agreed to), relative to
 * the item's EFFECTIVE quantity (baseline + earlier live change orders):
 *  - remove: credit of the effective quantity, incl. the item's flat labor / equipment; an item
 *    can only be removed once;
 *  - modify: |new − effective| at the same unit costs; a credit when the quantity goes down.
 *    Flat parts (labor hours × rate, equipment) don't depend on quantity, so they are NOT copied:
 *    the line equals the new line total minus the current line total.
 * Waste / markup are copied resolved (the contract's defaults when the item had none).
 * One line per baseline item per change order.
 */
export async function addBaselineChanges(ctx: OrgContext, coId: string, input: z.input<typeof BaselineChangeInput>): Promise<ScopeItemRow[]> {
  assertRole(ctx, "member");
  assertFeature(ctx);
  const co = await ownedCo(ctx, coId);
  assertDraft(co);
  const changes = BaselineChangeInput.parse(input);
  const baseline = await getContractBaseline(ctx, co.projectId);
  if (!baseline) throw invalid("This project has no approved contract yet. Approve the Scope of Work first.");
  const settings = (baseline.settings ?? {}) as PricingSettings;
  const byId = new Map(baselineItems(baseline).map((i) => [i.id, i]));
  return db.transaction(async (tx) => {
    await lockDraftChangeOrder(ctx, tx, co.id);
    const existing = await tx
      .select({ src: scopeItems.sourceItemId })
      .from(scopeItems)
      .where(inOrg(ctx, scopeItems, eq(scopeItems.changeOrderId, co.id), inArray(scopeItems.coChange, ["remove", "modify"])));
    const taken = new Set(existing.map((e) => e.src));
    const seen = new Set<string>();
    const eff = await effectiveQuantities(ctx, co.projectId, changes.map((c) => c.itemId), tx);
    const rows: (typeof scopeItems.$inferInsert)[] = [];
    let sort = await nextSort(co.id, ctx.orgId);
    for (const c of changes) {
      const b = byId.get(c.itemId);
      if (!b) throw notFound("Contract item");
      if (taken.has(b.id) || seen.has(b.id)) throw invalid(`“${b.proposedAction}” is already changed in this change order.`);
      seen.add(b.id);
      const e = eff.get(b.id) ?? { quantity: b.quantity, removedIn: null };
      if (e.removedIn) throw invalid(`“${b.proposedAction}” was already removed from the contract in ${e.removedIn}.`);
      const common = {
        orgId: ctx.orgId, projectId: co.projectId, changeOrderId: co.id, areaId: b.areaId, locationLabel: b.location, trade: b.trade, category: b.category,
        unit: b.unit, materialUnitCost: b.materialUnitCost, laborUnitCost: b.laborUnitCost, laborHours: b.laborHours, laborRate: b.laborRate,
        equipmentCost: b.equipmentCost, wastePct: b.wastePct ?? (settings.defaultWastePct != null ? String(settings.defaultWastePct) : null),
        markupPct: b.markupPct ?? (settings.defaultMarkupPct != null ? String(settings.defaultMarkupPct) : null), taxable: b.taxable, pricingEnabled: b.pricingEnabled,
        status: "proposed", origin: "manual", sourceItemId: b.id, sortOrder: sort++, userConfirmedAt: new Date(), createdBy: ctx.userId, updatedBy: ctx.userId,
      } satisfies Partial<typeof scopeItems.$inferInsert>;
      if (c.action === "remove") {
        if (e.quantity !== null && !dec(e.quantity).greaterThan(0)) throw invalid(`“${b.proposedAction}” has no remaining contract quantity to remove.`);
        rows.push({
          ...common, coChange: "remove", isCredit: true, proposedAction: `Remove from contract: ${b.proposedAction}`,
          quantity: e.quantity, quantityStatus: e.quantity === null ? "missing" : "confirmed", baselineQuantity: e.quantity,
          trace: baselineTrace(ctx, co, b, "Removed", baseline.revisionCode),
        });
      } else {
        if (b.quantity === null || e.quantity === null) throw invalid(`“${b.proposedAction}” has no contract quantity. Remove it and add a new line instead.`);
        if (c.newQuantity === null || c.newQuantity === undefined) throw invalid("Enter the new quantity");
        const q = quantityDelta(e.quantity, c.newQuantity);
        if (q.zero) throw invalid(`The new quantity for “${b.proposedAction}” is the same as the contract.`);
        rows.push({
          ...common, coChange: "modify", isCredit: q.isCredit, proposedAction: `Change quantity: ${b.proposedAction}`,
          laborHours: null, laborRate: b.laborUnitCost ? b.laborRate : null, equipmentCost: null, // flat parts unchanged by a quantity change
          quantity: q.quantity, quantityStatus: "confirmed", baselineQuantity: e.quantity,
          quantityNote: `Contract ${dec(e.quantity).toString()} → ${dec(c.newQuantity).toString()}${b.unit ? ` ${b.unit}` : ""}`,
          trace: baselineTrace(ctx, co, b, "Changed quantity of", baseline.revisionCode),
        });
      }
    }
    const out = await tx.insert(scopeItems).values(rows).returning();
    await audit(ctx, "change_order.baseline_changes", { type: "change_order", id: co.id }, { projectId: co.projectId, changeOrderId: co.id, count: out.length, baselineId: baseline.id, changes }, tx);
    return out;
  });
}

/** Updates the NEW quantity of a "modify" line (re-derives delta + credit direction). */
export async function setModifyLineQuantity(ctx: OrgContext, itemId: string, newQuantity: string | number): Promise<ScopeItemRow> {
  assertRole(ctx, "member");
  const { item, co } = await ownedCoLine(ctx, itemId);
  assertDraft(co);
  if (item.coChange !== "modify" || item.baselineQuantity === null) throw invalid("Only quantity-change lines have a new quantity.");
  const nq = zDecimal({ ...QTY_RULE, label: "New quantity" }).parse(newQuantity);
  if (nq === null || nq === undefined) throw invalid("Enter the new quantity");
  const q = quantityDelta(item.baselineQuantity, nq);
  if (q.zero) throw invalid("The new quantity is the same as the contract. Remove the line instead.");
  const [row] = await db.transaction(async (tx) => {
    await lockDraftChangeOrder(ctx, tx, co.id);
    return tx
      .update(scopeItems)
      .set({ quantity: q.quantity, isCredit: q.isCredit, quantityNote: `Contract ${dec(item.baselineQuantity!).toString()} → ${dec(nq).toString()}${item.unit ? ` ${item.unit}` : ""}`, updatedAt: new Date(), updatedBy: ctx.userId })
      .where(inOrg(ctx, scopeItems, eq(scopeItems.id, item.id)))
      .returning();
  });
  await audit(ctx, "change_order.line_update", { type: "scope_item", id: item.id }, { projectId: co.projectId, changeOrderId: co.id, fields: ["newQuantity"], newQuantity: nq });
  return row;
}

/** Client-side line metadata: change type + baseline/new quantity for modify lines. */
export function lineMeta(i: Pick<ScopeItemRow, "id" | "coChange" | "isCredit" | "baselineQuantity" | "quantity" | "sourceItemId">) {
  const change = (i.coChange ?? (i.isCredit ? "remove" : "add")) as "add" | "remove" | "modify";
  return {
    change,
    sourceItemId: i.sourceItemId,
    baselineQuantity: i.baselineQuantity,
    newQuantity: change === "modify" && i.baselineQuantity !== null ? modifiedQuantity(i.baselineQuantity, i.quantity, i.isCredit) : null,
  };
}

/* ─────────── CO log export ─────────── */

export const CO_STATUS_LABELS: Record<string, string> = {
  draft: "Draft", issued: "Sent", acknowledged: "Client reviewed", approved: "Approved", declined: "Declined", void: "Void",
};
export const APPROVAL_METHOD_LABELS: Record<string, string> = {
  client_signature: "Client e-signature", internal: "Internal approval (no client signature)", paper: "Client signed on paper",
};

/** CSV change-order log for a project, followed by the contract summary. */
export async function changeOrderLogCsv(ctx: OrgContext, projectId: string): Promise<{ csv: string; filename: string }> {
  const project = await owned(ctx, projects, projectId, "Project");
  const list = (await listChangeOrders(ctx, projectId)).sort((a, b) => a.changeOrder.number - b.changeOrder.number);
  const { getContractSummary } = await import("./contract");
  const cs = await getContractSummary(ctx, projectId, list.map((x) => ({ status: x.changeOrder.status, total: x.total, scheduleImpactDays: x.changeOrder.scheduleImpactDays })));
  const day = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : "");
  const header = ["CO", "Title", "Status", "Reason", "Schedule impact (days)", "Added work", "Credits", "Net change", "Price locked", "Created", "Sent", "Approved", "Approval method", "Approval note", "Declined", "Voided", "Void reason"];
  const rows: unknown[][] = [header];
  for (const x of list) {
    const c = x.changeOrder;
    rows.push([
      formatCoNumber(c.number), c.title, CO_STATUS_LABELS[c.status] ?? c.status, c.reason ? (CHANGE_ORDER_REASON_LABELS[c.reason as ChangeOrderReason] ?? c.reason) : "",
      c.scheduleImpactDays ?? "", x.adds, x.credits, x.total, x.locked ? "yes" : "no", day(c.createdAt), day(c.sentAt), day(c.approvedAt),
      c.approvalMethod ? (APPROVAL_METHOD_LABELS[c.approvalMethod] ?? c.approvalMethod) : "", c.approvalNote ?? "", day(c.declinedAt), day(c.voidedAt), c.voidReason ?? "",
    ]);
  }
  const s = cs.summary;
  rows.push([]);
  rows.push(["Contract summary", cs.currency]);
  rows.push(["Original contract", cs.baseline ? `${cs.baseline.revisionCode ?? ""} (${cs.baseline.source})` : "No approved Scope of Work", "", "", "", "", "", s.original]);
  rows.push(["Approved change orders", `${s.approvedCount}`, "", "", s.approvedScheduleDays, s.approvedAdds, s.approvedCredits, s.approvedNet]);
  rows.push(["Pending change orders", `${s.pendingCount}`, "", "", s.pendingScheduleDays, "", "", s.pending]);
  rows.push(["Revised contract total", "", "", "", "", "", "", s.revised]);
  const csv = "﻿" + rows.map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";
  return { csv, filename: `${project.referenceNumber}-change-order-log.csv` };
}
