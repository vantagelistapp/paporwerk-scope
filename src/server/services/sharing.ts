import "server-only";
import { and, desc, eq, gt, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/server/db";
import { acknowledgments, auditEvents, documentRevisions, documents, organizations, shareLinks, users } from "@/server/db/schema";
import type { OrgContext } from "@/server/context";
import { assertRole } from "@/server/context";
import { inOrg, owned } from "@/server/tenancy";
import { audit } from "@/server/audit";
import { AppError, forbidden, invalid } from "@/server/errors";
import { randomToken, sha256 } from "@/server/auth/crypto";
import { planFor, type PlanId } from "@/lib/plans";
import { ACK_RESPONSES, acknowledgmentStatementForResponse, type AckResponse, type DocumentSnapshot } from "@/lib/contracts/document";
import { markChangeOrderStatus } from "./change-orders";
import { getRevisionPdf } from "./documents";
import { signedMediaUrl } from "@/server/storage";

/**
 * Customer share links. The raw token (32 random bytes, base64url) is returned ONCE on
 * creation and lives only in the URL; the database stores sha256(token). Only APPROVED
 * revisions can be shared. Acknowledgments are bound to the revision's snapshotSha256 and
 * store the exact statement text shown. Nothing here ever records acceptance of a price
 * or contract.
 */

const TOKEN_RE = /^[A-Za-z0-9_-]{32,128}$/;
export const hashShareToken = (token: string) => sha256(`share:${token}`);

export const CreateShareLinkInput = z.object({
  expiresInDays: z.coerce.number().int().min(1).max(365).optional().nullable(),
  allowAcknowledgment: z.boolean().default(true),
});

export async function createShareLink(ctx: OrgContext, revisionId: string, input: z.input<typeof CreateShareLinkInput> = {}) {
  assertRole(ctx, "member");
  if (!planFor(ctx.plan).features.documentSharing) throw forbidden("Customer share links are available on the Pro and Business plans.");
  const d = CreateShareLinkInput.parse(input);
  const rev = await owned(ctx, documentRevisions, revisionId, "Document revision");
  const doc = await owned(ctx, documents, rev.documentId, "Document");
  if (rev.status !== "approved") throw invalid("Only an approved revision can be shared. Approve this revision first.");
  const token = randomToken(32);
  const expiresAt = d.expiresInDays ? new Date(Date.now() + d.expiresInDays * 864e5) : null;
  const [link] = await db
    .insert(shareLinks)
    .values({ orgId: ctx.orgId, revisionId: rev.id, tokenHash: hashShareToken(token), allowAcknowledgment: d.allowAcknowledgment, expiresAt, createdBy: ctx.userId })
    .returning();
  await audit(ctx, "share.create", { type: "share_link", id: link.id }, { projectId: doc.projectId, documentId: doc.id, revisionCode: rev.revisionCode, expiresAt: expiresAt?.toISOString() ?? null, allowAcknowledgment: d.allowAcknowledgment });
  return { link: publicLinkShape(link), token, path: `/share/${token}` };
}

function publicLinkShape(l: typeof shareLinks.$inferSelect) {
  const { tokenHash, ...rest } = l;
  void tokenHash;
  return rest;
}

export async function revokeShareLink(ctx: OrgContext, linkId: string) {
  assertRole(ctx, "member");
  const link = await owned(ctx, shareLinks, linkId, "Share link");
  const rev = await owned(ctx, documentRevisions, link.revisionId, "Document revision");
  const doc = await owned(ctx, documents, rev.documentId, "Document");
  if (link.revokedAt) return publicLinkShape(link);
  const [u] = await db.update(shareLinks).set({ revokedAt: new Date() }).where(inOrg(ctx, shareLinks, eq(shareLinks.id, link.id))).returning();
  await audit(ctx, "share.revoke", { type: "share_link", id: link.id }, { projectId: doc.projectId, documentId: doc.id, revisionCode: rev.revisionCode });
  return publicLinkShape(u);
}

export async function listShareLinks(ctx: OrgContext, documentId: string) {
  await owned(ctx, documents, documentId, "Document");
  const rows = await db
    .select({
      link: shareLinks,
      revisionCode: documentRevisions.revisionCode,
      revisionStatus: documentRevisions.status,
      createdByName: users.name,
      ackCount: sql<number>`(select count(*) from acknowledgments a where a.share_link_id = ${shareLinks.id})`.mapWith(Number),
    })
    .from(shareLinks)
    .innerJoin(documentRevisions, and(eq(documentRevisions.id, shareLinks.revisionId), eq(documentRevisions.orgId, ctx.orgId)))
    .leftJoin(users, eq(users.id, shareLinks.createdBy))
    .where(inOrg(ctx, shareLinks, eq(documentRevisions.documentId, documentId)))
    .orderBy(desc(shareLinks.createdAt));
  const now = Date.now();
  return rows.map((r) => ({
    ...r,
    link: publicLinkShape(r.link),
    state: r.link.revokedAt ? ("revoked" as const) : r.link.expiresAt && r.link.expiresAt.getTime() < now ? ("expired" as const) : ("active" as const),
  }));
}

export async function listAcknowledgments(ctx: OrgContext, documentId: string) {
  await owned(ctx, documents, documentId, "Document");
  const revs = await db.select({ id: documentRevisions.id, revisionCode: documentRevisions.revisionCode }).from(documentRevisions).where(inOrg(ctx, documentRevisions, eq(documentRevisions.documentId, documentId)));
  if (!revs.length) return [];
  const codes = new Map(revs.map((r) => [r.id, r.revisionCode]));
  const rows = await db
    .select()
    .from(acknowledgments)
    .where(inOrg(ctx, acknowledgments, inArray(acknowledgments.revisionId, revs.map((r) => r.id))))
    .orderBy(desc(acknowledgments.createdAt));
  return rows.map((a) => ({ ...a, revisionCode: codes.get(a.revisionId) ?? "" }));
}

/* ═══════════════════════ Public (token-gated) ═══════════════════════ */

async function publicAudit(orgId: string, action: string, entity: { type: string; id: string }, metadata: Record<string, unknown>, ip: string | null) {
  await db.insert(auditEvents).values({
    orgId,
    userId: null,
    projectId: typeof metadata.projectId === "string" ? metadata.projectId : null,
    action,
    entityType: entity.type,
    entityId: entity.id,
    metadata,
    ip,
  });
}

export type ShareResolution =
  | { state: "not_found" }
  | { state: "revoked" | "expired"; orgName: string }
  | {
      state: "ok";
      link: ReturnType<typeof publicLinkShape>;
      revision: { id: string; revisionCode: string; status: string; snapshotSha256: string; pdfKey: string | null; approvedAt: Date | null };
      document: { id: string; kind: string; number: string; projectId: string; changeOrderId: string | null; createdBy: string | null };
      snapshot: DocumentSnapshot;
      org: { id: string; name: string; plan: PlanId };
      newerApproved: { revisionCode: string } | null;
      finalAck: { response: string; signerName: string; createdAt: Date } | null;
      canAcknowledge: boolean;
    };

/** Resolves a share token. Never throws on bad input; returns a state for the page to render. */
export async function resolveShare(token: string): Promise<ShareResolution> {
  if (!TOKEN_RE.test(token)) return { state: "not_found" };
  const [row] = await db
    .select({ link: shareLinks, rev: documentRevisions, doc: documents, org: organizations })
    .from(shareLinks)
    .innerJoin(documentRevisions, and(eq(documentRevisions.id, shareLinks.revisionId), eq(documentRevisions.orgId, shareLinks.orgId)))
    .innerJoin(documents, and(eq(documents.id, documentRevisions.documentId), eq(documents.orgId, shareLinks.orgId)))
    .innerJoin(organizations, eq(organizations.id, shareLinks.orgId))
    .where(eq(shareLinks.tokenHash, hashShareToken(token)))
    .limit(1);
  if (!row) return { state: "not_found" };
  if (row.link.revokedAt) return { state: "revoked", orgName: row.org.name };
  if (row.link.expiresAt && row.link.expiresAt.getTime() < Date.now()) return { state: "expired", orgName: row.org.name };
  // Only approved/superseded revisions are ever public.
  if (row.rev.status === "draft") return { state: "not_found" };
  const scope = { orgId: row.org.id };
  const [newer] = await db
    .select({ revisionCode: documentRevisions.revisionCode })
    .from(documentRevisions)
    .where(inOrg(scope, documentRevisions, eq(documentRevisions.documentId, row.doc.id), eq(documentRevisions.status, "approved"), gt(documentRevisions.revision, row.rev.revision)))
    .orderBy(desc(documentRevisions.revision))
    .limit(1);
  const [ack] = await db
    .select({ response: acknowledgments.response, signerName: acknowledgments.signerName, createdAt: acknowledgments.createdAt })
    .from(acknowledgments)
    .where(inOrg(scope, acknowledgments, eq(acknowledgments.shareLinkId, row.link.id), eq(acknowledgments.revisionId, row.rev.id), inArray(acknowledgments.response, ["acknowledged", "declined"])))
    .orderBy(desc(acknowledgments.createdAt))
    .limit(1);
  return {
    state: "ok",
    link: publicLinkShape(row.link),
    revision: { id: row.rev.id, revisionCode: row.rev.revisionCode, status: row.rev.status, snapshotSha256: row.rev.snapshotSha256, pdfKey: row.rev.pdfKey, approvedAt: row.rev.approvedAt },
    document: { id: row.doc.id, kind: row.doc.kind, number: row.doc.number, projectId: row.doc.projectId, changeOrderId: row.doc.changeOrderId, createdBy: row.doc.createdBy },
    snapshot: row.rev.snapshot as DocumentSnapshot,
    org: { id: row.org.id, name: row.org.name, plan: row.org.plan as PlanId },
    newerApproved: newer ?? null,
    finalAck: ack ?? null,
    canAcknowledge: row.link.allowAcknowledgment && row.rev.status === "approved" && !newer && !ack,
  };
}

/** Counts a view (and audits it at most once per 5 minutes per link). */
export async function recordShareView(token: string, meta: { ip: string | null; userAgent: string | null }) {
  const r = await resolveShare(token);
  if (r.state !== "ok") return r;
  const [prev] = await db.select({ lastViewedAt: shareLinks.lastViewedAt }).from(shareLinks).where(eq(shareLinks.id, r.link.id));
  await db
    .update(shareLinks)
    .set({ viewCount: sql`${shareLinks.viewCount} + 1`, lastViewedAt: new Date() })
    .where(and(eq(shareLinks.id, r.link.id), eq(shareLinks.orgId, r.org.id)));
  if (!prev?.lastViewedAt || Date.now() - prev.lastViewedAt.getTime() > 5 * 60_000)
    await publicAudit(r.org.id, "share.view", { type: "share_link", id: r.link.id }, { projectId: r.document.projectId, documentId: r.document.id, revisionCode: r.revision.revisionCode, userAgent: meta.userAgent?.slice(0, 200) ?? null }, meta.ip);
  return r;
}

export const AcknowledgmentInput = z.object({
  signerName: z.string().trim().min(2, "Enter your full name").max(160),
  signerEmail: z
    .string()
    .trim()
    .toLowerCase()
    .max(254)
    .optional()
    .nullable()
    .transform((v) => (v ? v : null))
    .pipe(z.string().email("Enter a valid email or leave it blank").nullable()),
  response: z.enum(ACK_RESPONSES),
  comment: z
    .string()
    .trim()
    .max(4000)
    .optional()
    .nullable()
    .transform((v) => (v ? v : null)),
  /** Hash of the content the customer was shown; must match the revision. */
  snapshotSha256: z.string().regex(/^[0-9a-f]{64}$/),
});

/** Records a customer's acknowledgment / decline / questions for the shared revision. */
export async function submitAcknowledgment(token: string, input: z.input<typeof AcknowledgmentInput>, meta: { ip: string | null; userAgent: string | null }) {
  const d = AcknowledgmentInput.parse(input);
  const r = await resolveShare(token);
  if (r.state === "not_found") throw new AppError("not_found", "This link is not valid.");
  if (r.state !== "ok") throw new AppError("conflict", `This link has ${r.state === "revoked" ? "been revoked" : "expired"}.`);
  if (!r.link.allowAcknowledgment) throw forbidden("Responses are not enabled for this link.");
  if (r.newerApproved || r.revision.status !== "approved") throw new AppError("conflict", "A newer revision of this document has been issued. Please review the latest version.");
  if (d.snapshotSha256 !== r.revision.snapshotSha256) throw new AppError("conflict", "The document changed while you were viewing it. Reload the page and review it again.");
  const statementShown = acknowledgmentStatementForResponse(r.revision.revisionCode, d.response as AckResponse);

  const ack = await db.transaction(async (tx) => {
    await tx.select({ id: shareLinks.id }).from(shareLinks).where(eq(shareLinks.id, r.link.id)).for("update");
    const [existing] = await tx
      .select({ id: acknowledgments.id })
      .from(acknowledgments)
      .where(and(eq(acknowledgments.orgId, r.org.id), eq(acknowledgments.shareLinkId, r.link.id), eq(acknowledgments.revisionId, r.revision.id), inArray(acknowledgments.response, ["acknowledged", "declined"])))
      .limit(1);
    if (existing) throw new AppError("conflict", "A response has already been recorded for this document.");
    const [a] = await tx
      .insert(acknowledgments)
      .values({
        orgId: r.org.id,
        revisionId: r.revision.id,
        shareLinkId: r.link.id,
        response: d.response,
        signerName: d.signerName,
        signerEmail: d.signerEmail,
        comment: d.comment,
        statementShown,
        snapshotSha256: r.revision.snapshotSha256,
        ip: meta.ip,
        userAgent: meta.userAgent?.slice(0, 400) ?? null,
      })
      .returning();
    return a;
  });
  await publicAudit(r.org.id, "share.acknowledge", { type: "acknowledgment", id: ack.id }, { projectId: r.document.projectId, documentId: r.document.id, revisionCode: r.revision.revisionCode, response: d.response, signerName: d.signerName, snapshotSha256: r.revision.snapshotSha256 }, meta.ip);

  // Change orders: reflect the customer's recorded response (never an acceptance of price/contract).
  if (r.document.kind === "change_order" && r.document.changeOrderId && (d.response === "acknowledged" || d.response === "declined")) {
    // Attributed to the member who shared the link (audit metadata records the customer response).
    const actor = r.link.createdBy ?? r.document.createdBy;
    if (actor) {
      const sys: OrgContext = { orgId: r.org.id, userId: actor, role: "member", plan: r.org.plan, ip: meta.ip };
      try {
        await markChangeOrderStatus(sys, r.document.changeOrderId, d.response);
      } catch (e) {
        console.error("Failed to update change order status after acknowledgment", e);
      }
    } else console.warn("Change order status not updated: no member to attribute the update to", r.document.changeOrderId);
  }
  return ack;
}

/**
 * Signed download URL for the shared revision's PDF (rendered from the frozen snapshot
 * if it was never stored). Call only with a resolution from `resolveShare` (state "ok").
 */
export async function sharedPdfUrl(r: Extract<ShareResolution, { state: "ok" }>, ttlSec = 3600): Promise<string> {
  let key = r.revision.pdfKey;
  if (!key) {
    const sys: OrgContext = { orgId: r.org.id, userId: r.link.createdBy ?? "", role: "viewer", plan: r.org.plan };
    key = (await getRevisionPdf(sys, r.revision.id)).revision.pdfKey;
  }
  if (!key || !key.startsWith(`org/${r.org.id}/`)) throw new AppError("not_found", "PDF not available");
  return signedMediaUrl(key, { ttlSec, download: `${r.revision.revisionCode.replace(/\s+/g, "-")}.pdf` });
}
