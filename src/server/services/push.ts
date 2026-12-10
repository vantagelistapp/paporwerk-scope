import "server-only";
import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/server/db";
import { notificationPreferences, notifications, pushDevices } from "@/server/db/schema";
import type { OrgContext } from "@/server/context";
import { audit } from "@/server/audit";
import { invalid, limitReached } from "@/server/errors";
import { enqueueMany, registerJob } from "@/server/jobs";
import { rateLimit } from "@/server/auth/rate-limit";
import { categoriesForRole, categoryOf, channelsFor, NOTIFICATION_CATEGORIES, normalizePrefs, type NotificationPrefs } from "@/lib/notifications/categories";
import { effectiveRole } from "@/server/context";
import { publicPushStatus, resolvePushConfig, type PushConfig, type PushPlatform } from "@/server/push/config";
import { isAllowedWebPushEndpoint, sendApns, sendFcm, sendWebPush, type PushMessage, type SendOutcome } from "@/server/push/providers";
import { notify, preferencesFor, registerNotificationChannel, type NotificationRow } from "./notifications";

/**
 * Push notifications: device registry, per-person preferences, and the "push" delivery channel
 * plugged into notify().
 *
 * Flow: notify() stores the in-app rows → job "notifications.deliver" → this channel picks the
 * recipients whose preference allows push, finds their active devices on configured platforms and
 * queues one "push.send" job per (notification, device) → each job sends through FCM / APNs / Web
 * Push with its own retries (5 attempts, exponential backoff). Tokens the provider reports dead are
 * disabled (pruned) on the spot. Every platform is OFF until its credentials are set
 * (src/server/push/config.ts); nothing is queued for an unconfigured platform.
 *
 * Devices belong to the (org, user) that registered them. A token is globally unique: when another
 * person signs in on the same phone and registers, the row moves to them. That is deliberate — the
 * token identifies the physical device, and the app registers on every launch for whoever is signed
 * in. One row per token means pushes for a device only ever go to its CURRENT owner: the previous
 * person's notifications stop reaching that phone the moment it moves, and the device shows only
 * the pushes of whoever registered it last (the person signed in on it now).
 * Removing someone from a team disables their devices for that org ("removed").
 */

/* ─────────── Configuration ─────────── */

let cfgCache: { key: string; cfg: PushConfig } | null = null;
const PUSH_ENV_KEYS = ["PUSH_ENABLED", "FCM_SERVICE_ACCOUNT_JSON", "APNS_KEY_ID", "APNS_TEAM_ID", "APNS_PRIVATE_KEY", "APNS_BUNDLE_ID", "APNS_PRODUCTION", "VAPID_PUBLIC_KEY", "VAPID_PRIVATE_KEY", "VAPID_SUBJECT"];
/** Current push configuration (re-parsed only when the relevant env vars change). */
export function pushConfig(): PushConfig {
  const key = PUSH_ENV_KEYS.map((k) => process.env[k] ?? "").join("\u0000");
  if (cfgCache?.key !== key) cfgCache = { key, cfg: resolvePushConfig(process.env) };
  return cfgCache.cfg;
}
const platformOn = (cfg: PushConfig, p: PushPlatform) => (p === "android" ? !!cfg.fcm : p === "ios" ? !!cfg.apns : !!cfg.vapid);

export function pushStatus() {
  return publicPushStatus(pushConfig());
}

/* ─────────── Devices ─────────── */

const Platform = z.enum(["ios", "android", "web"]);
export const RegisterDeviceInput = z
  .object({
    platform: Platform,
    token: z.string().trim().min(8).max(4096),
    keys: z.object({ p256dh: z.string().regex(/^[A-Za-z0-9_-]{80,100}$/), auth: z.string().regex(/^[A-Za-z0-9_-]{16,32}$/) }).nullish(),
    appVersion: z.string().trim().max(40).nullish(),
    label: z.string().trim().max(60).nullish(),
    /** The token this device used before (FCM / APNs rotate tokens); it is disabled. */
    previousToken: z.string().trim().max(4096).nullish(),
  })
  .superRefine((d, c) => {
    if (d.platform === "web") {
      if (!d.keys) c.addIssue({ code: "custom", message: "Web Push subscriptions need their p256dh and auth keys", path: ["keys"] });
      if (!isAllowedWebPushEndpoint(d.token)) c.addIssue({ code: "custom", message: "Not a supported push service endpoint", path: ["token"] });
    } else {
      if (d.keys) c.addIssue({ code: "custom", message: "Only Web Push subscriptions carry keys", path: ["keys"] });
      if (d.platform === "ios" && !/^[0-9a-fA-F]{64,200}$/.test(d.token)) c.addIssue({ code: "custom", message: "Not an APNs device token", path: ["token"] });
      if (d.platform === "android" && !/^[A-Za-z0-9_:\-.]{20,4096}$/.test(d.token)) c.addIssue({ code: "custom", message: "Not an FCM registration token", path: ["token"] });
    }
  });
export type RegisterDeviceInputT = z.input<typeof RegisterDeviceInput>;

const normToken = (platform: string, token: string) => (platform === "ios" ? token.toLowerCase() : token);
export type PushDeviceRow = typeof pushDevices.$inferSelect;

/**
 * Registers (or refreshes) this device for the signed-in person. Idempotent: the app calls it on
 * every launch. Re-enables a device the person had switched off only when called again.
 */
export async function registerPushDevice(ctx: OrgContext, input: RegisterDeviceInputT): Promise<PushDeviceRow> {
  const d = RegisterDeviceInput.parse(input);
  if (!(await rateLimit(`push.register:${ctx.userId}`, 30, 60 * 60_000))) throw limitReached("Too many device registrations. Try again later.");
  const token = normToken(d.platform, d.token);
  const now = new Date();
  return db.transaction(async (tx) => {
    const [before] = await tx.select().from(pushDevices).where(and(eq(pushDevices.platform, d.platform), eq(pushDevices.token, token))).for("update");
    const values = {
      orgId: ctx.orgId, userId: ctx.userId, webKeys: d.keys ?? null, appVersion: d.appVersion ?? null, label: d.label ?? null,
      lastSeenAt: now, disabledAt: null, disabledReason: null, updatedAt: now,
    };
    const [row] = before
      ? await tx.update(pushDevices).set({ ...values, ...(before.userId !== ctx.userId || before.orgId !== ctx.orgId || before.disabledAt ? { failureCount: 0, lastError: null } : {}) }).where(eq(pushDevices.id, before.id)).returning()
      : await tx.insert(pushDevices).values({ ...values, platform: d.platform, token }).returning();
    if (d.previousToken && normToken(d.platform, d.previousToken) !== token) {
      await tx
        .update(pushDevices)
        .set({ disabledAt: now, disabledReason: "rotated", updatedAt: now })
        .where(and(eq(pushDevices.platform, d.platform), eq(pushDevices.token, normToken(d.platform, d.previousToken)), eq(pushDevices.userId, ctx.userId), isNull(pushDevices.disabledAt)));
    }
    const changed = !before || before.userId !== ctx.userId || before.orgId !== ctx.orgId || !!before.disabledAt;
    if (changed) await audit(ctx, "push_device.register", { type: "push_device", id: row.id }, { platform: d.platform, label: row.label, reassigned: !!before && (before.userId !== ctx.userId || before.orgId !== ctx.orgId) }, tx);
    return row;
  });
}

/**
 * Switches push off for one of MY devices (by token, e.g. on sign-out or "turn off on this
 * device", or by id from the device list). Idempotent; anyone else's device is "not found" (0).
 */
export async function unregisterPushDevice(ctx: OrgContext, by: { platform: string; token: string } | { id: string }, reason: "user" | "signed_out" = "user"): Promise<number> {
  const mine = and(eq(pushDevices.orgId, ctx.orgId), eq(pushDevices.userId, ctx.userId), isNull(pushDevices.disabledAt));
  let where;
  if ("id" in by) {
    if (!z.string().uuid().safeParse(by.id).success) return 0;
    where = and(mine, eq(pushDevices.id, by.id));
  } else {
    const p = Platform.safeParse(by.platform);
    if (!p.success || typeof by.token !== "string" || !by.token) return 0;
    where = and(mine, eq(pushDevices.platform, p.data), eq(pushDevices.token, normToken(p.data, by.token.trim())));
  }
  const rows = await db.update(pushDevices).set({ disabledAt: new Date(), disabledReason: reason, updatedAt: new Date() }).where(where).returning({ id: pushDevices.id, platform: pushDevices.platform });
  for (const r of rows) await audit(ctx, "push_device.unregister", { type: "push_device", id: r.id }, { platform: r.platform, reason });
  return rows.length;
}

/** My active devices in this org (newest first). Tokens are never returned to the UI. */
export async function listMyPushDevices(ctx: OrgContext) {
  return db
    .select({ id: pushDevices.id, platform: pushDevices.platform, label: pushDevices.label, appVersion: pushDevices.appVersion, lastSeenAt: pushDevices.lastSeenAt, lastSuccessAt: pushDevices.lastSuccessAt, lastError: pushDevices.lastError, failureCount: pushDevices.failureCount })
    .from(pushDevices)
    .where(and(eq(pushDevices.orgId, ctx.orgId), eq(pushDevices.userId, ctx.userId), isNull(pushDevices.disabledAt)))
    .orderBy(desc(pushDevices.lastSeenAt))
    .limit(50);
}

/** Is this exact device (token) registered and active for me? Lets the browser show an honest state. */
export async function isMyDeviceActive(ctx: OrgContext, platform: string, token: string): Promise<boolean> {
  const p = Platform.safeParse(platform);
  if (!p.success) return false;
  const [r] = await db
    .select({ id: pushDevices.id })
    .from(pushDevices)
    .where(and(eq(pushDevices.orgId, ctx.orgId), eq(pushDevices.userId, ctx.userId), eq(pushDevices.platform, p.data), eq(pushDevices.token, normToken(p.data, token)), isNull(pushDevices.disabledAt)))
    .limit(1);
  return !!r;
}

/* ─────────── Preferences ─────────── */

export async function getNotificationPreferences(ctx: OrgContext): Promise<NotificationPrefs> {
  return (await preferencesFor(ctx.orgId, [ctx.userId])).get(ctx.userId)!;
}

const ChannelPrefsInput = z.object({ inApp: z.boolean(), push: z.boolean() }).partial();
export const PrefsInput = z.object(Object.fromEntries(NOTIFICATION_CATEGORIES.map((c) => [c, ChannelPrefsInput.optional()])) as Record<(typeof NOTIFICATION_CATEGORIES)[number], z.ZodOptional<typeof ChannelPrefsInput>>).strict();

/** Saves (merges) my preferences for this org. Any role may set its own. */
export async function saveNotificationPreferences(ctx: OrgContext, input: z.input<typeof PrefsInput>): Promise<NotificationPrefs> {
  const d = PrefsInput.parse(input);
  const current = await getNotificationPreferences(ctx);
  const next = normalizePrefs(Object.fromEntries(NOTIFICATION_CATEGORIES.map((c) => [c, { ...current[c], ...(d[c] ?? {}) }])));
  await db
    .insert(notificationPreferences)
    .values({ orgId: ctx.orgId, userId: ctx.userId, prefs: next })
    .onConflictDoUpdate({ target: [notificationPreferences.orgId, notificationPreferences.userId], set: { prefs: next, updatedAt: new Date() } });
  await audit(ctx, "notification_prefs.update", { type: "user", id: ctx.userId }, { categories: Object.keys(d) });
  return next;
}

/** Categories shown to this person (by role) with their current preferences. */
export async function preferencesOverview(ctx: OrgContext) {
  const prefs = await getNotificationPreferences(ctx);
  return categoriesForRole(effectiveRole(ctx)).map((c) => ({ ...c, ...prefs[c.id] }));
}

/* ─────────── Test notification ─────────── */

/** Sends "Test notification" to myself: lands in the inbox and on every active device. */
export async function sendTestNotification(ctx: OrgContext) {
  if (!(await rateLimit(`push.test:${ctx.userId}`, 5, 10 * 60_000))) throw limitReached("You've sent several test notifications. Wait a few minutes and try again.");
  const devices = await listMyPushDevices(ctx);
  const cfg = pushConfig();
  const reachable = devices.filter((d) => platformOn(cfg, d.platform as PushPlatform));
  const [row] = await notify(ctx, [ctx.userId], {
    kind: "system.test",
    title: "Test notification",
    body: reachable.length ? `Sent to ${reachable.length} device${reachable.length === 1 ? "" : "s"}. If you see this on your phone, push works.` : "This one is in your inbox. Push isn't reaching any device yet.",
    link: "/app/notifications",
  });
  if (!row) throw invalid("Could not create the test notification.");
  return { notificationId: row.id, devices: devices.length, pushing: reachable.length };
}

/* ─────────── Delivery channel ─────────── */

const SEND_JOB = "push.send";
const SEND_ATTEMPTS = 5;

/** Queues one push.send job per (notification, active device on a configured platform). */
export async function deliverPush(rows: NotificationRow[]): Promise<number> {
  const cfg = pushConfig();
  if (!cfg.any || !rows.length) return 0;
  const byOrg = new Map<string, NotificationRow[]>();
  for (const r of rows) byOrg.set(r.orgId, [...(byOrg.get(r.orgId) ?? []), r]);
  const jobsToQueue: { payload: Record<string, unknown>; orgId: string }[] = [];
  for (const [orgId, list] of byOrg) {
    const userIds = [...new Set(list.map((r) => r.userId))];
    const prefs = await preferencesFor(orgId, userIds);
    const wanted = list.filter((r) => channelsFor(prefs.get(r.userId)!, r.kind).push);
    if (!wanted.length) continue;
    const devices = await db
      .select({ id: pushDevices.id, userId: pushDevices.userId, platform: pushDevices.platform })
      .from(pushDevices)
      .where(and(eq(pushDevices.orgId, orgId), inArray(pushDevices.userId, [...new Set(wanted.map((r) => r.userId))]), isNull(pushDevices.disabledAt)));
    for (const r of wanted) {
      for (const dev of devices) {
        if (dev.userId === r.userId && platformOn(cfg, dev.platform as PushPlatform)) jobsToQueue.push({ payload: { notificationId: r.id, deviceId: dev.id }, orgId });
      }
    }
  }
  return enqueueMany(SEND_JOB, jobsToQueue, { maxAttempts: SEND_ATTEMPTS });
}

export function messageFor(n: Pick<NotificationRow, "id" | "title" | "body" | "kind">, badge?: number): PushMessage {
  return { id: n.id, title: n.title, body: n.body, link: `/app/notifications/${n.id}`, kind: n.kind, category: categoryOf(n.kind), badge };
}

export type PushSendResult = "sent" | "skipped" | "pruned" | "failed";

/**
 * Job body: sends one notification to one device. Throws on a transient failure (the queue retries
 * with backoff); prunes dead tokens; ignores devices that were disabled or moved to another person
 * since the job was queued.
 */
export async function runPushSend(payload: Record<string, unknown>): Promise<PushSendResult> {
  const notificationId = String(payload.notificationId ?? "");
  const deviceId = String(payload.deviceId ?? "");
  if (!z.string().uuid().safeParse(notificationId).success || !z.string().uuid().safeParse(deviceId).success) return "skipped";
  const [dev] = await db.select().from(pushDevices).where(eq(pushDevices.id, deviceId)).limit(1);
  const [n] = await db.select().from(notifications).where(eq(notifications.id, notificationId)).limit(1);
  // The device must still belong to the recipient in the same org (a token can change hands).
  if (!dev || !n || dev.disabledAt || dev.userId !== n.userId || dev.orgId !== n.orgId) return "skipped";
  const cfg = pushConfig();
  if (!platformOn(cfg, dev.platform as PushPlatform)) return "skipped";
  const [{ unread }] = await db
    .select({ unread: sql<number>`count(*)::int` })
    .from(notifications)
    .where(and(eq(notifications.orgId, n.orgId), eq(notifications.userId, n.userId), isNull(notifications.readAt)));
  const msg = messageFor(n, unread);
  let out: SendOutcome;
  if (dev.platform === "android") out = await sendFcm(cfg.fcm!, dev.token, msg);
  else if (dev.platform === "ios") out = await sendApns(cfg.apns!, dev.token, msg);
  else if (dev.webKeys) out = await sendWebPush(cfg.vapid!, dev.token, dev.webKeys, msg);
  else out = { status: "invalid", reason: "web subscription without keys" };

  const now = new Date();
  if (out.status === "ok") {
    await db.update(pushDevices).set({ lastSuccessAt: now, failureCount: 0, lastError: null }).where(eq(pushDevices.id, dev.id));
    return "sent";
  }
  if (out.status === "invalid") {
    await db
      .update(pushDevices)
      .set({ disabledAt: now, disabledReason: "invalid_token", lastError: out.reason, updatedAt: now })
      .where(and(eq(pushDevices.id, dev.id), isNull(pushDevices.disabledAt)));
    await audit({ orgId: dev.orgId, userId: dev.userId, ip: null }, "push_device.pruned", { type: "push_device", id: dev.id }, { platform: dev.platform, reason: out.reason });
    return "pruned";
  }
  await db.update(pushDevices).set({ failureCount: sql`${pushDevices.failureCount} + 1`, lastError: out.reason }).where(eq(pushDevices.id, dev.id));
  if (out.status === "retry") throw new Error(`push retry: ${out.reason}`);
  console.warn(`[push] ${dev.platform} send failed permanently: ${out.reason}`);
  return "failed";
}

registerJob(SEND_JOB, async (p) => void (await runPushSend(p)));

registerNotificationChannel({
  id: "push",
  enabled: () => pushConfig().any,
  deliver: async (rows) => void (await deliverPush(rows)),
});

/** Admin/diagnostic summary for the settings screen (no secrets). */
export function pushSetupSummary() {
  const c = pushConfig();
  return { requested: c.requested, ...publicPushStatus(c), reasons: c.reasons };
}
