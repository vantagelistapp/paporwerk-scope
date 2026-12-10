import "server-only";
import { and, asc, eq, gte, inArray, ne, sql } from "drizzle-orm";
import { db } from "@/server/db";
import { integrationConnections, organizations, projects, scheduleEventAssignees, scheduleEvents, scheduleEventSync } from "@/server/db/schema";
import { enqueue, kickJobs, registerJob } from "@/server/jobs";
import { orgTimeZone } from "@/lib/schedule/time";
import { MAX_SYNC_ATTEMPTS, retryDelayMs, type GoogleCalendarConfig } from "../config";
import { findConnection, isConnected, logFinish, logStart, markNeedsReauth, touchConnection, updateSettings, withAdvisoryLock, type ConnectionRow, type SyncStatus } from "../connections";
import { errorText, IntegrationError, isRetryable, ReauthRequiredError } from "../errors";
import { gcalApi, gcalConfig } from "./client";
import { buildGoogleEvent, calendarSummary, googleEventId, shouldExist } from "./mapping";

/**
 * One-way push of each connected person's ASSIGNED schedule events into a dedicated
 * "Paporwerk Scope · <company>" calendar in their Google account (created with calendars.insert
 * under the least-privilege `calendar.app.created` scope).
 *
 * Event changes (create, edit, reschedule, reassign, cancel, complete, delete) queue `gcal.sync`
 * for the event; the job works out, per connected person, whether the event should be on their
 * calendar (assigned and not cancelled) and inserts / updates (If-Match etag) / deletes it.
 * `schedule_event_sync` maps (event, person) → Google event id + etag + the event `sequence` last
 * pushed, so unchanged events are skipped. Connecting (and "Sync now") backfills upcoming events.
 */
export const GCAL_JOB = "gcal.sync";
const PROVIDER = "google_calendar";
const MAP_PROVIDER = "google";

export interface GcalSettings { calendarId?: string | null; calendarName?: string | null; timeZone?: string | null }
export const gcalSettings = (c: Pick<ConnectionRow, "settings">) => (c.settings ?? {}) as GcalSettings;

export type GcalJobPayload =
  | { kind: "event"; orgId: string; eventId: string; onlyUserId?: string; attempt?: number; deletes?: { userId: string; calendarId: string | null; externalId: string }[] }
  | { kind: "user"; orgId: string; userId: string; attempt?: number }
  | { kind: "delete"; orgId: string; userId: string; calendarId: string | null; externalId: string; label?: string | null; attempt?: number };

type EventRow = typeof scheduleEvents.$inferSelect;

async function orgInfo(orgId: string) {
  const [o] = await db.select({ name: organizations.name, tz: organizations.timeZone }).from(organizations).where(eq(organizations.id, orgId)).limit(1);
  return { name: o?.name ?? "Company", tz: orgTimeZone(o?.tz) };
}

const calPath = (calId: string) => `/calendars/${encodeURIComponent(calId)}`;

/** Creates the dedicated calendar (or confirms the stored one still exists). Clears stale mappings when it's new. */
export async function ensureCalendar(cfg: GoogleCalendarConfig, conn: ConnectionRow, opts: { verify?: boolean } = {}): Promise<string> {
  const s = gcalSettings(conn);
  if (s.calendarId && !opts.verify) return s.calendarId;
  if (s.calendarId) {
    const r = await gcalApi(cfg, conn, "GET", calPath(s.calendarId));
    if (r.status === 200) return s.calendarId;
  }
  const org = await orgInfo(conn.orgId);
  const name = calendarSummary(org.name);
  const r = await gcalApi<{ id: string; summary?: string }>(cfg, conn, "POST", "/calendars", {
    body: { summary: name, description: "Your assigned visits and work days from Paporwerk Scope. Updated automatically — edit events in Paporwerk Scope.", timeZone: org.tz },
  });
  if (r.status !== 200 || !r.json?.id) throw new IntegrationError(`Couldn't create the Paporwerk Scope calendar (${r.status}).`, { retryable: r.status >= 500 });
  await db.delete(scheduleEventSync).where(and(eq(scheduleEventSync.orgId, conn.orgId), eq(scheduleEventSync.userId, conn.userId!), eq(scheduleEventSync.externalProvider, MAP_PROVIDER)));
  const patch = { calendarId: r.json.id, calendarName: r.json.summary ?? name, timeZone: org.tz };
  await updateSettings(conn, patch);
  conn.settings = { ...(conn.settings as object), ...patch };
  return r.json.id;
}

type Outcome = { status: SyncStatus; action: string; externalId?: string | null; note?: string | null };

async function deleteRemote(cfg: GoogleCalendarConfig, conn: ConnectionRow, calendarId: string | null, externalId: string): Promise<Outcome> {
  const calId = calendarId ?? gcalSettings(conn).calendarId;
  if (!calId) return { status: "skipped", action: "delete", note: "No calendar" };
  const r = await gcalApi(cfg, conn, "DELETE", `${calPath(calId)}/events/${encodeURIComponent(externalId)}`);
  // 404/410: already gone (deleted in Google, or the calendar was removed) — the goal is met.
  return { status: "success", action: "delete", externalId, note: r.status === 404 || r.status === 410 ? "Already removed in Google" : null };
}

/** Brings one (event, person) pair in line. `event` null = deleted in Paporwerk. */
export async function syncEventForUser(cfg: GoogleCalendarConfig, conn: ConnectionRow, event: EventRow | null, opts: { force?: boolean } = {}): Promise<Outcome> {
  const userId = conn.userId!;
  const [map] = event
    ? await db.select().from(scheduleEventSync).where(and(eq(scheduleEventSync.eventId, event.id), eq(scheduleEventSync.userId, userId), eq(scheduleEventSync.externalProvider, MAP_PROVIDER))).limit(1)
    : [];
  const [assigned] = event ? await db.select({ id: scheduleEventAssignees.id }).from(scheduleEventAssignees).where(and(eq(scheduleEventAssignees.orgId, conn.orgId), eq(scheduleEventAssignees.eventId, event.id), eq(scheduleEventAssignees.userId, userId))).limit(1) : [];
  const want = !!event && !!assigned && shouldExist(event);
  if (!want) {
    if (!map) return { status: "skipped", action: "delete", note: "Not on this calendar" };
    const r = await deleteRemote(cfg, conn, map.externalCalendarId, map.externalId);
    await db.delete(scheduleEventSync).where(eq(scheduleEventSync.id, map.id));
    return r;
  }
  const calId = await ensureCalendar(cfg, conn);
  if (map && map.externalCalendarId === calId && map.syncedSequence === event.sequence && !opts.force) return { status: "skipped", action: "update", externalId: map.externalId, note: "Already up to date" };

  const org = await orgInfo(conn.orgId);
  const [p] = event.projectId ? await db.select({ name: projects.name }).from(projects).where(and(eq(projects.orgId, conn.orgId), eq(projects.id, event.projectId))).limit(1) : [];
  const body = buildGoogleEvent({ ...event, projectName: p?.name ?? null }, { timeZone: org.tz, appUrl: cfg.appUrl, orgName: org.name });
  const id = map?.externalId ?? googleEventId(event.id);
  const eventsPath = `${calPath(calId)}/events`;
  let note: string | null = null;
  let action = map ? "update" : "create";

  const put = (ifMatch: string | null) => gcalApi<{ id: string; etag?: string }>(cfg, conn, "PUT", `${eventsPath}/${encodeURIComponent(id)}`, { body, ifMatch });
  let r: { status: number; json: { id: string; etag?: string } | null };
  if (map && map.externalCalendarId === calId) {
    r = await put(map.externalEtag);
    if (r.status === 412) {
      note = "Overwrote changes made directly in Google Calendar (Paporwerk Scope is the source).";
      r = await put(null);
    }
    if (r.status === 404 || r.status === 410) {
      action = "create";
      r = await gcalApi(cfg, conn, "POST", eventsPath, { body });
    }
  } else {
    r = await gcalApi(cfg, conn, "POST", eventsPath, { body });
    if (r.status === 409) r = await put(null); // already there (a retried insert, or a previous mapping lost)
  }
  if (r.status === 404) {
    // The calendar itself is gone (deleted in Google): make a new one and push again once.
    await updateSettings(conn, { calendarId: null });
    conn.settings = { ...(conn.settings as object), calendarId: null };
    const fresh = await ensureCalendar(cfg, conn);
    r = await gcalApi(cfg, conn, "POST", `${calPath(fresh)}/events`, { body });
    if (r.status === 409) r = await gcalApi(cfg, conn, "PUT", `${calPath(fresh)}/events/${encodeURIComponent(id)}`, { body });
    note = "The Paporwerk Scope calendar was missing in Google and was created again.";
  }
  if (r.status !== 200 || !r.json?.id) throw new IntegrationError(`Google Calendar answered ${r.status}`, { retryable: r.status >= 500 });
  const finalCal = gcalSettings(conn).calendarId ?? calId;
  const now = new Date();
  await db
    .insert(scheduleEventSync)
    .values({ orgId: conn.orgId, eventId: event.id, userId, externalProvider: MAP_PROVIDER, externalCalendarId: finalCal, externalId: r.json.id, externalEtag: r.json.etag ?? null, externalSyncedAt: now, syncedSequence: event.sequence })
    .onConflictDoUpdate({
      target: [scheduleEventSync.eventId, scheduleEventSync.userId, scheduleEventSync.externalProvider],
      set: { externalCalendarId: finalCal, externalId: r.json.id, externalEtag: r.json.etag ?? null, externalSyncedAt: now, syncedSequence: event.sequence },
    });
  return { status: note ? "warning" : "success", action, externalId: r.json.id, note };
}

/* ─────────── Attempts + retries ─────────── */

async function attempt(conn: ConnectionRow, entity: { id: string | null; label: string | null }, retryPayload: GcalJobPayload, n: number, fn: () => Promise<Outcome>): Promise<SyncStatus> {
  const logId = await logStart({ orgId: conn.orgId, connectionId: conn.id, provider: PROVIDER, userId: conn.userId, entityType: "event", entityId: entity.id, entityLabel: entity.label, attempt: n });
  try {
    const r = await fn();
    await logFinish(logId, r.status, { action: r.action, externalId: r.externalId ?? null, error: r.note ?? null });
    if (r.status !== "skipped") await touchConnection(conn, true);
    return r.status;
  } catch (e) {
    if (e instanceof ReauthRequiredError) {
      await logFinish(logId, "failed", { error: e });
      await markNeedsReauth(conn, e.message);
      return "failed";
    }
    if (isRetryable(e) && n < MAX_SYNC_ATTEMPTS) {
      const at = new Date(Date.now() + retryDelayMs(n + 1, e instanceof IntegrationError ? (e.opts.retryAfterMs ?? null) : null));
      await enqueue(GCAL_JOB, { ...retryPayload, attempt: n + 1 }, conn.orgId, at, { maxAttempts: 2 });
      await logFinish(logId, "retrying", { error: e, nextAttemptAt: at });
      return "retrying";
    }
    await logFinish(logId, "failed", { error: e });
    await touchConnection(conn, false, errorText(e));
    return "failed";
  }
}

async function userConnections(orgId: string, userIds: string[]) {
  if (!userIds.length) return [];
  const rows = await db.select().from(integrationConnections).where(and(eq(integrationConnections.orgId, orgId), eq(integrationConnections.provider, PROVIDER), inArray(integrationConnections.userId, userIds)));
  return rows.filter(isConnected);
}

export async function runGcalJob(p: GcalJobPayload) {
  const cfg = gcalConfig();
  if (!cfg.enabled) return { skipped: "Google Calendar sync is off" };
  const n = p.attempt ?? 1;
  if (p.kind === "delete") {
    const [conn] = await userConnections(p.orgId, [p.userId]);
    if (!conn) return { skipped: "not connected" };
    await withAdvisoryLock(`gcal-sync:${conn.id}`, () => attempt(conn, { id: null, label: p.label ?? null }, p, n, () => deleteRemote(cfg, conn, p.calendarId, p.externalId)));
    return { ok: true };
  }
  if (p.kind === "user") {
    const [conn] = await userConnections(p.orgId, [p.userId]);
    if (!conn) return { skipped: "not connected" };
    await withAdvisoryLock(`gcal-sync:${conn.id}`, () => backfillUser(cfg, conn, n));
    return { ok: true };
  }
  // kind "event"
  for (const d of p.deletes ?? []) {
    const [conn] = await userConnections(p.orgId, [d.userId]);
    if (!conn) continue;
    await withAdvisoryLock(`gcal-sync:${conn.id}`, () => attempt(conn, { id: p.eventId, label: null }, { kind: "delete", orgId: p.orgId, userId: d.userId, calendarId: d.calendarId, externalId: d.externalId }, n, () => deleteRemote(cfg, conn, d.calendarId, d.externalId)));
  }
  const [event] = await db.select().from(scheduleEvents).where(and(eq(scheduleEvents.orgId, p.orgId), eq(scheduleEvents.id, p.eventId))).limit(1);
  if (!event) return { ok: true };
  const assignees = (await db.select({ userId: scheduleEventAssignees.userId }).from(scheduleEventAssignees).where(and(eq(scheduleEventAssignees.orgId, p.orgId), eq(scheduleEventAssignees.eventId, event.id)))).map((r) => r.userId);
  const mapped = (await db.select({ userId: scheduleEventSync.userId }).from(scheduleEventSync).where(and(eq(scheduleEventSync.orgId, p.orgId), eq(scheduleEventSync.eventId, event.id), eq(scheduleEventSync.externalProvider, MAP_PROVIDER)))).map((r) => r.userId);
  const users = p.onlyUserId ? [p.onlyUserId] : [...new Set([...assignees, ...mapped])];
  for (const conn of await userConnections(p.orgId, users)) {
    await withAdvisoryLock(`gcal-sync:${conn.id}`, () =>
      attempt(conn, { id: event.id, label: event.title }, { kind: "event", orgId: p.orgId, eventId: event.id, onlyUserId: conn.userId! }, n, () => syncEventForUser(cfg, conn, event)),
    );
  }
  return { ok: true };
}

/**
 * Connect / "Sync now": verifies (or creates) the calendar, pushes every upcoming event the person
 * is assigned to (up to 500, ending from now on), and removes mapped events they're no longer on.
 */
export async function backfillUser(cfg: GoogleCalendarConfig, conn: ConnectionRow, n = 1, now = new Date()) {
  const logId = await logStart({ orgId: conn.orgId, connectionId: conn.id, provider: PROVIDER, userId: conn.userId, entityType: "calendar", entityLabel: "Upcoming events", action: "backfill", attempt: n });
  try {
    await ensureCalendar(cfg, conn, { verify: true });
    await logFinish(logId, "success", { externalId: gcalSettings(conn).calendarId ?? null });
  } catch (e) {
    if (e instanceof ReauthRequiredError) {
      await logFinish(logId, "failed", { error: e });
      await markNeedsReauth(conn, e.message);
      return;
    }
    if (isRetryable(e) && n < MAX_SYNC_ATTEMPTS) {
      const at = new Date(Date.now() + retryDelayMs(n + 1, e instanceof IntegrationError ? (e.opts.retryAfterMs ?? null) : null));
      await enqueue(GCAL_JOB, { kind: "user", orgId: conn.orgId, userId: conn.userId!, attempt: n + 1 } satisfies GcalJobPayload, conn.orgId, at, { maxAttempts: 2 });
      await logFinish(logId, "retrying", { error: e, nextAttemptAt: at });
    } else {
      await logFinish(logId, "failed", { error: e });
      await touchConnection(conn, false, errorText(e));
    }
    return;
  }
  const upcoming = await db
    .select({ e: scheduleEvents })
    .from(scheduleEvents)
    .innerJoin(scheduleEventAssignees, and(eq(scheduleEventAssignees.eventId, scheduleEvents.id), eq(scheduleEventAssignees.userId, conn.userId!)))
    .where(and(eq(scheduleEvents.orgId, conn.orgId), ne(scheduleEvents.status, "cancelled"), gte(scheduleEvents.endsAt, now)))
    .orderBy(asc(scheduleEvents.startsAt))
    .limit(500);
  for (const { e } of upcoming) {
    await attempt(conn, { id: e.id, label: e.title }, { kind: "event", orgId: conn.orgId, eventId: e.id, onlyUserId: conn.userId! }, 1, () => syncEventForUser(cfg, conn, e));
  }
  // Mapped events that should no longer be there (unassigned / cancelled while disconnected).
  const stale = await db
    .select({ e: scheduleEvents })
    .from(scheduleEventSync)
    .innerJoin(scheduleEvents, eq(scheduleEvents.id, scheduleEventSync.eventId))
    .where(and(eq(scheduleEventSync.orgId, conn.orgId), eq(scheduleEventSync.userId, conn.userId!), eq(scheduleEventSync.externalProvider, MAP_PROVIDER),
      sql`(${scheduleEvents.status} = 'cancelled' or not exists (select 1 from schedule_event_assignees a where a.event_id = ${scheduleEvents.id} and a.user_id = ${conn.userId}))`))
    .limit(500);
  for (const { e } of stale) {
    await attempt(conn, { id: e.id, label: e.title }, { kind: "event", orgId: conn.orgId, eventId: e.id, onlyUserId: conn.userId! }, 1, () => syncEventForUser(cfg, conn, e));
  }
}

registerJob(GCAL_JOB, async (payload) => {
  await runGcalJob(payload as unknown as GcalJobPayload);
});

/** True when anyone in the org has Google Calendar connected (cheap gate for schedule hooks). */
async function anyConnected(orgId: string) {
  const [r] = await db.select({ id: integrationConnections.id }).from(integrationConnections).where(and(eq(integrationConnections.orgId, orgId), eq(integrationConnections.provider, PROVIDER), eq(integrationConnections.status, "connected"))).limit(1);
  return !!r;
}

/** Schedule hook: queue a sync for these events (after they were created / changed). */
export async function queueEventSync(orgId: string, eventIds: string[], deletes: { eventId: string; userId: string; calendarId: string | null; externalId: string }[] = []) {
  if (!gcalConfig().enabled || (!eventIds.length && !deletes.length)) return false;
  if (!(await anyConnected(orgId))) return false;
  for (const id of eventIds) await enqueue(GCAL_JOB, { kind: "event", orgId, eventId: id, attempt: 1 } satisfies GcalJobPayload, orgId, undefined, { maxAttempts: 2 });
  const byEvent = new Map<string, typeof deletes>();
  for (const d of deletes) byEvent.set(d.eventId, [...(byEvent.get(d.eventId) ?? []), d]);
  for (const [eventId, ds] of byEvent)
    await enqueue(GCAL_JOB, { kind: "event", orgId, eventId, attempt: 1, deletes: ds.map(({ userId, calendarId, externalId }) => ({ userId, calendarId, externalId })) } satisfies GcalJobPayload, orgId, undefined, { maxAttempts: 2 });
  kickJobs();
  return true;
}

/** Mappings of an event about to be deleted (the rows cascade away with it). */
export async function mappingsOf(orgId: string, eventId: string) {
  return db
    .select({ eventId: scheduleEventSync.eventId, userId: scheduleEventSync.userId, calendarId: scheduleEventSync.externalCalendarId, externalId: scheduleEventSync.externalId })
    .from(scheduleEventSync)
    .where(and(eq(scheduleEventSync.orgId, orgId), eq(scheduleEventSync.eventId, eventId), eq(scheduleEventSync.externalProvider, MAP_PROVIDER)));
}

export async function queueUserBackfill(orgId: string, userId: string) {
  if (!gcalConfig().enabled) return false;
  const conn = await findConnection(orgId, PROVIDER, userId);
  if (!isConnected(conn)) return false;
  await enqueue(GCAL_JOB, { kind: "user", orgId, userId, attempt: 1 } satisfies GcalJobPayload, orgId, undefined, { maxAttempts: 2 });
  kickJobs();
  return true;
}
