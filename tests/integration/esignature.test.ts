import { describe, it, expect, vi } from "vitest";
import { createHash } from "node:crypto";
import sharp from "sharp";
import { and, eq } from "drizzle-orm";
import { makeTenant } from "../helpers/ctx";
import { pdfPagesText } from "../helpers/pdf-text";
import { db } from "@/server/db";
import { auditEvents, changeOrders, documentRevisions, scopeItems, signatureRequests } from "@/server/db/schema";
import { storage } from "@/server/storage";
import { createProject } from "@/server/services/projects";
import { approveRevision, createDocument, getRevisionPdf, regenerate } from "@/server/services/documents";
import {
  createSignatureRequest,
  declineSignature,
  getSignedPdf,
  hashSignToken,
  listSignatureRequests,
  recordSignatureView,
  resendSignatureRequest,
  resolveSignature,
  revokeSignatureRequest,
  revokeSignedPublicAccess,
  signatureStatesByDocument,
  signDocument,
} from "@/server/services/signatures";
import { ESIGN_CONSENT_VERSION } from "@/lib/contracts/esign";
import type { OrgContext } from "@/server/context";

const meta = { ip: "203.0.113.9", userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Safari" };
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");

async function sigDataUrl() {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="200"><path d="M20 150 C 80 20, 160 180, 240 60 S 400 160, 560 40" stroke="#0B141A" stroke-width="6" fill="none"/></svg>`;
  return `data:image/png;base64,${(await sharp(Buffer.from(svg)).png().toBuffer()).toString("base64")}`;
}

async function approvedSow(ctx: OrgContext) {
  const project = await createProject(ctx, { name: "14 Oak Ave kitchen" });
  await db.insert(scopeItems).values({ orgId: ctx.orgId, projectId: project.id, trade: "drywall", proposedAction: "Patch and paint kitchen ceiling", quantity: "40", unit: "sf", quantityStatus: "confirmed" });
  const { document, revision } = await createDocument(ctx, project.id, { kind: "scope_of_work" });
  await approveRevision(ctx, revision.id, { confirmWarnings: true });
  return { project, document, revision };
}

async function signInput(snapshotSha256: string, extra: Record<string, unknown> = {}) {
  return { typedName: "Pat Client", consent: true as const, consentVersion: ESIGN_CONSENT_VERSION, signature: await sigDataUrl(), snapshotSha256, timezone: "America/Chicago", ...extra };
}

describe("e-signature — happy path", () => {
  it("requests, views, signs, stores evidence and a signed PDF with a certificate page", async () => {
    const a = await makeTenant();
    const { project, document, revision } = await approvedSow(a);
    const { token, path, request } = await createSignatureRequest(a, revision.id, { signerName: "Pat Client", signerEmail: "Pat@Example.test", expiresInDays: 14 });
    expect(path).toBe(`/sign/${token}`);
    expect(request).not.toHaveProperty("tokenHash");
    const [stored] = await db.select().from(signatureRequests).where(eq(signatureRequests.id, request.id));
    expect(stored.tokenHash).toBe(hashSignToken(token));
    expect(stored.tokenHash).not.toContain(token);
    expect(stored.signerEmail).toBe("pat@example.test");

    expect((await listSignatureRequests(a, { documentId: document.id }))[0].state).toBe("awaiting");
    const viewed = await recordSignatureView(token, meta);
    expect(viewed.state).toBe("ok");
    expect((await listSignatureRequests(a, { projectId: project.id }))[0].state).toBe("viewed");

    const res = await signDocument(token, await signInput(revision.snapshotSha256), meta);
    expect(res.signedPdfSha256).toMatch(/^[0-9a-f]{64}$/);
    const [s] = await db.select().from(signatureRequests).where(eq(signatureRequests.id, request.id));
    expect(s.status).toBe("signed");
    expect(s.typedName).toBe("Pat Client");
    expect(s.signerIp).toBe(meta.ip);
    expect(s.signerUserAgent).toContain("iPhone");
    expect(s.consentVersion).toBe(ESIGN_CONSENT_VERSION);
    expect(s.consentText).toContain("electronic");
    expect(s.signerTimezone).toBe("America/Chicago");
    expect(s.snapshotSha256).toBe(revision.snapshotSha256);
    const png = await storage().get(s.signatureKey!);
    expect(sha(png)).toBe(s.signatureSha256);
    expect(s.signatureKey!.startsWith(`org/${a.orgId}/signatures/`)).toBe(true);

    const [rev] = await db.select().from(documentRevisions).where(eq(documentRevisions.id, revision.id));
    expect(rev.clientSignedAt).toBeTruthy();
    expect(rev.signatureRequestId).toBe(request.id);

    const { pdf, filename, sha256 } = await getSignedPdf(a, request.id);
    expect(filename).toMatch(/SIGNED\.pdf$/);
    expect(sha(pdf)).toBe(sha256);
    expect(sha256).toBe(s.signedPdfSha256);
    const original = (await getRevisionPdf(a, revision.id)).pdf;
    expect(sha(pdf.subarray(0, original.length))).toBe(sha(original)); // original bytes preserved
    const pages = await pdfPagesText(pdf);
    const last = pages[pages.length - 1];
    expect(last).toContain("Signature certificate");
    expect(pages.join(" ")).toContain("Pat Client");
    expect(pages.join(" ")).toContain(revision.snapshotSha256);
    expect(pages.join(" ")).toContain(request.id);
    expect(pages.join(" ")).toContain("Opened by signer");

    const actions = (await db.select({ action: auditEvents.action }).from(auditEvents).where(and(eq(auditEvents.orgId, a.orgId), eq(auditEvents.entityId, request.id)))).map((x) => x.action);
    expect(actions).toEqual(expect.arrayContaining(["signature.request", "signature.view", "signature.consent", "signature.sign", "signature.signed_pdf"]));

    // One-time: link now shows signed; a second sign attempt fails; new request on the same revision is blocked.
    expect((await resolveSignature(token)).state).toBe("signed");
    await expect(signDocument(token, await signInput(revision.snapshotSha256), meta)).rejects.toThrow(/already been signed/);
    await expect(createSignatureRequest(a, revision.id, { signerName: "Someone Else" })).rejects.toThrow(/already signed/);
    expect((await signatureStatesByDocument(a, [document.id]))[document.id]).toBe("signed");

    // Editing creates a new revision that needs its own signature.
    const r2 = await regenerate(a, document.id, "Added scope");
    await approveRevision(a, r2.id, { confirmWarnings: true });
    const again = await createSignatureRequest(a, r2.id, { signerName: "Pat Client" });
    expect(again.request.revisionId).toBe(r2.id);
  });
});

describe("e-signature — races and closed links", () => {
  it("double-sign race: exactly one succeeds", async () => {
    const a = await makeTenant();
    const { revision } = await approvedSow(a);
    const { token, request } = await createSignatureRequest(a, revision.id, { signerName: "Pat Client" });
    const input = await signInput(revision.snapshotSha256);
    const results = await Promise.allSettled([signDocument(token, input, meta), signDocument(token, input, meta), declineSignature(token, { reason: "x", snapshotSha256: revision.snapshotSha256 }, meta)]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const [s] = await db.select().from(signatureRequests).where(eq(signatureRequests.id, request.id));
    expect(["signed", "declined"]).toContain(s.status);
    const signs = await db.select().from(auditEvents).where(and(eq(auditEvents.entityId, request.id), eq(auditEvents.action, "signature.sign")));
    expect(signs.length).toBeLessThanOrEqual(1);
  });

  it("a losing concurrent sign never deletes the winner's signature image", async () => {
    const a = await makeTenant();
    const { revision } = await approvedSow(a);
    const { token, request } = await createSignatureRequest(a, revision.id, { signerName: "Pat Client" });
    const input = await signInput(revision.snapshotSha256); // identical PNG bytes in every attempt
    const results = await Promise.allSettled([0, 1, 2].map(() => signDocument(token, input, meta)));
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const [s] = await db.select().from(signatureRequests).where(eq(signatureRequests.id, request.id));
    expect(s.status).toBe("signed");
    expect(sha(await storage().get(s.signatureKey!))).toBe(s.signatureSha256);
  });

  it("a link rotated after it was resolved cannot sign or decline (token re-checked under the lock)", async () => {
    const a = await makeTenant();
    const { revision } = await approvedSow(a);
    const { token, request } = await createSignatureRequest(a, revision.id, { signerName: "Pat Client" });
    const st = storage();
    const put = st.put.bind(st);
    const written: string[] = [];
    // The signature image is stored between resolveSignature() and the locked transaction: rotate the link right there.
    const spy = vi.spyOn(st, "put").mockImplementation(async (key: string, body: Buffer, type?: string) => {
      if (key.includes("/signatures/")) {
        written.push(key);
        await resendSignatureRequest(a, request.id);
      }
      return put(key, body, type as never);
    });
    try {
      await expect(signDocument(token, await signInput(revision.snapshotSha256), meta)).rejects.toThrow(/not valid/);
    } finally {
      spy.mockRestore();
    }
    const [s] = await db.select().from(signatureRequests).where(eq(signatureRequests.id, request.id));
    expect(s.status).toBe("pending");
    expect(s.signatureKey).toBeNull();
    expect(written).toHaveLength(1);
    await expect(st.get(written[0])).rejects.toThrow(); // this attempt cleaned up its own file
  });

  it("expired links cannot be signed; resend issues a new link and kills the old one", async () => {
    const a = await makeTenant();
    const { revision } = await approvedSow(a);
    const { token, request } = await createSignatureRequest(a, revision.id, { signerName: "Pat Client", expiresInDays: 1 });
    await db.update(signatureRequests).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(signatureRequests.id, request.id));
    expect((await resolveSignature(token)).state).toBe("expired");
    await expect(signDocument(token, await signInput(revision.snapshotSha256), meta)).rejects.toThrow(/expired/);
    expect((await listSignatureRequests(a, { documentId: revision.documentId }))[0].state).toBe("expired");

    const re = await resendSignatureRequest(a, request.id, { expiresInDays: 7 });
    expect(re.token).not.toBe(token);
    expect((await resolveSignature(token)).state).toBe("not_found");
    expect((await resolveSignature(re.token)).state).toBe("ok");
    await signDocument(re.token, await signInput(revision.snapshotSha256), meta);
    expect((await resolveSignature(re.token)).state).toBe("signed");
  });

  it("expired open requests don't block a new request", async () => {
    const a = await makeTenant();
    const { revision } = await approvedSow(a);
    const first = await createSignatureRequest(a, revision.id, { signerName: "Pat Client", expiresInDays: 1 });
    await expect(createSignatureRequest(a, revision.id, { signerName: "Pat Client" })).rejects.toThrow(/open signature request/);
    await db.update(signatureRequests).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(signatureRequests.id, first.request.id));
    const second = await createSignatureRequest(a, revision.id, { signerName: "Pat Client" });
    expect(second.request.id).not.toBe(first.request.id);
  });

  it("revoked links cannot be signed", async () => {
    const a = await makeTenant();
    const { revision } = await approvedSow(a);
    const { token, request } = await createSignatureRequest(a, revision.id, { signerName: "Pat Client" });
    await revokeSignatureRequest(a, request.id);
    expect((await resolveSignature(token)).state).toBe("revoked");
    await expect(signDocument(token, await signInput(revision.snapshotSha256), meta)).rejects.toThrow(/withdrawn/);
    await expect(resendSignatureRequest(a, request.id)).rejects.toThrow(/revoked/);
    expect((await listSignatureRequests(a, { documentId: revision.documentId }))[0].state).toBe("revoked");
    // a fresh request is possible after revoking
    await createSignatureRequest(a, revision.id, { signerName: "Pat Client" });
  });

  it("revision changed: newer approved revision or tampered hash blocks signing", async () => {
    const a = await makeTenant();
    const { document, revision } = await approvedSow(a);
    const { token } = await createSignatureRequest(a, revision.id, { signerName: "Pat Client" });
    // client submitted a different content hash
    await expect(signDocument(token, await signInput("f".repeat(64)), meta)).rejects.toThrow(/changed/);
    // stale consent text version
    await expect(signDocument(token, await signInput(revision.snapshotSha256, { consentVersion: "old" }), meta)).rejects.toThrow(/disclosure/);
    const r2 = await regenerate(a, document.id, "Changed");
    expect((await resolveSignature(token)).state).toBe("ok"); // draft rev 2 doesn't change anything yet
    await approveRevision(a, r2.id, { confirmWarnings: true });
    expect((await resolveSignature(token)).state).toBe("revision_changed");
    await expect(signDocument(token, await signInput(revision.snapshotSha256), meta)).rejects.toThrow(/updated/);
    expect((await listSignatureRequests(a, { documentId: document.id }))[0].state).toBe("revision_changed");
  });

  it("rejects missing consent, blank signature and drafts", async () => {
    const a = await makeTenant();
    const { project, revision } = await approvedSow(a);
    const { token } = await createSignatureRequest(a, revision.id, { signerName: "Pat Client" });
    await expect(signDocument(token, await signInput(revision.snapshotSha256, { consent: false }), meta)).rejects.toThrow();
    const blank = `data:image/png;base64,${(await sharp({ create: { width: 600, height: 200, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).png().toBuffer()).toString("base64")}`;
    await expect(signDocument(token, await signInput(revision.snapshotSha256, { signature: blank }), meta)).rejects.toThrow(/empty/);
    expect((await resolveSignature(token)).state).toBe("ok");
    const draft = await createDocument(a, project.id, { kind: "condition_report" });
    await expect(createSignatureRequest(a, draft.revision.id, { signerName: "Pat Client" })).rejects.toThrow(/approved/);
    expect((await resolveSignature("short")).state).toBe("not_found");
    expect((await resolveSignature("x".repeat(43))).state).toBe("not_found");
  });
});

describe("e-signature — signed PDF is evidence", () => {
  it("never regenerates/overwrites a recorded signed PDF on download: missing or tampered → error + audit", async () => {
    const a = await makeTenant();
    const { revision } = await approvedSow(a);
    const { token, request } = await createSignatureRequest(a, revision.id, { signerName: "Pat Client" });
    await signDocument(token, await signInput(revision.snapshotSha256), meta);
    const [before] = await db.select().from(signatureRequests).where(eq(signatureRequests.id, request.id));
    expect(before.signedPdfKey).toBeTruthy();
    const original = await storage().get(before.signedPdfKey!);
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      await storage().put(before.signedPdfKey!, Buffer.from("%PDF-1.7 tampered"), "application/pdf");
      await expect(getSignedPdf(a, request.id)).rejects.toThrow(/does not match/);
      await storage().delete(before.signedPdfKey!);
      await expect(getSignedPdf(a, request.id)).rejects.toThrow(/could not be read/);
    } finally {
      err.mockRestore();
    }
    const [after] = await db.select().from(signatureRequests).where(eq(signatureRequests.id, request.id));
    expect(after.signedPdfKey).toBe(before.signedPdfKey);
    expect(after.signedPdfSha256).toBe(before.signedPdfSha256);
    const ev = await db.select().from(auditEvents).where(and(eq(auditEvents.entityId, request.id), eq(auditEvents.action, "signature.signed_pdf_unavailable")));
    expect(ev.map((e) => (e.metadata as { reason: string }).reason).sort()).toEqual(["hash_mismatch", "read_failed"]);
    // Restoring the object makes downloads work again, with the original hash.
    await storage().put(before.signedPdfKey!, original, "application/pdf");
    expect((await getSignedPdf(a, request.id)).sha256).toBe(before.signedPdfSha256);
  });

  it("generates the signed PDF on download only when none was recorded yet", async () => {
    const a = await makeTenant();
    const { revision } = await approvedSow(a);
    const { token, request } = await createSignatureRequest(a, revision.id, { signerName: "Pat Client" });
    await signDocument(token, await signInput(revision.snapshotSha256), meta);
    await db.update(signatureRequests).set({ signedPdfKey: null, signedPdfSha256: null }).where(eq(signatureRequests.id, request.id));
    const out = await getSignedPdf(a, request.id);
    const [s] = await db.select().from(signatureRequests).where(eq(signatureRequests.id, request.id));
    expect(s.signedPdfSha256).toBe(out.sha256);
    expect(sha(out.pdf)).toBe(out.sha256);
  });
});

describe("e-signature — public link after signing", () => {
  it("opening the link (GET render) does not count as a view; the client beacon does", async () => {
    const a = await makeTenant();
    const { revision } = await approvedSow(a);
    const { token, request } = await createSignatureRequest(a, revision.id, { signerName: "Pat Client" });
    expect((await resolveSignature(token)).state).toBe("ok");
    const [s] = await db.select().from(signatureRequests).where(eq(signatureRequests.id, request.id));
    expect(s.viewCount).toBe(0);
    expect(s.firstViewedAt).toBeNull();
    await recordSignatureView(token, meta);
    const [v] = await db.select().from(signatureRequests).where(eq(signatureRequests.id, request.id));
    expect(v.viewCount).toBe(1);
  });

  it("shows the signed copy for 30 days, then the link closes; contractor access is unaffected", async () => {
    const a = await makeTenant();
    const { document, revision } = await approvedSow(a);
    const { token, request } = await createSignatureRequest(a, revision.id, { signerName: "Pat Client" });
    await signDocument(token, await signInput(revision.snapshotSha256), meta);
    expect((await listSignatureRequests(a, { documentId: document.id }))[0].req.publicLinkActive).toBe(true);
    await db.update(signatureRequests).set({ signedAt: new Date(Date.now() - 29 * 864e5) }).where(eq(signatureRequests.id, request.id));
    expect((await resolveSignature(token)).state).toBe("signed");
    await db.update(signatureRequests).set({ signedAt: new Date(Date.now() - 31 * 864e5) }).where(eq(signatureRequests.id, request.id));
    expect((await resolveSignature(token)).state).toBe("access_ended");
    expect((await listSignatureRequests(a, { documentId: document.id }))[0].req.publicLinkActive).toBe(false);
    expect((await getSignedPdf(a, request.id)).pdf.length).toBeGreaterThan(0);
  });

  it("the contractor can close the signed-copy link without touching the evidence", async () => {
    const a = await makeTenant();
    const { document, revision } = await approvedSow(a);
    const { token, request } = await createSignatureRequest(a, revision.id, { signerName: "Pat Client", signerEmail: "pat@example.test" });
    await signDocument(token, await signInput(revision.snapshotSha256), meta);
    const [before] = await db.select().from(signatureRequests).where(eq(signatureRequests.id, request.id));
    const pdfBefore = await getSignedPdf(a, request.id);
    await expect(revokeSignedPublicAccess({ ...a, role: "viewer" }, request.id)).rejects.toThrow(/permission/);
    const out = await revokeSignedPublicAccess(a, request.id);
    expect(out).not.toHaveProperty("tokenHash");
    expect(out.publicLinkActive).toBe(false);
    expect((await resolveSignature(token)).state).toBe("not_found");
    const [after] = await db.select().from(signatureRequests).where(eq(signatureRequests.id, request.id));
    const { tokenHash: _b, updatedAt: _bu, ...evBefore } = before;
    const { tokenHash: _a, updatedAt: _au, ...evAfter } = after;
    void [_b, _bu, _a, _au];
    expect(evAfter).toEqual(evBefore);
    expect((await getSignedPdf(a, request.id)).sha256).toBe(pdfBefore.sha256);
    expect((await listSignatureRequests(a, { documentId: document.id }))[0].state).toBe("signed");
    const ev = await db.select().from(auditEvents).where(and(eq(auditEvents.entityId, request.id), eq(auditEvents.action, "signature.public_access_revoke")));
    expect(ev).toHaveLength(1);
    await revokeSignedPublicAccess(a, request.id); // idempotent
    // Only signed requests: open ones use Revoke.
    const other = await approvedSow(a);
    const open = await createSignatureRequest(a, other.revision.id, { signerName: "Sam Client" });
    await expect(revokeSignedPublicAccess(a, open.request.id)).rejects.toThrow(/Only a signed/);
  });
});

describe("e-signature — decline", () => {
  it("records the decline with reason, is one-time, and reflects on change orders", async () => {
    const a = await makeTenant();
    const project = await createProject(a, { name: "CO project" });
    const [co] = await db.insert(changeOrders).values({ orgId: a.orgId, projectId: project.id, number: 1, title: "Add fan", reason: "customer_request", status: "issued" }).returning();
    await db.insert(scopeItems).values({ orgId: a.orgId, projectId: project.id, changeOrderId: co.id, trade: "electrical", proposedAction: "Install bath exhaust fan", quantity: "1", unit: "ea", quantityStatus: "confirmed" });
    const { revision } = await createDocument(a, project.id, { kind: "change_order", options: { changeOrderId: co.id } });
    await approveRevision(a, revision.id, { confirmWarnings: true });
    const { token, request } = await createSignatureRequest(a, revision.id, { signerName: "Pat Client" });
    await declineSignature(token, { reason: "Price too high", snapshotSha256: revision.snapshotSha256 }, meta);
    const [s] = await db.select().from(signatureRequests).where(eq(signatureRequests.id, request.id));
    expect(s.status).toBe("declined");
    expect(s.declineReason).toBe("Price too high");
    expect((await resolveSignature(token)).state).toBe("declined");
    await expect(signDocument(token, await signInput(revision.snapshotSha256), meta)).rejects.toThrow(/declined/);
    await expect(getSignedPdf(a, request.id)).rejects.toThrow(/not available/);
    const [after] = await db.select().from(changeOrders).where(eq(changeOrders.id, co.id));
    expect(after.status).toBe("declined");
    const [rev] = await db.select().from(documentRevisions).where(eq(documentRevisions.id, revision.id));
    expect(rev.clientSignedAt).toBeNull();
  });
});

describe("e-signature — permissions & tenancy", () => {
  it("viewer role cannot request, revoke or resend", async () => {
    const a = await makeTenant();
    const { revision } = await approvedSow(a);
    const viewer: OrgContext = { ...a, role: "viewer" };
    await expect(createSignatureRequest(viewer, revision.id, { signerName: "Pat Client" })).rejects.toThrow(/permission/);
    const { request } = await createSignatureRequest(a, revision.id, { signerName: "Pat Client" });
    await expect(revokeSignatureRequest(viewer, request.id)).rejects.toThrow(/permission/);
    await expect(resendSignatureRequest(viewer, request.id)).rejects.toThrow(/permission/);
    // viewers can read status
    expect(await listSignatureRequests(viewer, { documentId: revision.documentId })).toHaveLength(1);
  });

  it("plan gating: free/solo plans cannot request signatures", async () => {
    const a = await makeTenant({ plan: "solo" });
    const { revision } = await approvedSow(a);
    await expect(createSignatureRequest(a, revision.id, { signerName: "Pat Client" })).rejects.toThrow(/Pro and Business/);
  });

  it("another org gets not found for everything", async () => {
    const a = await makeTenant();
    const b = await makeTenant();
    const { project, document, revision } = await approvedSow(a);
    const { token, request } = await createSignatureRequest(a, revision.id, { signerName: "Pat Client" });
    await signDocument(token, await signInput(revision.snapshotSha256), meta);
    await expect(createSignatureRequest(b, revision.id, { signerName: "X Y" })).rejects.toThrow(/not found/);
    await expect(revokeSignatureRequest(b, request.id)).rejects.toThrow(/not found/);
    await expect(resendSignatureRequest(b, request.id)).rejects.toThrow(/not found/);
    await expect(getSignedPdf(b, request.id)).rejects.toThrow(/not found/);
    await expect(listSignatureRequests(b, { documentId: document.id })).rejects.toThrow(/not found/);
    await expect(listSignatureRequests(b, { projectId: project.id })).rejects.toThrow(/not found/);
    expect(await signatureStatesByDocument(b, [document.id])).toEqual({});
  });
});
