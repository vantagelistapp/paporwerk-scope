import "server-only";
import { randomUUID } from "node:crypto";
import { and, asc, desc, eq, inArray, isNotNull, isNull, ne, or, sql } from "drizzle-orm";
import { z } from "zod";
import sharp from "sharp";
import { db } from "@/server/db";
import { annotations, areas, measurements, observations, photos, projects, punchItemPhotos, punchItems, scopeItemPhotos, scopeItems, walkthroughs } from "@/server/db/schema";
import type { OrgContext } from "@/server/context";
import { assertOwnCapture, assertRole, effectiveRole } from "@/server/context";
import { inOrg, owned, ownedOrNull } from "@/server/tenancy";
import { audit } from "@/server/audit";
import { forbidden, invalid, limitReached, notFound } from "@/server/errors";
import { env } from "@/server/env";
import { orgKey, signedMediaUrl, storage } from "@/server/storage";
import { metered, paidAiAllowed } from "@/server/ai/metering";
import { assertItemEditable } from "@/server/services/estimates";
import { PHOTO_PHASES } from "@/lib/contracts/domain";
import type { AnnotationShape } from "@/lib/contracts/annotation";
import type { VisionProvider } from "@/lib/contracts/ai";
import { hamming, NEAR_DUPLICATE_MAX_DISTANCE, processImage } from "@/server/media/image";
import { renderAnnotatedJpeg } from "@/server/media/annotate";
import { sanitizeDescriptionResult, sanitizePhotoDescription } from "@/server/media/description-safety";
import { parseAnnotationShapes } from "@/components/photos/annotation-geometry";
import { anthropicVisionFromEnv } from "@/server/ai/providers/anthropic-vision";
import { openaiVisionFromEnv } from "@/server/ai/providers/openai-vision";

export type Photo = typeof photos.$inferSelect;
export type Annotation = typeof annotations.$inferSelect;
export type DuplicateKind = "exact" | "near" | null;

const uuidOpt = z
  .string()
  .uuid()
  .optional()
  .nullable()
  .or(z.literal(""))
  .transform((v) => v || null);

/* ───────────────────────── URLs ───────────────────────── */

export interface PhotoUrls {
  thumb: string;
  display: string;
  /** Exact uploaded bytes, served as a download. */
  original: string;
  /** Flattened annotated JPEG, when annotations exist. */
  annotated: string | null;
}

/**
 * Signed, expiring URLs for a photo's renditions. Call ONLY with a photo row that was loaded
 * through a tenant-checked query. Pass `renderedKey` (from the annotations row) to get the
 * annotated URL; rows from listPhotos()/getPhoto() already include it.
 */
export function photoUrls(photo: Pick<Photo, "id" | "thumbKey" | "displayKey" | "originalKey"> & { renderedKey?: string | null }, ttlSec = 3600): PhotoUrls {
  const ext = photo.originalKey.split(".").pop() ?? "jpg";
  return {
    thumb: signedMediaUrl(photo.thumbKey, { ttlSec }),
    display: signedMediaUrl(photo.displayKey, { ttlSec }),
    original: signedMediaUrl(photo.originalKey, { ttlSec, download: `photo-${photo.id.slice(0, 8)}-original.${ext}` }),
    annotated: photo.renderedKey ? signedMediaUrl(photo.renderedKey, { ttlSec }) : null,
  };
}

/* ───────────────────────── Vision provider ───────────────────────── */

let visionOverride: VisionProvider | null | undefined;
/** Test hook: inject a provider (or null). Pass undefined to restore env-based selection. */
export function __setVisionProviderForTests(p: VisionProvider | null | undefined) {
  visionOverride = p;
}
export function getVisionProvider(): VisionProvider | null {
  if (visionOverride !== undefined) return visionOverride;
  return anthropicVisionFromEnv() ?? openaiVisionFromEnv();
}
export function visionStatus(): { configured: boolean; provider: string | null; reason: string | null } {
  const p = getVisionProvider();
  if (p) return { configured: true, provider: p.id, reason: null };
  const e = env();
  return {
    configured: false,
    provider: null,
    reason:
      e.AI_VISION_PROVIDER === "none"
        ? "AI photo descriptions are turned off for this workspace (no vision provider configured). Captions are always written by you."
        : "An AI vision provider is selected but its API key is missing.",
  };
}

/* ───────────────────────── Upload ───────────────────────── */

export const UploadPhotoInput = z.object({
  projectId: z.string().uuid("Invalid project"),
  areaId: uuidOpt,
  walkthroughId: uuidOpt,
  observationId: uuidOpt,
  phase: z.enum(PHOTO_PHASES).optional().nullable().or(z.literal("")).transform((v) => v || "general"),
  clientId: z
    .string()
    .trim()
    .max(100)
    .regex(/^[A-Za-z0-9._:-]+$/, "Invalid client id")
    .optional()
    .nullable()
    .or(z.literal(""))
    .transform((v) => v || null),
  caption: z.string().trim().max(2000).optional().nullable().transform((v) => v || null),
});

export interface UploadPhotoResult {
  photo: Photo;
  /** "exact": same bytes already in this project (existing photo returned, nothing stored). "near": stored, but visually near-identical to duplicateOfId. */
  duplicate: DuplicateKind;
  duplicateOfId: string | null;
  /** false when the request was an idempotent replay or an exact duplicate. */
  created: boolean;
}

async function assertProjectChild<T extends { projectId: string } | null>(row: T, projectId: string, what: string): Promise<T> {
  if (row && row.projectId !== projectId) throw invalid(`${what} belongs to a different project`);
  return row;
}

export async function uploadPhoto(ctx: OrgContext, input: z.input<typeof UploadPhotoInput>, file: { buffer: Buffer; filename?: string | null }): Promise<UploadPhotoResult> {
  assertRole(ctx, "member");
  const d = UploadPhotoInput.parse(input);
  await owned(ctx, projects, d.projectId, "Project");

  // Idempotency: offline-queue retries carry the same clientId.
  if (d.clientId) {
    const [prior] = await db.select().from(photos).where(inOrg(ctx, photos, eq(photos.clientId, d.clientId))).limit(1);
    if (prior) return { photo: prior, duplicate: null, duplicateOfId: prior.duplicateOfId, created: false };
  }

  await assertProjectChild(await ownedOrNull(ctx, areas, d.areaId, "Area"), d.projectId, "Area");
  await assertProjectChild(await ownedOrNull(ctx, walkthroughs, d.walkthroughId, "Walkthrough"), d.projectId, "Walkthrough");
  await assertProjectChild(await ownedOrNull(ctx, observations, d.observationId, "Observation"), d.projectId, "Observation");

  const maxBytes = env().MAX_UPLOAD_MB * 1024 * 1024;
  if (!file.buffer?.length) throw invalid("The file is empty");
  if (file.buffer.length > maxBytes) throw invalid(`Photo is larger than ${env().MAX_UPLOAD_MB} MB`);

  const img = await processImage(file.buffer);

  const [exact] = await db
    .select()
    .from(photos)
    .where(inOrg(ctx, photos, eq(photos.projectId, d.projectId), eq(photos.sha256, img.sha256)))
    .orderBy(asc(photos.createdAt))
    .limit(1);
  if (exact) {
    await audit(ctx, "photo.duplicate_skipped", { type: "photo", id: exact.id }, { projectId: d.projectId, clientId: d.clientId });
    return { photo: exact, duplicate: "exact", duplicateOfId: exact.id, created: false };
  }

  const candidates = await db
    .select({ id: photos.id, dhash: photos.dhash })
    .from(photos)
    .where(inOrg(ctx, photos, eq(photos.projectId, d.projectId), isNotNull(photos.dhash)));
  let near: { id: string; dist: number } | null = null;
  for (const c of candidates) {
    const dist = hamming(img.dhash, c.dhash!);
    if (dist <= NEAR_DUPLICATE_MAX_DISTANCE && (!near || dist < near.dist)) near = { id: c.id, dist };
  }

  const id = randomUUID();
  const keys = {
    originalKey: orgKey(ctx.orgId, "photos", `${id}-original.${img.ext}`),
    displayKey: orgKey(ctx.orgId, "photos", `${id}-display.jpg`),
    thumbKey: orgKey(ctx.orgId, "photos", `${id}-thumb.jpg`),
  };
  const st = storage();
  await Promise.all([st.put(keys.originalKey, file.buffer, img.mime), st.put(keys.displayKey, img.display.buffer, "image/jpeg"), st.put(keys.thumbKey, img.thumb.buffer, "image/jpeg")]);

  try {
    const photo = await db.transaction(async (tx) => {
      const [p] = await tx
        .insert(photos)
        .values({
          id,
          orgId: ctx.orgId,
          projectId: d.projectId,
          walkthroughId: d.walkthroughId,
          areaId: d.areaId,
          observationId: d.observationId,
          clientId: d.clientId,
          ...keys,
          mimeType: img.mime,
          width: img.width,
          height: img.height,
          sizeBytes: img.sizeBytes,
          sha256: img.sha256,
          dhash: img.dhash,
          duplicateOfId: near?.id ?? null,
          takenAt: img.takenAt,
          caption: d.caption,
          phase: d.phase,
          createdBy: ctx.userId,
        })
        .returning();
      await audit(ctx, "photo.upload", { type: "photo", id }, { projectId: d.projectId, sizeBytes: img.sizeBytes, nearDuplicateOf: near?.id ?? null }, tx);
      return p;
    });
    await db.update(projects).set({ updatedAt: new Date() }).where(inOrg(ctx, projects, eq(projects.id, d.projectId)));
    return { photo, duplicate: near ? "near" : null, duplicateOfId: near?.id ?? null, created: true };
  } catch (e) {
    await Promise.allSettled(Object.values(keys).map((k) => st.delete(k)));
    // Lost a race with a concurrent retry of the same clientId → return the winner.
    if (d.clientId) {
      const [prior] = await db.select().from(photos).where(inOrg(ctx, photos, eq(photos.clientId, d.clientId))).limit(1);
      if (prior) return { photo: prior, duplicate: null, duplicateOfId: prior.duplicateOfId, created: false };
    }
    throw e;
  }
}

/* ───────────────────────── Read ───────────────────────── */

export const PhotoFilters = z.object({
  areaId: z.union([z.string().uuid(), z.literal("none")]).optional().nullable(),
  phase: z.enum(PHOTO_PHASES).optional().nullable(),
  walkthroughId: z.string().uuid().optional().nullable(),
  observationId: z.string().uuid().optional().nullable(),
  scopeItemId: z.string().uuid().optional().nullable(),
  punchItemId: z.string().uuid().optional().nullable(),
});
export type PhotoListItem = Photo & { areaName: string | null; renderedKey: string | null };

export async function listPhotos(ctx: OrgContext, projectId: string, filters: z.input<typeof PhotoFilters> = {}): Promise<PhotoListItem[]> {
  await owned(ctx, projects, projectId, "Project");
  const f = PhotoFilters.parse(filters);
  const conds = [
    eq(photos.projectId, projectId),
    f.areaId === "none" ? isNull(photos.areaId) : f.areaId ? eq(photos.areaId, f.areaId) : undefined,
    f.phase ? eq(photos.phase, f.phase) : undefined,
    f.walkthroughId ? eq(photos.walkthroughId, f.walkthroughId) : undefined,
    f.observationId ? eq(photos.observationId, f.observationId) : undefined,
    f.scopeItemId
      ? inArray(photos.id, db.select({ id: scopeItemPhotos.photoId }).from(scopeItemPhotos).where(and(eq(scopeItemPhotos.orgId, ctx.orgId), eq(scopeItemPhotos.scopeItemId, f.scopeItemId))))
      : undefined,
    f.punchItemId
      ? inArray(photos.id, db.select({ id: punchItemPhotos.photoId }).from(punchItemPhotos).where(and(eq(punchItemPhotos.orgId, ctx.orgId), eq(punchItemPhotos.punchItemId, f.punchItemId))))
      : undefined,
  ];
  const rows = await db
    .select({ p: photos, areaName: areas.name, renderedKey: annotations.renderedKey })
    .from(photos)
    .leftJoin(areas, and(eq(areas.id, photos.areaId), eq(areas.orgId, ctx.orgId)))
    .leftJoin(annotations, and(eq(annotations.photoId, photos.id), eq(annotations.orgId, ctx.orgId)))
    .where(inOrg(ctx, photos, ...conds))
    .orderBy(asc(sql`coalesce(${photos.takenAt}, ${photos.capturedAt})`), asc(photos.createdAt));
  return rows.map((r) => ({ ...r.p, areaName: r.areaName, renderedKey: r.renderedKey }));
}

export interface PhotoDetail {
  photo: Photo;
  area: typeof areas.$inferSelect | null;
  annotation: Annotation | null;
  paired: Photo | null;
  duplicateOf: Photo | null;
  scopeItems: { id: string; proposedAction: string; locationLabel: string | null; trade: string }[];
  punchItems: { id: string; title: string; status: string }[];
}

export async function getPhoto(ctx: OrgContext, id: string): Promise<PhotoDetail> {
  const photo = await owned(ctx, photos, id, "Photo");
  const [area, [annotation], paired, duplicateOf, linkedScope, linkedPunch] = await Promise.all([
    photo.areaId ? db.select().from(areas).where(inOrg(ctx, areas, eq(areas.id, photo.areaId))).then((r) => r[0] ?? null) : Promise.resolve(null),
    db.select().from(annotations).where(inOrg(ctx, annotations, eq(annotations.photoId, id))).limit(1),
    photo.pairedPhotoId ? db.select().from(photos).where(inOrg(ctx, photos, eq(photos.id, photo.pairedPhotoId))).then((r) => r[0] ?? null) : Promise.resolve(null),
    photo.duplicateOfId ? db.select().from(photos).where(inOrg(ctx, photos, eq(photos.id, photo.duplicateOfId))).then((r) => r[0] ?? null) : Promise.resolve(null),
    db
      .select({ id: scopeItems.id, proposedAction: scopeItems.proposedAction, locationLabel: scopeItems.locationLabel, trade: scopeItems.trade })
      .from(scopeItemPhotos)
      .innerJoin(scopeItems, and(eq(scopeItems.id, scopeItemPhotos.scopeItemId), eq(scopeItems.orgId, ctx.orgId)))
      .where(and(eq(scopeItemPhotos.orgId, ctx.orgId), eq(scopeItemPhotos.photoId, id)))
      .orderBy(asc(scopeItems.sortOrder)),
    db
      .select({ id: punchItems.id, title: punchItems.title, status: punchItems.status })
      .from(punchItemPhotos)
      .innerJoin(punchItems, and(eq(punchItems.id, punchItemPhotos.punchItemId), eq(punchItems.orgId, ctx.orgId)))
      .where(and(eq(punchItemPhotos.orgId, ctx.orgId), eq(punchItemPhotos.photoId, id)))
      .orderBy(asc(punchItems.sortOrder)),
  ]);
  return { photo, area, annotation: annotation ?? null, paired, duplicateOf, scopeItems: linkedScope, punchItems: linkedPunch };
}

/** Project scope items (main scope + change orders) for the link picker. Queries scope_items directly. */
export async function listLinkableScopeItems(ctx: OrgContext, projectId: string) {
  await owned(ctx, projects, projectId, "Project");
  return db
    .select({ id: scopeItems.id, proposedAction: scopeItems.proposedAction, locationLabel: scopeItems.locationLabel, trade: scopeItems.trade, changeOrderId: scopeItems.changeOrderId })
    .from(scopeItems)
    .where(inOrg(ctx, scopeItems, eq(scopeItems.projectId, projectId), ne(scopeItems.status, "excluded")))
    .orderBy(asc(scopeItems.sortOrder), asc(scopeItems.createdAt))
    .limit(500);
}
export async function listLinkablePunchItems(ctx: OrgContext, projectId: string) {
  await owned(ctx, projects, projectId, "Project");
  return db
    .select({ id: punchItems.id, title: punchItems.title, status: punchItems.status })
    .from(punchItems)
    .where(inOrg(ctx, punchItems, eq(punchItems.projectId, projectId)))
    .orderBy(asc(punchItems.sortOrder), asc(punchItems.createdAt))
    .limit(500);
}

/* ───────────────────────── Update ───────────────────────── */

export const UpdatePhotoInput = z.object({
  caption: z.string().trim().max(2000).optional().nullable().transform((v) => (v === undefined ? undefined : v || null)),
  areaId: uuidOpt.optional(),
  phase: z.enum(PHOTO_PHASES).optional(),
});

export async function updatePhoto(ctx: OrgContext, id: string, input: z.input<typeof UpdatePhotoInput>): Promise<Photo> {
  assertRole(ctx, "member");
  const cur = await owned(ctx, photos, id, "Photo");
  assertOwnCapture(ctx, cur.createdBy, "photos");
  const d = UpdatePhotoInput.parse(input);
  const set: Partial<typeof photos.$inferInsert> = {};
  if (d.caption !== undefined) set.caption = d.caption;
  if (d.phase !== undefined) set.phase = d.phase;
  if (d.areaId !== undefined) {
    await assertProjectChild(await ownedOrNull(ctx, areas, d.areaId, "Area"), cur.projectId, "Area");
    set.areaId = d.areaId;
  }
  if (!Object.keys(set).length) return cur;
  const [p] = await db.update(photos).set(set).where(inOrg(ctx, photos, eq(photos.id, id))).returning();
  await audit(ctx, "photo.update", { type: "photo", id }, { projectId: cur.projectId, fields: Object.keys(set) });
  return p;
}

export async function bulkUpdatePhotos(ctx: OrgContext, projectId: string, ids: string[], input: { areaId?: string | null; phase?: string }): Promise<number> {
  assertRole(ctx, "member");
  await owned(ctx, projects, projectId, "Project");
  const list = z.array(z.string().uuid()).min(1).max(500).parse([...new Set(ids)]);
  const d = UpdatePhotoInput.pick({ areaId: true, phase: true }).parse(input);
  const set: Partial<typeof photos.$inferInsert> = {};
  if (d.phase !== undefined) set.phase = d.phase;
  if (d.areaId !== undefined) {
    await assertProjectChild(await ownedOrNull(ctx, areas, d.areaId, "Area"), projectId, "Area");
    set.areaId = d.areaId;
  }
  if (!Object.keys(set).length) return 0;
  const rows = await db
    .update(photos)
    .set(set)
    .where(inOrg(ctx, photos, eq(photos.projectId, projectId), inArray(photos.id, list)))
    .returning({ id: photos.id });
  if (rows.length !== list.length) {
    // Some ids were foreign or from another project; the update above already ignored them.
    if (!rows.length) throw notFound("Photo");
  }
  await audit(ctx, "photo.bulk_update", { type: "project", id: projectId }, { projectId, count: rows.length, fields: Object.keys(set) });
  return rows.length;
}

/* ───────────────────────── Before ↔ after pairing ───────────────────────── */

export async function pairPhotos(ctx: OrgContext, photoId: string, otherId: string): Promise<{ a: Photo; b: Photo }> {
  assertRole(ctx, "member");
  if (photoId === otherId) throw invalid("A photo cannot be paired with itself");
  const a = await owned(ctx, photos, photoId, "Photo");
  const b = await owned(ctx, photos, otherId, "Photo");
  if (a.projectId !== b.projectId) throw invalid("Photos must be in the same project to pair");
  return db.transaction(async (tx) => {
    // Break any existing pairings involving either photo (both directions).
    await tx
      .update(photos)
      .set({ pairedPhotoId: null })
      .where(inOrg(ctx, photos, or(inArray(photos.id, [a.id, b.id]), inArray(photos.pairedPhotoId, [a.id, b.id]))));
    // Sensible phases: if neither is marked, the older one is "before".
    let phaseA = a.phase;
    let phaseB = b.phase;
    if (phaseA === "general" && phaseB === "general") {
      const ta = (a.takenAt ?? a.capturedAt).getTime();
      const tb = (b.takenAt ?? b.capturedAt).getTime();
      [phaseA, phaseB] = ta <= tb ? ["before", "after"] : ["after", "before"];
    }
    const [na] = await tx.update(photos).set({ pairedPhotoId: b.id, phase: phaseA }).where(inOrg(ctx, photos, eq(photos.id, a.id))).returning();
    const [nb] = await tx.update(photos).set({ pairedPhotoId: a.id, phase: phaseB }).where(inOrg(ctx, photos, eq(photos.id, b.id))).returning();
    await audit(ctx, "photo.pair", { type: "photo", id: a.id }, { projectId: a.projectId, pairedPhotoId: b.id }, tx);
    return { a: na, b: nb };
  });
}

export async function unpairPhoto(ctx: OrgContext, photoId: string): Promise<void> {
  assertRole(ctx, "member");
  const a = await owned(ctx, photos, photoId, "Photo");
  await db
    .update(photos)
    .set({ pairedPhotoId: null })
    .where(inOrg(ctx, photos, or(eq(photos.id, a.id), eq(photos.pairedPhotoId, a.id))));
  await audit(ctx, "photo.unpair", { type: "photo", id: a.id }, { projectId: a.projectId, previous: a.pairedPhotoId });
}

/* ───────────────────────── Links to scope / punch items ───────────────────────── */

async function sameProject(ctx: OrgContext, photoId: string, other: { projectId: string }) {
  const p = await owned(ctx, photos, photoId, "Photo");
  if (p.projectId !== other.projectId) throw invalid("Photo and item must be in the same project");
  return p;
}

export async function linkPhotoToScopeItem(ctx: OrgContext, photoId: string, scopeItemId: string): Promise<void> {
  assertRole(ctx, "member");
  const item = await owned(ctx, scopeItems, scopeItemId, "Scope item");
  await assertItemEditable(ctx, item);
  const p = await sameProject(ctx, photoId, item);
  await db.insert(scopeItemPhotos).values({ orgId: ctx.orgId, photoId: p.id, scopeItemId: item.id }).onConflictDoNothing();
  await audit(ctx, "photo.link_scope_item", { type: "photo", id: p.id }, { projectId: p.projectId, scopeItemId });
}
export async function unlinkPhotoFromScopeItem(ctx: OrgContext, photoId: string, scopeItemId: string): Promise<void> {
  assertRole(ctx, "member");
  const p = await owned(ctx, photos, photoId, "Photo");
  const item = await ownedOrNull(ctx, scopeItems, scopeItemId, "Scope item");
  if (item) await assertItemEditable(ctx, item);
  await db.delete(scopeItemPhotos).where(and(eq(scopeItemPhotos.orgId, ctx.orgId), eq(scopeItemPhotos.photoId, p.id), eq(scopeItemPhotos.scopeItemId, scopeItemId)));
  await audit(ctx, "photo.unlink_scope_item", { type: "photo", id: p.id }, { projectId: p.projectId, scopeItemId });
}
export async function linkPhotoToPunchItem(ctx: OrgContext, photoId: string, punchItemId: string): Promise<void> {
  assertRole(ctx, "member");
  const item = await owned(ctx, punchItems, punchItemId, "Punch item");
  const p = await sameProject(ctx, photoId, item);
  await db.insert(punchItemPhotos).values({ orgId: ctx.orgId, photoId: p.id, punchItemId: item.id }).onConflictDoNothing();
  await audit(ctx, "photo.link_punch_item", { type: "photo", id: p.id }, { projectId: p.projectId, punchItemId });
}
export async function unlinkPhotoFromPunchItem(ctx: OrgContext, photoId: string, punchItemId: string): Promise<void> {
  assertRole(ctx, "member");
  const p = await owned(ctx, photos, photoId, "Photo");
  await db.delete(punchItemPhotos).where(and(eq(punchItemPhotos.orgId, ctx.orgId), eq(punchItemPhotos.photoId, p.id), eq(punchItemPhotos.punchItemId, punchItemId)));
  await audit(ctx, "photo.unlink_punch_item", { type: "photo", id: p.id }, { projectId: p.projectId, punchItemId });
}

/* ───────────────────────── Delete ───────────────────────── */

export async function deletePhoto(ctx: OrgContext, id: string): Promise<{ projectId: string }> {
  assertRole(ctx, "member");
  const p = await owned(ctx, photos, id, "Photo");
  const [ann] = await db.select().from(annotations).where(inOrg(ctx, annotations, eq(annotations.photoId, id))).limit(1);
  await db.transaction(async (tx) => {
    await tx.update(photos).set({ pairedPhotoId: null }).where(inOrg(ctx, photos, eq(photos.pairedPhotoId, id)));
    await tx.update(photos).set({ duplicateOfId: null }).where(inOrg(ctx, photos, eq(photos.duplicateOfId, id)));
    await tx.delete(photos).where(inOrg(ctx, photos, eq(photos.id, id))); // cascades annotations + link rows
    await audit(ctx, "photo.delete", { type: "photo", id }, { projectId: p.projectId, sha256: p.sha256, caption: p.caption }, tx);
  });
  const keys = [p.originalKey, p.displayKey, p.thumbKey, ann?.renderedKey].filter((k): k is string => !!k);
  const results = await Promise.allSettled(keys.map((k) => storage().delete(k)));
  results.forEach((r, i) => r.status === "rejected" && console.error("photo.delete: storage cleanup failed", keys[i], r.reason));
  return { projectId: p.projectId };
}

/* ───────────────────────── Annotations ───────────────────────── */

export async function getAnnotation(ctx: OrgContext, photoId: string): Promise<Annotation | null> {
  await owned(ctx, photos, photoId, "Photo");
  const [a] = await db.select().from(annotations).where(inOrg(ctx, annotations, eq(annotations.photoId, photoId))).limit(1);
  return a ?? null;
}

/**
 * Field techs may mark up any photo on a project they're assigned to (tenancy already hides the
 * others), but never overwrite or remove markup someone else saved — even on a photo they took
 * (annotations.created_by = whoever saved the markup last). Everyone else with capture access may
 * edit any markup.
 */
function assertMayMarkUp(ctx: OrgContext, existing: Annotation | undefined) {
  if (effectiveRole(ctx) !== "field_tech") return;
  if (existing && existing.createdBy !== ctx.userId) {
    throw forbidden("This photo's markup was saved by someone else. Field techs can only change their own markup.");
  }
}

/** Measurement links in shapes that don't belong to the photo's project are dropped (label kept). */
async function keepValidMeasurementLinks(ctx: OrgContext, projectId: string, shapes: AnnotationShape[]): Promise<AnnotationShape[]> {
  const ids = [...new Set(shapes.flatMap((s) => (s.type === "dimension" && s.measurementId ? [s.measurementId] : [])))];
  if (!ids.length) return shapes;
  const rows = await db
    .select({ id: measurements.id })
    .from(measurements)
    .where(inOrg(ctx, measurements, inArray(measurements.id, ids), eq(measurements.projectId, projectId)));
  const ok = new Set(rows.map((r) => r.id));
  return shapes.map((s) => (s.type === "dimension" && s.measurementId && !ok.has(s.measurementId) ? { ...s, measurementId: null } : s));
}

/** Validate and save shapes, then render a flattened JPEG (renderedKey). Empty list clears. */
export async function saveAnnotations(ctx: OrgContext, photoId: string, shapesInput: unknown): Promise<Annotation | null> {
  assertRole(ctx, "member");
  const p = await owned(ctx, photos, photoId, "Photo");
  const [prev] = await db.select().from(annotations).where(inOrg(ctx, annotations, eq(annotations.photoId, photoId))).limit(1);
  assertMayMarkUp(ctx, prev);
  let shapes: AnnotationShape[] = parseAnnotationShapes(shapesInput);
  if (!shapes.length) {
    await clearAnnotations(ctx, photoId);
    return null;
  }
  shapes = await keepValidMeasurementLinks(ctx, p.projectId, shapes);
  const display = await storage().get(p.displayKey);
  const rendered = await renderAnnotatedJpeg(display, shapes);
  const renderedKey = orgKey(ctx.orgId, "photos", `${p.id}-annotated-${Date.now().toString(36)}.jpg`);
  await storage().put(renderedKey, rendered.buffer, "image/jpeg");
  const [row] = await db
    .insert(annotations)
    .values({ orgId: ctx.orgId, photoId, shapes, renderedKey, createdBy: ctx.userId })
    .onConflictDoUpdate({ target: annotations.photoId, set: { shapes, renderedKey, createdBy: ctx.userId, updatedAt: new Date() }, setWhere: eq(annotations.orgId, ctx.orgId) })
    .returning();
  if (!row) {
    await storage().delete(renderedKey);
    throw notFound("Photo");
  }
  if (prev?.renderedKey && prev.renderedKey !== renderedKey) await storage().delete(prev.renderedKey).catch(() => undefined);
  const counts: Record<string, number> = {};
  for (const sh of shapes) counts[sh.type] = (counts[sh.type] ?? 0) + 1;
  await audit(ctx, "photo.annotate", { type: "photo", id: photoId }, { projectId: p.projectId, shapes: shapes.length, types: counts });
  return row;
}

export async function clearAnnotations(ctx: OrgContext, photoId: string): Promise<void> {
  assertRole(ctx, "member");
  const p = await owned(ctx, photos, photoId, "Photo");
  const [existing] = await db.select().from(annotations).where(inOrg(ctx, annotations, eq(annotations.photoId, photoId))).limit(1);
  assertMayMarkUp(ctx, existing);
  const [prev] = await db.delete(annotations).where(inOrg(ctx, annotations, eq(annotations.photoId, photoId))).returning();
  if (prev?.renderedKey) await storage().delete(prev.renderedKey).catch(() => undefined);
  if (prev) await audit(ctx, "photo.annotations_clear", { type: "photo", id: photoId }, { projectId: p.projectId });
}

/* ───────────────────────── AI description (suggestion only) ───────────────────────── */

export interface SuggestedDescription {
  description: string;
  tags: string[];
  caveats: string[];
  /** true when the safety filter rewrote risky language. */
  flagged: boolean;
}

export async function suggestPhotoDescription(ctx: OrgContext, photoId: string): Promise<SuggestedDescription> {
  assertRole(ctx, "member");
  const p = await owned(ctx, photos, photoId, "Photo");
  const provider = getVisionProvider();
  if (!provider) throw invalid("AI photo descriptions are not configured for this workspace.");
  if (provider.paid) {
    // shared paid-AI gate (kill switch, org opt-in, caps) before any image work; metered() re-checks it
    const gate = await paidAiAllowed(ctx, { estimateMicros: provider.estimateCostMicros() });
    if (!gate.allowed) throw limitReached(gate.reason ?? "AI photo descriptions are not available.");
  }
  const area = p.areaId ? (await db.select({ name: areas.name }).from(areas).where(inOrg(ctx, areas, eq(areas.id, p.areaId))).limit(1))[0] : undefined;
  const display = await storage().get(p.displayKey);
  // Provider-friendly size (cost scales with pixels).
  const img = await sharp(display).resize(1568, 1568, { fit: "inside", withoutEnlargement: true }).jpeg({ quality: 80 }).toBuffer();
  const raw = await metered(ctx, { provider, operation: "describe_photo", estimateMicros: provider.estimateCostMicros(), units: "1" }, () =>
    provider.describe(img, "image/jpeg", { location: area?.name }),
  );
  const safe = sanitizeDescriptionResult(raw);
  await db
    .update(photos)
    .set({ aiDescription: safe.description, aiDescriptionStatus: "suggested" })
    .where(inOrg(ctx, photos, eq(photos.id, photoId)));
  await audit(ctx, "photo.ai_describe", { type: "photo", id: photoId }, { projectId: p.projectId, provider: provider.id, flagged: safe.flagged });
  return { description: safe.description, tags: safe.tags, caveats: safe.caveats, flagged: safe.flagged };
}

/**
 * User confirms the AI suggestion (optionally after editing). Edited text is the user's own
 * words; it still passes the safety filter so hazard language can't slip into documents via
 * a one-click confirm. By default the confirmed text is copied into an empty caption.
 */
export async function confirmAiDescription(ctx: OrgContext, id: string, editedText?: string | null, opts: { copyToCaption?: boolean } = {}): Promise<Photo> {
  assertRole(ctx, "member");
  const p = await owned(ctx, photos, id, "Photo");
  if (p.aiDescriptionStatus === "none" || p.aiDescriptionStatus === "rejected" || !p.aiDescription) throw invalid("There is no AI suggestion to confirm");
  const text = editedText != null && editedText.trim() ? sanitizePhotoDescription(z.string().trim().max(2000).parse(editedText)).text : p.aiDescription;
  const copy = opts.copyToCaption ?? !p.caption;
  const [row] = await db
    .update(photos)
    .set({ aiDescription: text, aiDescriptionStatus: "confirmed", ...(copy ? { caption: text } : {}) })
    .where(inOrg(ctx, photos, eq(photos.id, id)))
    .returning();
  await audit(ctx, "photo.ai_confirm", { type: "photo", id }, { projectId: p.projectId, edited: text !== p.aiDescription, copiedToCaption: copy });
  return row;
}

export async function rejectAiDescription(ctx: OrgContext, id: string): Promise<Photo> {
  assertRole(ctx, "member");
  const p = await owned(ctx, photos, id, "Photo");
  const [row] = await db.update(photos).set({ aiDescription: null, aiDescriptionStatus: "rejected" }).where(inOrg(ctx, photos, eq(photos.id, id))).returning();
  await audit(ctx, "photo.ai_reject", { type: "photo", id }, { projectId: p.projectId });
  return row;
}

/* ───────────────────────── Summary helpers ───────────────────────── */

export async function photoCounts(ctx: OrgContext, projectId: string) {
  await owned(ctx, projects, projectId, "Project");
  const rows = await db
    .select({ phase: photos.phase, n: sql<number>`count(*)`.mapWith(Number) })
    .from(photos)
    .where(inOrg(ctx, photos, eq(photos.projectId, projectId)))
    .groupBy(photos.phase)
    .orderBy(desc(sql`count(*)`));
  return Object.fromEntries(rows.map((r) => [r.phase, r.n])) as Record<string, number>;
}
