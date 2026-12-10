import "server-only";
import { and, count, desc, eq, inArray, isNull, lt } from "drizzle-orm";
import { z } from "zod";
import { db, type DbOrTx } from "@/server/db";
import { memberships, notificationPreferences, notifications } from "@/server/db/schema";
import type { OrgContext } from "@/server/context";
import { enqueue, kickJobs, registerJob } from "@/server/jobs";
import { channelsFor, normalizePrefs, type NotificationPrefs } from "@/lib/notifications/categories";
import { roleCan, type Permission } from "@/lib/permissions";

/**
 * Notifications foundation.
 *
 * `notify(target, userIds, payload)` stores one in-app notification per recipient (the row IS the
 * in-app delivery: the bell, the inbox at /app/notifications) and then hands the new rows to every
 * registered external channel (push: src/server/services/push.ts, loaded lazily on first use).
 * External delivery runs through the Postgres job queue ("notifications.deliver"), so it retries and
 * never runs inside the caller's transaction (the job is enqueued in the same transaction).
 *
 * Preferences (src/lib/notifications/categories.ts): per person and category, "in app" and "push".
 * Both off → nothing is stored for that person. In-app off, push on → the row is stored already
 * read (no badge; the push channel still delivers it). Channels re-check their own flag.
 *
 * Idempotency: a payload may carry a `dedupeKey`; (user, dedupeKey) is unique, so the same
 * reminder can never be stored — or delivered — twice. Recipients are filtered to current members
 * of the org (a removed teammate gets nothing).
 */
export type NotificationRow = typeof notifications.$inferSelect;

export interface NotificationPayload {
  /** Machine kind, e.g. "schedule.reminder". */
  kind: string;
  title: string;
  body?: string | null;
  /** In-app path ("/app/…"); anything else is dropped. */
  link?: string | null;
  entity?: { type: string; id: string } | null;
  /** Unique per recipient: a second notify with the same key is a no-op for that user. */
  dedupeKey?: string | null;
}

export interface NotificationChannel {
  /** e.g. "push". */
  id: string;
  /** False while the channel can't send (e.g. push without credentials): nothing is queued for it. */
  enabled?: () => boolean;
  /** Deliver already-stored notifications. Throw to retry (job queue backoff). */
  deliver(rows: NotificationRow[]): Promise<void>;
}

const channels = new Map<string, NotificationChannel>();
/** Plug in a delivery channel (push later). In-app delivery is always on and needs no channel. */
export function registerNotificationChannel(c: NotificationChannel) {
  channels.set(c.id, c);
}
export function unregisterNotificationChannel(id: string) {
  channels.delete(id);
}
export const notificationChannels = () => ["in_app", ...channels.keys()];
const enabledChannels = () => [...channels.values()].filter((c) => c.enabled?.() ?? true);

let builtins: Promise<unknown> | null = null;
/** Built-in channels register themselves when their module loads (dynamic: avoids an import cycle). */
export const loadBuiltinChannels = () => (builtins ??= import("@/server/services/push").catch((e) => {
  builtins = null;
  console.error("[notifications] push channel failed to load", e);
}));

/** Stored preferences of several people in one org (defaults when none are saved). */
export async function preferencesFor(orgId: string, userIds: readonly string[], tx: DbOrTx = db): Promise<Map<string, NotificationPrefs>> {
  const out = new Map<string, NotificationPrefs>();
  if (!userIds.length) return out;
  const rows = await tx
    .select({ userId: notificationPreferences.userId, prefs: notificationPreferences.prefs })
    .from(notificationPreferences)
    .where(and(eq(notificationPreferences.orgId, orgId), inArray(notificationPreferences.userId, [...userIds])));
  for (const r of rows) out.set(r.userId, normalizePrefs(r.prefs));
  for (const u of userIds) if (!out.has(u)) out.set(u, normalizePrefs({}));
  return out;
}

/** Members of an org whose role holds `p` (recipient lists for office events such as payments). */
export async function membersWith(orgId: string, p: Permission, tx: DbOrTx = db): Promise<string[]> {
  const rows = await tx.select({ userId: memberships.userId, role: memberships.role }).from(memberships).where(eq(memberships.orgId, orgId));
  return rows.filter((r) => roleCan(r.role, p)).map((r) => r.userId);
}

const DELIVER_JOB = "notifications.deliver";

const safeLink = (l: string | null | undefined) => (l && /^\/app(\/|$|\?)/.test(l) && !l.includes("//") ? l.slice(0, 500) : null);

/**
 * Notify `userIds` in the target org. `target` is an OrgContext (the actor is recorded and, with
 * `skipActor`, not notified about their own change) or just `{ orgId }` for system senders
 * (reminder sweep). Returns the rows actually stored (deduplicated ones are left out).
 */
export async function notify(
  target: Pick<OrgContext, "orgId"> & Partial<Pick<OrgContext, "userId">>,
  userIds: readonly string[],
  payload: NotificationPayload,
  opts: { tx?: DbOrTx; skipActor?: boolean } = {},
): Promise<NotificationRow[]> {
  const tx = opts.tx ?? db;
  let ids = [...new Set(userIds)].filter((u) => z.string().uuid().safeParse(u).success);
  if (opts.skipActor && target.userId) ids = ids.filter((u) => u !== target.userId);
  if (!ids.length) return [];
  const members = await tx.select({ userId: memberships.userId }).from(memberships).where(and(eq(memberships.orgId, target.orgId), inArray(memberships.userId, ids)));
  if (!members.length) return [];
  const prefs = await preferencesFor(target.orgId, members.map((m) => m.userId), tx);
  const wanted = members
    .map((m) => ({ userId: m.userId, ch: channelsFor(prefs.get(m.userId)!, payload.kind) }))
    .filter((m) => m.ch.inApp || m.ch.push);
  if (!wanted.length) return [];
  const p = {
    kind: payload.kind.slice(0, 80),
    title: payload.title.slice(0, 200),
    body: payload.body?.slice(0, 1000) ?? null,
    link: safeLink(payload.link),
    entityType: payload.entity?.type ?? null,
    entityId: payload.entity?.id ?? null,
    dedupeKey: payload.dedupeKey?.slice(0, 300) ?? null,
    actorId: target.userId ?? null,
  };
  const rows = await tx
    .insert(notifications)
    .values(wanted.map((m) => ({ orgId: target.orgId, userId: m.userId, ...p, readAt: m.ch.inApp ? null : new Date() })))
    .onConflictDoNothing()
    .returning();
  await loadBuiltinChannels();
  if (rows.length && enabledChannels().length) {
    await enqueue(DELIVER_JOB, { ids: rows.map((r) => r.id) }, target.orgId, undefined, { tx: opts.tx, maxAttempts: 5 });
    kickJobs();
  }
  return rows;
}

/** Job: hand stored notifications to every external channel. */
export async function deliverToChannels(ids: string[]) {
  await loadBuiltinChannels();
  const active = enabledChannels();
  if (!active.length || !ids.length) return;
  const rows = await db.select().from(notifications).where(inArray(notifications.id, ids.slice(0, 500)));
  for (const c of active) await c.deliver(rows);
}
registerJob(DELIVER_JOB, async (payload) => deliverToChannels(Array.isArray(payload.ids) ? payload.ids.map(String) : []));

/* ─────────── Inbox (own notifications only) ─────────── */

const mine = (ctx: OrgContext) => and(eq(notifications.orgId, ctx.orgId), eq(notifications.userId, ctx.userId));

export async function listNotifications(ctx: OrgContext, opts: { limit?: number; unreadOnly?: boolean; before?: Date } = {}) {
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
  return db
    .select()
    .from(notifications)
    .where(and(mine(ctx), opts.unreadOnly ? isNull(notifications.readAt) : undefined, opts.before ? lt(notifications.createdAt, opts.before) : undefined))
    .orderBy(desc(notifications.createdAt))
    .limit(limit);
}

export async function unreadCount(ctx: OrgContext): Promise<number> {
  const [r] = await db.select({ n: count() }).from(notifications).where(and(mine(ctx), isNull(notifications.readAt)));
  return Number(r?.n ?? 0);
}

/** Mark some (or, without ids, all) of my notifications read. Ids of other users are ignored. */
export async function markNotificationsRead(ctx: OrgContext, ids?: string[]) {
  const list = ids ? z.array(z.string().uuid()).max(500).parse(ids) : null;
  if (list && !list.length) return 0;
  const r = await db
    .update(notifications)
    .set({ readAt: new Date() })
    .where(and(mine(ctx), isNull(notifications.readAt), list ? inArray(notifications.id, list) : undefined))
    .returning({ id: notifications.id });
  return r.length;
}

/** Open a notification: marks it read and returns its in-app link (null when it has none / isn't mine). */
export async function openNotification(ctx: OrgContext, id: string): Promise<string | null> {
  if (!z.string().uuid().safeParse(id).success) return null;
  const [n] = await db.update(notifications).set({ readAt: new Date() }).where(and(mine(ctx), eq(notifications.id, id))).returning({ link: notifications.link });
  return n ? safeLink(n.link) : null;
}
