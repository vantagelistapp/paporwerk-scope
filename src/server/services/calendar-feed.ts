import "server-only";
import { and, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/server/db";
import { calendarFeeds, memberships, organizations, scheduleEvents } from "@/server/db/schema";
import { assertCan, can, type OrgContext } from "@/server/context";
import { audit } from "@/server/audit";
import { randomToken, sha256 } from "@/server/auth/crypto";
import { env } from "@/server/env";
import { owned } from "@/server/tenancy";
import type { Role } from "@/lib/contracts/domain";
import type { PlanId } from "@/lib/plans";
import { EVENT_TYPE_META, type EventType } from "@/lib/schedule/events";
import { buildCalendar, type IcsEvent } from "@/lib/schedule/ics";
import { addDays, dayKey, orgTimeZone } from "@/lib/schedule/time";
import { getEvent, getOrgTimeZone, listEvents, type EventView } from "./schedule";

/**
 * Private calendar subscriptions (iCalendar / ICS) so people see their schedule in Google, Apple
 * or Outlook calendars for free: GET /api/calendar/<token>.ics. The raw token appears only in the
 * URL shown once after (re)generating; only sha256("calendar:"+token) is stored. Regenerating
 * revokes the previous URL; revoking stops it immediately. Each fetch re-checks the membership and
 * the CURRENT role (a removed teammate's feed goes dead; a field tech's feed follows tenancy).
 * Feeds cover 60 days back to 365 days ahead.
 */
export const FEED_SCOPES = ["mine", "all"] as const;
export type FeedScope = (typeof FEED_SCOPES)[number];
export const hashFeedToken = (token: string) => sha256(`calendar:${token}`);

const appUrl = () => env().APP_URL.replace(/\/$/, "");
export const feedUrl = (token: string) => `${appUrl()}/api/calendar/${token}.ics`;

export async function getFeedStatus(ctx: OrgContext) {
  assertCan(ctx, "schedule.view");
  const [f] = await db.select().from(calendarFeeds).where(and(eq(calendarFeeds.orgId, ctx.orgId), eq(calendarFeeds.userId, ctx.userId), isNull(calendarFeeds.revokedAt))).limit(1);
  return f ? { id: f.id, scope: f.scope as FeedScope, createdAt: f.createdAt, lastAccessedAt: f.lastAccessedAt, accessCount: f.accessCount } : null;
}

/** Create (or replace) my feed. Returns the URL — the only time it is ever shown. */
export async function createFeed(ctx: OrgContext, scopeInput: FeedScope = "mine") {
  assertCan(ctx, "schedule.view");
  const scope = z.enum(FEED_SCOPES).parse(scopeInput);
  if (scope === "all") assertCan(ctx, "schedule.feedAll", "Only office roles can subscribe to the whole company's schedule.");
  const token = randomToken(32);
  await db.transaction(async (tx) => {
    await tx.update(calendarFeeds).set({ revokedAt: new Date() }).where(and(eq(calendarFeeds.orgId, ctx.orgId), eq(calendarFeeds.userId, ctx.userId), isNull(calendarFeeds.revokedAt)));
    await tx.insert(calendarFeeds).values({ orgId: ctx.orgId, userId: ctx.userId, tokenHash: hashFeedToken(token), scope });
    await audit(ctx, "calendar_feed.create", { type: "user", id: ctx.userId }, { scope }, tx);
  });
  return { url: feedUrl(token), scope };
}

export async function revokeFeed(ctx: OrgContext) {
  const r = await db.update(calendarFeeds).set({ revokedAt: new Date() }).where(and(eq(calendarFeeds.orgId, ctx.orgId), eq(calendarFeeds.userId, ctx.userId), isNull(calendarFeeds.revokedAt))).returning({ id: calendarFeeds.id });
  if (r.length) await audit(ctx, "calendar_feed.revoke", { type: "user", id: ctx.userId });
  return r.length > 0;
}

function toIcs(v: EventView, tz: string): IcsEvent {
  const e = v.event;
  const lines = [
    v.project ? `Project: ${v.project.name} (${v.project.referenceNumber})` : null,
    v.assignees.length ? `Crew: ${v.assignees.map((a) => a.name).join(", ")}` : null,
    e.status === "completed" ? "Completed" : null,
    e.notes,
    `Open in PAPORWERK Scope: ${appUrl()}/app/schedule/${e.id}`,
  ].filter(Boolean);
  return {
    uid: `${e.id}@paporwerk-scope`,
    sequence: e.sequence,
    title: e.status === "completed" ? `✓ ${e.title}` : e.title,
    description: lines.join("\n"),
    location: e.location,
    url: `${appUrl()}/app/schedule/${e.id}`,
    startsAt: e.startsAt,
    endsAt: e.endsAt,
    allDay: e.allDay ? { startDay: dayKey(e.startsAt, tz), endDay: dayKey(e.endsAt, tz) } : null,
    status: e.status as IcsEvent["status"],
    createdAt: e.createdAt,
    updatedAt: e.updatedAt,
    categories: [EVENT_TYPE_META[e.type as EventType]?.label ?? "Event"],
    reminderMinutes: e.reminderMinutes,
  };
}

/** The ICS body for a feed token, or null (unknown / revoked / no longer a member). */
export async function feedCalendar(token: string, now = new Date()): Promise<string | null> {
  if (!/^[A-Za-z0-9_-]{20,100}$/.test(token)) return null;
  const [f] = await db
    .select({ feed: calendarFeeds, role: memberships.role, plan: organizations.plan, orgName: organizations.name, tz: organizations.timeZone })
    .from(calendarFeeds)
    .innerJoin(memberships, and(eq(memberships.orgId, calendarFeeds.orgId), eq(memberships.userId, calendarFeeds.userId)))
    .innerJoin(organizations, eq(organizations.id, calendarFeeds.orgId))
    .where(and(eq(calendarFeeds.tokenHash, hashFeedToken(token)), isNull(calendarFeeds.revokedAt)))
    .limit(1);
  if (!f) return null;
  const ctx: OrgContext = { orgId: f.feed.orgId, userId: f.feed.userId, role: f.role as Role, plan: f.plan as PlanId };
  if (!can(ctx, "schedule.view")) return null;
  const tz = orgTimeZone(f.tz);
  const mine = f.feed.scope !== "all" || !can(ctx, "schedule.feedAll");
  const today = dayKey(now, tz);
  const events = await listEvents(ctx, { from: new Date(`${addDays(today, -60)}T00:00:00Z`), to: new Date(`${addDays(today, 366)}T00:00:00Z`), mine, includeCancelled: true, limit: 2000 });
  await db.update(calendarFeeds).set({ lastAccessedAt: now, accessCount: sql`${calendarFeeds.accessCount} + 1` }).where(eq(calendarFeeds.id, f.feed.id));
  return buildCalendar({ name: `${f.orgName} — ${mine ? "My schedule" : "Schedule"}`, events: events.map((v) => toIcs(v, tz)), now, refreshMinutes: 60 });
}

/** Single-event .ics ("Add to calendar"). */
export async function eventCalendar(ctx: OrgContext, eventId: string) {
  await owned(ctx, scheduleEvents, eventId, "Event");
  const [v, tz] = await Promise.all([getEvent(ctx, eventId), getOrgTimeZone(ctx)]);
  return { filename: `${v.event.title.replace(/[^\w\- ]+/g, "").trim().slice(0, 60) || "event"}.ics`, body: buildCalendar({ name: v.event.title, events: [toIcs(v, tz)] }) };
}
