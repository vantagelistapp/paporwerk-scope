import { describe, it, expect, beforeAll } from "vitest";
import { randomUUID } from "node:crypto";
import sharp from "sharp";
import JSZip from "jszip";
import { makeTenant } from "../helpers/ctx";
import { db } from "@/server/db";
import { annotations, areas, measurements, photos, scopeItemPhotos, scopeItems } from "@/server/db/schema";
import { orgKey, storage } from "@/server/storage";
import { createProject } from "@/server/services/projects";
import { createDocument, exportTogglesOf, getDocument, getRevision, prepareExportRevision } from "@/server/services/documents";
import { projectPhotoPackage, revisionDocx } from "@/server/services/exports";
import type { OrgContext } from "@/server/context";

async function jpeg(color: { r: number; g: number; b: number }) {
  return sharp({ create: { width: 64, height: 48, channels: 3, background: color } }).jpeg().toBuffer();
}

async function seed(ctx: OrgContext) {
  const project = await createProject(ctx, { name: "Riverside Remodel" });
  const [living] = await db.insert(areas).values({ orgId: ctx.orgId, projectId: project.id, name: "Living room", sortOrder: 0 }).returning();
  const [item] = await db
    .insert(scopeItems)
    .values({ orgId: ctx.orgId, projectId: project.id, areaId: living.id, trade: "drywall", category: "replace", proposedAction: "Replace damaged drywall", quantity: "32", unit: "sf", quantityStatus: "approximate" })
    .returning();
  await db.insert(measurements).values({ orgId: ctx.orgId, projectId: project.id, areaId: living.id, label: "Wall length", value: "12.5", unit: "lf", status: "confirmed" });
  const ids: string[] = [];
  for (const [phase, color, area] of [["before", { r: 200, g: 40, b: 40 }, living.id], ["after", { r: 40, g: 200, b: 40 }, null]] as const) {
    const key = orgKey(ctx.orgId, "photos", `${randomUUID()}.jpg`);
    const buf = await jpeg(color);
    await storage().put(key, buf, "image/jpeg");
    const [ph] = await db
      .insert(photos)
      .values({
        orgId: ctx.orgId, projectId: project.id, areaId: area, originalKey: key, displayKey: key, thumbKey: key, mimeType: "image/jpeg", sizeBytes: buf.length, sha256: "abc",
        phase, caption: `${phase} caption`, aiDescription: phase === "before" ? "Confirmed: water damage at base" : "AI guess: mold", aiDescriptionStatus: phase === "before" ? "confirmed" : "suggested",
        takenAt: new Date("2026-12-06T10:30:00Z"),
      })
      .returning();
    ids.push(ph.id);
  }
  await db.insert(scopeItemPhotos).values({ orgId: ctx.orgId, scopeItemId: item.id, photoId: ids[0] });
  const annKey = orgKey(ctx.orgId, "photos", `${randomUUID()}.jpg`);
  await storage().put(annKey, await jpeg({ r: 0, g: 0, b: 200 }), "image/jpeg");
  await db.insert(annotations).values({ orgId: ctx.orgId, photoId: ids[0], shapes: [], renderedKey: annKey });
  return { project, living, item, photoIds: ids };
}

describe("DOCX export", () => {
  let ctx: OrgContext;
  let other: OrgContext;
  let revisionId: string;
  beforeAll(async () => {
    ctx = await makeTenant({ plan: "pro" });
    other = await makeTenant();
    const { project } = await seed(ctx);
    const { revision } = await createDocument(ctx, project.id, { kind: "scope_of_work", title: "Scope of Work — Riverside", options: { includeMeasurements: true } });
    revisionId = revision.id;
  });

  it("produces a valid .docx with title, revision code, scope table and acknowledgment wording", async () => {
    const { docx, filename } = await revisionDocx(ctx, revisionId);
    expect(docx.subarray(0, 2).toString()).toBe("PK");
    expect(filename).toMatch(/Rev-1-DRAFT\.docx$/);
    const zip = await JSZip.loadAsync(docx);
    const xml = await zip.file("word/document.xml")!.async("string");
    expect(xml).toContain("Scope of Work — Riverside");
    expect(xml).toContain("Replace damaged drywall");
    expect(xml).toContain("≈ 32");
    expect(xml).toContain("Wall length: 12.5 LF");
    expect(xml).toContain("not a contract signature");
    expect(xml).toContain("DRAFT — not approved for delivery");
    expect(Object.keys(zip.files).some((f) => f.startsWith("word/media/"))).toBe(true);
    const footers = Object.keys(zip.files).filter((f) => /^word\/footer\d*\.xml$/.test(f));
    expect(footers.length).toBeGreaterThan(0);
    const footer = await zip.file(footers[0])!.async("string");
    expect(footer).toContain("Rev 1");
    expect(footer).toMatch(/PAGE/);
    // Unconfirmed AI text never appears
    expect(xml).not.toContain("AI guess");
  });

  it("is tenant-isolated", async () => {
    await expect(revisionDocx(other, revisionId)).rejects.toMatchObject({ code: "not_found" });
  });
});

describe("Export toggles → revisions", () => {
  it("downloads the same revision when unchanged, creates a new draft revision when toggles change", async () => {
    const ctx = await makeTenant({ plan: "pro" });
    const { project } = await seed(ctx);
    const { document, revision } = await createDocument(ctx, project.id, { kind: "scope_of_work" });
    const cur = exportTogglesOf((await getRevision(ctx, document.id)).snapshot.options);
    expect(cur).toEqual({ includePhotos: true, includeMeasurements: false, includeQuantities: true, useBranding: true });

    const same = await prepareExportRevision(ctx, document.id, revision.id, cur);
    expect(same).toMatchObject({ revisionId: revision.id, created: false });

    const changed = await prepareExportRevision(ctx, document.id, revision.id, { ...cur, includeQuantities: false, includeMeasurements: true });
    expect(changed.created).toBe(true);
    expect(changed.revision).toBe(2);
    expect(changed.status).toBe("draft");
    const r2 = await getRevision(ctx, document.id, 2);
    expect(r2.revision.changeSummary).toMatch(/quantities off/);
    expect(r2.snapshot.options.includeQuantities).toBe(false);
    const scope = r2.snapshot.sections.flatMap((s) => s.blocks).find((b) => b.type === "scope");
    expect(scope && scope.type === "scope" && scope.showQuantities).toBe(false);
    expect(r2.snapshot.sections.some((s) => s.id === "measurements")).toBe(true);
    // Revision 1 untouched
    const r1 = await getRevision(ctx, document.id, 1);
    expect(r1.snapshot.options.includeQuantities ?? true).toBe(true);

    const other = await makeTenant();
    await expect(prepareExportRevision(other, document.id, revision.id, cur)).rejects.toMatchObject({ code: "not_found" });
  });

  it("ignores the branding toggle on plans without branded documents", async () => {
    const ctx = await makeTenant({ plan: "free" });
    const { project } = await seed(ctx);
    const { document, revision } = await createDocument(ctx, project.id, { kind: "scope_of_work" });
    const r = await prepareExportRevision(ctx, document.id, revision.id, { includePhotos: true, includeMeasurements: false, includeQuantities: true, useBranding: false });
    expect(r.created).toBe(false);
    expect((await getDocument(ctx, document.id)).revisions).toHaveLength(1);
  });

  it("viewers can download but cannot create revisions", async () => {
    const owner = await makeTenant({ plan: "pro" });
    const { project } = await seed(owner);
    const { document, revision } = await createDocument(owner, project.id, { kind: "scope_of_work" });
    const viewer: OrgContext = { ...owner, role: "viewer" };
    await expect(prepareExportRevision(viewer, document.id, revision.id, { includePhotos: true, includeMeasurements: false, includeQuantities: true, useBranding: true })).resolves.toMatchObject({ created: false });
    await expect(prepareExportRevision(viewer, document.id, revision.id, { includePhotos: false, includeMeasurements: false, includeQuantities: true, useBranding: true })).rejects.toMatchObject({ code: "forbidden" });
  });
});

describe("Photo package ZIP", () => {
  it("organizes originals by area with annotated copies and a manifest", async () => {
    const ctx = await makeTenant();
    const { project, photoIds } = await seed(ctx);
    const { zip, included, skipped } = await projectPhotoPackage(ctx, project.id);
    expect(zip.subarray(0, 2).toString()).toBe("PK");
    expect(included).toBe(2);
    expect(skipped).toBe(0);
    const z = await JSZip.loadAsync(zip);
    const files = Object.keys(z.files).filter((f) => !z.files[f].dir).sort();
    expect(files).toEqual(["General/01-after-2026-12-06_1030.jpg", "Living room/01-before-2026-12-06_1030-annotated.jpg", "Living room/01-before-2026-12-06_1030.jpg", "README.txt", "photos.csv"]);
    const csv = await z.file("photos.csv")!.async("string");
    expect(csv).toContain("Replace damaged drywall");
    expect(csv).toContain("Confirmed: water damage at base");
    expect(csv).not.toContain("AI guess");
    expect(csv).toContain("before caption");
    expect(csv.split("\r\n").filter(Boolean)).toHaveLength(3);
    expect(photoIds).toHaveLength(2);
  });

  it("stops adding files beyond the size limit and says so in the manifest", async () => {
    const ctx = await makeTenant();
    const { project } = await seed(ctx);
    const { zip, included, skipped } = await projectPhotoPackage(ctx, project.id, { maxBytes: 10 });
    expect(included).toBe(0);
    expect(skipped).toBe(2);
    const z = await JSZip.loadAsync(zip);
    expect(await z.file("photos.csv")!.async("string")).toContain("package limit");
  });

  it("is tenant-isolated", async () => {
    const ctx = await makeTenant();
    const other = await makeTenant();
    const { project } = await seed(ctx);
    await expect(projectPhotoPackage(other, project.id)).rejects.toMatchObject({ code: "not_found" });
  });
});
