import { describe, it, expect, afterEach } from "vitest";
import sharp from "sharp";
import { eq } from "drizzle-orm";
import { makeTenant } from "../helpers/ctx";
import { db } from "@/server/db";
import { aiUsage, punchItems, scopeItems } from "@/server/db/schema";
import { storage } from "@/server/storage";
import { createArea, createProject } from "@/server/services/projects";
import {
  uploadPhoto, listPhotos, getPhoto, updatePhoto, bulkUpdatePhotos, pairPhotos, unpairPhoto, deletePhoto,
  linkPhotoToScopeItem, unlinkPhotoFromScopeItem, linkPhotoToPunchItem, saveAnnotations, clearAnnotations, getAnnotation,
  suggestPhotoDescription, confirmAiDescription, rejectAiDescription, photoUrls, __setVisionProviderForTests, listLinkableScopeItems,
} from "@/server/services/photos";
import { PROFESSIONAL_CAVEAT } from "@/server/media/description-safety";
import type { OrgContext } from "@/server/context";

let n = 0;
async function img(variant = n++) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="240"><rect width="100%" height="100%" fill="rgb(${(variant * 53) % 255},${(variant * 97) % 255},${(variant * 31) % 255})"/>
    <rect x="${20 + ((variant * 37) % 200)}" y="${(variant * 17) % 120}" width="80" height="90" fill="#fff"/><circle cx="${300 - ((variant * 29) % 200)}" cy="180" r="40" fill="#000"/></svg>`;
  return sharp(Buffer.from(svg)).jpeg({ quality: 90 }).toBuffer();
}
async function setup(ctx?: OrgContext) {
  const c = ctx ?? (await makeTenant());
  const project = await createProject(c, { name: "Photo job" });
  return { ctx: c, project };
}
const ITEM = { trade: "drywall", proposedAction: "Patch drywall", quantityStatus: "missing" } as const;

afterEach(() => __setVisionProviderForTests(undefined));

describe("uploadPhoto", () => {
  it("stores original untouched + derived renditions, idempotent by clientId", async () => {
    const { ctx, project } = await setup();
    const buf = await img();
    const r1 = await uploadPhoto(ctx, { projectId: project.id, clientId: "c-abc-1", phase: "before" }, { buffer: buf });
    expect(r1.created).toBe(true);
    expect(r1.duplicate).toBeNull();
    expect(r1.photo.phase).toBe("before");
    expect((await storage().get(r1.photo.originalKey)).equals(buf)).toBe(true);
    expect(r1.photo.originalKey.startsWith(`org/${ctx.orgId}/photos/`)).toBe(true);
    const r2 = await uploadPhoto(ctx, { projectId: project.id, clientId: "c-abc-1" }, { buffer: buf });
    expect(r2.created).toBe(false);
    expect(r2.photo.id).toBe(r1.photo.id);
    expect(await listPhotos(ctx, project.id)).toHaveLength(1);
    const urls = photoUrls(r1.photo);
    expect(urls.thumb).toMatch(/^\/api\/media\/org\//);
    expect(urls.original).toContain("dl=");
    expect(urls.annotated).toBeNull();
  });

  it("detects exact duplicates within a project, but not across projects", async () => {
    const { ctx, project } = await setup();
    const other = await createProject(ctx, { name: "Other job" });
    const buf = await img();
    const a = await uploadPhoto(ctx, { projectId: project.id, clientId: "x1" }, { buffer: buf });
    const b = await uploadPhoto(ctx, { projectId: project.id, clientId: "x2" }, { buffer: buf });
    expect(b.duplicate).toBe("exact");
    expect(b.photo.id).toBe(a.photo.id);
    expect(b.created).toBe(false);
    const c = await uploadPhoto(ctx, { projectId: other.id }, { buffer: buf });
    expect(c.duplicate).toBeNull();
    expect(c.created).toBe(true);
  });

  it("flags near-duplicates (re-encoded/resized) with duplicateOfId", async () => {
    const { ctx, project } = await setup();
    const buf = await img();
    const a = await uploadPhoto(ctx, { projectId: project.id }, { buffer: buf });
    const similar = await sharp(buf).resize(300).jpeg({ quality: 60 }).toBuffer();
    const b = await uploadPhoto(ctx, { projectId: project.id }, { buffer: similar });
    expect(b.duplicate).toBe("near");
    expect(b.duplicateOfId).toBe(a.photo.id);
    expect(b.photo.duplicateOfId).toBe(a.photo.id);
    const different = await uploadPhoto(ctx, { projectId: project.id }, { buffer: await sharp(buf).flop().toBuffer() });
    expect(different.duplicate).toBeNull();
  });

  it("validates file type, project ownership and area project", async () => {
    const { ctx, project } = await setup();
    await expect(uploadPhoto(ctx, { projectId: project.id }, { buffer: Buffer.from("not an image, just some text") })).rejects.toThrow(/unsupported/i);
    const other = await createProject(ctx, { name: "Other" });
    const otherArea = await createArea(ctx, other.id, { name: "Kitchen" });
    await expect(uploadPhoto(ctx, { projectId: project.id, areaId: otherArea.id }, { buffer: await img() })).rejects.toThrow(/different project/i);
    const viewer = await makeTenant({ role: "viewer" });
    await expect(uploadPhoto(viewer, { projectId: project.id }, { buffer: await img() })).rejects.toThrow(/permission/i);
  });
});

describe("photo tenant isolation", () => {
  it("another org cannot read, list, upload into, edit, annotate, pair, link or delete", async () => {
    const { ctx: a, project } = await setup();
    const b = await makeTenant();
    const bProject = (await setup(b)).project;
    const p = (await uploadPhoto(a, { projectId: project.id }, { buffer: await img() })).photo;
    const bPhoto = (await uploadPhoto(b, { projectId: bProject.id }, { buffer: await img() })).photo;

    await expect(getPhoto(b, p.id)).rejects.toThrow(/not found/i);
    await expect(listPhotos(b, project.id)).rejects.toThrow(/not found/i);
    await expect(uploadPhoto(b, { projectId: project.id }, { buffer: await img() })).rejects.toThrow(/not found/i);
    await expect(updatePhoto(b, p.id, { caption: "hacked" })).rejects.toThrow(/not found/i);
    await expect(bulkUpdatePhotos(b, bProject.id, [p.id], { phase: "after" })).rejects.toThrow(/not found/i);
    await expect(saveAnnotations(b, p.id, [{ type: "rect", x: 0.1, y: 0.1, w: 0.2, h: 0.2, color: "#E5484D", width: 3 }])).rejects.toThrow(/not found/i);
    await expect(getAnnotation(b, p.id)).rejects.toThrow(/not found/i);
    await expect(clearAnnotations(b, p.id)).rejects.toThrow(/not found/i);
    await expect(pairPhotos(b, bPhoto.id, p.id)).rejects.toThrow(/not found/i);
    await expect(pairPhotos(a, p.id, bPhoto.id)).rejects.toThrow(/not found/i);
    await expect(unpairPhoto(b, p.id)).rejects.toThrow(/not found/i);
    await expect(deletePhoto(b, p.id)).rejects.toThrow(/not found/i);
    await expect(suggestPhotoDescription(b, p.id)).rejects.toThrow(/not found/i);

    const [bItem] = await db.insert(scopeItems).values({ ...ITEM, orgId: b.orgId, projectId: bProject.id }).returning();
    await expect(linkPhotoToScopeItem(a, p.id, bItem.id)).rejects.toThrow(/not found/i);
    await expect(linkPhotoToScopeItem(b, p.id, bItem.id)).rejects.toThrow(/not found/i);
    // Area from another org.
    const bArea = await createArea(b, bProject.id, { name: "Bath" });
    await expect(updatePhoto(a, p.id, { areaId: bArea.id })).rejects.toThrow(/not found/i);

    expect((await getPhoto(a, p.id)).photo.caption).toBeNull();
    // Same image uploaded by another org is NOT an exact duplicate there.
    const again = await uploadPhoto(b, { projectId: bProject.id }, { buffer: await storage().get(p.originalKey) });
    expect(again.duplicate).toBeNull();
  });
});

describe("pairing, links, edits, delete", () => {
  it("pairs before/after both directions, re-pairs cleanly, unpairs, rejects cross-project", async () => {
    const { ctx, project } = await setup();
    const [p1, p2, p3] = await Promise.all([img(), img(), img()]).then((bufs) => Promise.all(bufs.map((buffer) => uploadPhoto(ctx, { projectId: project.id }, { buffer }).then((r) => r.photo))));
    const { a, b } = await pairPhotos(ctx, p1.id, p2.id);
    expect(a.pairedPhotoId).toBe(p2.id);
    expect(b.pairedPhotoId).toBe(p1.id);
    expect(new Set([a.phase, b.phase])).toEqual(new Set(["before", "after"]));
    await pairPhotos(ctx, p1.id, p3.id);
    expect((await getPhoto(ctx, p2.id)).photo.pairedPhotoId).toBeNull();
    expect((await getPhoto(ctx, p3.id)).paired?.id).toBe(p1.id);
    await unpairPhoto(ctx, p3.id);
    expect((await getPhoto(ctx, p1.id)).photo.pairedPhotoId).toBeNull();
    await expect(pairPhotos(ctx, p1.id, p1.id)).rejects.toThrow(/itself/i);
    const other = await createProject(ctx, { name: "Other" });
    const q = (await uploadPhoto(ctx, { projectId: other.id }, { buffer: await img() })).photo;
    await expect(pairPhotos(ctx, p1.id, q.id)).rejects.toThrow(/same project/i);
  });

  it("links to scope and punch items in the same project and filters by them", async () => {
    const { ctx, project } = await setup();
    const p = (await uploadPhoto(ctx, { projectId: project.id }, { buffer: await img() })).photo;
    const [item] = await db.insert(scopeItems).values({ ...ITEM, orgId: ctx.orgId, projectId: project.id }).returning();
    const [punch] = await db.insert(punchItems).values({ orgId: ctx.orgId, projectId: project.id, title: "Touch up paint" }).returning();
    expect((await listLinkableScopeItems(ctx, project.id)).map((i) => i.id)).toContain(item.id);
    await linkPhotoToScopeItem(ctx, p.id, item.id);
    await linkPhotoToScopeItem(ctx, p.id, item.id); // idempotent
    await linkPhotoToPunchItem(ctx, p.id, punch.id);
    const d = await getPhoto(ctx, p.id);
    expect(d.scopeItems.map((i) => i.id)).toEqual([item.id]);
    expect(d.punchItems.map((i) => i.id)).toEqual([punch.id]);
    expect(await listPhotos(ctx, project.id, { scopeItemId: item.id })).toHaveLength(1);
    await unlinkPhotoFromScopeItem(ctx, p.id, item.id);
    expect(await listPhotos(ctx, project.id, { scopeItemId: item.id })).toHaveLength(0);
    const other = await createProject(ctx, { name: "Other" });
    const [otherItem] = await db.insert(scopeItems).values({ ...ITEM, orgId: ctx.orgId, projectId: other.id }).returning();
    await expect(linkPhotoToScopeItem(ctx, p.id, otherItem.id)).rejects.toThrow(/same project/i);
  });

  it("updates caption/area/phase, bulk-updates, filters, and deletes with storage cleanup", async () => {
    const { ctx, project } = await setup();
    const area = await createArea(ctx, project.id, { name: "Kitchen" });
    const p1 = (await uploadPhoto(ctx, { projectId: project.id }, { buffer: await img() })).photo;
    const p2 = (await uploadPhoto(ctx, { projectId: project.id }, { buffer: await img() })).photo;
    const u = await updatePhoto(ctx, p1.id, { caption: "  Cracked tile near door ", areaId: area.id, phase: "during" });
    expect(u).toMatchObject({ caption: "Cracked tile near door", areaId: area.id, phase: "during" });
    expect(await bulkUpdatePhotos(ctx, project.id, [p1.id, p2.id], { phase: "after" })).toBe(2);
    expect(await listPhotos(ctx, project.id, { phase: "after" })).toHaveLength(2);
    expect((await listPhotos(ctx, project.id, { areaId: area.id }))[0].areaName).toBe("Kitchen");
    expect(await listPhotos(ctx, project.id, { areaId: "none" })).toHaveLength(1);
    await saveAnnotations(ctx, p1.id, [{ type: "arrow", x1: 0.1, y1: 0.1, x2: 0.4, y2: 0.4, color: "#E5484D", width: 6 }]);
    const ann = (await getAnnotation(ctx, p1.id))!;
    await pairPhotos(ctx, p1.id, p2.id);
    const viewer = { ...ctx, role: "viewer" as const };
    await expect(deletePhoto(viewer, p1.id)).rejects.toThrow(/permission/i);
    await deletePhoto(ctx, p1.id);
    await expect(getPhoto(ctx, p1.id)).rejects.toThrow(/not found/i);
    expect((await getPhoto(ctx, p2.id)).photo.pairedPhotoId).toBeNull();
    for (const k of [p1.originalKey, p1.displayKey, p1.thumbKey, ann.renderedKey!]) await expect(storage().get(k)).rejects.toThrow();
  });
});

describe("annotations", () => {
  it("validates shapes, renders flattened JPEG, replaces and clears", async () => {
    const { ctx, project } = await setup();
    const p = (await uploadPhoto(ctx, { projectId: project.id }, { buffer: await img() })).photo;
    await expect(saveAnnotations(ctx, p.id, [{ type: "rect", x: 0.1, y: 0.1, w: 0.2, h: 0.2, color: "#BADBAD", width: 3 }])).rejects.toThrow();
    const a1 = (await saveAnnotations(ctx, p.id, [{ type: "rect", x: 0.1, y: 0.1, w: 0.2, h: 0.2, color: "#E5484D", width: 3 }]))!;
    const rendered = await storage().get(a1.renderedKey!);
    const meta = await sharp(rendered).metadata();
    expect([meta.width, meta.height]).toEqual([320, 240]);
    expect((await storage().get(p.originalKey)).equals(await storage().get(p.originalKey))).toBe(true);
    const a2 = (await saveAnnotations(ctx, p.id, [{ type: "text", x: 0.5, y: 0.5, text: "Gap", color: "#FFFFFF", size: 36 }]))!;
    expect(a2.id).toBe(a1.id);
    expect(a2.renderedKey).not.toBe(a1.renderedKey);
    await expect(storage().get(a1.renderedKey!)).rejects.toThrow();
    expect((await listPhotos(ctx, project.id))[0].renderedKey).toBe(a2.renderedKey);
    await clearAnnotations(ctx, p.id);
    expect(await getAnnotation(ctx, p.id)).toBeNull();
    await expect(storage().get(a2.renderedKey!)).rejects.toThrow();
  });
});

describe("AI photo description", () => {
  it("refuses when no provider is configured", async () => {
    __setVisionProviderForTests(null);
    const { ctx, project } = await setup();
    const p = (await uploadPhoto(ctx, { projectId: project.id }, { buffer: await img() })).photo;
    await expect(suggestPhotoDescription(ctx, p.id)).rejects.toThrow(/not configured/i);
  });

  it("stores a filtered suggestion via metered(), then confirm / reject", async () => {
    let calls = 0;
    __setVisionProviderForTests({
      id: "fake-vision", paid: false, estimateCostMicros: () => 0,
      describe: async () => { calls++; return { description: "Black mold on drywall below the window. Baseboard is detached.", tags: ["drywall", "mold"], caveats: [] }; },
    });
    const { ctx, project } = await setup();
    const p = (await uploadPhoto(ctx, { projectId: project.id }, { buffer: await img() })).photo;
    const s = await suggestPhotoDescription(ctx, p.id);
    expect(calls).toBe(1);
    expect(s.flagged).toBe(true);
    expect(s.description).not.toMatch(/mold/i);
    expect(s.description).toContain(PROFESSIONAL_CAVEAT);
    expect(s.tags).toEqual(["drywall"]);
    const usage = await db.select().from(aiUsage).where(eq(aiUsage.orgId, ctx.orgId));
    expect(usage.some((u) => u.operation === "describe_photo" && u.status === "ok")).toBe(true);
    let row = (await getPhoto(ctx, p.id)).photo;
    expect(row.aiDescriptionStatus).toBe("suggested");
    expect(row.caption).toBeNull();

    row = await confirmAiDescription(ctx, p.id, "Discoloration on drywall below the window; baseboard detached.");
    expect(row.aiDescriptionStatus).toBe("confirmed");
    expect(row.caption).toBe(row.aiDescription);

    await suggestPhotoDescription(ctx, p.id);
    row = await rejectAiDescription(ctx, p.id);
    expect(row.aiDescriptionStatus).toBe("rejected");
    expect(row.aiDescription).toBeNull();
    expect(row.caption).toContain("Discoloration"); // user caption untouched
    await expect(confirmAiDescription(ctx, p.id)).rejects.toThrow(/no AI suggestion/i);
  });
});
