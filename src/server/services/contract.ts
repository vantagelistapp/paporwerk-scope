import "server-only";
import { and, asc, desc, eq, inArray, isNotNull, isNull, ne } from "drizzle-orm";
import { db, type DbOrTx } from "@/server/db";
import { changeOrders, contractBaselines, documentRevisions, documents, projects, scopeItems } from "@/server/db/schema";
import type { OrgContext } from "@/server/context";
import { inOrg, owned } from "@/server/tenancy";
import { audit } from "@/server/audit";
import type { DocumentSnapshot, SnapshotScopeItem } from "@/lib/contracts/document";
import type { PricingSettings } from "@/lib/calc/pricing";
import { priceSignedDocument } from "@/lib/calc/signed";
import { baselineLineInput, summarizeContract, type BaselineItem, type ContractSummary } from "@/lib/calc/contract";
import { computeProjectPricing, isPriceable, itemToPricingLine } from "./estimates";

/**
 * Contract baseline + contract summary.
 *
 * The baseline is captured from a Scope of Work revision:
 *  - on approval (documents.approveRevision → captureBaselineForRevision, source "approved"), and
 *  - when that (or a newer) SOW revision is client-signed (source "signed": the e-signature flow
 *    calls onRevisionSigned; syncBaseline also picks it up on the next read).
 * Items, quantities and line totals come from the revision's frozen snapshot + stored pricing
 * inputs (document_revisions.pricing_inputs), never from scope rows edited after the revision.
 * A signed baseline is locked: later SOW approvals don't replace it; only a newer client
 * signature does. Changes after that go through change orders. Once a change order was issued or
 * approved against the active baseline, neither does (see committedChangeOrderCount).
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

/** Internal pricing inputs of one SOW revision item (stored on the revision, never shown to clients). */
export interface RevisionPricingItem {
  quantity: string | null;
  unit: string | null;
  pricingEnabled: boolean;
  materialUnitCost: string | null;
  laborUnitCost: string | null;
  laborHours: string | null;
  laborRate: string | null;
  equipmentCost: string | null;
  wastePct: string | null;
  markupPct: string | null;
  taxable: boolean;
  lineTotal: string | null;
}
export interface RevisionPricingInputs {
  version: 1;
  settings: PricingSettings;
  totals: { subtotal: string; discount: string; tax: string; total: string };
  items: Record<string, RevisionPricingItem>;
}

/** Snapshot scope items in document order. */
function snapshotScopeItems(s: DocumentSnapshot): SnapshotScopeItem[] {
  const out: SnapshotScopeItem[] = [];
  for (const sec of s.sections ?? []) for (const b of sec.blocks ?? []) if (b.type === "scope") for (const g of b.groups) out.push(...g.items);
  return out;
}

/**
 * Captured with every Scope of Work revision (documents.createDocument / regenerate): the unit
 * costs, quantities and line totals of the revision's items at the moment the frozen snapshot was
 * built, so a contract baseline taken from the revision later (approval, signature) reflects what
 * the client saw — not scope rows edited since.
 */
export async function buildRevisionPricingInputs(ctx: OrgContext, projectId: string, snapshot: DocumentSnapshot, q: DbOrTx = db): Promise<RevisionPricingInputs> {
  const ids = [...snapshotScopeRefs(snapshot).keys()];
  const rows = ids.length ? await q.select().from(scopeItems).where(inOrg(ctx, scopeItems, eq(scopeItems.projectId, projectId), isNull(scopeItems.changeOrderId), inArray(scopeItems.id, ids))) : [];
  const pc = await computeProjectPricing(ctx, projectId, { tx: q });
  const priceable = rows.filter(isPriceable);
  const result = priceSignedDocument(priceable.map((i) => ({ ...itemToPricingLine(i), isCredit: false })), pc.settings);
  const lineById = new Map(result.lines.map((l) => [l.id, l.total]));
  const items: Record<string, RevisionPricingItem> = {};
  for (const i of rows)
    items[i.id] = {
      quantity: i.quantity, unit: i.unit, pricingEnabled: isPriceable(i), materialUnitCost: i.materialUnitCost, laborUnitCost: i.laborUnitCost, laborHours: i.laborHours,
      laborRate: i.laborRate, equipmentCost: i.equipmentCost, wastePct: i.wastePct, markupPct: i.markupPct, taxable: i.taxable, lineTotal: lineById.get(i.id) ?? null,
    };
  return { version: 1, settings: pc.settings, totals: { subtotal: result.subtotal, discount: result.discount, tax: result.tax, total: result.total }, items };
}

/**
 * Builds the baseline (items + price snapshot) from a SOW revision and makes it the active baseline.
 * Items, quantities and line totals come from the revision's frozen snapshot; unit costs and settings
 * from the revision's stored pricing inputs (live scope rows only for revisions created before
 * pricing inputs were stored). Items deleted from the live scope since are still in the baseline.
 */
async function capture(ctx: OrgContext, projectId: string, doc: { id: string }, rev: RevRow, source: "approved" | "signed"): Promise<BaselineRow | null> {
  const snapshot = rev.snapshot as DocumentSnapshot;
  const snapItems = snapshotScopeItems(snapshot);
  const ids = snapItems.map((i) => i.id);
  const stored = rev.pricingInputs && typeof rev.pricingInputs === "object" ? (rev.pricingInputs as RevisionPricingInputs) : null;
  const live = ids.length ? await db.select().from(scopeItems).where(inOrg(ctx, scopeItems, eq(scopeItems.projectId, projectId), inArray(scopeItems.id, ids))) : [];
  const liveById = new Map(live.map((r) => [r.id, r]));
  const settings = stored?.settings ?? (await computeProjectPricing(ctx, projectId)).settings;
  const pricingOf = (id: string): RevisionPricingItem | null => {
    const p = stored?.items?.[id];
    if (p) return p;
    const r = liveById.get(id);
    if (!r) return null;
    return {
      quantity: r.quantity, unit: r.unit, pricingEnabled: isPriceable(r), materialUnitCost: r.materialUnitCost, laborUnitCost: r.laborUnitCost, laborHours: r.laborHours,
      laborRate: r.laborRate, equipmentCost: r.equipmentCost, wastePct: r.wastePct, markupPct: r.markupPct, taxable: r.taxable, lineTotal: null,
    };
  };
  const items: BaselineItem[] = snapItems.map((si) => {
    const p = pricingOf(si.id);
    const r = liveById.get(si.id);
    return {
      id: si.id,
      ref: si.ref,
      proposedAction: si.proposedAction,
      location: si.location,
      areaId: r?.areaId ?? null,
      trade: si.trade,
      category: si.category,
      // the quantity the client saw
      quantity: si.quantity ?? null,
      unit: si.unit ?? p?.unit ?? null,
      pricingEnabled: !!p?.pricingEnabled && si.status !== "excluded",
      materialUnitCost: p?.materialUnitCost ?? null,
      laborUnitCost: p?.laborUnitCost ?? null,
      laborHours: p?.laborHours ?? null,
      laborRate: p?.laborRate ?? null,
      equipmentCost: p?.equipmentCost ?? null,
      wastePct: p?.wastePct ?? null,
      markupPct: p?.markupPct ?? null,
      taxable: p?.taxable ?? true,
      lineTotal: si.lineTotal ?? p?.lineTotal ?? null,
    };
  });
  // Line totals missing from the revision (legacy revisions): price the snapshot quantities.
  const missing = items.filter((i) => i.pricingEnabled && i.lineTotal === null);
  if (missing.length) {
    const r = priceSignedDocument(missing.map((i) => ({ ...baselineLineInput(i.id, i, i.quantity, false) })), settings);
    const t = new Map(r.lines.map((l) => [l.id, l.total]));
    for (const i of missing) i.lineTotal = t.get(i.id) ?? null;
  }
  const computed = priceSignedDocument(items.filter((i) => i.pricingEnabled).map((i) => baselineLineInput(i.id, i, i.quantity, false)), settings);
  // The price the client saw wins when the revision carried a pricing block.
  const snapPricing = snapshot.sections?.flatMap((s) => s.blocks).find((b) => b.type === "pricing");
  const totals =
    snapPricing && snapPricing.type === "pricing"
      ? { subtotal: snapPricing.pricing.subtotal, discount: snapPricing.pricing.discount, tax: snapPricing.pricing.tax, total: snapPricing.pricing.total }
      : (stored?.totals ?? { subtotal: computed.subtotal, discount: computed.discount, tax: computed.tax, total: computed.total });
  const pc = { settings, currency: snapPricing && snapPricing.type === "pricing" ? snapPricing.pricing.currency : (await computeProjectPricing(ctx, projectId)).currency };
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

/** Change orders that were sent to / approved by the client (they were priced against the active baseline). */
const COMMITTED_CO_STATUSES = ["issued", "acknowledged", "approved"];

/**
 * Number of change orders already issued / client-reviewed / approved against the project's
 * contract. While there are any, the baseline is LOCKED: a later Scope of Work approval or signature
 * never silently replaces it (that would re-price "original contract" under change orders that were
 * computed as deltas against the old one). To re-baseline, void (or decline) those change orders
 * first; the next SOW approval/signature then becomes the contract.
 */
export async function committedChangeOrderCount(ctx: Pick<OrgContext, "orgId">, projectId: string): Promise<number> {
  const rows = await db
    .select({ id: changeOrders.id })
    .from(changeOrders)
    .where(inOrg(ctx, changeOrders, eq(changeOrders.projectId, projectId), inArray(changeOrders.status, COMMITTED_CO_STATUSES)));
  return rows.length;
}

/**
 * Called after a SOW revision is approved. Replaces the active baseline unless that one is
 * client-signed, or change orders were already issued/approved against it (both lock it).
 * Never throws for non-SOW documents.
 */
export async function captureBaselineForRevision(ctx: OrgContext, revisionId: string): Promise<BaselineRow | null> {
  const rev = await owned(ctx, documentRevisions, revisionId, "Document revision");
  const doc = await owned(ctx, documents, rev.documentId, "Document");
  if (doc.kind !== "scope_of_work" || rev.status !== "approved") return null;
  const active = await activeBaseline(ctx, doc.projectId);
  if (active?.revisionId === rev.id) return active;
  if (active?.source === "signed") return active;
  if (active) {
    const n = await committedChangeOrderCount(ctx, doc.projectId);
    if (n > 0) {
      await audit(ctx, "contract.baseline_locked", { type: "contract_baseline", id: active.id }, {
        projectId: doc.projectId, keptRevisionCode: active.revisionCode, ignoredRevisionId: rev.id, ignoredRevisionCode: rev.revisionCode, changeOrders: n,
      });
      return active;
    }
  }
  return capture(ctx, doc.projectId, doc, rev, "approved");
}

/**
 * E-signature hook: call after a client signs a document revision. For a Scope of Work it records
 * the signed contract right away (same rules as syncBaseline) instead of on the next read.
 */
export async function onRevisionSigned(ctx: OrgContext, revisionId: string): Promise<BaselineRow | null> {
  const rev = await owned(ctx, documentRevisions, revisionId, "Document revision");
  const doc = await owned(ctx, documents, rev.documentId, "Document");
  if (doc.kind !== "scope_of_work") return null;
  return syncBaseline(ctx, doc.projectId);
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
    const newer = !active || active.source !== "signed" || (active.signedAt && signed.rev.clientSignedAt && active.signedAt < signed.rev.clientSignedAt);
    if (newer && active && (await committedChangeOrderCount(ctx, projectId)) > 0) return active; // locked by change orders
    if (newer) return capture(ctx, projectId, { id: signed.docId }, signed.rev, "signed");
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
