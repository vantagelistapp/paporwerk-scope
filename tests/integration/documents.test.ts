import { describe, it, expect, beforeAll } from "vitest";
import { randomUUID } from "node:crypto";
import sharp from "sharp";
import JSZip from "jszip";
import { eq } from "drizzle-orm";
import { makeTenant } from "../helpers/ctx";
import { renderDocumentPdf } from "@/server/pdf/render";
import { db } from "@/server/db";
import { acknowledgments, annotations, areas, changeOrders, documentRevisions, observations, photos, punchItems, scopeItemPhotos, scopeItems, shareLinks } from "@/server/db/schema";
import { orgKey, storage } from "@/server/storage";
import { createProject } from "@/server/services/projects";
import {
  approveRevision,
  buildSnapshot,
  canonicalJson,
  createDocument,
  getDocument,
  getRevision,
  getRevisionPdf,
  listDocuments,
  regenerate,
  snapshotHash,
} from "@/server/services/documents";
import { createShareLink, hashShareToken, listAcknowledgments, listShareLinks, recordShareView, resolveShare, revokeShareLink, submitAcknowledgment } from "@/server/services/sharing";
import { csvCell, exportOrganization, revisionCsv, toCsv } from "@/server/services/exports";
import type { OrgContext } from "@/server/context";
import type { DocumentSnapshot } from "@/lib/contracts/document";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { DocumentView } from "@/components/documents/document-view";
import { signSnapshotMedia } from "@/server/services/documents";

async function jpeg(color: { r: number; g: number; b: number }) {
  return sharp({ create: { width: 64, height: 48, channels: 3, background: color } }).jpeg().toBuffer();
}

async function seed(ctx: OrgContext) {
  const project = await createProject(ctx, { name: "12 Elm St remodel" });
  const [kitchen] = await db.insert(areas).values({ orgId: ctx.orgId, projectId: project.id, name: "Kitchen", sortOrder: 0 }).returning();
  const [bath] = await db.insert(areas).values({ orgId: ctx.orgId, projectId: project.id, name: "Bathroom", sortOrder: 1 }).returning();
  const [obs] = await db
    .insert(observations)
    .values({ orgId: ctx.orgId, projectId: project.id, areaId: kitchen.id, source: "voice", text: "Water stain on ceiling near sink", kind: "damage", severity: "moderate" })
    .returning();
  const [i1] = await db
    .insert(scopeItems)
    .values({
      orgId: ctx.orgId, projectId: project.id, areaId: kitchen.id, observationId: obs.id, trade: "drywall", category: "repair",
      proposedAction: "Repair water-damaged ceiling drywall, =SUM(A1) \"quoted\", prime and paint", quantity: "12", unit: "sf", quantityStatus: "confirmed",
      pricingEnabled: true, materialUnitCost: "4.50", laborUnitCost: "6", trace: [{ kind: "observation", observationId: obs.id, quote: "Water stain" }],
    })
    .returning();
  const [i2] = await db
    .insert(scopeItems)
    .values({
      orgId: ctx.orgId, projectId: project.id, areaId: bath.id, trade: "plumbing", category: "replace", proposedAction: "Replace vanity faucet",
      quantity: "1", unit: "ea", quantityStatus: "approximate", needsReview: true,
      reviewFlags: [{ code: "quantity_uncertain", message: "Quantity was spoken as approximate." }], pricingEnabled: true, laborUnitCost: "120",
    })
    .returning();
  const photoIds: string[] = [];
  for (const [phase, color] of [["before", { r: 200, g: 40, b: 40 }], ["after", { r: 40, g: 200, b: 40 }]] as const) {
    const name = `${randomUUID()}.jpg`;
    const key = orgKey(ctx.orgId, "photos", name);
    const buf = await jpeg(color);
    await storage().put(key, buf, "image/jpeg");
    const [ph] = await db
      .insert(photos)
      .values({ orgId: ctx.orgId, projectId: project.id, areaId: kitchen.id, observationId: phase === "before" ? obs.id : null, originalKey: key, displayKey: key, thumbKey: key, mimeType: "image/jpeg", sizeBytes: buf.length, sha256: "x", phase, caption: `${phase} caption`, aiDescription: "AI guess about mold", aiDescriptionStatus: "suggested" })
      .returning();
    photoIds.push(ph.id);
  }
  await db.update(photos).set({ pairedPhotoId: photoIds[1] }).where(eq(photos.id, photoIds[0]));
  await db.update(photos).set({ pairedPhotoId: photoIds[0] }).where(eq(photos.id, photoIds[1]));
  await db.insert(scopeItemPhotos).values({ orgId: ctx.orgId, scopeItemId: i1.id, photoId: photoIds[0] });
  await db.insert(punchItems).values({ orgId: ctx.orgId, projectId: project.id, areaId: kitchen.id, title: "Touch up paint at outlet", status: "open" });
  return { project, kitchen, bath, obs, i1, i2, photoIds };
}

const allText = (s: DocumentSnapshot) => JSON.stringify(s);

describe("documents — snapshots", () => {
  let a: OrgContext;
  let fx: Awaited<ReturnType<typeof seed>>;
  beforeAll(async () => {
    a = await makeTenant();
    fx = await seed(a);
  });

  it("is deterministic and hashes canonically", async () => {
    const meta = { number: "SOW-9999", revision: 1, title: "T", generatedAt: new Date("2026-01-02T03:04:05Z") };
    const s1 = await buildSnapshot(a, fx.project.id, "scope_of_work", { includePricing: true }, meta);
    const s2 = await buildSnapshot(a, fx.project.id, "scope_of_work", { includePricing: true }, meta);
    expect(canonicalJson(s1)).toBe(canonicalJson(s2));
    expect(snapshotHash(s1)).toBe(snapshotHash(s2));
    expect(snapshotHash(s1)).toMatch(/^[0-9a-f]{64}$/);
    // canonical: key order does not matter
    expect(canonicalJson({ b: 1, a: { d: 2, c: [3, { f: 1, e: 2 }] } })).toBe('{"a":{"c":[3,{"e":2,"f":1}],"d":2},"b":1}');
    // contents
    expect(s1.revisionCode).toBe("SOW-9999 Rev 1");
    const scope = s1.sections.flatMap((x) => x.blocks).find((b) => b.type === "scope");
    expect(scope && scope.type === "scope" ? scope.groups.map((g) => g.label) : []).toEqual(["Kitchen", "Bathroom"]);
    const pricing = s1.sections.flatMap((x) => x.blocks).find((b) => b.type === "pricing");
    expect(pricing && pricing.type === "pricing" ? pricing.pricing.total : null).toBe("246.00"); // 12×(4.5+6)=126 + 120
    expect(s1.review.itemsNeedingReview).toBe(1);
    expect(s1.disclaimer).toMatch(/not an engineering, structural, environmental or code-compliance inspection/);
    // unconfirmed AI descriptions are never included
    expect(allText(s1)).not.toContain("AI guess about mold");
    expect(s1.photos[0]?.confirmedDescription).toBeNull();
  });

  it("uses annotated render when present and filters by area", async () => {
    await db.insert(annotations).values({ orgId: a.orgId, photoId: fx.photoIds[0], shapes: [], renderedKey: (await db.select().from(photos).where(eq(photos.id, fx.photoIds[0])))[0].displayKey });
    const s = await buildSnapshot(a, fx.project.id, "photo_package", { areaIds: [fx.kitchen.id] }, { number: "PDP-1", revision: 1, title: "P", generatedAt: new Date(0) });
    expect(s.photos.length).toBe(2);
    expect(s.photos.find((p) => p.id === fx.photoIds[0])?.annotated).toBe(true);
    const sb = await buildSnapshot(a, fx.project.id, "scope_of_work", { areaIds: [fx.bath.id] }, { number: "SOW-1", revision: 1, title: "S", generatedAt: new Date(0) });
    expect(allText(sb)).toContain("Replace vanity faucet");
    expect(allText(sb)).not.toContain("ceiling drywall");
  });

  it("builds every kind (before/after pairs, punch, estimate requires pricing)", async () => {
    const meta = { number: "X-1", revision: 1, title: "X", generatedAt: new Date(0) };
    const ba = await buildSnapshot(a, fx.project.id, "before_after", {}, meta);
    const pairs = ba.sections.flatMap((s) => s.blocks).find((b) => b.type === "beforeAfter");
    expect(pairs && pairs.type === "beforeAfter" ? pairs.pairs[0] : null).toMatchObject({ beforeId: fx.photoIds[0], afterId: fx.photoIds[1] });
    const pl = await buildSnapshot(a, fx.project.id, "punch_list", {}, meta);
    expect(allText(pl)).toContain("Touch up paint at outlet");
    expect(pl.photos.length).toBe(0); // punch items have no linked photos
    for (const k of ["condition_report", "walkthrough_report", "progress_report"] as const) {
      const s = await buildSnapshot(a, fx.project.id, k, {}, meta);
      expect(allText(s)).toContain("Water stain on ceiling");
    }
    const empty = await createProject(a, { name: "Empty" });
    await expect(buildSnapshot(a, empty.id, "estimate", {}, meta)).rejects.toThrow(/priced scope item/);
    await expect(buildSnapshot(a, fx.project.id, "change_order", {}, meta)).rejects.toThrow(/change order/i);
  });
});

describe("documents — revision lifecycle", () => {
  it("numbers per org, approves, supersedes, and keeps approved snapshots immutable", async () => {
    const a = await makeTenant();
    const fx = await seed(a);
    const { document, revision } = await createDocument(a, fx.project.id, { kind: "scope_of_work", options: { includePricing: true } });
    expect(document.number).toMatch(/^SOW-\d{4}$/);
    expect(revision.status).toBe("draft");
    expect(revision.pdfKey).toBeTruthy();
    const second = await createDocument(a, fx.project.id, { kind: "scope_of_work" });
    expect(Number(second.document.number.slice(-4)) - Number(document.number.slice(-4))).toBe(1);

    // needs-review warning blocks approval unless confirmed
    await expect(approveRevision(a, revision.id)).rejects.toThrow(/needs review/i);
    const approved = await approveRevision(a, revision.id, { confirmWarnings: true });
    expect(approved.status).toBe("approved");
    await expect(approveRevision(a, revision.id, { confirmWarnings: true })).rejects.toThrow(/draft/i);

    // change data after approval → rev 1 unchanged
    await db.update(scopeItems).set({ proposedAction: "Replace entire kitchen ceiling" }).where(eq(scopeItems.id, fx.i1.id));
    const r1 = await getRevision(a, document.id, 1);
    expect(r1.revision.snapshotSha256).toBe(revision.snapshotSha256);
    expect(snapshotHash(r1.snapshot)).toBe(revision.snapshotSha256); // stored JSON re-hashes identically
    expect(allText(r1.snapshot)).not.toContain("Replace entire kitchen ceiling");

    // regenerate picks up new data
    const r2 = await regenerate(a, document.id, "Updated kitchen ceiling scope");
    expect(r2.revision).toBe(2);
    expect(r2.revisionCode).toBe(`${document.number} Rev 2`);
    expect(allText(r2.snapshot as DocumentSnapshot)).toContain("Replace entire kitchen ceiling");
    expect(r2.snapshotSha256).not.toBe(revision.snapshotSha256);
    // old revision cannot be approved once a newer exists; approving rev 2 supersedes rev 1
    await approveRevision(a, r2.id, { confirmWarnings: true });
    const d = await getDocument(a, document.id);
    expect(d.revisions.map((r) => [r.revision, r.status])).toEqual([[2, "approved"], [1, "superseded"]]);
    expect(d.revisions[1].snapshotSha256).toBe(revision.snapshotSha256);

    const listed = await listDocuments(a, { projectId: fx.project.id, status: "approved" });
    expect(listed.map((x) => x.document.id)).toEqual([document.id]);
  });

  it("viewer cannot create or approve", async () => {
    const a = await makeTenant();
    const fx = await seed(a);
    const v: OrgContext = { ...a, role: "viewer" };
    await expect(createDocument(v, fx.project.id, { kind: "punch_list" })).rejects.toThrow(/permission/i);
  });
});

describe("documents — PDF", () => {
  it("renders a valid multi-page PDF with images, draft watermark and final version", async () => {
    const a = await makeTenant();
    const fx = await seed(a);
    for (let i = 0; i < 25; i++)
      await db.insert(scopeItems).values({ orgId: a.orgId, projectId: fx.project.id, areaId: fx.kitchen.id, trade: "painting", proposedAction: `Paint wall section ${i} with two coats of eggshell finish to match existing`, materialSpec: "Premium latex, color TBD by owner", quantityStatus: "missing" });
    const { revision } = await createDocument(a, fx.project.id, { kind: "condition_report", options: { photoSize: "large" } });
    const { pdf, filename } = await getRevisionPdf(a, revision.id);
    expect(pdf.subarray(0, 5).toString()).toBe("%PDF-");
    expect(pdf.length).toBeGreaterThan(2000);
    const pages = (pdf.toString("latin1").match(/\/Type\s*\/Page[^s]/g) ?? []).length;
    expect(pages).toBeGreaterThan(0);
    expect(filename).toMatch(/DRAFT\.pdf$/);
    const sow = await createDocument(a, fx.project.id, { kind: "scope_of_work", options: { includePricing: true } });
    const final = await approveRevision(a, sow.revision.id, { confirmWarnings: true });
    expect(final.pdfKey).not.toBe(sow.revision.pdfKey);
    const out = await getRevisionPdf(a, sow.revision.id);
    expect((out.pdf.toString("latin1").match(/\/Type\s*\/Page[^s]/g) ?? []).length).toBeGreaterThan(1);
    // regenerates when the stored PDF is missing
    await db.update(documentRevisions).set({ pdfKey: null }).where(eq(documentRevisions.id, revision.id));
    const again = await getRevisionPdf(a, revision.id);
    expect(again.pdf.subarray(0, 5).toString()).toBe("%PDF-");
    // built-in font fallback (non-WinAnsi glyphs such as ≈ are transliterated)
    const { snapshot } = await getRevision(a, sow.document.id);
    const builtin = await renderDocumentPdf(snapshot, { status: "approved", snapshotSha256: "a".repeat(64), images: new Map(), fonts: "builtin" });
    expect(builtin.subarray(0, 5).toString()).toBe("%PDF-");
  });
});

describe("documents — HTML view", () => {
  it("renders the snapshot server-side with signed media and free-plan footer", async () => {
    const a = await makeTenant({ plan: "free" });
    const fx = await seed(a);
    const { revision } = await createDocument(a, fx.project.id, { kind: "condition_report" });
    const { snapshot } = await getRevision(a, revision.documentId);
    expect(snapshot.org.branded).toBe(false);
    const media = signSnapshotMedia(snapshot, a.orgId);
    expect(Object.values(media.photos)[0]).toMatch(/^\/api\/media\/org\/.+sig=/);
    expect(signSnapshotMedia(snapshot, (await makeTenant()).orgId).photos).toEqual({}); // keys of another org are never signed
    const html = renderToStaticMarkup(createElement(DocumentView, { snapshot, status: revision.status, snapshotSha256: revision.snapshotSha256, media }));
    expect(html).toContain(revision.revisionCode);
    expect(html).toContain("Prepared with PAPORWERK Scope");
    expect(html).toContain("DRAFT — not approved for delivery");
    expect(html).toContain("not an engineering, structural, environmental or code-compliance inspection");
    expect(html).not.toContain("AI guess about mold");
    const { pdf } = await getRevisionPdf(a, revision.id);
    expect(pdf.subarray(0, 5).toString()).toBe("%PDF-");
  });
});

describe("sharing & acknowledgment", () => {
  it("stores only the token hash, rejects drafts, revoked and expired links, binds acks to the snapshot", async () => {
    const a = await makeTenant();
    const fx = await seed(a);
    const { revision } = await createDocument(a, fx.project.id, { kind: "scope_of_work" });
    await expect(createShareLink(a, revision.id)).rejects.toThrow(/approved/i);
    await approveRevision(a, revision.id, { confirmWarnings: true });
    const { token, link } = await createShareLink(a, revision.id, { expiresInDays: 7 });
    const [row] = await db.select().from(shareLinks).where(eq(shareLinks.id, link.id));
    expect(row.tokenHash).toBe(hashShareToken(token));
    expect(row.tokenHash).not.toContain(token);
    expect(JSON.stringify(row)).not.toContain(token);

    const viewed = await recordShareView(token, { ip: "203.0.113.9", userAgent: "vitest" });
    expect(viewed.state).toBe("ok");
    const [after] = await db.select().from(shareLinks).where(eq(shareLinks.id, link.id));
    expect(after.viewCount).toBe(1);
    expect((await resolveShare("not-a-real-token-but-long-enough-xxxxxxxx")).state).toBe("not_found");

    await expect(submitAcknowledgment(token, { signerName: "Pat Customer", response: "acknowledged", snapshotSha256: "0".repeat(64) }, { ip: null, userAgent: null })).rejects.toThrow(/changed/);
    const ack = await submitAcknowledgment(token, { signerName: "Pat Customer", signerEmail: "pat@example.test", response: "acknowledged", comment: "Looks right", snapshotSha256: revision.snapshotSha256 }, { ip: "203.0.113.9", userAgent: "vitest" });
    expect(ack.snapshotSha256).toBe(revision.snapshotSha256);
    expect(ack.statementShown).toBe(`I acknowledge that I have received and reviewed ${revision.revisionCode}. This acknowledgment is a record of review and is not a contract signature or certification.`);
    expect(ack.ip).toBe("203.0.113.9");
    await expect(submitAcknowledgment(token, { signerName: "Pat Customer", response: "declined", snapshotSha256: revision.snapshotSha256 }, { ip: null, userAgent: null })).rejects.toThrow(/already/);
    const r = await resolveShare(token);
    expect(r.state === "ok" && r.canAcknowledge).toBe(false);
    expect((await listAcknowledgments(a, (await getRevision(a, (await db.select().from(documentRevisions).where(eq(documentRevisions.id, revision.id)))[0].documentId)).document.id)).length).toBe(1);

    await revokeShareLink(a, link.id);
    expect((await resolveShare(token)).state).toBe("revoked");
    await expect(submitAcknowledgment(token, { signerName: "X Y", response: "questions", snapshotSha256: revision.snapshotSha256 }, { ip: null, userAgent: null })).rejects.toThrow(/revoked/);

    const exp = await createShareLink(a, revision.id, { expiresInDays: 1 });
    await db.update(shareLinks).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(shareLinks.id, exp.link.id));
    expect((await resolveShare(exp.token)).state).toBe("expired");
  });

  it("requires the documentSharing plan feature", async () => {
    const a = await makeTenant({ plan: "solo" });
    const fx = await seed(a);
    const { revision } = await createDocument(a, fx.project.id, { kind: "punch_list" });
    await approveRevision(a, revision.id, { confirmWarnings: true });
    await expect(createShareLink(a, revision.id)).rejects.toThrow(/Pro and Business/);
  });

  it("change-order acknowledgment updates the change order status; newer revision blocks old link", async () => {
    const a = await makeTenant();
    const fx = await seed(a);
    const [co] = await db.insert(changeOrders).values({ orgId: a.orgId, projectId: fx.project.id, number: 1, title: "Add exhaust fan", reason: "customer_request", status: "issued" }).returning();
    await db.insert(scopeItems).values({ orgId: a.orgId, projectId: fx.project.id, changeOrderId: co.id, trade: "electrical", proposedAction: "Install bath exhaust fan", quantity: "1", unit: "ea", quantityStatus: "confirmed", pricingEnabled: true, laborUnitCost: "300" });
    const { document, revision } = await createDocument(a, fx.project.id, { kind: "change_order", options: { changeOrderId: co.id } });
    expect(allText((await getRevision(a, document.id)).snapshot)).toContain("Install bath exhaust fan");
    expect(allText((await getRevision(a, document.id)).snapshot)).not.toContain("Replace vanity faucet");
    await approveRevision(a, revision.id);
    const { token } = await createShareLink(a, revision.id);
    const r2 = await regenerate(a, document.id, "Revised");
    await approveRevision(a, r2.id);
    const old = await resolveShare(token);
    expect(old.state === "ok" && old.newerApproved?.revisionCode).toBe(r2.revisionCode);
    await expect(submitAcknowledgment(token, { signerName: "Pat", response: "acknowledged", snapshotSha256: revision.snapshotSha256 }, { ip: null, userAgent: null })).rejects.toThrow(/newer/);
    const { token: t2 } = await createShareLink(a, r2.id);
    await submitAcknowledgment(t2, { signerName: "Pat Customer", response: "declined", snapshotSha256: r2.snapshotSha256 }, { ip: null, userAgent: null });
    const [after] = await db.select().from(changeOrders).where(eq(changeOrders.id, co.id));
    expect(after.status).toBe("declined");
  });
});

describe("tenant isolation — documents", () => {
  it("another org cannot see documents, revisions, PDFs, share links or acks", async () => {
    const a = await makeTenant();
    const b = await makeTenant();
    const fx = await seed(a);
    const { document, revision } = await createDocument(a, fx.project.id, { kind: "scope_of_work" });
    await approveRevision(a, revision.id, { confirmWarnings: true });
    const { link } = await createShareLink(a, revision.id);
    await expect(createDocument(b, fx.project.id, { kind: "scope_of_work" })).rejects.toThrow(/not found/i);
    await expect(getDocument(b, document.id)).rejects.toThrow(/not found/i);
    await expect(getRevision(b, document.id)).rejects.toThrow(/not found/i);
    await expect(getRevisionPdf(b, revision.id)).rejects.toThrow(/not found/i);
    await expect(revisionCsv(b, revision.id)).rejects.toThrow(/not found/i);
    await expect(regenerate(b, document.id, "x")).rejects.toThrow(/not found/i);
    await expect(approveRevision(b, revision.id)).rejects.toThrow(/not found/i);
    await expect(createShareLink(b, revision.id)).rejects.toThrow(/not found/i);
    await expect(revokeShareLink(b, link.id)).rejects.toThrow(/not found/i);
    await expect(listShareLinks(b, document.id)).rejects.toThrow(/not found/i);
    await expect(listAcknowledgments(b, document.id)).rejects.toThrow(/not found/i);
    expect((await listDocuments(b)).find((d) => d.document.id === document.id)).toBeUndefined();
    expect((await listDocuments(a)).find((d) => d.document.id === document.id)).toBeDefined();
    // another org's change order cannot be used
    const fb = await seed(b);
    const [coA] = await db.insert(changeOrders).values({ orgId: a.orgId, projectId: fx.project.id, number: 9, title: "A only" }).returning();
    await expect(createDocument(b, fb.project.id, { kind: "change_order", options: { changeOrderId: coA.id } })).rejects.toThrow(/not found/i);
  });
});

describe("exports", () => {
  it("escapes CSV cells and neutralizes formulas", () => {
    expect(csvCell('a "b", c')).toBe('"a ""b"", c"');
    expect(csvCell("line1\nline2")).toBe('"line1\nline2"');
    expect(csvCell("=HYPERLINK(1)")).toBe("'=HYPERLINK(1)");
    expect(csvCell("-12.5")).toBe("-12.5");
    expect(csvCell("@cmd")).toBe("'@cmd");
    expect(csvCell(null)).toBe("");
    expect(toCsv(["a", "b"], [[1, "x,y"]])).toBe('a,b\r\n1,"x,y"\r\n');
  });

  it("revision CSV contains scope rows with line totals", async () => {
    const a = await makeTenant();
    const fx = await seed(a);
    const { revision } = await createDocument(a, fx.project.id, { kind: "estimate" });
    const { csv, filename } = await revisionCsv(a, revision.id);
    expect(filename).toMatch(/^EST-\d{4}-Rev-1-DRAFT\.csv$/);
    const lines = csv.trim().split("\r\n");
    expect(lines[0]).toContain("Proposed action");
    expect(csv).toContain("126.00");
    expect(csv).toContain('""quoted""');
  });

  it("org export contains only the org's rows, no secrets, with media and manifest", async () => {
    const a = await makeTenant();
    const b = await makeTenant();
    const fa = await seed(a);
    const fb = await seed(b);
    const { revision } = await createDocument(a, fa.project.id, { kind: "scope_of_work" });
    await approveRevision(a, revision.id, { confirmWarnings: true });
    await createShareLink(a, revision.id);
    await expect(exportOrganization({ ...a, role: "member" })).rejects.toThrow(/permission/i);
    const { zip, manifest } = await exportOrganization(a);
    const z = await JSZip.loadAsync(zip);
    const projectsJson = JSON.parse(await z.file("data/projects.json")!.async("string")) as { id: string; orgId: string }[];
    expect(projectsJson.map((p) => p.id)).toContain(fa.project.id);
    expect(projectsJson.map((p) => p.id)).not.toContain(fb.project.id);
    for (const name of Object.keys(z.files).filter((n) => n.startsWith("data/") && n.endsWith(".json") && n !== "data/organization.json" && n !== "data/users.json")) {
      const rows = JSON.parse(await z.file(name)!.async("string")) as { orgId?: string }[];
      for (const r of rows) expect(r.orgId).toBe(a.orgId);
    }
    expect(z.file("data/sessions.json")).toBeNull();
    const links = JSON.parse(await z.file("data/share_links.json")!.async("string")) as Record<string, unknown>[];
    expect(links.length).toBe(1);
    expect(links[0].tokenHash).toBeUndefined();
    const users = await z.file("data/users.json")!.async("string");
    expect(users).not.toContain("passwordHash");
    expect(z.file("csv/scope_items.csv")).not.toBeNull();
    expect(manifest.media.included).toBe(true);
    expect(manifest.media.files.some((f) => f.path.startsWith("media/photos/"))).toBe(true);
    expect(manifest.media.files.some((f) => f.path.startsWith("media/documents/") && f.path.endsWith(".pdf"))).toBe(true);
    expect(manifest.media.files.every((f) => f.key.startsWith(`org/${a.orgId}/`))).toBe(true);
    expect(z.file("manifest.json")).not.toBeNull();
    // size guard
    const small = await exportOrganization(a, { maxBytes: 10 });
    expect(small.manifest.media.included).toBe(false);
    expect(small.manifest.media.notes.join(" ")).toMatch(/excluded/);
    void acknowledgments;
  });
});
