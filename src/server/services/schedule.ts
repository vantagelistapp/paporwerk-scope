import "server-only";
import { randomUUID } from "node:crypto";
import { and, asc, eq, gt, gte, inArray, isNull, lt, lte, ne, notInArray, or, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { db, type DbOrTx } from "@/server/db";
import { memberships, organizations, projectMembers, projects, properties, scheduleEventAssignees, scheduleEvents, users } from "@/server/db/schema";
import { assertCan, can, effectiveRole, type OrgContext } from "@/server/context";
import { inOrg, owned } from "@/server/tenancy";
import { audit } from "@/server/audit";
import { forbidden, notFound } from "@/server/errors";
import type { Role } from "@/lib/contracts/domain";
import {
  DEFAULT_REMINDER_MINUTES, EVENT_TYPES, EVENT_TYPE_META, MAX_REPEAT_WORKDAYS, dayRange, isReminderMinutes, overlaps, type EventStatus, type EventType,
} from "@/lib/schedule/events";
import { addDays, dayKey, fmtDay, fmtTime, isDayKey, isHhmm, isValidTimeZone, nextWorkdays, orgTimeZone, startOfDay, zonedToUtc } from "@/lib/schedule/time";
import { notify } from "./notifications";
import { afterEventsChange, beforeEventDelete } from "@/server/integrations/hooks";

/**
 * Scheduling: site visits, work days, inspections, estimate appointments and meetings, with crew
 * assignments and reminders.
 *
 * - Instants are UTC; all day math uses the org time zone (organizations.time_zone, set from the
 *   first scheduler's browser when still empty).
 * - Visibility: `schedule.view` for everyone; field techs see events they're assigned to or that
 *   belong to projects they're assigned to (tenancy.ts roleScope on schedule_events).
 * - Editing: `schedule.edit` (owner / admin / estimator). Completing: `schedule.complete`; a field
 *   tech only for events they're on.
 * - Assigning a field tech to a project event also adds them to the project crew, so they can open
 *   the job (address, photos, capture) they're sent to.
 * - Double booking is a warning (returned as `conflicts`), never a block.
 * - Reminders: reminderAt = start − reminderMinutes (all-day events: 7:00 local on the first day
 *   − the offset). The sweep (`sweepDueReminders`) notifies assignees and stamps reminderSentAt in
 *   one transaction; any change to time or reminder re-arms it. Reminders whose time already
 *   passed when the event was saved are not sent.
 */

export type ScheduleEventRow = typeof scheduleEvents.$inferSelect;
export interface EventAssignee { userId: string; name: string; role: Role }
export interface EventView {
  event: ScheduleEventRow;
  project: { id: string; name: string; referenceNumber: string } | null;
  assignees: EventAssignee[];
}
export interface Conflict {
  userId: string;
  name: string;
  eventId: string;
  title: string;
  startsAt: Date;
  endsAt: Date;
  allDay: boolean;
}

const ALL_DAY_REMINDER_ANCHOR = "07:00";

/* ─────────── Input ─────────── */

const optText = (max: number) => z.string().trim().max(max).optional().nullable().transform((v) => (v ? v : null));

export const EventInput = z
  .object({
    type: z.enum(EVENT_TYPES).default("site_visit"),
    projectId: z.string().uuid().optional().nullable().or(z.literal("")).transform((v) => v || null),
    title: optText(160),
    notes: optText(4000),
    date: z.string().refine(isDayKey, "Pick a date"),
    allDay: z.boolean().default(false),
    startTime: z.string().optional().nullable(),
    /** Timed events. */
    durationMinutes: z.number().int().min(5, "At least 5 minutes").max(24 * 60, "At most 24 hours").default(60),
    /** All-day events: how many days (1 = just that day). */
    days: z.number().int().min(1).max(31).default(1),
    /** undefined = use the project's property address; "" / null = no location. */
    location: z.string().trim().max(500).optional().nullable(),
    assigneeIds: z.array(z.string().uuid()).max(50).default([]),
    reminderMinutes: z.number().int().nullable().default(DEFAULT_REMINDER_MINUTES).refine(isReminderMinutes, "Pick a reminder"),
    /** Create only: also schedule the same time on the next N workdays (separate events). */
    repeatWorkdays: z.number().int().min(0).max(MAX_REPEAT_WORKDAYS).default(0),
    /** The scheduler's browser zone; only used to set the org zone the first time. */
    timeZone: z.string().max(64).optional().nullable(),
  })
  .superRefine((v, c) => {
    if (!v.allDay && !isHhmm(v.startTime)) c.addIssue({ code: "custom", path: ["startTime"], message: "Pick a start time" });
  });
export type EventInputT = z.input<typeof EventInput>;

/* ─────────── Helpers ─────────── */

export async function getOrgTimeZone(ctx: Pick<OrgContext, "orgId">, tx: DbOrTx = db): Promise<string> {
  const [o] = await tx.select({ tz: organizations.timeZone }).from(organizations).where(eq(organizations.id, ctx.orgId));
  return orgTimeZone(o?.tz);
}

/** Sets the org zone from the browser the first time anyone schedules (never overwrites). */
async function ensureOrgTimeZone(ctx: OrgContext, browserTz: string | null | undefined): Promise<string> {
  if (isValidTimeZone(browserTz)) {
    await db.update(organizations).set({ timeZone: browserTz }).where(and(eq(organizations.id, ctx.orgId), isNull(organizations.timeZone)));
  }
  return getOrgTimeZone(ctx);
}

export function formatPropertyAddress(p: Pick<typeof properties.$inferSelect, "addressLine1" | "addressLine2" | "city" | "region" | "postalCode"> | null | undefined) {
  if (!p) return "";
  const cityLine = [p.city, [p.region, p.postalCode].filter(Boolean).join(" ")].filter(Boolean).join(", ");
  return [p.addressLine1, p.addressLine2, cityLine].filter(Boolean).join(", ");
}

async function projectWithAddress(ctx: OrgContext, projectId: string) {
  const p = await owned(ctx, projects, projectId, "Project");
  const [prop] = p.propertyId ? await db.select().from(properties).where(and(eq(properties.id, p.propertyId), eq(properties.orgId, ctx.orgId))) : [];
  return { project: p, address: formatPropertyAddress(prop) || (prop?.name ?? "") };
}

interface Times { startsAt: Date; endsAt: Date }
function resolveTimes(d: z.output<typeof EventInput>, day: string, tz: string): Times {
  if (d.allDay) return { startsAt: startOfDay(day, tz), endsAt: startOfDay(addDays(day, d.days), tz) };
  const startsAt = zonedToUtc(day, d.startTime!, tz);
  return { startsAt, endsAt: new Date(startsAt.getTime() + d.durationMinutes * 60_000) };
}

/** When the reminder fires, and whether it counts as already handled (its time has passed). */
export function reminderFor(e: { startsAt: Date; allDay: boolean; reminderMinutes: number | null }, tz: string, now = new Date()) {
  if (e.reminderMinutes == null) return { reminderAt: null, reminderSentAt: null };
  const anchor = e.allDay ? zonedToUtc(dayKey(e.startsAt, tz), ALL_DAY_REMINDER_ANCHOR, tz) : e.startsAt;
  const reminderAt = new Date(anchor.getTime() - e.reminderMinutes * 60_000);
  return { reminderAt, reminderSentAt: reminderAt.getTime() <= now.getTime() ? now : null };
}

async function validateAssignees(ctx: OrgContext, ids: string[]): Promise<{ userId: string; name: string; role: Role }[]> {
  const unique = [...new Set(ids)];
  if (!unique.length) return [];
  const rows = await db
    .select({ userId: memberships.userId, name: users.name, role: memberships.role })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(and(eq(memberships.orgId, ctx.orgId), inArray(memberships.userId, unique)));
  if (rows.length !== unique.length) throw notFound("Team member");
  return rows.map((r) => ({ ...r, role: r.role as Role }));
}

/** Field techs sent to a project event join the project crew (so they can open the job). */
async function addFieldTechsToCrew(ctx: OrgContext, projectId: string | null, people: { userId: string; role: Role }[], tx: DbOrTx) {
  if (!projectId) return;
  const techs = people.filter((p) => p.role === "field_tech").map((p) => p.userId);
  if (!techs.length) return;
  const added = await tx
    .insert(projectMembers)
    .values(techs.map((userId) => ({ orgId: ctx.orgId, projectId, userId, addedBy: ctx.userId })))
    .onConflictDoNothing()
    .returning({ userId: projectMembers.userId });
  if (added.length) await audit(ctx, "project.crew", { type: "project", id: projectId }, { projectId, added: added.map((a) => a.userId), removed: [], via: "schedule" }, tx);
}

export function whenLabel(e: Pick<ScheduleEventRow, "startsAt" | "endsAt" | "allDay">, tz: string) {
  const day = fmtDay(dayKey(e.startsAt, tz));
  if (e.allDay) {
    const last = dayKey(new Date(e.endsAt.getTime() - 1), tz);
    const first = dayKey(e.startsAt, tz);
    return last !== first ? `${day} – ${fmtDay(last)} (all day)` : `${day} (all day)`;
  }
  return `${day} · ${fmtTime(e.startsAt, tz)}–${fmtTime(e.endsAt, tz)}`;
}
const eventLink = (id: string) => `/app/schedule/${id}`;
const typeLabel = (t: string) => EVENT_TYPE_META[t as EventType]?.label ?? "Event";

/* ─────────── Reads ─────────── */

async function attach(ctx: OrgContext, rows: ScheduleEventRow[]): Promise<EventView[]> {
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id);
  const projectIds = [...new Set(rows.map((r) => r.projectId).filter((x): x is string => !!x))];
  const [people, projs] = await Promise.all([
    db
      .select({ eventId: scheduleEventAssignees.eventId, userId: users.id, name: users.name, role: memberships.role })
      .from(scheduleEventAssignees)
      .innerJoin(users, eq(users.id, scheduleEventAssignees.userId))
      .leftJoin(memberships, and(eq(memberships.userId, scheduleEventAssignees.userId), eq(memberships.orgId, ctx.orgId)))
      .where(and(eq(scheduleEventAssignees.orgId, ctx.orgId), inArray(scheduleEventAssignees.eventId, ids)))
      .orderBy(asc(users.name)),
    projectIds.length
      ? db.select({ id: projects.id, name: projects.name, referenceNumber: projects.referenceNumber }).from(projects).where(and(eq(projects.orgId, ctx.orgId), inArray(projects.id, projectIds)))
      : Promise.resolve([]),
  ]);
  const byEvent = new Map<string, EventAssignee[]>();
  for (const p of people) byEvent.set(p.eventId, [...(byEvent.get(p.eventId) ?? []), { userId: p.userId, name: p.name, role: (p.role ?? "viewer") as Role }]);
  const projById = new Map(projs.map((p) => [p.id, p]));
  return rows.map((event) => ({ event, project: event.projectId ? projById.get(event.projectId) ?? null : null, assignees: byEvent.get(event.id) ?? [] }));
}

const assignedTo = (ctx: Pick<OrgContext, "orgId">, userId: string) =>
  sql`${scheduleEvents.id} in (select sea.event_id from schedule_event_assignees sea where sea.org_id = ${ctx.orgId} and sea.user_id = ${userId})`;

export interface ListEventsOpts {
  from: Date;
  to: Date;
  /** Only events this member is assigned to. */
  assigneeId?: string | null;
  /** Only my events (assigned to me). */
  mine?: boolean;
  projectId?: string | null;
  includeCancelled?: boolean;
  limit?: number;
}

/** Events overlapping [from, to), with project and crew. */
export async function listEvents(ctx: OrgContext, o: ListEventsOpts): Promise<EventView[]> {
  assertCan(ctx, "schedule.view");
  const conds: (SQL | undefined)[] = [lt(scheduleEvents.startsAt, o.to), gt(scheduleEvents.endsAt, o.from)];
  if (!o.includeCancelled) conds.push(ne(scheduleEvents.status, "cancelled"));
  if (o.mine) conds.push(assignedTo(ctx, ctx.userId));
  if (o.assigneeId) {
    if (!z.string().uuid().safeParse(o.assigneeId).success) return [];
    conds.push(assignedTo(ctx, o.assigneeId));
  }
  if (o.projectId) conds.push(eq(scheduleEvents.projectId, o.projectId));
  const rows = await db
    .select()
    .from(scheduleEvents)
    .where(inOrg(ctx, scheduleEvents, ...conds))
    .orderBy(asc(scheduleEvents.startsAt), asc(scheduleEvents.endsAt))
    .limit(Math.min(o.limit ?? 1000, 2000));
  return attach(ctx, rows);
}

export async function getEvent(ctx: OrgContext, id: string): Promise<EventView> {
  assertCan(ctx, "schedule.view");
  const e = await owned(ctx, scheduleEvents, id, "Event");
  return (await attach(ctx, [e]))[0];
}

/** Upcoming (and, with `past`, recent) events of one project. */
export async function projectEvents(ctx: OrgContext, projectId: string, opts: { pastDays?: number; limit?: number } = {}) {
  assertCan(ctx, "schedule.view");
  await owned(ctx, projects, projectId, "Project");
  const from = new Date(Date.now() - (opts.pastDays ?? 0) * 864e5);
  const rows = await db
    .select()
    .from(scheduleEvents)
    .where(inOrg(ctx, scheduleEvents, eq(scheduleEvents.projectId, projectId), gt(scheduleEvents.endsAt, from)))
    .orderBy(asc(scheduleEvents.startsAt))
    .limit(opts.limit ?? 100);
  return attach(ctx, rows);
}

/** A project's schedule split into upcoming (not yet ended) and recent (last `pastDays`, newest first). */
export async function projectSchedule(ctx: OrgContext, projectId: string, pastDays = 60, now = new Date()) {
  const all = await projectEvents(ctx, projectId, { pastDays });
  return {
    upcoming: all.filter((v) => v.event.endsAt.getTime() > now.getTime()),
    past: all.filter((v) => v.event.endsAt.getTime() <= now.getTime()).reverse(),
  };
}

/** Today's events for the Home card: field techs see theirs; everyone else the company's. */
export async function todaySchedule(ctx: OrgContext, now = new Date()) {
  const tz = await getOrgTimeZone(ctx);
  const today = dayKey(now, tz);
  const { start, end } = dayRange(today, today, tz);
  const mine = effectiveRole(ctx) === "field_tech";
  const events = await listEvents(ctx, { from: start, to: end, mine });
  return { tz, today, mine, events };
}

/** Assignee and project choices for the event sheet. */
export async function scheduleFormOptions(ctx: OrgContext) {
  assertCan(ctx, "schedule.edit");
  const [members, projs, tz] = await Promise.all([
    db
      .select({ userId: memberships.userId, name: users.name, email: users.email, role: memberships.role })
      .from(memberships)
      .innerJoin(users, eq(users.id, memberships.userId))
      .where(eq(memberships.orgId, ctx.orgId))
      .orderBy(asc(users.name)),
    db
      .select({ id: projects.id, name: projects.name, referenceNumber: projects.referenceNumber, status: projects.status, prop: properties })
      .from(projects)
      .leftJoin(properties, and(eq(properties.id, projects.propertyId), eq(properties.orgId, ctx.orgId)))
      .where(inOrg(ctx, projects, inArray(projects.status, ["draft", "active", "completed"])))
      .orderBy(sql`${projects.updatedAt} desc`)
      .limit(300),
    db.select({ tz: organizations.timeZone }).from(organizations).where(eq(organizations.id, ctx.orgId)),
  ]);
  return {
    members: members.map((m) => ({ ...m, role: m.role as Role })),
    projects: projs.map((p) => ({ id: p.id, name: p.name, referenceNumber: p.referenceNumber, address: formatPropertyAddress(p.prop) || (p.prop?.name ?? "") })),
    timeZone: orgTimeZone(tz[0]?.tz),
    timeZoneSet: !!tz[0]?.tz,
  };
}

/** Org members for the crew filter (anyone who can see the schedule). */
export async function crewFilterOptions(ctx: OrgContext) {
  assertCan(ctx, "schedule.view");
  return db
    .select({ userId: memberships.userId, name: users.name, role: memberships.role })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(eq(memberships.orgId, ctx.orgId))
    .orderBy(asc(users.name));
}

/* ─────────── Conflicts (double booking) ─────────── */

/** Scheduled events of `userIds` overlapping any of `spans` (excluding `excludeIds`). */
export async function findConflicts(ctx: OrgContext, spans: Times[], userIds: string[], excludeIds: string[] = []): Promise<Conflict[]> {
  const ids = [...new Set(userIds)].filter((u) => z.string().uuid().safeParse(u).success);
  if (!ids.length || !spans.length) return [];
  const overlapAny = or(...spans.map((s) => and(lt(scheduleEvents.startsAt, s.endsAt), gt(scheduleEvents.endsAt, s.startsAt))));
  const rows = await db
    .select({ userId: scheduleEventAssignees.userId, name: users.name, e: scheduleEvents })
    .from(scheduleEventAssignees)
    .innerJoin(scheduleEvents, eq(scheduleEvents.id, scheduleEventAssignees.eventId))
    .innerJoin(users, eq(users.id, scheduleEventAssignees.userId))
    .where(
      and(
        inOrg(ctx, scheduleEvents, eq(scheduleEvents.status, "scheduled"), overlapAny, excludeIds.length ? notInArray(scheduleEvents.id, excludeIds) : undefined),
        eq(scheduleEventAssignees.orgId, ctx.orgId),
        inArray(scheduleEventAssignees.userId, ids),
      ),
    )
    .orderBy(asc(scheduleEvents.startsAt))
    .limit(50);
  return rows
    .filter((r) => spans.some((s) => overlaps(s, r.e)))
    .map((r) => ({ userId: r.userId, name: r.name, eventId: r.e.id, title: r.e.title, startsAt: r.e.startsAt, endsAt: r.e.endsAt, allDay: r.e.allDay }));
}

/** Live double-booking check for the sheet (no writes). */
export async function checkConflicts(ctx: OrgContext, input: EventInputT, excludeEventId?: string | null): Promise<Conflict[]> {
  assertCan(ctx, "schedule.edit");
  const d = EventInput.parse(input);
  const tz = await getOrgTimeZone(ctx);
  const days = [d.date, ...nextWorkdays(d.date, d.repeatWorkdays)];
  const spans = days.map((day) => resolveTimes(d, day, tz));
  return findConflicts(ctx, spans, d.assigneeIds, excludeEventId ? [excludeEventId] : []);
}

/* ─────────── Writes ─────────── */

async function setAssignees(ctx: OrgContext, eventId: string, userIds: string[], tx: DbOrTx) {
  const cur = await tx.select({ userId: scheduleEventAssignees.userId }).from(scheduleEventAssignees).where(and(eq(scheduleEventAssignees.orgId, ctx.orgId), eq(scheduleEventAssignees.eventId, eventId)));
  const curSet = new Set(cur.map((c) => c.userId));
  const added = userIds.filter((u) => !curSet.has(u));
  const removed = [...curSet].filter((u) => !userIds.includes(u));
  if (removed.length) await tx.delete(scheduleEventAssignees).where(and(eq(scheduleEventAssignees.orgId, ctx.orgId), eq(scheduleEventAssignees.eventId, eventId), inArray(scheduleEventAssignees.userId, removed)));
  if (added.length) await tx.insert(scheduleEventAssignees).values(added.map((userId) => ({ orgId: ctx.orgId, eventId, userId }))).onConflictDoNothing();
  return { added, removed, kept: userIds.filter((u) => curSet.has(u)) };
}

/** Create an event (or a run of them with "repeat on the next N workdays"). */
export async function createEvent(ctx: OrgContext, input: EventInputT) {
  assertCan(ctx, "schedule.edit");
  const d = EventInput.parse(input);
  const tz = await ensureOrgTimeZone(ctx, d.timeZone);
  let projectId: string | null = null;
  let location = d.location === undefined ? null : d.location || null;
  let title = d.title;
  if (d.projectId) {
    const p = await projectWithAddress(ctx, d.projectId);
    projectId = p.project.id;
    if (d.location === undefined) location = p.address || null;
    title ??= `${typeLabel(d.type)} · ${p.project.name}`;
  }
  title ??= typeLabel(d.type);
  const people = await validateAssignees(ctx, d.assigneeIds);
  const days = [d.date, ...nextWorkdays(d.date, d.repeatWorkdays)];
  const seriesId = days.length > 1 ? randomUUID() : null;
  const now = new Date();

  const created = await db.transaction(async (tx) => {
    const rows: ScheduleEventRow[] = [];
    for (const day of days) {
      const t = resolveTimes(d, day, tz);
      const [e] = await tx
        .insert(scheduleEvents)
        .values({
          orgId: ctx.orgId, projectId, type: d.type, title, notes: d.notes, ...t, allDay: d.allDay, location,
          status: "scheduled", reminderMinutes: d.reminderMinutes, ...reminderFor({ ...t, allDay: d.allDay, reminderMinutes: d.reminderMinutes }, tz, now),
          seriesId, createdBy: ctx.userId,
        })
        .returning();
      if (people.length) await tx.insert(scheduleEventAssignees).values(people.map((p) => ({ orgId: ctx.orgId, eventId: e.id, userId: p.userId })));
      rows.push(e);
    }
    await addFieldTechsToCrew(ctx, projectId, people, tx);
    await audit(ctx, "schedule_event.create", { type: "schedule_event", id: rows[0].id }, { projectId, type: d.type, count: rows.length, seriesId, assignees: people.map((p) => p.userId) }, tx);
    const first = rows[0];
    const more = rows.length > 1 ? ` (+${rows.length - 1} more workday${rows.length === 2 ? "" : "s"})` : "";
    await notify(ctx, people.map((p) => p.userId), {
      kind: "schedule.assigned",
      title: `You're scheduled: ${title}`,
      body: `${whenLabel(first, tz)}${more}${location ? ` · ${location}` : ""}`,
      link: eventLink(first.id),
      entity: { type: "schedule_event", id: first.id },
    }, { tx, skipActor: true });
    return rows;
  });
  await afterEventsChange(ctx.orgId, created.map((e) => e.id));
  const conflicts = await findConflicts(ctx, created, people.map((p) => p.userId), created.map((e) => e.id));
  return { events: created, conflicts };
}

/** Edit an event. Time / reminder changes re-arm the reminder; crew changes and time changes notify. */
export async function updateEvent(ctx: OrgContext, id: string, input: EventInputT) {
  assertCan(ctx, "schedule.edit");
  const cur = await owned(ctx, scheduleEvents, id, "Event");
  const d = EventInput.parse({ ...input, repeatWorkdays: 0 });
  const tz = await ensureOrgTimeZone(ctx, d.timeZone);
  let projectId: string | null = null;
  let location = d.location === undefined ? cur.location : d.location || null;
  let title = d.title;
  if (d.projectId) {
    const p = await projectWithAddress(ctx, d.projectId);
    projectId = p.project.id;
    if (d.location === undefined && projectId !== cur.projectId) location = p.address || null;
    title ??= `${typeLabel(d.type)} · ${p.project.name}`;
  }
  title ??= typeLabel(d.type);
  const people = await validateAssignees(ctx, d.assigneeIds);
  const t = resolveTimes(d, d.date, tz);
  const timeChanged = t.startsAt.getTime() !== cur.startsAt.getTime() || t.endsAt.getTime() !== cur.endsAt.getTime() || d.allDay !== cur.allDay;
  const reminderChanged = timeChanged || d.reminderMinutes !== cur.reminderMinutes;
  const now = new Date();

  const updated = await db.transaction(async (tx) => {
    const [e] = await tx
      .update(scheduleEvents)
      .set({
        projectId, type: d.type, title, notes: d.notes, ...t, allDay: d.allDay, location, reminderMinutes: d.reminderMinutes,
        ...(reminderChanged ? reminderFor({ ...t, allDay: d.allDay, reminderMinutes: d.reminderMinutes }, tz, now) : {}),
        sequence: sql`${scheduleEvents.sequence} + 1`, updatedAt: now,
      })
      .where(inOrg(ctx, scheduleEvents, eq(scheduleEvents.id, cur.id)))
      .returning();
    const diff = await setAssignees(ctx, e.id, people.map((p) => p.userId), tx);
    await addFieldTechsToCrew(ctx, projectId, people.filter((p) => diff.added.includes(p.userId)), tx);
    await audit(ctx, "schedule_event.update", { type: "schedule_event", id: e.id }, { projectId: projectId ?? cur.projectId, timeChanged, added: diff.added, removed: diff.removed }, tx);
    if (e.status === "scheduled") {
      const when = whenLabel(e, tz);
      const link = eventLink(e.id);
      const entity = { type: "schedule_event", id: e.id };
      await notify(ctx, diff.added, { kind: "schedule.assigned", title: `You're scheduled: ${title}`, body: `${when}${location ? ` · ${location}` : ""}`, link, entity }, { tx, skipActor: true });
      await notify(ctx, diff.removed, { kind: "schedule.unassigned", title: `Removed from: ${title}`, body: when, link: null, entity }, { tx, skipActor: true });
      if (timeChanged) await notify(ctx, diff.kept, { kind: "schedule.changed", title: `Time changed: ${title}`, body: `Now ${when} (was ${whenLabel(cur, tz)})`, link, entity }, { tx, skipActor: true });
    }
    return e;
  });
  await afterEventsChange(ctx.orgId, [updated.id]);
  const conflicts = await findConflicts(ctx, [updated], people.map((p) => p.userId), [updated.id]);
  return { event: updated, conflicts };
}

/** Complete / cancel / reopen. Field techs may complete (and undo completing) only their own events. */
export async function setEventStatus(ctx: OrgContext, id: string, statusInput: EventStatus) {
  const status = z.enum(["scheduled", "completed", "cancelled"]).parse(statusInput);
  const cur = await owned(ctx, scheduleEvents, id, "Event");
  if (cur.status === status) return cur;
  const editor = can(ctx, "schedule.edit");
  if (!editor) {
    const ownCompletion = status === "completed" || (status === "scheduled" && cur.status === "completed");
    if (!ownCompletion || !can(ctx, "schedule.complete")) throw forbidden();
    const [mine] = await db.select({ id: scheduleEventAssignees.id }).from(scheduleEventAssignees).where(and(eq(scheduleEventAssignees.orgId, ctx.orgId), eq(scheduleEventAssignees.eventId, cur.id), eq(scheduleEventAssignees.userId, ctx.userId)));
    if (!mine) throw forbidden("You can only complete events you're assigned to.");
  }
  const tz = await getOrgTimeZone(ctx);
  const now = new Date();
  const changed = await db.transaction(async (tx) => {
    const [e] = await tx
      .update(scheduleEvents)
      .set({
        status,
        completedAt: status === "completed" ? now : null,
        completedBy: status === "completed" ? ctx.userId : null,
        cancelledAt: status === "cancelled" ? now : null,
        // Reopening re-arms a reminder that is still ahead.
        ...(status === "scheduled" ? reminderFor(cur, tz, now) : {}),
        sequence: sql`${scheduleEvents.sequence} + 1`,
        updatedAt: now,
      })
      .where(inOrg(ctx, scheduleEvents, eq(scheduleEvents.id, cur.id)))
      .returning();
    await audit(ctx, `schedule_event.${status === "scheduled" ? "reopen" : status === "completed" ? "complete" : "cancel"}`, { type: "schedule_event", id: e.id }, { projectId: e.projectId }, tx);
    const crew = (await tx.select({ userId: scheduleEventAssignees.userId }).from(scheduleEventAssignees).where(and(eq(scheduleEventAssignees.orgId, ctx.orgId), eq(scheduleEventAssignees.eventId, e.id)))).map((r) => r.userId);
    const entity = { type: "schedule_event", id: e.id };
    if (status === "cancelled" && cur.status === "scheduled") {
      await notify(ctx, crew, { kind: "schedule.cancelled", title: `Cancelled: ${e.title}`, body: whenLabel(e, tz), link: eventLink(e.id), entity }, { tx, skipActor: true });
    } else if (status === "scheduled" && cur.status === "cancelled") {
      await notify(ctx, crew, { kind: "schedule.changed", title: `Back on the schedule: ${e.title}`, body: whenLabel(e, tz), link: eventLink(e.id), entity }, { tx, skipActor: true });
    }
    return e;
  });
  await afterEventsChange(ctx.orgId, [changed.id]);
  return changed;
}

export async function deleteEvent(ctx: OrgContext, id: string) {
  assertCan(ctx, "schedule.edit");
  const cur = await owned(ctx, scheduleEvents, id, "Event");
  const tz = await getOrgTimeZone(ctx);
  const afterDelete = await beforeEventDelete(ctx.orgId, cur.id);
  await db.transaction(async (tx) => {
    const crew = (await tx.select({ userId: scheduleEventAssignees.userId }).from(scheduleEventAssignees).where(and(eq(scheduleEventAssignees.orgId, ctx.orgId), eq(scheduleEventAssignees.eventId, cur.id)))).map((r) => r.userId);
    await tx.delete(scheduleEvents).where(inOrg(ctx, scheduleEvents, eq(scheduleEvents.id, cur.id)));
    await audit(ctx, "schedule_event.delete", { type: "schedule_event", id: cur.id }, { projectId: cur.projectId, title: cur.title, startsAt: cur.startsAt.toISOString() }, tx);
    if (cur.status === "scheduled" && cur.endsAt.getTime() > Date.now()) {
      await notify(ctx, crew, { kind: "schedule.cancelled", title: `Cancelled: ${cur.title}`, body: whenLabel(cur, tz), link: "/app/schedule", entity: { type: "schedule_event", id: cur.id } }, { tx, skipActor: true });
    }
  });
  await afterDelete();
}

/* ─────────── Reminders ─────────── */

/**
 * Sends due reminders (system job: worker loop and a throttled `after()` kick). Each due event is
 * locked (FOR UPDATE SKIP LOCKED), its assignees notified and reminderSentAt stamped in ONE
 * transaction, and the notification carries a dedupe key — so a reminder is never sent twice,
 * even with several app instances sweeping at once. Events that already started are skipped
 * (marked handled without a notification).
 */
export async function sweepDueReminders(now = new Date(), limit = 200): Promise<{ sent: number; skipped: number }> {
  let sent = 0;
  let skipped = 0;
  await db.transaction(async (tx) => {
    const due = await tx
      .select()
      .from(scheduleEvents)
      .where(and(isNull(scheduleEvents.reminderSentAt), eq(scheduleEvents.status, "scheduled"), lte(scheduleEvents.reminderAt, now)))
      .orderBy(asc(scheduleEvents.reminderAt))
      .limit(limit)
      .for("update", { skipLocked: true });
    const tzCache = new Map<string, string>();
    for (const e of due) {
      if (e.startsAt.getTime() <= now.getTime()) {
        skipped++;
      } else {
        const tz = tzCache.get(e.orgId) ?? (await getOrgTimeZone({ orgId: e.orgId }, tx));
        tzCache.set(e.orgId, tz);
        const crew = (await tx.select({ userId: scheduleEventAssignees.userId }).from(scheduleEventAssignees).where(eq(scheduleEventAssignees.eventId, e.id))).map((r) => r.userId);
        const rows = await notify({ orgId: e.orgId }, crew, {
          kind: "schedule.reminder",
          title: `Coming up: ${e.title}`,
          body: `${whenLabel(e, tz)}${e.location ? ` · ${e.location}` : ""}`,
          link: eventLink(e.id),
          entity: { type: "schedule_event", id: e.id },
          dedupeKey: `schedule.reminder:${e.id}:${e.startsAt.toISOString()}:${e.reminderMinutes}`,
        }, { tx });
        sent += rows.length;
      }
      await tx.update(scheduleEvents).set({ reminderSentAt: now }).where(eq(scheduleEvents.id, e.id));
    }
  });
  return { sent, skipped };
}

const g = globalThis as unknown as { __scopeReminderSweepAt?: number };
/** Throttled sweep (at most once a minute per process) for `after()` on app requests. */
export async function kickReminderSweep() {
  const t = Date.now();
  if (g.__scopeReminderSweepAt && t - g.__scopeReminderSweepAt < 60_000) return;
  g.__scopeReminderSweepAt = t;
  await sweepDueReminders().catch((e) => console.error("[schedule] reminder sweep failed", e));
}

/** Upcoming counts for summary rows (next 7 days). */
export async function upcomingCount(ctx: OrgContext, now = new Date()) {
  const rows = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(scheduleEvents)
    .where(inOrg(ctx, scheduleEvents, eq(scheduleEvents.status, "scheduled"), gte(scheduleEvents.endsAt, now), lt(scheduleEvents.startsAt, new Date(now.getTime() + 7 * 864e5))));
  return rows[0]?.n ?? 0;
}
