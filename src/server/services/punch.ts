import "server-only";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/server/db";
import { areas, photos, projects, punchItemPhotos, punchItems, scopeItemPhotos, scopeItems } from "@/server/db/schema";
import type { OrgContext } from "@/server/context";
import { assertRole } from "@/server/context";
import { inOrg, owned, ownedOrNull } from "@/server/tenancy";
import { audit } from "@/server/audit";
import { invalid, notFound } from "@/server/errors";
import { PRIORITIES, PUNCH_STATUSES, TRADES, type PunchStatus } from "@/lib/contracts/domain";

export type PunchItemRow = typeof punchItems.$inferSelect;

/**
 * Punch workflow: open → in_progress → done → verified.
 * Reopen is allowed from any later state back to open. completedAt is set when an item
 * becomes done (kept through verified) and cleared when it is reopened.
 */
export const PUNCH_TRANSITIONS: Record<PunchStatus, PunchStatus[]> = {
  open: ["in_progress", "done"],
  in_progress: ["open", "done"],
  done: ["verified", "open", "in_progress"],
  verified: ["open", "done"],
};
export function canTransitionPunch(from: PunchStatus, to: PunchStatus) {
  return from === to || PUNCH_TRANSITIONS[from].includes(to);
}

const optText = (max: number) => z.string().trim().max(max).nullable().optional().transform((v) => (v === undefined ? undefined : v ? v : null));
const optId = z.string().uuid().nullable().optional().or(z.literal("")).transform((v) => (v === undefined ? undefined : v || null));

export const PunchItemInput = z.object({
  title: z.string().trim().min(1, "Title is required").max(300),
  description: optText(4000),
  areaId: optId,
  scopeItemId: optId,
  trade: z.enum(TRADES).nullable().optional().or(z.literal("")).transform((v) => (v === undefined ? undefined : v || null)),
  priority: z.enum(PRIORITIES).optional(),
  assignee: optText(120),
  dueDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "Use a valid date")
    .nullable()
    .optional()
    .or(z.literal(""))
    .transform((v) => (v === undefined ? undefined : v || null)),
});
export type PunchItemInputT = z.input<typeof PunchItemInput>;

async function checkRefs(ctx: OrgContext, projectId: string, d: { areaId?: string | null; scopeItemId?: string | null }) {
  const a = await ownedOrNull(ctx, areas, d.areaId, "Area");
  if (a && a.projectId !== projectId) throw notFound("Area");
  const s = await ownedOrNull(ctx, scopeItems, d.scopeItemId, "Scope item");
  if (s && s.projectId !== projectId) throw notFound("Scope item");
}

async function topSort(ctx: OrgContext, projectId: string) {
  const [{ m }] = await db
    .select({ m: sql<number>`coalesce(min(${punchItems.sortOrder}), 1)`.mapWith(Number) })
    .from(punchItems)
    .where(inOrg(ctx, punchItems, eq(punchItems.projectId, projectId)));
  return m - 1;
}

/** Creates a punch item; new items go to the top of the list. */
export async function createPunchItem(ctx: OrgContext, projectId: string, input: PunchItemInputT): Promise<PunchItemRow> {
  assertRole(ctx, "member");
  await owned(ctx, projects, projectId, "Project");
  const d = PunchItemInput.parse(input);
  await checkRefs(ctx, projectId, d);
  const [row] = await db
    .insert(punchItems)
    .values({
      orgId: ctx.orgId,
      projectId,
      title: d.title,
      description: d.description ?? null,
      areaId: d.areaId ?? null,
      scopeItemId: d.scopeItemId ?? null,
      trade: d.trade ?? null,
      priority: d.priority ?? "normal",
      assignee: d.assignee ?? null,
      dueDate: d.dueDate ?? null,
      sortOrder: await topSort(ctx, projectId),
      createdBy: ctx.userId,
    })
    .returning();
  await audit(ctx, "punch_item.create", { type: "punch_item", id: row.id }, { projectId });
  return row;
}

/** Fastest path: title only (optionally an area). */
export async function quickAddPunchItem(ctx: OrgContext, projectId: string, title: string, areaId?: string | null) {
  return createPunchItem(ctx, projectId, { title, areaId: areaId ?? null });
}

export async function updatePunchItem(ctx: OrgContext, id: string, input: Partial<PunchItemInputT>): Promise<PunchItemRow> {
  assertRole(ctx, "member");
  const cur = await owned(ctx, punchItems, id, "Punch item");
  const d = PunchItemInput.partial().parse(input);
  await checkRefs(ctx, cur.projectId, d);
  const patch: Partial<typeof punchItems.$inferInsert> = { updatedAt: new Date() };
  for (const k of ["title", "description", "areaId", "scopeItemId", "trade", "priority", "assignee", "dueDate"] as const) {
    if (d[k] !== undefined) (patch as Record<string, unknown>)[k] = d[k];
  }
  const [row] = await db.update(punchItems).set(patch).where(inOrg(ctx, punchItems, eq(punchItems.id, id))).returning();
  await audit(ctx, "punch_item.update", { type: "punch_item", id }, { projectId: cur.projectId, fields: Object.keys(input) });
  return row;
}

export async function setPunchStatus(ctx: OrgContext, id: string, status: PunchStatus): Promise<PunchItemRow> {
  assertRole(ctx, "member");
  const next = z.enum(PUNCH_STATUSES).parse(status);
  const cur = await owned(ctx, punchItems, id, "Punch item");
  const from = cur.status as PunchStatus;
  if (from === next) return cur;
  if (!canTransitionPunch(from, next)) throw invalid(`An item that is ${from.replace("_", " ")} cannot be marked ${next.replace("_", " ")}.`);
  const completedAt = next === "done" ? (from === "verified" ? cur.completedAt ?? new Date() : new Date()) : next === "verified" ? cur.completedAt ?? new Date() : null;
  const [row] = await db
    .update(punchItems)
    .set({ status: next, completedAt, updatedAt: new Date() })
    .where(inOrg(ctx, punchItems, eq(punchItems.id, id)))
    .returning();
  await audit(ctx, next === "open" ? "punch_item.reopen" : `punch_item.${next}`, { type: "punch_item", id }, { projectId: cur.projectId, from, to: next });
  return row;
}
export async function reopenPunchItem(ctx: OrgContext, id: string) {
  return setPunchStatus(ctx, id, "open");
}
/** Tap-to-toggle: open/in_progress → done; done/verified → open. */
export async function togglePunchDone(ctx: OrgContext, id: string) {
  const cur = await owned(ctx, punchItems, id, "Punch item");
  return setPunchStatus(ctx, id, cur.status === "done" || cur.status === "verified" ? "open" : "done");
}

export async function deletePunchItem(ctx: OrgContext, id: string) {
  assertRole(ctx, "member");
  const cur = await owned(ctx, punchItems, id, "Punch item");
  await db.delete(punchItems).where(inOrg(ctx, punchItems, eq(punchItems.id, id)));
  await audit(ctx, "punch_item.delete", { type: "punch_item", id }, { projectId: cur.projectId, title: cur.title });
}

/**
 * Creates punch items from scope items (title = proposed action, area/trade/priority
 * and photos carried over). Scope items that already have a punch item are skipped.
 */
export async function createPunchItemsFromScopeItems(ctx: OrgContext, projectId: string, scopeItemIds: string[]): Promise<PunchItemRow[]> {
  assertRole(ctx, "member");
  await owned(ctx, projects, projectId, "Project");
  const ids = z.array(z.string().uuid()).min(1, "Pick at least one item").max(500).parse(scopeItemIds);
  const src = await db.select().from(scopeItems).where(inOrg(ctx, scopeItems, inArray(scopeItems.id, ids)));
  if (src.length !== new Set(ids).size || src.some((s) => s.projectId !== projectId)) throw notFound("Scope item");
  const existing = await db
    .select({ scopeItemId: punchItems.scopeItemId })
    .from(punchItems)
    .where(inOrg(ctx, punchItems, eq(punchItems.projectId, projectId), inArray(punchItems.scopeItemId, ids)));
  const skip = new Set(existing.map((e) => e.scopeItemId));
  const order = new Map(ids.map((id, i) => [id, i]));
  const todo = src.filter((s) => !skip.has(s.id)).sort((a, b) => order.get(a.id)! - order.get(b.id)!);
  if (todo.length === 0) return [];
  let sort = (await topSort(ctx, projectId)) - todo.length + 1;
  return db.transaction(async (tx) => {
    const out: PunchItemRow[] = [];
    for (const s of todo) {
      const title = s.proposedAction.length > 300 ? s.proposedAction.slice(0, 297) + "…" : s.proposedAction;
      const [row] = await tx
        .insert(punchItems)
        .values({
          orgId: ctx.orgId,
          projectId,
          title,
          description: s.locationLabel ? `Location: ${s.locationLabel}` : null,
          areaId: s.areaId,
          scopeItemId: s.id,
          trade: s.trade,
          priority: s.priority,
          sortOrder: sort++,
          createdBy: ctx.userId,
        })
        .returning();
      const ph = await tx.select({ photoId: scopeItemPhotos.photoId }).from(scopeItemPhotos).where(inOrg(ctx, scopeItemPhotos, eq(scopeItemPhotos.scopeItemId, s.id)));
      if (ph.length) await tx.insert(punchItemPhotos).values(ph.map((p) => ({ punchItemId: row.id, photoId: p.photoId, orgId: ctx.orgId }))).onConflictDoNothing();
      out.push(row);
    }
    await audit(ctx, "punch_item.create_from_scope", { type: "project", id: projectId }, { projectId, count: out.length }, tx);
    return out;
  });
}

export async function linkPunchPhoto(ctx: OrgContext, punchItemId: string, photoId: string) {
  assertRole(ctx, "member");
  const pi = await owned(ctx, punchItems, punchItemId, "Punch item");
  const p = await owned(ctx, photos, photoId, "Photo");
  if (p.projectId !== pi.projectId) throw notFound("Photo");
  await db.insert(punchItemPhotos).values({ punchItemId: pi.id, photoId: p.id, orgId: ctx.orgId }).onConflictDoNothing();
  await audit(ctx, "punch_item.photo_link", { type: "punch_item", id: pi.id }, { projectId: pi.projectId, photoId: p.id });
}
export async function unlinkPunchPhoto(ctx: OrgContext, punchItemId: string, photoId: string) {
  assertRole(ctx, "member");
  const pi = await owned(ctx, punchItems, punchItemId, "Punch item");
  await db.delete(punchItemPhotos).where(inOrg(ctx, punchItemPhotos, eq(punchItemPhotos.punchItemId, pi.id), eq(punchItemPhotos.photoId, photoId)));
  await audit(ctx, "punch_item.photo_unlink", { type: "punch_item", id: pi.id }, { projectId: pi.projectId, photoId });
}

/** Persists a manual order (ids not in the project are ignored). */
export async function reorderPunchItems(ctx: OrgContext, projectId: string, orderedIds: string[]) {
  assertRole(ctx, "member");
  await owned(ctx, projects, projectId, "Project");
  const ids = z.array(z.string().uuid()).max(2000).parse(orderedIds);
  await db.transaction(async (tx) => {
    for (let i = 0; i < ids.length; i++)
      await tx.update(punchItems).set({ sortOrder: i }).where(and(inOrg(ctx, punchItems, eq(punchItems.id, ids[i]), eq(punchItems.projectId, projectId))));
  });
}

export interface PunchListRow extends PunchItemRow {
  areaName: string | null;
  photoCount: number;
}

export async function listPunchItems(ctx: OrgContext, projectId: string, filter: { status?: PunchStatus | "active" | null; areaId?: string | null } = {}): Promise<PunchListRow[]> {
  await owned(ctx, projects, projectId, "Project");
  const rows = await db
    .select({
      p: punchItems,
      areaName: areas.name,
      photoCount: sql<number>`(select count(*) from punch_item_photos pp where pp.punch_item_id = ${punchItems.id})`.mapWith(Number),
    })
    .from(punchItems)
    .leftJoin(areas, and(eq(areas.id, punchItems.areaId), eq(areas.orgId, ctx.orgId)))
    .where(
      inOrg(
        ctx,
        punchItems,
        eq(punchItems.projectId, projectId),
        filter.status === "active" ? inArray(punchItems.status, ["open", "in_progress"]) : filter.status ? eq(punchItems.status, filter.status) : undefined,
        filter.areaId ? eq(punchItems.areaId, filter.areaId) : undefined,
      ),
    )
    .orderBy(asc(punchItems.sortOrder), asc(punchItems.createdAt));
  return rows.map((r) => ({ ...r.p, areaName: r.areaName, photoCount: r.photoCount }));
}

export async function getPunchItem(ctx: OrgContext, id: string) {
  const item = await owned(ctx, punchItems, id, "Punch item");
  const ph = await db
    .select({ photo: photos })
    .from(punchItemPhotos)
    .innerJoin(photos, and(eq(photos.id, punchItemPhotos.photoId), eq(photos.orgId, ctx.orgId)))
    .where(inOrg(ctx, punchItemPhotos, eq(punchItemPhotos.punchItemId, id)))
    .orderBy(asc(photos.capturedAt));
  return { item, photos: ph.map((p) => p.photo) };
}

export interface PunchProgress {
  total: number;
  open: number;
  inProgress: number;
  done: number;
  verified: number;
  complete: number; // done + verified
}
export async function punchProgress(ctx: OrgContext, projectId: string): Promise<PunchProgress> {
  await owned(ctx, projects, projectId, "Project");
  const rows = await db
    .select({ status: punchItems.status, n: sql<number>`count(*)`.mapWith(Number) })
    .from(punchItems)
    .where(inOrg(ctx, punchItems, eq(punchItems.projectId, projectId)))
    .groupBy(punchItems.status);
  const by = Object.fromEntries(rows.map((r) => [r.status, r.n])) as Record<string, number>;
  const open = by.open ?? 0, inProgress = by.in_progress ?? 0, done = by.done ?? 0, verified = by.verified ?? 0;
  return { total: open + inProgress + done + verified, open, inProgress, done, verified, complete: done + verified };
}
