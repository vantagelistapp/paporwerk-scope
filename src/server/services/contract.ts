import "server-only";
import { and, asc, desc, eq, inArray, isNotNull, isNull, ne } from "drizzle-orm";
import { db } from "@/server/db";
import { changeOrders, contractBaselines, documentRevisions, documents, projects, scopeItems } from "@/server/db/schema";
import type { OrgContext } from "@/server/context";
import { inOrg, owned } from "@/server/tenancy";
import { audit } from "@/server/audit";
import type { DocumentSnapshot } from "@/lib/contracts/document";
import { priceSignedDocument } from "@/lib/calc/signed";
import { summarizeContract, type BaselineItem, type ContractSummary } from "@/lib/calc/contract";
import { computeProjectPricing, isPriceable, itemToPricingLine } from "./estimates";

/**
 * Contract baseline + contract summary.
 *
 * The baseline is captured from a Scope of Work revision:
 *  - on approval (documents.approveRevision → captureBaselineForRevision, source "approved"), and
 *  - when that (or a newer) SOW revision is client-signed (picked up by syncBaseline on the next
 *    read, source "signed" — the e-signature service is not coupled to this module).
 * A signed baseline is locked: later SOW approvals don't replace it; only a newer client
 * signature does. Changes after that go through change orders.
 */

export type BaselineRow = typeof contractBaselines.$inferSelect;
type RevRow = typeof documentRevisions.$inferSelect;

const isUniqueViolation = (e: unknown) => {
  const err = e as { code?: string; cause?: { code?: string } };
  return err?.code === "23505" || err?.cause?.code === "23505";
};

/** Scope item ids (with their "1.2" refs) included in a document snapshot. */
export function snapshotScopeRefs(s: DocumentSnapshot): Map<string, string> {
  const out = new Map<string, string>();
  for (const sec of s.sections ?? [])
    for (const b of sec.blocks ?? []) if (b.type === "scope") for (const g of b.groups) for (const i of g.items) out.set(i.id, i.ref);
  return out;
}

async function activeBaseline(ctx: Pick<OrgContext, "orgId">, projectId: string) {
  const [row] = await db.select().from(contractBaselines).where(inOrg(ctx, contractBaselines, eq(contractBaselines.projectId, projectId), eq(contractBaselines.status, "active"))).limit(1);
  return row ?? null;
}

/** Builds the baseline (items + price snapshot) from a SOW revision and makes it the active baseline. */
async function capture(ctx: OrgContext, projectId: string, doc: { id: string }, rev: RevRow, source: "approved" | "signed"): Promise<BaselineRow | null> {
  const snapshot = rev.snapshot as DocumentSnapshot;
  const refs = snapshotScopeRefs(snapshot);
  const ids = [...refs.keys()];
  const rows = ids.length
    ? await db.select().from(scopeItems).where(inOrg(ctx, scopeItems, eq(scopeItems.projectId, projectId), isNull(scopeItems.changeOrderId), inArray(scopeItems.id, ids)))
    : [];
  rows.sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id));
  const pc = await computeProjectPricing(ctx, projectId);
  const priceable = rows.filter(isPriceable);
  const result = priceSignedDocument(priceable.map((i) => ({ ...itemToPricingLine(i), isCredit: false })), pc.settings);
  const lineById = new Map(result.lines.map((l) => [l.id, l.total]));
  // The price the client saw wins when the revision carried a pricing block.
  const snapPricing = snapshot.sections?.flatMap((s) => s.blocks).find((b) => b.type === "pricing");
  const totals = snapPricing && snapPricing.type === "pricing"
    ? { subtotal: snapPricing.pricing.subtotal, discount: snapPricing.pricing.discount, tax: snapPricing.pricing.tax, total: snapPricing.pricing.total }
    : { subtotal: result.subtotal, discount: result.discount, tax: result.tax, total: result.total };
  const items: BaselineItem[] = rows.map((i) => ({
    id: i.id,
    ref: refs.get(i.id) ?? null,
    proposedAction: i.proposedAction,
    location: i.locationLabel,
    areaId: i.areaId,
    trade: i.trade,
    category: i.category,
    quantity: i.quantity,
    unit: i.unit,
    pricingEnabled: isPriceable(i),
    materialUnitCost: i.materialUnitCost,
    laborUnitCost: i.laborUnitCost,
    laborHours: i.laborHours,
    laborRate: i.laborRate,
    equipmentCost: i.equipmentCost,
    wastePct: i.wastePct,
    markupPct: i.markupPct,
    taxable: i.taxable,
    lineTotal: lineById.get(i.id) ?? null,
  }));
  try {
    return await db.transaction(async (tx) => {
      await tx.select({ id: projects.id }).from(projects).where(inOrg(ctx, projects, eq(projects.id, projectId))).for("update");
      await tx
        .update(contractBaselines)
        .set({ status: "superseded", updatedAt: new Date() })
        .where(inOrg(ctx, contractBaselines, eq(contractBaselines.projectId, projectId), eq(contractBaselines.status, "active")));
      const [row] = await tx
        .insert(contractBaselines)
        .values({
          orgId: ctx.orgId, projectId, documentId: doc.id, revisionId: rev.id, revisionCode: rev.revisionCode, source, status: "active",
          items, settings: pc.settings, currency: pc.currency, ...totals,
          pricedCount: items.filter((i) => i.lineTotal !== null).length, itemCount: items.length,
          signedAt: source === "signed" ? rev.clientSignedAt : null, capturedBy: ctx.userId || null,
        })
        .returning();
      await audit(ctx, "contract.baseline_capture", { type: "contract_baseline", id: row.id }, { projectId, revisionId: rev.id, revisionCode: rev.revisionCode, source, total: row.total, itemCount: items.length }, tx);
      return row;
    });
  } catch (e) {
    if (isUniqueViolation(e)) return activeBaseline(ctx, projectId);
    throw e;
  }
}

/**
 * Called after a SOW revision is approved. Replaces the active baseline unless that one is
 * client-signed (locked). Never throws for non-SOW documents.
 */
export async function captureBaselineForRevision(ctx: OrgContext, revisionId: string): Promise<BaselineRow | null> {
  const rev = await owned(ctx, documentRevisions, revisionId, "Document revision");
  const doc = await owned(ctx, documents, rev.documentId, "Document");
  if (doc.kind !== "scope_of_work" || rev.status !== "approved") return null;
  const active = await activeBaseline(ctx, doc.projectId);
  if (active?.revisionId === rev.id) return active;
  if (active?.source === "signed") return active;
  return capture(ctx, doc.projectId, doc, rev, "approved");
}

/**
 * Brings the active baseline in line with the project's SOW documents: the latest client-signed
 * SOW revision wins; without one, the latest approved SOW revision is used when no baseline exists
 * (projects approved before baselines existed).
 */
export async function syncBaseline(ctx: OrgContext, projectId: string): Promise<BaselineRow | null> {
  const active = await activeBaseline(ctx, projectId);
  const [signed] = await db
    .select({ rev: documentRevisions, docId: documents.id })
    .from(documentRevisions)
    .innerJoin(documents, and(eq(documents.id, documentRevisions.documentId), eq(documents.orgId, ctx.orgId)))
    .where(inOrg(ctx, documentRevisions, eq(documents.projectId, projectId), eq(documents.kind, "scope_of_work"), isNotNull(documentRevisions.clientSignedAt)))
    .orderBy(desc(documentRevisions.clientSignedAt))
    .limit(1);
  if (signed) {
    if (active?.revisionId === signed.rev.id) {
      if (active.source === "signed") return active;
      const [u] = await db
        .update(contractBaselines)
        .set({ source: "signed", signedAt: signed.rev.clientSignedAt, updatedAt: new Date() })
        .where(inOrg(ctx, contractBaselines, eq(contractBaselines.id, active.id)))
        .returning();
      await audit(ctx, "contract.baseline_signed", { type: "contract_baseline", id: active.id }, { projectId, revisionId: signed.rev.id, revisionCode: signed.rev.revisionCode });
      return u;
    }
    if (!active || active.source !== "signed" || (active.signedAt && signed.rev.clientSignedAt && active.signedAt < signed.rev.clientSignedAt))
      return capture(ctx, projectId, { id: signed.docId }, signed.rev, "signed");
    return active;
  }
  if (active) return active;
  const [approved] = await db
    .select({ rev: documentRevisions, docId: documents.id })
    .from(documentRevisions)
    .innerJoin(documents, and(eq(documents.id, documentRevisions.documentId), eq(documents.orgId, ctx.orgId)))
    .where(inOrg(ctx, documentRevisions, eq(documents.projectId, projectId), eq(documents.kind, "scope_of_work"), eq(documentRevisions.status, "approved")))
    .orderBy(desc(documentRevisions.approvedAt))
    .limit(1);
  return approved ? capture(ctx, projectId, { id: approved.docId }, approved.rev, "approved") : null;
}

/** Active baseline for a project (synced), or null. */
export async function getContractBaseline(ctx: OrgContext, projectId: string): Promise<BaselineRow | null> {
  await owned(ctx, projects, projectId, "Project");
  return syncBaseline(ctx, projectId);
}

export function baselineItems(b: Pick<BaselineRow, "items"> | null): BaselineItem[] {
  return b && Array.isArray(b.items) ? (b.items as BaselineItem[]) : [];
}

export interface ContractSummaryView {
  baseline: Omit<BaselineRow, "items" | "settings"> | null;
  summary: ContractSummary;
  currency: string;
}

/**
 * Project-level contract summary. Approved change orders count with their LOCKED totals;
 * sent / client-reviewed ones are pending. `coTotals` lets callers pass already computed totals.
 */
export async function getContractSummary(
  ctx: OrgContext,
  projectId: string,
  coTotals?: { status: string; total: string; scheduleImpactDays: number | null }[],
): Promise<ContractSummaryView> {
  const baseline = await getContractBaseline(ctx, projectId);
  let cos = coTotals;
  if (!cos) {
    const { listChangeOrders } = await import("./change-orders");
    cos = (await listChangeOrders(ctx, projectId)).map((x) => ({ status: x.changeOrder.status, total: x.total, scheduleImpactDays: x.changeOrder.scheduleImpactDays }));
  }
  const currency = baseline?.currency ?? (await computeProjectPricing(ctx, projectId)).currency;
  let view: ContractSummaryView["baseline"] = null;
  if (baseline) {
    const { items, settings, ...rest } = baseline;
    void items; void settings;
    view = rest;
  }
  return { baseline: view, summary: summarizeContract(baseline?.total ?? "0", cos), currency };
}

/**
 * Base-scope items captured after the contract baseline (new field captures) that are not yet in
 * any live change order — candidates to add as change-order work.
 */
export async function listUnbudgetedItems(ctx: OrgContext, projectId: string) {
  const baseline = await getContractBaseline(ctx, projectId);
  if (!baseline) return [];
  const inBaseline = new Set(baselineItems(baseline).map((i) => i.id));
  const rows = await db
    .select()
    .from(scopeItems)
    .where(inOrg(ctx, scopeItems, eq(scopeItems.projectId, projectId), isNull(scopeItems.changeOrderId), ne(scopeItems.status, "excluded")))
    .orderBy(asc(scopeItems.sortOrder), asc(scopeItems.createdAt));
  const used = await db
    .select({ src: scopeItems.sourceItemId })
    .from(scopeItems)
    .innerJoin(changeOrders, and(eq(changeOrders.id, scopeItems.changeOrderId), eq(changeOrders.orgId, ctx.orgId)))
    .where(inOrg(ctx, scopeItems, eq(scopeItems.projectId, projectId), isNotNull(scopeItems.sourceItemId), ne(changeOrders.status, "void")));
  const usedSet = new Set(used.map((u) => u.src));
  return rows.filter((r) => !inBaseline.has(r.id) && !usedSet.has(r.id) && !(r.draftRunId && !r.userConfirmedAt));
}
