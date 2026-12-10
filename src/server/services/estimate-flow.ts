import "server-only";
import { and, desc, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/server/db";
import { documentRevisions, documents, projects, shareLinks, signatureRequests, users } from "@/server/db/schema";
import { assertCan, type OrgContext } from "@/server/context";
import { inOrg, owned } from "@/server/tenancy";
import { audit } from "@/server/audit";
import { invalid, notFound } from "@/server/errors";
import { dec } from "@/lib/calc/decimal";
import type { DocumentSnapshot, SnapshotPricing } from "@/lib/contracts/document";
import { RESPONSE_METHODS, deriveEstimateStatus, type EstimateStatusView } from "@/lib/invoicing/estimate-status";
import { createDocument } from "./documents";

/**
 * Estimates as a first-class path: an estimate is the existing "estimate" document kind (priced by
 * the pricing engine, frozen per revision, approved / shared / e-signed with the existing flows).
 * This service adds the client-facing lifecycle on top: draft → sent → accepted / declined, or
 * expired after the validity days — derived in src/lib/invoicing/estimate-status.ts.
 */

type DocRow = typeof documents.$inferSelect;
type RevRow = typeof documentRevisions.$inferSelect;

export function pricingOf(snapshot: DocumentSnapshot | null | undefined): SnapshotPricing | null {
  for (const sec of snapshot?.sections ?? []) for (const b of sec.blocks ?? []) if (b.type === "pricing") return b.pricing;
  return null;
}

export interface EstimateView {
  document: Pick<DocRow, "id" | "number" | "title" | "createdAt" | "updatedAt" | "sentAt" | "clientResponse" | "clientResponseAt" | "clientResponseMethod" | "clientResponseNote">;
  latest: { id: string; revision: number; revisionCode: string; status: string; createdAt: Date } | null;
  approved: { id: string; revisionCode: string; approvedAt: Date | null; clientSignedAt: Date | null; snapshotSha256: string } | null;
  pricing: { total: string; subtotal: string; tax: string; currency: string; validDays: number | null } | null;
  /** Total of the latest revision (draft or approved). */
  latestTotal: string | null;
  respondedByName: string | null;
  state: EstimateStatusView;
}

async function loadEstimates(ctx: OrgContext, docs: DocRow[]): Promise<EstimateView[]> {
  if (!docs.length) return [];
  const ids = docs.map((d) => d.id);
  const revs = await db.select().from(documentRevisions).where(inOrg(ctx, documentRevisions, inArray(documentRevisions.documentId, ids))).orderBy(desc(documentRevisions.revision));
  const approvedIds = revs.filter((r) => r.status === "approved").map((r) => r.id);
  const [sigs, links] = approvedIds.length
    ? await Promise.all([
        db.select().from(signatureRequests).where(inOrg(ctx, signatureRequests, inArray(signatureRequests.revisionId, approvedIds))),
        db.select({ revisionId: shareLinks.revisionId, createdAt: shareLinks.createdAt }).from(shareLinks).where(inOrg(ctx, shareLinks, inArray(shareLinks.revisionId, approvedIds))),
      ])
    : [[], []];
  const responderIds = [...new Set(docs.map((d) => d.clientResponseBy).filter((x): x is string => !!x))];
  const names = responderIds.length ? await db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, responderIds)) : [];
  const nameById = new Map(names.map((n) => [n.id, n.name]));
  return docs.map((d) => {
    const mine = revs.filter((r) => r.documentId === d.id);
    const latest = mine[0] ?? null;
    const approved: RevRow | null = mine.find((r) => r.status === "approved") ?? null;
    const pricing = pricingOf((approved ?? latest)?.snapshot as DocumentSnapshot | undefined);
    const latestPricing = pricingOf(latest?.snapshot as DocumentSnapshot | undefined);
    const mySigs = approved ? sigs.filter((s) => s.revisionId === approved.id && s.status !== "revoked") : [];
    const state = deriveEstimateStatus({
      approved: approved ? { id: approved.id, approvedAt: approved.approvedAt, clientSignedAt: approved.clientSignedAt, validDays: pricing?.validDays ?? null } : null,
      sentAt: d.sentAt,
      response: d.clientResponse === "accepted" || d.clientResponse === "declined" ? { kind: d.clientResponse, at: d.clientResponseAt, revisionId: d.clientResponseRevisionId, method: d.clientResponseMethod } : null,
      signatures: mySigs.map((s) => ({ status: s.status, issuedAt: s.createdAt, respondedAt: s.signedAt ?? s.declinedAt })),
      shareLinksCreatedAt: approved ? links.filter((l) => l.revisionId === approved.id).map((l) => l.createdAt) : [],
    });
    return {
      document: { id: d.id, number: d.number, title: d.title, createdAt: d.createdAt, updatedAt: d.updatedAt, sentAt: d.sentAt, clientResponse: d.clientResponse, clientResponseAt: d.clientResponseAt, clientResponseMethod: d.clientResponseMethod, clientResponseNote: d.clientResponseNote },
      latest: latest ? { id: latest.id, revision: latest.revision, revisionCode: latest.revisionCode, status: latest.status, createdAt: latest.createdAt } : null,
      approved: approved ? { id: approved.id, revisionCode: approved.revisionCode, approvedAt: approved.approvedAt, clientSignedAt: approved.clientSignedAt, snapshotSha256: approved.snapshotSha256 } : null,
      pricing: pricing ? { total: pricing.total, subtotal: pricing.subtotal, tax: pricing.tax, currency: pricing.currency, validDays: pricing.validDays } : null,
      latestTotal: latestPricing?.total ?? null,
      respondedByName: d.clientResponseBy ? (nameById.get(d.clientResponseBy) ?? null) : null,
      state,
    };
  });
}

/** Estimates of a project, newest first, with their derived status. */
export async function listProjectEstimates(ctx: OrgContext, projectId: string): Promise<EstimateView[]> {
  assertCan(ctx, "invoices.view");
  await owned(ctx, projects, projectId, "Project");
  const docs = await db.select().from(documents).where(inOrg(ctx, documents, eq(documents.projectId, projectId), eq(documents.kind, "estimate"))).orderBy(desc(documents.createdAt));
  return loadEstimates(ctx, docs);
}

/** One estimate document's status (null for other kinds). */
export async function getEstimateView(ctx: OrgContext, documentId: string): Promise<EstimateView | null> {
  const d = await owned(ctx, documents, documentId, "Document");
  if (d.kind !== "estimate") return null;
  return (await loadEstimates(ctx, [d]))[0];
}

/** The project's most recently accepted estimate with its accepted (approved) revision, or null. */
export async function acceptedEstimate(ctx: OrgContext, projectId: string): Promise<{ view: EstimateView; revision: RevRow; snapshot: DocumentSnapshot } | null> {
  const list = await listProjectEstimates(ctx, projectId);
  const hit = list
    .filter((e) => e.state.status === "accepted" && e.approved)
    .sort((a, b) => (b.state.respondedAt?.getTime() ?? 0) - (a.state.respondedAt?.getTime() ?? 0))[0];
  if (!hit) return null;
  const revision = await owned(ctx, documentRevisions, hit.approved!.id, "Document revision");
  return { view: hit, revision, snapshot: revision.snapshot as DocumentSnapshot };
}

/** "Create estimate": a new estimate document priced from the project's current scope (existing engine). */
export async function createEstimate(ctx: OrgContext, projectId: string, input: { title?: string | null } = {}) {
  assertCan(ctx, "invoices.edit");
  assertCan(ctx, "documents.create");
  const r = await createDocument(ctx, projectId, { kind: "estimate", title: input.title ?? null, options: { includePricing: true } });
  await audit(ctx, "estimate.create", { type: "document", id: r.document.id }, { projectId, number: r.document.number });
  return r;
}

async function loadEstimateDoc(ctx: OrgContext, documentId: string) {
  const d = await owned(ctx, documents, documentId, "Estimate");
  if (d.kind !== "estimate") throw notFound("Estimate");
  const [approved] = await db
    .select()
    .from(documentRevisions)
    .where(inOrg(ctx, documentRevisions, eq(documentRevisions.documentId, d.id), eq(documentRevisions.status, "approved")))
    .orderBy(desc(documentRevisions.revision))
    .limit(1);
  return { doc: d, approved: approved ?? null };
}

/** The contractor sent the approved estimate outside the app (PDF by email, printed…). */
export async function markEstimateSent(ctx: OrgContext, documentId: string) {
  assertCan(ctx, "documents.send");
  const { doc, approved } = await loadEstimateDoc(ctx, documentId);
  if (!approved) throw invalid("Approve the estimate before marking it sent.");
  const now = new Date();
  await db.update(documents).set({ sentAt: now, updatedAt: now }).where(inOrg(ctx, documents, eq(documents.id, doc.id)));
  await audit(ctx, "estimate.mark_sent", { type: "document", id: doc.id }, { projectId: doc.projectId, revisionId: approved.id, revisionCode: approved.revisionCode });
  return getEstimateView(ctx, doc.id);
}

export const EstimateResponseInput = z.object({
  response: z.enum(["accepted", "declined"]),
  method: z.enum(RESPONSE_METHODS, { message: "Choose how the client answered" }),
  note: z.string().trim().max(1000).optional().nullable().transform((v) => (v ? v : null)),
});

/**
 * Records the client's answer given outside the app, bound to the approved revision (a newer
 * approved revision needs a new answer). E-signatures are recorded automatically by the e-sign flow.
 */
export async function recordEstimateResponse(ctx: OrgContext, documentId: string, input: z.input<typeof EstimateResponseInput>) {
  assertCan(ctx, "documents.approve");
  const d = EstimateResponseInput.parse(input);
  const { doc, approved } = await loadEstimateDoc(ctx, documentId);
  if (!approved) throw invalid("Approve the estimate before recording the client's answer.");
  if (approved.clientSignedAt) throw invalid("The client already accepted this estimate by e-signature.");
  const now = new Date();
  await db
    .update(documents)
    .set({ clientResponse: d.response, clientResponseAt: now, clientResponseMethod: d.method, clientResponseNote: d.note, clientResponseBy: ctx.userId, clientResponseRevisionId: approved.id, sentAt: doc.sentAt ?? now, updatedAt: now })
    .where(inOrg(ctx, documents, eq(documents.id, doc.id)));
  await audit(ctx, `estimate.${d.response === "accepted" ? "accept" : "decline"}`, { type: "document", id: doc.id }, {
    projectId: doc.projectId, revisionId: approved.id, revisionCode: approved.revisionCode, method: d.method, note: d.note, total: pricingOf(approved.snapshot as DocumentSnapshot)?.total ?? null,
  });
  return getEstimateView(ctx, doc.id);
}

/** Undo a recorded answer (mistake). Audited. */
export async function clearEstimateResponse(ctx: OrgContext, documentId: string) {
  assertCan(ctx, "documents.approve");
  const { doc } = await loadEstimateDoc(ctx, documentId);
  if (!doc.clientResponse) return getEstimateView(ctx, doc.id);
  await db
    .update(documents)
    .set({ clientResponse: null, clientResponseAt: null, clientResponseMethod: null, clientResponseNote: null, clientResponseBy: null, clientResponseRevisionId: null, updatedAt: new Date() })
    .where(and(inOrg(ctx, documents, eq(documents.id, doc.id))));
  await audit(ctx, "estimate.response_clear", { type: "document", id: doc.id }, { projectId: doc.projectId, was: doc.clientResponse, method: doc.clientResponseMethod });
  return getEstimateView(ctx, doc.id);
}

/** Σ of an accepted estimate's priced total as a decimal string (for summaries). */
export const estimateTotal = (e: EstimateView) => (e.pricing ? dec(e.pricing.total).toFixed(2) : null);
