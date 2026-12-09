import "server-only";
import { and, asc, eq, inArray, isNull, max, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/server/db";
import { areas, changeOrders, measurements, observations, photos, projects, scopeItemPhotos, scopeItems, templates, transcripts, users, memberships } from "@/server/db/schema";
import type { OrgContext } from "@/server/context";
import { assertRole } from "@/server/context";
import { inOrg, owned, ownedOrNull } from "@/server/tenancy";
import { invalid, limitReached, notFound } from "@/server/errors";
import { audit } from "@/server/audit";
import { touchProject } from "@/server/services/projects";
import { photoUrls } from "@/server/services/photos";
import { PRIORITIES, QUANTITY_STATUSES, SCOPE_CATEGORIES, SCOPE_STATUSES, TRADES } from "@/lib/contracts/domain";
import type { ReviewFlag, ReviewFlagCode, TraceRef } from "@/lib/contracts/trace";
import type { TranscriptSegment } from "@/lib/contracts/ai";
import { asFlags, flagsAfterConfirm, resolveFlagsForPatch } from "@/lib/scope/review";
import { isDecimalString } from "@/lib/calc/decimal";
import { planFor } from "@/lib/plans";
import { assertItemEditable } from "@/server/services/estimates";

export type ScopeItem = typeof scopeItems.$inferSelect;

/* ─────────── Input schemas ─────────── */

const text = (maxLen = 4000) => z.string().trim().max(maxLen).nullable().optional().transform((v) => (v === undefined ? undefined : v ? v : null));
const uuidOrNull = z.string().uuid().nullable().optional().or(z.literal("").transform(() => null));
const quantity = z
  .union([z.string(), z.number(), z.null()])
  .optional()
  .transform((v, c) => {
    if (v === undefined) return undefined;
    if (v === null || v === "") return null;
    const s = String(v).trim().replace(/,/g, "");
    if (!isDecimalString(s) || s.startsWith("-")) {
      c.addIssue({ code: "custom", message: "Quantity must be a non-negative number" });
      return z.NEVER;
    }
    return s;
  });

/** Every user-editable scope field (pricing fields are owned by the estimates service). */
export const ScopeItemFields = z.object({
  areaId: uuidOrNull,
  locationLabel: text(160),
  trade: z.enum(TRADES).optional(),
  category: z.enum(SCOPE_CATEGORIES).nullable().optional().or(z.literal("").transform(() => null)),
  existingCondition: text(),
  requestedWork: text(),
  proposedAction: z.string().trim().min(1, "Describe the work").max(1000).optional(),
  quantity,
  unit: text(40),
  quantityStatus: z.enum(QUANTITY_STATUSES).optional(),
  quantityNote: text(1000),
  materialSpec: text(),
  laborDescription: text(),
  exclusions: text(),
  assumptions: text(),
  dependencies: text(),
  notes: text(),
  priority: z.enum(PRIORITIES).optional(),
  status: z.enum(SCOPE_STATUSES).optional(),
  sequence: z.coerce.number().int().min(0).max(100000).optional(),
});
export type ScopeItemPatch = z.input<typeof ScopeItemFields>;
export const ScopeItemCreate = ScopeItemFields.extend({
  proposedAction: z.string().trim().min(1, "Describe the work").max(1000),
  changeOrderId: z.string().uuid().nullable().optional(),
  note: z.string().trim().max(500).optional(),
});

export const ScopeItemFilters = z.object({
  areaId: z.string().uuid().nullable().optional(),
  trade: z.enum(TRADES).optional(),
  status: z.enum(SCOPE_STATUSES).optional(),
  needsReview: z.boolean().optional(),
  /** default: base scope only (changeOrderId IS NULL); "any" = all; uuid = that change order */
  changeOrderId: z.union([z.string().uuid(), z.literal("any"), z.null()]).optional(),
});

async function projectOf(ctx: OrgContext, projectId: string) {
  return owned(ctx, projects, projectId, "Project");
}

async function areaInProject(ctx: OrgContext, areaId: string | null | undefined, projectId: string) {
  if (!areaId) return null;
  const a = await owned(ctx, areas, areaId, "Area");
  if (a.projectId !== projectId) throw notFound("Area");
  return a;
}

/* ─────────── List ─────────── */

export interface ScopeItemRow {
  item: ScopeItem;
  areaName: string | null;
  photoCount: number;
  photos: { id: string; thumbUrl: string }[];
  flags: ReviewFlag[];
}

export async function listScopeItems(ctx: OrgContext, projectId: string, filtersIn: z.input<typeof ScopeItemFilters> = {}): Promise<ScopeItemRow[]> {
  await projectOf(ctx, projectId);
  const f = ScopeItemFilters.parse(filtersIn);
  const conds: (SQL | undefined)[] = [eq(scopeItems.projectId, projectId)];
  if (f.areaId !== undefined) conds.push(f.areaId === null ? isNull(scopeItems.areaId) : eq(scopeItems.areaId, f.areaId));
  if (f.trade) conds.push(eq(scopeItems.trade, f.trade));
  if (f.status) conds.push(eq(scopeItems.status, f.status));
  if (f.needsReview !== undefined) conds.push(eq(scopeItems.needsReview, f.needsReview));
  if (f.changeOrderId === undefined || f.changeOrderId === null) conds.push(isNull(scopeItems.changeOrderId));
  else if (f.changeOrderId !== "any") conds.push(eq(scopeItems.changeOrderId, f.changeOrderId));
  const rows = await db
    .select({ item: scopeItems, areaName: areas.name })
    .from(scopeItems)
    .leftJoin(areas, and(eq(areas.id, scopeItems.areaId), eq(areas.orgId, ctx.orgId)))
    .where(inOrg(ctx, scopeItems, ...conds))
    .orderBy(asc(scopeItems.sortOrder), asc(scopeItems.createdAt));
  const ids = rows.map((r) => r.item.id);
  const linked = ids.length
    ? await db
        .select({ scopeItemId: scopeItemPhotos.scopeItemId, p: photos })
        .from(scopeItemPhotos)
        .innerJoin(photos, and(eq(photos.id, scopeItemPhotos.photoId), eq(photos.orgId, ctx.orgId)))
        .where(and(eq(scopeItemPhotos.orgId, ctx.orgId), inArray(scopeItemPhotos.scopeItemId, ids)))
        .orderBy(asc(photos.capturedAt))
    : [];
  const byItem = new Map<string, typeof photos.$inferSelect[]>();
  for (const l of linked) byItem.set(l.scopeItemId, [...(byItem.get(l.scopeItemId) ?? []), l.p]);
  return rows.map((r) => {
    const ps = byItem.get(r.item.id) ?? [];
    return {
      item: r.item,
      areaName: r.areaName,
      photoCount: ps.length,
      photos: ps.slice(0, 4).map((p) => ({ id: p.id, thumbUrl: photoUrls(p).thumb })),
      flags: asFlags(r.item.reviewFlags),
    };
  });
}

/* ─────────── Detail with resolved evidence ─────────── */

export interface TranscriptEvidence {
  transcriptId: string;
  quote: string;
  start: number;
  end: number;
  /** ms offset into the recording when segment timing is available */
  atMs: number | null;
  recordedAt: Date;
  provider: string;
  /** the transcript was edited after extraction and no longer contains this quote at that span */
  stale: boolean;
}
export interface ScopeItemDetail {
  item: ScopeItem;
  area: typeof areas.$inferSelect | null;
  flags: ReviewFlag[];
  transcripts: TranscriptEvidence[];
  observations: (typeof observations.$inferSelect)[];
  photos: { id: string; thumbUrl: string; displayUrl: string; caption: string | null; phase: string; linked: boolean }[];
  measurements: (typeof measurements.$inferSelect)[];
  templates: { templateId: string; itemKey: string; name: string | null }[];
  instructions: { userId: string; userName: string | null; at: string; note?: string }[];
}

function timeForQuote(segments: unknown, fullText: string, start: number): number | null {
  if (!Array.isArray(segments) || !segments.length) return null;
  const segs = segments as TranscriptSegment[];
  let pos = 0;
  for (const s of segs) {
    const idx = fullText.indexOf(s.text.trim(), pos);
    if (idx < 0) continue;
    const end = idx + s.text.trim().length;
    if (start >= idx && start <= end) return s.start;
    pos = end;
  }
  return null;
}

export async function getScopeItem(ctx: OrgContext, id: string): Promise<ScopeItemDetail> {
  const item = await owned(ctx, scopeItems, id, "Scope item");
  const trace = (Array.isArray(item.trace) ? item.trace : []) as TraceRef[];
  const area = await ownedOrNull(ctx, areas, item.areaId);
  const tIds = [...new Set(trace.flatMap((t) => (t.kind === "transcript" ? [t.transcriptId] : [])))];
  const oIds = [...new Set([...trace.flatMap((t) => (t.kind === "observation" ? [t.observationId] : [])), ...(item.observationId ? [item.observationId] : [])])];
  const tracedPhotoIds = trace.flatMap((t) => (t.kind === "photo" ? [t.photoId] : []));
  const mIds = trace.flatMap((t) => (t.kind === "measurement" ? [t.measurementId] : []));
  const tplIds = [...new Set(trace.flatMap((t) => (t.kind === "template" ? [t.templateId] : [])))];
  const uIds = [...new Set(trace.flatMap((t) => (t.kind === "user_instruction" ? [t.userId] : [])))];

  const [trs, obs, linked, traced, ms, tpls, us] = await Promise.all([
    tIds.length ? db.select().from(transcripts).where(inOrg(ctx, transcripts, inArray(transcripts.id, tIds))) : Promise.resolve([]),
    oIds.length ? db.select().from(observations).where(inOrg(ctx, observations, inArray(observations.id, oIds))) : Promise.resolve([]),
    db
      .select({ p: photos })
      .from(scopeItemPhotos)
      .innerJoin(photos, and(eq(photos.id, scopeItemPhotos.photoId), eq(photos.orgId, ctx.orgId)))
      .where(and(eq(scopeItemPhotos.orgId, ctx.orgId), eq(scopeItemPhotos.scopeItemId, id))),
    tracedPhotoIds.length ? db.select().from(photos).where(inOrg(ctx, photos, inArray(photos.id, tracedPhotoIds))) : Promise.resolve([]),
    db
      .select()
      .from(measurements)
      .where(inOrg(ctx, measurements, mIds.length ? sql`(${measurements.scopeItemId} = ${id} or ${inArray(measurements.id, mIds)})` : eq(measurements.scopeItemId, id))),
    tplIds.length ? db.select({ id: templates.id, name: templates.name }).from(templates).where(and(inArray(templates.id, tplIds), sql`(${templates.orgId} is null or ${templates.orgId} = ${ctx.orgId})`)) : Promise.resolve([]),
    uIds.length
      ? db.select({ id: users.id, name: users.name }).from(users).innerJoin(memberships, and(eq(memberships.userId, users.id), eq(memberships.orgId, ctx.orgId))).where(inArray(users.id, uIds))
      : Promise.resolve([]),
  ]);
  const trById = new Map(trs.map((t) => [t.id, t]));
  const transcriptsEv: TranscriptEvidence[] = trace.flatMap((t) => {
    if (t.kind !== "transcript") return [];
    const tr = trById.get(t.transcriptId);
    if (!tr) return [];
    const current = tr.editedText ?? tr.originalText;
    const inOriginal = tr.originalText.slice(t.start, t.end) === t.quote;
    return [{
      transcriptId: t.transcriptId, quote: t.quote, start: t.start, end: t.end, recordedAt: tr.createdAt, provider: tr.provider,
      atMs: inOriginal ? timeForQuote(tr.segments, tr.originalText, t.start) : null,
      stale: current.slice(t.start, t.end) !== t.quote,
    }];
  });
  const seen = new Set<string>();
  const photoList: ScopeItemDetail["photos"] = [];
  for (const [p, isLinked] of [...linked.map((l) => [l.p, true] as const), ...traced.map((p) => [p, false] as const)]) {
    if (seen.has(p.id)) continue;
    seen.add(p.id);
    const u = photoUrls(p);
    photoList.push({ id: p.id, thumbUrl: u.thumb, displayUrl: u.display, caption: p.caption, phase: p.phase, linked: isLinked });
  }
  const tplById = new Map(tpls.map((t) => [t.id, t.name]));
  const uById = new Map(us.map((u) => [u.id, u.name]));
  return {
    item,
    area,
    flags: asFlags(item.reviewFlags),
    transcripts: transcriptsEv,
    observations: obs,
    photos: photoList,
    measurements: ms,
    templates: trace.flatMap((t) => (t.kind === "template" ? [{ templateId: t.templateId, itemKey: t.itemKey, name: tplById.get(t.templateId) ?? null }] : [])),
    instructions: trace.flatMap((t) => (t.kind === "user_instruction" ? [{ userId: t.userId, userName: uById.get(t.userId) ?? null, at: t.at, note: t.note }] : [])),
  };
}

/* ─────────── Create / update ─────────── */

async function nextSortOrder(ctx: OrgContext, projectId: string) {
  const [{ m }] = await db.select({ m: max(scopeItems.sortOrder) }).from(scopeItems).where(inOrg(ctx, scopeItems, eq(scopeItems.projectId, projectId)));
  return (m ?? -1) + 1;
}

export async function createManualScopeItem(ctx: OrgContext, projectId: string, input: z.input<typeof ScopeItemCreate>): Promise<ScopeItem> {
  assertRole(ctx, "member");
  await projectOf(ctx, projectId);
  const d = ScopeItemCreate.parse(input);
  const area = await areaInProject(ctx, d.areaId, projectId);
  if (d.changeOrderId) {
    const co = await owned(ctx, changeOrders, d.changeOrderId, "Change order");
    if (co.projectId !== projectId) throw notFound("Change order");
    // Same gates as the change-order service: plan feature + lines frozen once issued/acknowledged.
    if (!planFor(ctx.plan).features.changeOrders) throw limitReached(`Change orders are not included in the ${planFor(ctx.plan).name} plan.`);
    await assertItemEditable(ctx, { changeOrderId: co.id });
  }
  const order = await nextSortOrder(ctx, projectId);
  const { note, changeOrderId, ...fields } = d;
  const trace: TraceRef[] = [{ kind: "user_instruction", userId: ctx.userId, at: new Date().toISOString(), ...(note ? { note } : {}) }];
  const [row] = await db
    .insert(scopeItems)
    .values({
      ...fields,
      orgId: ctx.orgId,
      projectId,
      changeOrderId: changeOrderId ?? null,
      areaId: area?.id ?? null,
      locationLabel: fields.locationLabel ?? area?.name ?? null,
      trade: fields.trade ?? "general",
      quantity: fields.quantity ?? null,
      quantityStatus: fields.quantity ? (fields.quantityStatus ?? "confirmed") : "missing",
      origin: "manual",
      needsReview: false,
      reviewFlags: [],
      trace,
      sortOrder: order,
      sequence: fields.sequence ?? order,
      userConfirmedAt: new Date(),
      createdBy: ctx.userId,
    })
    .returning();
  await audit(ctx, "scope_item.create", { type: "scope_item", id: row.id }, { projectId, origin: "manual" });
  await touchProject(ctx, projectId);
  return row;
}

export async function updateScopeItem(ctx: OrgContext, id: string, input: ScopeItemPatch): Promise<ScopeItem> {
  assertRole(ctx, "member");
  const cur = await owned(ctx, scopeItems, id, "Scope item");
  await assertItemEditable(ctx, cur);
  const d = ScopeItemFields.parse(input);
  const patch = Object.fromEntries(Object.entries(d).filter(([, v]) => v !== undefined)) as Partial<z.output<typeof ScopeItemFields>>;
  if (patch.areaId !== undefined) {
    const a = await areaInProject(ctx, patch.areaId, cur.projectId);
    if (a && patch.locationLabel === undefined) patch.locationLabel = a.name;
  }
  const nextQty = patch.quantity !== undefined ? patch.quantity : cur.quantity;
  let qStatus = patch.quantityStatus ?? cur.quantityStatus;
  if (patch.quantity !== undefined) {
    if (patch.quantity === null) qStatus = "missing";
    else if (!patch.quantityStatus && (cur.quantityStatus === "missing" || cur.quantityStatus === "needs_verification")) qStatus = "confirmed";
  }
  if (nextQty && qStatus === "missing") qStatus = "confirmed";
  const flags = resolveFlagsForPatch(asFlags(cur.reviewFlags), patch, qStatus);
  const [row] = await db
    .update(scopeItems)
    .set({ ...patch, quantityStatus: qStatus, reviewFlags: flags, needsReview: flags.length > 0, userConfirmedAt: new Date(), updatedBy: ctx.userId, updatedAt: new Date() })
    .where(inOrg(ctx, scopeItems, eq(scopeItems.id, id)))
    .returning();
  await audit(ctx, "scope_item.update", { type: "scope_item", id }, { projectId: cur.projectId, fields: Object.keys(patch) });
  await touchProject(ctx, cur.projectId);
  return row;
}

/** User reviewed the item: accepts it as-is. Safety/specialist flags stay until explicitly resolved. */
export async function confirmScopeItem(ctx: OrgContext, id: string): Promise<ScopeItem> {
  assertRole(ctx, "member");
  const cur = await owned(ctx, scopeItems, id, "Scope item");
  await assertItemEditable(ctx, cur);
  const flags = flagsAfterConfirm(asFlags(cur.reviewFlags));
  const replaces = Array.isArray(cur.draftReplaces) ? (cur.draftReplaces as unknown[]).filter((x): x is string => typeof x === "string") : [];
  return db.transaction(async (tx) => {
    const [row] = await tx
      .update(scopeItems)
      .set({ reviewFlags: flags, needsReview: flags.length > 0, userConfirmedAt: new Date(), updatedBy: ctx.userId, updatedAt: new Date(), draftReplaces: null })
      .where(inOrg(ctx, scopeItems, eq(scopeItems.id, id)))
      .returning();
    // Accepting a drafted suggestion retires the per-capture items it replaces — only while they are
    // still untouched (never reviewed or edited, not drafted, not change-order lines).
    let replaced: string[] = [];
    if (replaces.length) {
      const gone = await tx
        .select({ id: scopeItems.id })
        .from(scopeItems)
        .where(inOrg(ctx, scopeItems, eq(scopeItems.projectId, cur.projectId), inArray(scopeItems.id, replaces), isNull(scopeItems.userConfirmedAt), isNull(scopeItems.updatedBy), isNull(scopeItems.draftRunId), isNull(scopeItems.changeOrderId)));
      replaced = gone.map((g) => g.id);
      if (replaced.length) {
        await tx.delete(measurements).where(inOrg(ctx, measurements, inArray(measurements.scopeItemId, replaced), eq(measurements.source, "spoken")));
        await tx.delete(scopeItems).where(inOrg(ctx, scopeItems, inArray(scopeItems.id, replaced)));
      }
    }
    await audit(ctx, "scope_item.confirm", { type: "scope_item", id }, { projectId: cur.projectId, ...(replaced.length ? { replaced } : {}) }, tx);
    return row;
  });
}

export async function resolveScopeItemFlag(ctx: OrgContext, id: string, code: ReviewFlagCode): Promise<ScopeItem> {
  assertRole(ctx, "member");
  const cur = await owned(ctx, scopeItems, id, "Scope item");
  await assertItemEditable(ctx, cur);
  const flags = asFlags(cur.reviewFlags).filter((f) => f.code !== code);
  const [row] = await db
    .update(scopeItems)
    .set({ reviewFlags: flags, needsReview: flags.length > 0, updatedBy: ctx.userId, updatedAt: new Date() })
    .where(inOrg(ctx, scopeItems, eq(scopeItems.id, id)))
    .returning();
  await audit(ctx, "scope_item.resolve_flag", { type: "scope_item", id }, { projectId: cur.projectId, code });
  return row;
}

export const BulkPatch = z
  .object({
    status: z.enum(SCOPE_STATUSES).optional(),
    trade: z.enum(TRADES).optional(),
    areaId: z.string().uuid().nullable().optional(),
    priority: z.enum(PRIORITIES).optional(),
  })
  .refine((v) => Object.values(v).some((x) => x !== undefined), "Nothing to change");

export async function bulkUpdateScopeItems(ctx: OrgContext, projectId: string, ids: string[], input: z.input<typeof BulkPatch>): Promise<number> {
  assertRole(ctx, "member");
  await projectOf(ctx, projectId);
  const d = BulkPatch.parse(input);
  const unique = [...new Set(z.array(z.string().uuid()).min(1, "Select at least one item").max(500).parse(ids))];
  const found = await db.select().from(scopeItems).where(inOrg(ctx, scopeItems, eq(scopeItems.projectId, projectId), inArray(scopeItems.id, unique)));
  if (found.length !== unique.length) throw notFound("Scope item");
  for (const coId of new Set(found.map((f) => f.changeOrderId).filter((x): x is string => !!x))) await assertItemEditable(ctx, { changeOrderId: coId });
  const area = d.areaId !== undefined ? await areaInProject(ctx, d.areaId, projectId) : undefined;
  await db.transaction(async (tx) => {
    for (const it of found) {
      const patch: Record<string, unknown> = { updatedBy: ctx.userId, updatedAt: new Date() };
      if (d.status) patch.status = d.status;
      if (d.priority) patch.priority = d.priority;
      if (d.trade) patch.trade = d.trade;
      if (d.areaId !== undefined) {
        patch.areaId = area?.id ?? null;
        if (area) patch.locationLabel = area.name;
      }
      const flags = resolveFlagsForPatch(asFlags(it.reviewFlags), { trade: d.trade, areaId: d.areaId ?? undefined }, it.quantityStatus);
      patch.reviewFlags = flags;
      patch.needsReview = flags.length > 0;
      await tx.update(scopeItems).set(patch).where(inOrg(ctx, scopeItems, eq(scopeItems.id, it.id)));
    }
    await audit(ctx, "scope_item.bulk_update", { type: "project", id: projectId }, { projectId, ids: unique, fields: Object.keys(d) }, tx);
  });
  await touchProject(ctx, projectId);
  return unique.length;
}

export async function deleteScopeItem(ctx: OrgContext, id: string): Promise<{ projectId: string }> {
  assertRole(ctx, "member");
  const cur = await owned(ctx, scopeItems, id, "Scope item");
  await assertItemEditable(ctx, cur);
  await db.delete(scopeItems).where(inOrg(ctx, scopeItems, eq(scopeItems.id, id)));
  await audit(ctx, "scope_item.delete", { type: "scope_item", id }, { projectId: cur.projectId, proposedAction: cur.proposedAction });
  await touchProject(ctx, cur.projectId);
  return { projectId: cur.projectId };
}

export async function duplicateScopeItem(ctx: OrgContext, id: string): Promise<ScopeItem> {
  assertRole(ctx, "member");
  const cur = await owned(ctx, scopeItems, id, "Scope item");
  await assertItemEditable(ctx, cur);
  const { id: _id, createdAt: _c, updatedAt: _u, ...rest } = cur;
  void _id;
  void _c;
  void _u;
  const trace = [...((Array.isArray(cur.trace) ? cur.trace : []) as TraceRef[]), { kind: "user_instruction", userId: ctx.userId, at: new Date().toISOString(), note: `Duplicated from item ${cur.id}` } satisfies TraceRef];
  const row = await db.transaction(async (tx) => {
    // make room right after the original
    await tx.update(scopeItems).set({ sortOrder: sql`${scopeItems.sortOrder} + 1` }).where(inOrg(ctx, scopeItems, eq(scopeItems.projectId, cur.projectId), sql`${scopeItems.sortOrder} > ${cur.sortOrder}`));
    const [r] = await tx
      .insert(scopeItems)
      .values({ ...rest, origin: "manual", trace, sortOrder: cur.sortOrder + 1, createdBy: ctx.userId, updatedBy: null, userConfirmedAt: new Date() })
      .returning();
    const links = await tx.select().from(scopeItemPhotos).where(and(eq(scopeItemPhotos.orgId, ctx.orgId), eq(scopeItemPhotos.scopeItemId, cur.id)));
    if (links.length) await tx.insert(scopeItemPhotos).values(links.map((l) => ({ ...l, scopeItemId: r.id }))).onConflictDoNothing();
    await audit(ctx, "scope_item.duplicate", { type: "scope_item", id: r.id }, { projectId: cur.projectId, from: cur.id }, tx);
    return r;
  });
  return row;
}

export async function reorderScopeItems(ctx: OrgContext, projectId: string, orderedIds: string[]): Promise<void> {
  assertRole(ctx, "member");
  await projectOf(ctx, projectId);
  const ids = z.array(z.string().uuid()).max(2000).parse(orderedIds);
  const found = ids.length ? await db.select({ id: scopeItems.id, changeOrderId: scopeItems.changeOrderId }).from(scopeItems).where(inOrg(ctx, scopeItems, eq(scopeItems.projectId, projectId), inArray(scopeItems.id, ids))) : [];
  if (found.length !== new Set(ids).size) throw invalid("Some items are not in this project");
  // lines of a sent / approved change order are frozen (their order is part of the signed document)
  for (const coId of new Set(found.map((f) => f.changeOrderId).filter((x): x is string => !!x))) await assertItemEditable(ctx, { changeOrderId: coId });
  await db.transaction(async (tx) => {
    for (let i = 0; i < ids.length; i++) await tx.update(scopeItems).set({ sortOrder: i }).where(inOrg(ctx, scopeItems, eq(scopeItems.projectId, projectId), eq(scopeItems.id, ids[i])));
  });
  await audit(ctx, "scope_item.reorder", { type: "project", id: projectId }, { projectId, count: ids.length });
}

/** Review counts for badges. */
export async function scopeSummary(ctx: OrgContext, projectId: string) {
  await projectOf(ctx, projectId);
  const [r] = await db
    .select({
      total: sql<number>`count(*)`.mapWith(Number),
      review: sql<number>`count(*) filter (where ${scopeItems.needsReview})`.mapWith(Number),
      missingQty: sql<number>`count(*) filter (where ${scopeItems.quantityStatus} = 'missing')`.mapWith(Number),
    })
    .from(scopeItems)
    .where(inOrg(ctx, scopeItems, eq(scopeItems.projectId, projectId), isNull(scopeItems.changeOrderId)));
  return r;
}
