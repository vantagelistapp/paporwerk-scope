import "server-only";
import { randomUUID } from "node:crypto";
import { and, asc, desc, eq, gt, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/server/db";
import { auditEvents, documentRevisions, documents, organizations, projects, signatureRequests, users } from "@/server/db/schema";
import type { OrgContext } from "@/server/context";
import { assertRole } from "@/server/context";
import { inOrg, owned } from "@/server/tenancy";
import { audit } from "@/server/audit";
import { AppError, forbidden, invalid } from "@/server/errors";
import { randomToken, sha256 } from "@/server/auth/crypto";
import { orgKey, signedMediaUrl, storage } from "@/server/storage";
import { planFor, type PlanId } from "@/lib/plans";
import type { DocumentSnapshot } from "@/lib/contracts/document";
import { ESIGN_CONSENT_VERSION, esignConsentText, signatureDisplayState, type SignatureDisplayState } from "@/lib/contracts/esign";
import { decodeSignatureDataUrl, validateSignaturePng } from "@/server/esign/signature-png";
import { buildSignedPdf, type CertificateEvent } from "@/server/pdf/certificate";
import { pdfPageCount } from "@/server/pdf/append";
import { getRevisionPdf } from "./documents";
import { markChangeOrderStatus } from "./change-orders";
import { membersWith, notify } from "./notifications";

/**
 * Client e-signature requests.
 *
 *  - A request is bound to ONE approved revision and its snapshotSha256. The raw token (32 random
 *    bytes) is returned once and only lives in the URL; we store sha256("sign:" + token).
 *  - Signing / declining is one-time and race-safe: the request row is locked FOR UPDATE and the
 *    transition is a conditional UPDATE (status = 'pending'). The revision row is locked FOR SHARE
 *    so a concurrent approval of a newer revision (which supersedes this one) serializes with it.
 *  - Impossible after expiry, revocation, or when the revision is no longer the approved one.
 *  - Evidence: typed name, PNG signature (private storage, SHA-256), time, trusted IP, UA, consent
 *    text + version, revision id + snapshot SHA-256, audit trail; a signed PDF = original PDF bytes
 *    + appended certificate page(s), stored privately with its own SHA-256.
 */

const TOKEN_RE = /^[A-Za-z0-9_-]{32,128}$/;
export const hashSignToken = (token: string) => sha256(`sign:${token}`);
/** After signing, the public link shows the signed copy for this long; the contractor's in-app access is unaffected. */
export const SIGNED_PUBLIC_ACCESS_DAYS = 30;
/**
 * Prefix of a token hash that can never match (hashes are 64 hex chars): the contractor ended the
 * public link's access to a signed request. Evidence columns are not touched.
 */
const REVOKED_LINK_PREFIX = "revoked:";
export const publicLinkOpen = (r: Pick<RequestRow, "tokenHash">) => !r.tokenHash.startsWith(REVOKED_LINK_PREFIX);
export function signedPublicAccessUntil(signedAt: Date | null): Date | null {
  return signedAt ? new Date(signedAt.getTime() + SIGNED_PUBLIC_ACCESS_DAYS * 864e5) : null;
}
type RequestRow = typeof signatureRequests.$inferSelect;
type PublicMeta = { ip: string | null; userAgent: string | null };

const optText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .optional()
    .nullable()
    .transform((v) => (v ? v : null));

export const CreateSignatureRequestInput = z.object({
  signerName: z.string().trim().min(2, "Enter the signer's full name").max(160),
  signerEmail: optText(254).transform((v) => (v ? v.toLowerCase() : null)).pipe(z.string().email("Enter a valid email or leave it blank").nullable()),
  signerPhone: optText(40).pipe(
    z
      .string()
      .regex(/^[+()0-9 .-]{7,40}$/, "Enter a valid phone number or leave it blank")
      .nullable(),
  ),
  message: optText(1000),
  expiresInDays: z.coerce.number().int().min(1).max(365).optional().nullable(),
});

function shape(r: RequestRow) {
  const { tokenHash, ...rest } = r;
  const publicAccessUntil = r.status === "signed" ? signedPublicAccessUntil(r.signedAt) : null;
  return {
    ...rest,
    /** Signed requests: whether the signer's link still shows the signed copy (≤ 30 days, not ended by the contractor). */
    publicLinkActive: r.status === "signed" ? !tokenHash.startsWith(REVOKED_LINK_PREFIX) && !!publicAccessUntil && publicAccessUntil.getTime() > Date.now() : null,
    publicAccessUntil,
  };
}
export type SignatureRequestView = ReturnType<typeof shape>;

function assertPlan(ctx: OrgContext) {
  if (!planFor(ctx.plan).features.clientSignatures) throw forbidden("Client e-signatures are available on the Pro and Business plans.");
}

async function latestApprovedId(orgId: string, documentId: string, tx = db as Pick<typeof db, "select">) {
  const [r] = await tx
    .select({ id: documentRevisions.id })
    .from(documentRevisions)
    .where(and(eq(documentRevisions.orgId, orgId), eq(documentRevisions.documentId, documentId), eq(documentRevisions.status, "approved")))
    .orderBy(desc(documentRevisions.revision))
    .limit(1);
  return r?.id ?? null;
}

const isUniqueViolation = (e: unknown) => {
  const err = e as { code?: string; cause?: { code?: string } };
  return err?.code === "23505" || err?.cause?.code === "23505";
};

/* ═══════════════════════ Contractor side (session) ═══════════════════════ */

export async function createSignatureRequest(ctx: OrgContext, revisionId: string, input: z.input<typeof CreateSignatureRequestInput>) {
  assertRole(ctx, "member");
  assertPlan(ctx);
  const d = CreateSignatureRequestInput.parse(input);
  const rev = await owned(ctx, documentRevisions, revisionId, "Document revision");
  const doc = await owned(ctx, documents, rev.documentId, "Document");
  if (rev.status !== "approved") throw invalid("Only an approved revision can be sent for signature. Approve this revision first.");
  if (rev.clientSignedAt) throw new AppError("conflict", "This revision is already signed. Regenerate to create a new revision if anything changed.");
  const token = randomToken(32);
  const expiresAt = d.expiresInDays ? new Date(Date.now() + d.expiresInDays * 864e5) : null;
  try {
    const row = await db.transaction(async (tx) => {
      // Expired open requests no longer block a new one.
      await tx
        .update(signatureRequests)
        .set({ status: "expired", updatedAt: new Date() })
        .where(inOrg(ctx, signatureRequests, eq(signatureRequests.revisionId, rev.id), eq(signatureRequests.status, "pending"), lt(signatureRequests.expiresAt, new Date())));
      const [r] = await tx
        .insert(signatureRequests)
        .values({
          orgId: ctx.orgId, projectId: doc.projectId, documentId: doc.id, revisionId: rev.id, snapshotSha256: rev.snapshotSha256,
          tokenHash: hashSignToken(token), signerName: d.signerName, signerEmail: d.signerEmail, signerPhone: d.signerPhone,
          message: d.message, expiresAt, createdBy: ctx.userId,
        })
        .returning();
      await audit(ctx, "signature.request", { type: "signature_request", id: r.id }, {
        projectId: doc.projectId, documentId: doc.id, revisionId: rev.id, revisionCode: rev.revisionCode, signerName: d.signerName,
        snapshotSha256: rev.snapshotSha256, expiresAt: expiresAt?.toISOString() ?? null,
      }, tx);
      return r;
    });
    return { request: shape(row), token, path: `/sign/${token}` };
  } catch (e) {
    if (isUniqueViolation(e)) throw new AppError("conflict", "This revision already has an open signature request. Resend or revoke it first.");
    throw e;
  }
}

export async function revokeSignatureRequest(ctx: OrgContext, requestId: string) {
  assertRole(ctx, "member");
  const req = await owned(ctx, signatureRequests, requestId, "Signature request");
  if (req.status === "revoked") return shape(req);
  if (req.status !== "pending" && req.status !== "expired") throw new AppError("conflict", `This request was already ${req.status}.`);
  const [u] = await db
    .update(signatureRequests)
    .set({ status: "revoked", revokedAt: new Date(), updatedAt: new Date() })
    .where(inOrg(ctx, signatureRequests, eq(signatureRequests.id, req.id), inArray(signatureRequests.status, ["pending", "expired"])))
    .returning();
  if (!u) throw new AppError("conflict", "The request changed while you were revoking it. Reload and try again.");
  await audit(ctx, "signature.revoke", { type: "signature_request", id: req.id }, { projectId: req.projectId, documentId: req.documentId, revisionId: req.revisionId });
  return shape(u);
}

/**
 * Ends the signer's public-link access to a SIGNED request (signed copy download) before the 30-day
 * window closes. The evidence, the stored signed PDF and the contractor's access are unchanged.
 */
export async function revokeSignedPublicAccess(ctx: OrgContext, requestId: string) {
  assertRole(ctx, "member");
  const req = await owned(ctx, signatureRequests, requestId, "Signature request");
  if (req.status !== "signed") throw new AppError("conflict", "Only a signed request's link can be closed this way. Use Revoke for open requests.");
  if (!publicLinkOpen(req)) return shape(req);
  const [u] = await db
    .update(signatureRequests)
    .set({ tokenHash: `${REVOKED_LINK_PREFIX}${randomToken(24)}`, updatedAt: new Date() })
    .where(inOrg(ctx, signatureRequests, eq(signatureRequests.id, req.id), eq(signatureRequests.status, "signed"), eq(signatureRequests.tokenHash, req.tokenHash)))
    .returning();
  if (!u) throw new AppError("conflict", "The request changed. Reload and try again.");
  await audit(ctx, "signature.public_access_revoke", { type: "signature_request", id: req.id }, { projectId: req.projectId, documentId: req.documentId, revisionId: req.revisionId });
  return shape(u);
}

/** Issues a NEW link for an open (or expired) request; the previous link stops working. */
export async function resendSignatureRequest(ctx: OrgContext, requestId: string, input: { expiresInDays?: number | null } = {}) {
  assertRole(ctx, "member");
  assertPlan(ctx);
  const days = z.coerce.number().int().min(1).max(365).optional().nullable().parse(input.expiresInDays);
  const req = await owned(ctx, signatureRequests, requestId, "Signature request");
  if (req.status !== "pending" && req.status !== "expired") throw new AppError("conflict", `This request was ${req.status}. Create a new request instead.`);
  const rev = await owned(ctx, documentRevisions, req.revisionId, "Document revision");
  if (rev.status !== "approved" || rev.snapshotSha256 !== req.snapshotSha256) throw new AppError("conflict", "The document has a newer revision. Request a signature on the latest approved revision instead.");
  const token = randomToken(32);
  const expiresAt = days ? new Date(Date.now() + days * 864e5) : req.expiresAt && req.expiresAt.getTime() > Date.now() ? req.expiresAt : null;
  try {
    const [u] = await db
      .update(signatureRequests)
      .set({ tokenHash: hashSignToken(token), status: "pending", expiresAt, linkIssuedAt: new Date(), updatedAt: new Date() })
      .where(inOrg(ctx, signatureRequests, eq(signatureRequests.id, req.id), inArray(signatureRequests.status, ["pending", "expired"])))
      .returning();
    if (!u) throw new AppError("conflict", "The request changed. Reload and try again.");
    await audit(ctx, "signature.resend", { type: "signature_request", id: req.id }, { projectId: req.projectId, documentId: req.documentId, revisionId: req.revisionId, expiresAt: expiresAt?.toISOString() ?? null });
    return { request: shape(u), token, path: `/sign/${token}` };
  } catch (e) {
    if (isUniqueViolation(e)) throw new AppError("conflict", "This revision already has another open signature request.");
    throw e;
  }
}

/** Requests for a document or a project (newest first) with the contractor-facing state. */
export async function listSignatureRequests(ctx: OrgContext, by: { documentId?: string; projectId?: string }) {
  if (by.documentId) await owned(ctx, documents, by.documentId, "Document");
  else if (by.projectId) await owned(ctx, projects, by.projectId, "Project");
  else throw invalid("documentId or projectId required");
  const rows = await db
    .select({
      req: signatureRequests,
      revisionCode: documentRevisions.revisionCode,
      revision: documentRevisions.revision,
      revisionStatus: documentRevisions.status,
      documentTitle: documents.title,
      documentNumber: documents.number,
      documentKind: documents.kind,
      createdByName: users.name,
    })
    .from(signatureRequests)
    .innerJoin(documentRevisions, and(eq(documentRevisions.id, signatureRequests.revisionId), eq(documentRevisions.orgId, ctx.orgId)))
    .innerJoin(documents, and(eq(documents.id, signatureRequests.documentId), eq(documents.orgId, ctx.orgId)))
    .leftJoin(users, eq(users.id, signatureRequests.createdBy))
    .where(inOrg(ctx, signatureRequests, by.documentId ? eq(signatureRequests.documentId, by.documentId) : eq(signatureRequests.projectId, by.projectId!)))
    .orderBy(desc(signatureRequests.createdAt));
  const now = Date.now();
  return rows.map((r) => ({
    ...r,
    req: shape(r.req),
    state: signatureDisplayState({ status: r.req.status, expiresAt: r.req.expiresAt, firstViewedAt: r.req.firstViewedAt, revisionStatus: r.revisionStatus, now }) as SignatureDisplayState,
  }));
}

/** Latest signature state per document (for list badges). */
export async function signatureStatesByDocument(ctx: OrgContext, documentIds: string[]): Promise<Record<string, SignatureDisplayState>> {
  if (!documentIds.length) return {};
  const rows = await db
    .select({ documentId: signatureRequests.documentId, status: signatureRequests.status, expiresAt: signatureRequests.expiresAt, firstViewedAt: signatureRequests.firstViewedAt, revisionStatus: documentRevisions.status })
    .from(signatureRequests)
    .innerJoin(documentRevisions, and(eq(documentRevisions.id, signatureRequests.revisionId), eq(documentRevisions.orgId, ctx.orgId)))
    .where(inOrg(ctx, signatureRequests, inArray(signatureRequests.documentId, documentIds)))
    .orderBy(desc(signatureRequests.createdAt));
  const out: Record<string, SignatureDisplayState> = {};
  for (const r of rows) out[r.documentId] ??= signatureDisplayState(r);
  return out;
}

/**
 * The signed PDF (original + certificate). Generated and stored only when none was recorded yet
 * (e.g. generation failed right after signing). Once a signed PDF hash is recorded it is evidence:
 * it is never regenerated or overwritten on download. If the stored object can't be read or no
 * longer matches its hash, this fails (5xx), logs and audits; an operator restores the object.
 */
export async function getSignedPdf(ctx: OrgContext, requestId: string): Promise<{ pdf: Buffer; filename: string; sha256: string }> {
  const req = await owned(ctx, signatureRequests, requestId, "Signature request");
  if (req.status !== "signed") throw new AppError("not_found", "Signed PDF not available");
  const rev = await owned(ctx, documentRevisions, req.revisionId, "Document revision");
  const filename = `${rev.revisionCode.replace(/\s+/g, "-")}-SIGNED.pdf`;
  if (!req.signedPdfKey) {
    const r = await ensureSignedPdf(ctx.orgId, req.id);
    return { pdf: r.pdf, filename, sha256: r.sha256 };
  }
  let pdf: Buffer;
  try {
    pdf = await storage().get(req.signedPdfKey);
  } catch (e) {
    await signedPdfUnavailable(ctx, req, "read_failed", e);
    throw new Error("The signed PDF could not be read from storage");
  }
  const actual = sha256(pdf);
  if (req.signedPdfSha256 && actual !== req.signedPdfSha256) {
    await signedPdfUnavailable(ctx, req, "hash_mismatch", null);
    throw new Error("The stored signed PDF does not match its recorded hash");
  }
  return { pdf, filename, sha256: req.signedPdfSha256 ?? actual };
}

async function signedPdfUnavailable(ctx: OrgContext, req: RequestRow, reason: "read_failed" | "hash_mismatch", err: unknown) {
  console.error(`Signed PDF ${req.signedPdfKey} for signature request ${req.id} unavailable (${reason})`, err ?? "");
  await audit(ctx, "signature.signed_pdf_unavailable", { type: "signature_request", id: req.id }, {
    projectId: req.projectId, documentId: req.documentId, signedPdfKey: req.signedPdfKey, signedPdfSha256: req.signedPdfSha256, reason,
  }).catch(() => undefined);
}

/* ═══════════════════════ Signed PDF generation ═══════════════════════ */

const EVENT_LABELS: Record<string, string> = {
  "document.approve": "Revision approved",
  "signature.request": "Signature requested",
  "signature.resend": "New signing link issued",
  "signature.view": "Opened by signer",
  "signature.consent": "Consented to sign electronically",
  "signature.sign": "Signed",
};

async function certificateEvents(orgId: string, req: RequestRow): Promise<CertificateEvent[]> {
  const rows = await db
    .select({ action: auditEvents.action, at: auditEvents.createdAt, ip: auditEvents.ip, metadata: auditEvents.metadata, userName: users.name })
    .from(auditEvents)
    .leftJoin(users, eq(users.id, auditEvents.userId))
    .where(
      and(
        eq(auditEvents.orgId, orgId),
        or(
          and(eq(auditEvents.entityType, "signature_request"), eq(auditEvents.entityId, req.id)),
          and(eq(auditEvents.action, "document.approve"), eq(auditEvents.entityType, "document_revision"), eq(auditEvents.entityId, req.revisionId)),
        ),
      ),
    )
    .orderBy(asc(auditEvents.createdAt))
    .limit(200);
  return rows
    .filter((r) => EVENT_LABELS[r.action])
    .map((r) => {
      const m = (r.metadata ?? {}) as Record<string, unknown>;
      let detail: string | null = r.userName ? `by ${r.userName}` : null;
      if (r.action === "signature.request") detail = `${r.userName ? `by ${r.userName} ` : ""}for ${String(m.signerName ?? req.signerName)}`;
      if (r.action === "signature.sign") detail = `Typed name: ${String(m.typedName ?? req.typedName ?? "")}`;
      if (r.action === "signature.consent") detail = `Disclosure ${String(m.consentVersion ?? "")}`;
      if (r.action === "signature.view" && typeof m.userAgent === "string") detail = m.userAgent.slice(0, 80);
      return { at: r.at, label: EVENT_LABELS[r.action], detail, ip: r.ip };
    });
}

/**
 * Builds + stores the signed PDF for a signed request that has none yet. Idempotent: an existing
 * signed PDF is returned as is and never replaced (first writer wins under concurrency).
 */
export async function ensureSignedPdf(orgId: string, requestId: string): Promise<{ pdf: Buffer; key: string; sha256: string }> {
  const scope = { orgId };
  const [req] = await db.select().from(signatureRequests).where(inOrg(scope, signatureRequests, eq(signatureRequests.id, requestId))).limit(1);
  if (!req || req.status !== "signed" || !req.signedAt || !req.signatureKey) throw new AppError("not_found", "Signed request not found");
  if (req.signedPdfKey) {
    const pdf = await storage().get(req.signedPdfKey);
    return { pdf, key: req.signedPdfKey, sha256: req.signedPdfSha256 ?? sha256(pdf) };
  }
  const [row] = await db
    .select({ rev: documentRevisions, doc: documents, org: organizations })
    .from(documentRevisions)
    .innerJoin(documents, and(eq(documents.id, documentRevisions.documentId), eq(documents.orgId, orgId)))
    .innerJoin(organizations, eq(organizations.id, orgId))
    .where(inOrg(scope, documentRevisions, eq(documentRevisions.id, req.revisionId)))
    .limit(1);
  if (!row) throw new AppError("not_found", "Document revision not found");
  const sys: OrgContext = { orgId, userId: req.createdBy ?? "", role: "viewer", plan: row.org.plan as PlanId };
  // Original approved PDF (re-rendered from the frozen snapshot only if the stored file is gone).
  const { pdf: original } = await getRevisionPdf(sys, row.rev.id);
  const signaturePng = await storage().get(req.signatureKey);
  if (req.signatureSha256 && sha256(signaturePng) !== req.signatureSha256) throw new Error("Stored signature image does not match its recorded hash");
  const originalPdfSha256 = sha256(original);
  const signed = await buildSignedPdf(original, {
    requestId: req.id,
    orgName: row.org.name,
    documentTitle: row.doc.title,
    documentNumber: row.doc.number,
    revisionCode: row.rev.revisionCode,
    revisionId: row.rev.id,
    snapshotSha256: req.snapshotSha256,
    originalPdfSha256,
    originalPages: pdfPageCount(original),
    signerName: req.signerName,
    typedName: req.typedName ?? req.signerName,
    signerEmail: req.signerEmail,
    signerPhone: req.signerPhone,
    signedAt: req.signedAt,
    signerTimezone: req.signerTimezone,
    ip: req.signerIp,
    userAgent: req.signerUserAgent,
    signaturePng,
    signatureSha256: req.signatureSha256 ?? sha256(signaturePng),
    consentVersion: req.consentVersion ?? "",
    consentText: req.consentText ?? "",
    events: await certificateEvents(orgId, req),
  });
  const pdfSha = sha256(signed);
  // Unique per attempt: a losing concurrent attempt deletes only its own object, never the winner's.
  const key = orgKey(orgId, "documents", `${row.doc.number}-rev${row.rev.revision}-signed-${pdfSha.slice(0, 12)}-${randomUUID().slice(0, 8)}.pdf`);
  await storage().put(key, signed, "application/pdf");
  const [u] = await db
    .update(signatureRequests)
    .set({ signedPdfKey: key, signedPdfSha256: pdfSha, originalPdfSha256, updatedAt: new Date() })
    .where(inOrg(scope, signatureRequests, eq(signatureRequests.id, req.id), isNull(signatureRequests.signedPdfKey)))
    .returning({ id: signatureRequests.id });
  if (!u) {
    // Another process stored it first: use theirs.
    await storage().delete(key).catch(() => undefined);
    const [cur] = await db.select({ key: signatureRequests.signedPdfKey, sha: signatureRequests.signedPdfSha256 }).from(signatureRequests).where(inOrg(scope, signatureRequests, eq(signatureRequests.id, req.id)));
    if (cur?.key) return { pdf: await storage().get(cur.key), key: cur.key, sha256: cur.sha ?? "" };
  }
  await db.insert(auditEvents).values({ orgId, projectId: req.projectId, action: "signature.signed_pdf", entityType: "signature_request", entityId: req.id, metadata: { projectId: req.projectId, documentId: req.documentId, signedPdfSha256: pdfSha, originalPdfSha256 } });
  return { pdf: signed, key, sha256: pdfSha };
}

/* ═══════════════════════ Public (token-gated) ═══════════════════════ */

async function publicAudit(tx: Pick<typeof db, "insert">, orgId: string, action: string, id: string, metadata: Record<string, unknown>, ip: string | null) {
  await tx.insert(auditEvents).values({ orgId, userId: null, projectId: typeof metadata.projectId === "string" ? metadata.projectId : null, action, entityType: "signature_request", entityId: id, metadata, ip });
}

export interface SignDetail {
  request: { id: string; signerName: string; message: string | null; expiresAt: Date | null; signedAt: Date | null; declinedAt: Date | null; typedName: string | null; signedPdfKey: string | null };
  revision: { id: string; revisionCode: string; snapshotSha256: string };
  document: { id: string; kind: string; number: string; title: string; projectId: string; changeOrderId: string | null };
  snapshot: DocumentSnapshot;
  org: { id: string; name: string; plan: PlanId };
  consentText: string;
  consentVersion: string;
  createdBy: string | null;
}
export type SignResolution =
  | { state: "not_found" }
  | { state: "revoked"; orgName: string }
  | { state: "expired"; orgName: string }
  | { state: "revision_changed"; orgName: string }
  | ({ state: "ok" } & SignDetail)
  | ({ state: "signed" } & SignDetail)
  | { state: "access_ended"; orgName: string }
  | ({ state: "declined" } & SignDetail);

/** Resolves a signing token. Never throws on bad input; returns a state for the page. */
export async function resolveSignature(token: string): Promise<SignResolution> {
  if (typeof token !== "string" || !TOKEN_RE.test(token)) return { state: "not_found" };
  const [row] = await db
    .select({ req: signatureRequests, rev: documentRevisions, doc: documents, org: organizations })
    .from(signatureRequests)
    .innerJoin(documentRevisions, and(eq(documentRevisions.id, signatureRequests.revisionId), eq(documentRevisions.orgId, signatureRequests.orgId)))
    .innerJoin(documents, and(eq(documents.id, signatureRequests.documentId), eq(documents.orgId, signatureRequests.orgId)))
    .innerJoin(organizations, eq(organizations.id, signatureRequests.orgId))
    .where(eq(signatureRequests.tokenHash, hashSignToken(token)))
    .limit(1);
  if (!row) return { state: "not_found" };
  const { req, rev, doc, org } = row;
  if (rev.status === "draft") return { state: "not_found" };
  const base: SignDetail = {
    request: { id: req.id, signerName: req.signerName, message: req.message, expiresAt: req.expiresAt, signedAt: req.signedAt, declinedAt: req.declinedAt, typedName: req.typedName, signedPdfKey: req.signedPdfKey },
    revision: { id: rev.id, revisionCode: rev.revisionCode, snapshotSha256: req.snapshotSha256 },
    document: { id: doc.id, kind: doc.kind, number: doc.number, title: doc.title, projectId: doc.projectId, changeOrderId: doc.changeOrderId },
    snapshot: rev.snapshot as DocumentSnapshot,
    org: { id: org.id, name: org.name, plan: org.plan as PlanId },
    consentText: esignConsentText(org.name),
    consentVersion: ESIGN_CONSENT_VERSION,
    createdBy: req.createdBy,
  };
  if (req.status === "signed") {
    // The signed copy stays reachable through the link for a limited time only.
    const until = signedPublicAccessUntil(req.signedAt);
    if (!until || until.getTime() < Date.now()) return { state: "access_ended", orgName: org.name };
    return { state: "signed" as const, ...base };
  }
  if (req.status === "declined") return { state: "declined", ...base };
  if (req.status === "revoked") return { state: "revoked", orgName: org.name };
  if (req.status === "expired" || (req.expiresAt && req.expiresAt.getTime() < Date.now())) return { state: "expired", orgName: org.name };
  if (rev.status !== "approved" || rev.snapshotSha256 !== req.snapshotSha256 || (await latestApprovedId(org.id, doc.id)) !== rev.id) return { state: "revision_changed", orgName: org.name };
  return { state: "ok", ...base };
}

/**
 * Counts a view; the first view (and then at most one per 5 minutes) is written to the audit trail.
 * Called from the signing page's client after hydration + a real interaction (POST), never on GET,
 * so link scanners / unfurlers that fetch the URL don't mark the request "opened".
 */
export async function recordSignatureView(token: string, meta: PublicMeta) {
  const r = await resolveSignature(token);
  if (r.state !== "ok") return r;
  const now = new Date();
  const [prev] = await db
    .select({ lastViewedAt: signatureRequests.lastViewedAt })
    .from(signatureRequests)
    .where(and(eq(signatureRequests.id, r.request.id), eq(signatureRequests.orgId, r.org.id)));
  await db
    .update(signatureRequests)
    .set({ viewCount: sql`${signatureRequests.viewCount} + 1`, lastViewedAt: now, firstViewedAt: sql`coalesce(${signatureRequests.firstViewedAt}, ${now.toISOString()}::timestamptz)` })
    .where(and(eq(signatureRequests.id, r.request.id), eq(signatureRequests.orgId, r.org.id)));
  if (!prev?.lastViewedAt || now.getTime() - prev.lastViewedAt.getTime() > 5 * 60_000)
    await publicAudit(db, r.org.id, "signature.view", r.request.id, { projectId: r.document.projectId, documentId: r.document.id, revisionCode: r.revision.revisionCode, userAgent: meta.userAgent?.slice(0, 200) ?? null }, meta.ip);
  return r;
}

const validTimeZone = (tz: string) => {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
};

export const SignInput = z.object({
  typedName: z.string().trim().min(2, "Type your full name").max(160),
  consent: z.literal(true, { error: "Please agree to sign electronically" }),
  consentVersion: z.string().max(80),
  signature: z.string().max(700_000),
  snapshotSha256: z.string().regex(/^[0-9a-f]{64}$/),
  timezone: z
    .string()
    .max(64)
    .optional()
    .nullable()
    .transform((v) => (v && validTimeZone(v) ? v : null)),
});

export const DeclineInput = z.object({
  reason: optText(2000),
  snapshotSha256: z.string().regex(/^[0-9a-f]{64}$/),
});

function closedError(state: SignResolution["state"]): AppError {
  switch (state) {
    case "not_found":
      return new AppError("not_found", "This signing link is not valid.");
    case "revoked":
      return new AppError("conflict", "This signing request was withdrawn by the sender.");
    case "expired":
      return new AppError("conflict", "This signing link has expired. Ask the sender for a new link.");
    case "revision_changed":
      return new AppError("conflict", "This document was updated after the link was sent. Ask the sender for the latest version.");
    case "signed":
      return new AppError("conflict", "This document has already been signed.");
    case "declined":
      return new AppError("conflict", "This request was already declined.");
    case "access_ended":
      return new AppError("conflict", "This document has already been signed.");
    default:
      return new AppError("conflict", "This request can no longer be signed.");
  }
}

/**
 * Locks the request + revision and re-checks every precondition inside the transaction.
 * Returns the locked request row; throws if anything changed since `resolveSignature`.
 */
async function lockOpen(tx: typeof db, r: Extract<SignResolution, { state: "ok" }>, tokenHash: string) {
  // The token is re-checked under the lock: a link rotated ("New link") after resolveSignature is dead.
  const [req] = await tx
    .select()
    .from(signatureRequests)
    .where(and(eq(signatureRequests.id, r.request.id), eq(signatureRequests.orgId, r.org.id), eq(signatureRequests.tokenHash, tokenHash)))
    .for("update");
  if (!req) throw closedError("not_found");
  if (req.status !== "pending") throw closedError(req.status === "signed" ? "signed" : req.status === "declined" ? "declined" : req.status === "revoked" ? "revoked" : "expired");
  if (req.expiresAt && req.expiresAt.getTime() < Date.now()) throw closedError("expired");
  const [rev] = await tx
    .select({ status: documentRevisions.status, snapshotSha256: documentRevisions.snapshotSha256, documentId: documentRevisions.documentId, revision: documentRevisions.revision })
    .from(documentRevisions)
    .where(and(eq(documentRevisions.id, req.revisionId), eq(documentRevisions.orgId, r.org.id)))
    .for("share");
  if (!rev || rev.status !== "approved" || rev.snapshotSha256 !== req.snapshotSha256) throw closedError("revision_changed");
  const [newer] = await tx
    .select({ id: documentRevisions.id })
    .from(documentRevisions)
    .where(and(eq(documentRevisions.orgId, r.org.id), eq(documentRevisions.documentId, rev.documentId), eq(documentRevisions.status, "approved"), gt(documentRevisions.revision, rev.revision)))
    .limit(1);
  if (newer) throw closedError("revision_changed");
  return req;
}

async function reflectOnChangeOrder(r: Extract<SignResolution, { state: "ok" }>, outcome: "acknowledged" | "declined", ip: string | null) {
  if (r.document.kind !== "change_order" || !r.document.changeOrderId || !r.createdBy) return;
  const sys: OrgContext = { orgId: r.org.id, userId: r.createdBy, role: "member", plan: r.org.plan, ip };
  try {
    await markChangeOrderStatus(sys, r.document.changeOrderId, outcome);
  } catch (e) {
    console.error("Change order status not updated after signature", e);
  }
}

/** A signed Scope of Work becomes the contract baseline at signing time (contract.onRevisionSigned). */
async function reflectOnContract(r: Extract<SignResolution, { state: "ok" }>, ip: string | null) {
  if (r.document.kind !== "scope_of_work" || !r.createdBy) return;
  const sys: OrgContext = { orgId: r.org.id, userId: r.createdBy, role: "member", plan: r.org.plan, ip };
  try {
    const { onRevisionSigned } = await import("./contract");
    await onRevisionSigned(sys, r.revision.id);
  } catch (e) {
    console.error("Contract baseline not updated after signature (synced on next read)", e);
  }
}

/**
 * Tells the team a client signed / declined: the person who sent the request plus owners/admins
 * (only people who can see documents). In-app + push per their preferences. Never throws.
 */
async function notifySignatureOutcome(r: Extract<SignResolution, { state: "ok" }>, outcome: "signed" | "declined", typedName?: string) {
  try {
    const office = new Set(await membersWith(r.org.id, "documents.view"));
    const admins = await membersWith(r.org.id, "org.settings");
    const to = [...new Set([...(r.createdBy ? [r.createdBy] : []), ...admins])].filter((u) => office.has(u));
    const isCo = r.document.kind === "change_order" && !!r.document.changeOrderId;
    const what = isCo ? `Change order ${r.document.number}` : `${r.document.number} ${r.document.title}`.trim();
    const who = typedName || r.request.signerName;
    await notify({ orgId: r.org.id }, to, {
      kind: isCo ? `signature.change_order_${outcome}` : `signature.${outcome}`,
      title: outcome === "signed" ? `${who} signed ${what}` : `${who} declined ${what}`,
      body: outcome === "signed" ? `Revision ${r.revision.revisionCode} is signed. The signed PDF is ready.` : "Open it to see their reason and send a revised version.",
      link: isCo ? `/app/projects/${r.document.projectId}/change-orders/${r.document.changeOrderId}` : `/app/documents/${r.document.id}`,
      entity: { type: "signature_request", id: r.request.id },
      dedupeKey: `signature.${outcome}:${r.request.id}`,
    });
  } catch (e) {
    console.error("[signatures] notification failed", e);
  }
}

/** Client signs. One-time and race-safe. */
export async function signDocument(token: string, input: z.input<typeof SignInput>, meta: PublicMeta) {
  const d = SignInput.parse(input);
  if (d.consentVersion !== ESIGN_CONSENT_VERSION) throw new AppError("conflict", "The signing disclosure was updated. Reload the page and review it again.");
  const r = await resolveSignature(token);
  if (r.state !== "ok") throw closedError(r.state);
  if (d.snapshotSha256 !== r.revision.snapshotSha256) throw new AppError("conflict", "The document changed while you were viewing it. Reload the page and review it again.");
  const sig = await validateSignaturePng(decodeSignatureDataUrl(d.signature));
  // Unique per attempt: if this attempt loses a race it deletes only its own file, never the winner's.
  const key = orgKey(r.org.id, "signatures", `${r.request.id}-${sig.sha256.slice(0, 16)}-${randomUUID()}.png`);
  const tokenHash = hashSignToken(token);
  await storage().put(key, sig.png, "image/png");
  const consentText = r.consentText;
  const now = new Date();
  let signed: RequestRow;
  try {
    signed = await db.transaction(async (tx) => {
      const req = await lockOpen(tx as unknown as typeof db, r, tokenHash);
      const [u] = await tx
        .update(signatureRequests)
        .set({
          status: "signed", signedAt: now, typedName: d.typedName, signatureKey: key, signatureSha256: sig.sha256, consentVersion: ESIGN_CONSENT_VERSION,
          consentText, signerIp: meta.ip, signerUserAgent: meta.userAgent?.slice(0, 400) ?? null, signerTimezone: d.timezone, updatedAt: now,
        })
        .where(and(eq(signatureRequests.id, req.id), eq(signatureRequests.orgId, r.org.id), eq(signatureRequests.status, "pending"), eq(signatureRequests.tokenHash, tokenHash)))
        .returning();
      if (!u) throw closedError("signed");
      await tx
        .update(documentRevisions)
        .set({ clientSignedAt: now, signatureRequestId: req.id })
        .where(and(eq(documentRevisions.id, req.revisionId), eq(documentRevisions.orgId, r.org.id)));
      const m = { projectId: r.document.projectId, documentId: r.document.id, revisionId: r.revision.id, revisionCode: r.revision.revisionCode };
      await publicAudit(tx, r.org.id, "signature.consent", req.id, { ...m, consentVersion: ESIGN_CONSENT_VERSION, consentTextSha256: sha256(consentText) }, meta.ip);
      await publicAudit(tx, r.org.id, "signature.sign", req.id, { ...m, typedName: d.typedName, snapshotSha256: req.snapshotSha256, signatureSha256: sig.sha256, timezone: d.timezone }, meta.ip);
      return u;
    });
  } catch (e) {
    await storage().delete(key).catch(() => undefined);
    throw e;
  }
  let signedPdfSha256: string | null = null;
  try {
    signedPdfSha256 = (await ensureSignedPdf(r.org.id, signed.id)).sha256;
  } catch (e) {
    // The signature itself is recorded; the PDF is rebuilt on first download.
    console.error("Signed PDF generation failed (will retry on download)", e);
  }
  await reflectOnChangeOrder(r, "acknowledged", meta.ip);
  await reflectOnContract(r, meta.ip);
  await notifySignatureOutcome(r, "signed", d.typedName);
  return { id: signed.id, signedAt: signed.signedAt!, typedName: signed.typedName!, signedPdfSha256 };
}

/** Client declines (optional reason). One-time. */
export async function declineSignature(token: string, input: z.input<typeof DeclineInput>, meta: PublicMeta) {
  const d = DeclineInput.parse(input);
  const r = await resolveSignature(token);
  if (r.state !== "ok") throw closedError(r.state);
  if (d.snapshotSha256 !== r.revision.snapshotSha256) throw new AppError("conflict", "The document changed while you were viewing it. Reload the page.");
  const now = new Date();
  const tokenHash = hashSignToken(token);
  const u = await db.transaction(async (tx) => {
    const req = await lockOpen(tx as unknown as typeof db, r, tokenHash);
    const [u] = await tx
      .update(signatureRequests)
      .set({ status: "declined", declinedAt: now, declineReason: d.reason, signerIp: meta.ip, signerUserAgent: meta.userAgent?.slice(0, 400) ?? null, updatedAt: now })
      .where(and(eq(signatureRequests.id, req.id), eq(signatureRequests.orgId, r.org.id), eq(signatureRequests.status, "pending"), eq(signatureRequests.tokenHash, tokenHash)))
      .returning();
    if (!u) throw closedError("declined");
    await publicAudit(tx, r.org.id, "signature.decline", req.id, { projectId: r.document.projectId, documentId: r.document.id, revisionCode: r.revision.revisionCode, reason: d.reason }, meta.ip);
    return u;
  });
  await reflectOnChangeOrder(r, "declined", meta.ip);
  await notifySignatureOutcome(r, "declined");
  return { id: u.id, declinedAt: u.declinedAt! };
}

/** Signed download URL of the signed PDF for the signer (token already validated → state "signed"). */
export async function signerPdfUrl(r: Extract<SignResolution, { state: "signed" }>, ttlSec = 3600): Promise<string | null> {
  let key = r.request.signedPdfKey;
  if (!key) {
    try {
      key = (await ensureSignedPdf(r.org.id, r.request.id)).key;
    } catch (e) {
      console.error(e);
      return null;
    }
  }
  if (!key.startsWith(`org/${r.org.id}/`)) return null;
  return signedMediaUrl(key, { ttlSec, download: `${r.revision.revisionCode.replace(/\s+/g, "-")}-SIGNED.pdf` });
}

/** Signed download URL of the ORIGINAL approved PDF for the signer (token already validated). */
export async function signerOriginalPdfUrl(r: { state: "ok" | "signed" | "declined" } & SignDetail, ttlSec = 3600): Promise<string | null> {
  try {
    const sys: OrgContext = { orgId: r.org.id, userId: r.createdBy ?? "", role: "viewer", plan: r.org.plan };
    const { revision } = await getRevisionPdf(sys, r.revision.id);
    const key = revision.pdfKey;
    if (!key || !key.startsWith(`org/${r.org.id}/`)) return null;
    return signedMediaUrl(key, { ttlSec, download: `${r.revision.revisionCode.replace(/\s+/g, "-")}.pdf` });
  } catch (e) {
    console.error(e);
    return null;
  }
}
