import { describe, it, expect } from "vitest";
import { randomUUID } from "node:crypto";
import sharp from "sharp";
import { and, eq } from "drizzle-orm";
import { makeTenant } from "../helpers/ctx";
import { pdfPagesText } from "../helpers/pdf-text";
import { db } from "@/server/db";
import { auditEvents, measurements, memberships, users } from "@/server/db/schema";
import { asCapture, type OrgContext } from "@/server/context";
import type { Role } from "@/lib/contracts/domain";
import { createArea, createProject } from "@/server/services/projects";
import { setProjectCrew } from "@/server/services/project-crew";
import { clearAnnotations, getAnnotation, saveAnnotations, uploadPhoto } from "@/server/services/photos";
import { createMeasurement, listMeasurements } from "@/server/services/measurements";
import { listMarkupMeasurements, measurementLineLabel, saveMarkupMeasurement } from "@/server/services/photo-markup";
import { buildSnapshot, createDocument, getRevisionPdf } from "@/server/services/documents";
import { renderDocumentDocx } from "@/server/docx/render";
import { storage } from "@/server/storage";

async function joinAs(owner: OrgContext, role: Role): Promise<OrgContext> {
  const tag = randomUUID().slice(0, 8);
  const [u] = await db.insert(users).values({ email: `pm-${tag}@example.test`, name: `${role} ${tag}`, passwordHash: "x" }).returning();
  await db.insert(memberships).values({ orgId: owner.orgId, userId: u.id, role });
  return { orgId: owner.orgId, userId: u.id, role, plan: owner.plan };
}
let n = 0;
const jpeg = () => sharp({ create: { width: 640, height: 480, channels: 3, background: { r: 90 + (n++ % 100), g: 110, b: 130 } } }).jpeg().toBuffer();

async function setup() {
  const owner = await makeTenant({ plan: "business" });
  const [estimator, tech, viewer] = [await joinAs(owner, "member"), await joinAs(owner, "field_tech"), await joinAs(owner, "viewer")];
  const a = await createProject(owner, { name: "Assigned job" });
  const b = await createProject(owner, { name: "Other job" });
  await setProjectCrew(owner, a.id, [tech.userId]);
  const kitchen = await createArea(owner, a.id, { name: "Kitchen" });
  const photoA = (await uploadPhoto(owner, { projectId: a.id, areaId: kitchen.id }, { buffer: await jpeg() })).photo;
  const photoA2 = (await uploadPhoto(owner, { projectId: a.id }, { buffer: await jpeg() })).photo;
  const photoB = (await uploadPhoto(owner, { projectId: b.id }, { buffer: await jpeg() })).photo;
  return { owner, estimator, tech, viewer, a, b, kitchen, photoA, photoA2, photoB };
}

const FTIN = { mode: "ftin", ft: "12", in: "4", frac: "1/2" } as const;
const dim = (extra: Record<string, unknown> = {}) => ({ type: "dimension", x1: 0.1, y1: 0.5, x2: 0.9, y2: 0.5, color: "#E5484D", width: 6, label: `12' 4 1/2"`, value: FTIN, ...extra });

describe("save a dimension as a measurement", () => {
  it("records the typed value exactly, traced to the photo and its area", async () => {
    const { owner, a, kitchen, photoA } = await setup();
    const m = await saveMarkupMeasurement(owner, photoA.id, { name: "Window width", value: FTIN });
    expect(m).toMatchObject({ projectId: a.id, photoId: photoA.id, areaId: kitchen.id, label: "Window width", unit: "lf", source: "photo", rawText: `12' 4 1/2"`, status: "confirmed" });
    expect(m.value).toBe("12.3750");
    expect(measurementLineLabel(m)).toBe(`12' 4 1/2"`);
    const metric = await saveMarkupMeasurement(owner, photoA.id, { value: { mode: "decimal", value: "3.5", unit: "m" }, status: "approximate" });
    expect(metric).toMatchObject({ label: "Photo dimension", unit: "m", status: "approximate" });
    expect(measurementLineLabel(metric)).toBe("≈ 3.5 m");
    const opts = await listMarkupMeasurements(owner, a.id);
    expect(opts.map((o) => o.label)).toEqual(["≈ 3.5 m", `12' 4 1/2"`]);
    expect(opts[1]).toMatchObject({ id: m.id, name: "Window width", photoId: photoA.id });
    const [ev] = await db.select().from(auditEvents).where(and(eq(auditEvents.orgId, owner.orgId), eq(auditEvents.entityId, m.id)));
    expect(ev.action).toBe("measurement.create");
  });

  it("never accepts a missing or invalid value", async () => {
    const { owner, photoA } = await setup();
    await expect(saveMarkupMeasurement(owner, photoA.id, { value: { mode: "ftin", ft: "", in: "" } })).rejects.toThrow();
    await expect(saveMarkupMeasurement(owner, photoA.id, { value: { mode: "decimal", value: "-3", unit: "m" } })).rejects.toThrow();
    await expect(saveMarkupMeasurement(owner, photoA.id, {} as never)).rejects.toThrow();
  });

  it("another org gets not found (photo, project, measurement photo link)", async () => {
    const { owner, a, photoA } = await setup();
    const other = await makeTenant();
    await expect(saveMarkupMeasurement(other, photoA.id, { value: FTIN })).rejects.toThrow(/not found/i);
    await expect(listMarkupMeasurements(other, a.id)).rejects.toThrow(/not found/i);
    const otherProject = await createProject(other, { name: "Theirs" });
    await expect(createMeasurement(other, otherProject.id, { value: "1", unit: "lf", photoId: photoA.id })).rejects.toThrow(/not found/i);
    expect(await listMeasurements(owner, a.id)).toHaveLength(0);
  });

  it("a photo from another project of the same org can't be linked", async () => {
    const { owner, a, photoB } = await setup();
    await expect(createMeasurement(owner, a.id, { value: "1", unit: "lf", photoId: photoB.id })).rejects.toThrow(/not found/i);
  });

  it("roles: field tech on assigned project yes, unassigned no; estimator yes; viewer never", async () => {
    const { estimator, tech, viewer, photoA, photoB } = await setup();
    const t = await saveMarkupMeasurement(asCapture(tech), photoA.id, { value: { mode: "decimal", value: "48", unit: "in" } });
    expect(t).toMatchObject({ createdBy: tech.userId, unit: "in" });
    await expect(saveMarkupMeasurement(asCapture(tech), photoB.id, { value: FTIN })).rejects.toThrow(/not found/i);
    await expect(saveMarkupMeasurement(tech, photoA.id, { value: FTIN })).rejects.toThrow(/permission/i);
    await expect(saveMarkupMeasurement(asCapture(viewer), photoA.id, { value: FTIN })).rejects.toThrow(/permission/i);
    expect(await saveMarkupMeasurement(estimator, photoA.id, { value: FTIN })).toBeTruthy();
  });
});

describe("saving markup", () => {
  it("renders new shape types, keeps valid measurement links and drops foreign ones", async () => {
    const { owner, photoA, photoB } = await setup();
    const mine = await saveMarkupMeasurement(owner, photoA.id, { value: FTIN });
    const elsewhere = await saveMarkupMeasurement(owner, photoB.id, { value: FTIN });
    const ann = (await saveAnnotations(owner, photoA.id, [
      dim({ measurementId: mine.id }),
      dim({ y1: 0.7, y2: 0.7, measurementId: elsewhere.id }),
      { type: "pen", points: [[0.1, 0.1], [0.2, 0.2], [0.3, 0.1]], color: "#3E8EF7", width: 6 },
      { type: "highlight", points: [[0.1, 0.9], [0.5, 0.9]], color: "#FFE14D", width: 30 },
      { type: "pin", x: 0.5, y: 0.3, color: "#E5484D", size: 46, note: "Water stain" },
    ]))!;
    const shapes = ann.shapes as Record<string, unknown>[];
    expect(shapes[0].measurementId).toBe(mine.id);
    expect(shapes[1].measurementId).toBeNull();
    const out = await storage().get(ann.renderedKey!);
    const meta = await sharp(out).metadata();
    expect([meta.format, meta.width, meta.height]).toEqual(["jpeg", 640, 480]);
  });

  it("field tech marks up any photo on an assigned project, but not someone else's saved markup", async () => {
    const { owner, tech, photoA, photoA2, photoB } = await setup();
    const shape = [{ type: "arrow", x1: 0.1, y1: 0.1, x2: 0.4, y2: 0.4, color: "#E5484D", width: 6 }];
    // The owner's photo, no markup yet: allowed.
    expect(await saveAnnotations(asCapture(tech), photoA.id, shape)).toBeTruthy();
    expect(await saveAnnotations(asCapture(tech), photoA.id, [...shape, { type: "pin", x: 0.5, y: 0.5, color: "#E5484D", size: 46 }])).toBeTruthy();
    // Markup saved by the owner: read-only for the tech.
    await saveAnnotations(owner, photoA2.id, shape);
    await expect(saveAnnotations(asCapture(tech), photoA2.id, [])).rejects.toThrow(/someone else/i);
    await expect(clearAnnotations(asCapture(tech), photoA2.id)).rejects.toThrow(/someone else/i);
    // Unassigned project: not found.
    await expect(saveAnnotations(asCapture(tech), photoB.id, shape)).rejects.toThrow(/not found/i);
    // The owner can still change the tech's markup.
    expect(await saveAnnotations(owner, photoA.id, shape)).toBeTruthy();
    expect(((await getAnnotation(owner, photoA.id))!.shapes as unknown[]).length).toBe(1);
    // …and once the office has saved over it, the tech can't overwrite or clear it any more.
    await expect(saveAnnotations(asCapture(tech), photoA.id, shape)).rejects.toThrow(/someone else/i);
  });

  it("a field tech who TOOK the photo still can't overwrite markup saved by office staff", async () => {
    const { owner, estimator, tech, a } = await setup();
    const mine = (await uploadPhoto(asCapture(tech), { projectId: a.id }, { buffer: await jpeg() })).photo;
    const shape = [{ type: "arrow", x1: 0.1, y1: 0.1, x2: 0.4, y2: 0.4, color: "#E5484D", width: 6 }];
    await saveAnnotations(estimator, mine.id, shape);
    await expect(saveAnnotations(asCapture(tech), mine.id, [...shape, { type: "pin", x: 0.5, y: 0.5, color: "#E5484D", size: 46 }])).rejects.toThrow(/someone else/i);
    await expect(clearAnnotations(asCapture(tech), mine.id)).rejects.toThrow(/someone else/i);
    expect(await getAnnotation(owner, mine.id)).toMatchObject({ createdBy: estimator.userId });
  });
});

describe("documents include the marked-up copy and its legend", () => {
  it("photo package snapshot, PDF and DOCX carry pin notes and dimension labels", async () => {
    const { owner, a, photoA } = await setup();
    const m = await saveMarkupMeasurement(owner, photoA.id, { name: "Window width", value: FTIN });
    await saveAnnotations(owner, photoA.id, [
      dim({ measurementId: m.id }),
      { type: "pin", x: 0.3, y: 0.3, color: "#E5484D", size: 46, note: "Hairline crack" },
      { type: "pin", x: 0.6, y: 0.3, color: "#E5484D", size: 46 },
      { type: "pin", x: 0.7, y: 0.6, color: "#3E8EF7", size: 46, note: "Stain" },
    ]);
    const s = await buildSnapshot(owner, a.id, "photo_package", { includeMeasurements: true }, { number: "PDP-1", revision: 1, title: "P", generatedAt: new Date(0) });
    const p = s.photos.find((x) => x.id === photoA.id)!;
    expect(p.annotated).toBe(true);
    expect(p.markup).toEqual({ pins: [{ n: 1, note: "Hairline crack" }, { n: 3, note: "Stain" }], dimensions: [`12' 4 1/2"`] });
    const sow = await buildSnapshot(owner, a.id, "scope_of_work", { includeMeasurements: true }, { number: "SOW-1", revision: 1, title: "S", generatedAt: new Date(0) });
    expect(JSON.stringify(sow.sections)).toContain(`Window width: 12.375 LF (12' 4 1/2\\", from photo markup)`);

    const { revision } = await createDocument(owner, a.id, { kind: "photo_package", options: { includeMeasurements: true } });
    const pdf = await getRevisionPdf(owner, revision.id);
    const text = (await pdfPagesText(pdf.pdf)).join(" ");
    expect(text).toContain("1. Hairline crack");
    expect(text).toContain("3. Stain");
    expect(text).toContain(`Dimensions: 12' 4 1/2"`);

    const docx = await renderDocumentDocx(s, { status: "draft", snapshotSha256: "x", images: new Map() });
    const JSZip = (await import("jszip")).default;
    const xml = await (await JSZip.loadAsync(docx)).file("word/document.xml")!.async("string");
    expect(xml).toContain("1. Hairline crack");
    expect(xml.replace(/&apos;/g, "'").replace(/&quot;/g, '"')).toContain(`Dimensions: 12' 4 1/2"`);
  });
});

describe("measurement rows", () => {
  it("photo_id is cleared when the photo is deleted (trace kept as text)", async () => {
    const { owner, photoA } = await setup();
    const m = await saveMarkupMeasurement(owner, photoA.id, { value: FTIN });
    const { deletePhoto } = await import("@/server/services/photos");
    await deletePhoto(owner, photoA.id);
    const [row] = await db.select().from(measurements).where(eq(measurements.id, m.id));
    expect(row).toMatchObject({ photoId: null, rawText: `12' 4 1/2"`, source: "photo" });
  });
});
