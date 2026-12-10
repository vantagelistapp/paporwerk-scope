import { describe, it, expect, afterEach } from "vitest";
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { makeTenant } from "../helpers/ctx";
import { db } from "@/server/db";
import { memberships, notifications, organizations, projectMembers, properties, scheduleEvents, users } from "@/server/db/schema";
import type { OrgContext } from "@/server/context";
import type { Role } from "@/lib/contracts/domain";
import { createProject, getProject } from "@/server/services/projects";
import { setProjectCrew } from "@/server/services/project-crew";
import {
  checkConflicts, createEvent, deleteEvent, getEvent, getOrgTimeZone, listEvents, projectEvents, reminderFor, scheduleFormOptions, setEventStatus, sweepDueReminders, todaySchedule, updateEvent,
} from "@/server/services/schedule";
import {
  listNotifications, markNotificationsRead, notify, openNotification, registerNotificationChannel, unreadCount, unregisterNotificationChannel,
} from "@/server/services/notifications";
import { createFeed, eventCalendar, feedCalendar, getFeedStatus, revokeFeed } from "@/server/services/calendar-feed";
import { updateOrganization } from "@/server/services/organization";
import { parseIcs, unescapeText } from "@/lib/schedule/ics";
import { groupByDay } from "@/lib/schedule/events";
import { addDays, dayKey } from "@/lib/schedule/time";
import { runPendingJobs } from "@/server/jobs";

async function joinAs(owner: OrgContext, role: Role, name?: string): Promise<OrgContext> {
  const tag = randomUUID().slice(0, 8);
  const [u] = await db.insert(users).values({ email: `s-${tag}@example.test`, name: name ?? `${role} ${tag}`, passwordHash: "x" }).returning();
  await db.insert(memberships).values({ orgId: owner.orgId, userId: u.id, role });
  return { orgId: owner.orgId, userId: u.id, role, plan: owner.plan };
}

/** A date well in the future (reminders not yet due). */
const FUTURE = "2031-03-11"; // a Tuesday
const tokenOf = (url: string) => /\/api\/calendar\/([A-Za-z0-9_-]+)\.ics$/.exec(url)![1];

async function setup() {
  const owner = await makeTenant({ plan: "business" });
  const [estimator, tech, tech2, viewer] = [await joinAs(owner, "member", "Erin Estimator"), await joinAs(owner, "field_tech", "Tom Tech"), await joinAs(owner, "field_tech", "Tia Tech"), await joinAs(owner, "viewer")];
  const [prop] = await db.insert(properties).values({ orgId: owner.orgId, name: "Kessler house", addressLine1: "14 Oak Lane", city: "Springfield", region: "IL", postalCode: "62704" }).returning();
  const a = await createProject(owner, { name: "Kessler kitchen", propertyId: prop.id });
  const b = await createProject(owner, { name: "Harbor roof" });
  return { owner, estimator, tech, tech2, viewer, a, b };
}

const notesFor = (userId: string) => db.select().from(notifications).where(eq(notifications.userId, userId));

describe("schedule events: CRUD, project defaults, time zone", () => {
  it("creates a site visit with project address, default title, reminder and the browser time zone on first save", async () => {
    const { owner, tech, a } = await setup();
    expect(await getOrgTimeZone(owner)).toBe("America/New_York");
    const { events, conflicts } = await createEvent(owner, { type: "site_visit", projectId: a.id, date: FUTURE, startTime: "09:00", durationMinutes: 90, assigneeIds: [tech.userId], timeZone: "America/Denver" });
    expect(conflicts).toEqual([]);
    const e = events[0];
    expect(await getOrgTimeZone(owner)).toBe("America/Denver");
    expect(e.startsAt.toISOString()).toBe("2031-03-11T15:00:00.000Z"); // 9:00 MDT (DST started Mar 9 2031)
    expect(e.endsAt.toISOString()).toBe("2031-03-11T16:30:00.000Z");
    expect(e.title).toBe("Site visit · Kessler kitchen");
    expect(e.location).toBe("14 Oak Lane, Springfield, IL 62704");
    expect(e.reminderMinutes).toBe(60);
    expect(e.reminderAt!.toISOString()).toBe("2031-03-11T14:00:00.000Z");
    expect(e.reminderSentAt).toBeNull();
    // A second browser zone never overwrites the org zone
    await createEvent(owner, { type: "meeting", date: FUTURE, startTime: "13:00", timeZone: "Europe/Berlin" });
    expect(await getOrgTimeZone(owner)).toBe("America/Denver");
    // Field tech assigned to a project event joins the project crew
    expect((await getProject(tech, a.id)).project.id).toBe(a.id);
    const view = await getEvent(owner, e.id);
    expect(view.project?.name).toBe("Kessler kitchen");
    expect(view.assignees.map((x) => x.name)).toEqual(["Tom Tech"]);
  });

  it("all-day events and repeat on the next workdays create separate events", async () => {
    const { owner } = await setup();
    await updateOrganization(owner, { name: "Org", brandColor: "#1F3A5F" });
    const { events } = await createEvent(owner, { type: "work_day", date: "2031-03-14", allDay: true, repeatWorkdays: 2, reminderMinutes: null }); // Fri
    expect(events).toHaveLength(3);
    const tz = await getOrgTimeZone(owner);
    expect(events.map((e) => dayKey(e.startsAt, tz))).toEqual(["2031-03-14", "2031-03-17", "2031-03-18"]); // Fri, Mon, Tue
    expect(new Set(events.map((e) => e.seriesId)).size).toBe(1);
    expect(events.every((e) => e.allDay && e.reminderAt === null)).toBe(true);
    expect(events[0].endsAt.getTime() - events[0].startsAt.getTime()).toBe(24 * 3600_000);
  });

  it("validates input and members", async () => {
    const { owner } = await setup();
    const other = await makeTenant();
    await expect(createEvent(owner, { date: "2031-02-30", startTime: "09:00" })).rejects.toThrow();
    await expect(createEvent(owner, { date: FUTURE })).rejects.toThrow(/start time/i);
    await expect(createEvent(owner, { date: FUTURE, startTime: "09:00", reminderMinutes: 7 })).rejects.toThrow();
    await expect(createEvent(owner, { date: FUTURE, startTime: "09:00", assigneeIds: [other.userId] })).rejects.toThrow(/not found/i);
  });

  it("groups by local day in the org zone (late-evening events stay on their local day)", async () => {
    const { owner } = await setup();
    await createEvent(owner, { type: "meeting", date: FUTURE, startTime: "08:00", timeZone: "America/Los_Angeles" });
    const late = (await createEvent(owner, { type: "meeting", date: FUTURE, startTime: "22:30" })).events[0];
    expect(dayKey(late.startsAt, "UTC")).toBe(addDays(FUTURE, 1)); // next day in UTC
    const list = await listEvents(owner, { from: new Date("2031-03-10T00:00:00Z"), to: new Date("2031-03-14T00:00:00Z") });
    const g = groupByDay(list.map((v) => v.event), await getOrgTimeZone(owner));
    expect([...g.keys()]).toEqual([FUTURE]);
    expect(g.get(FUTURE)).toHaveLength(2);
  });

  it("updates, completes, cancels, reopens and deletes (audited, sequence increments)", async () => {
    const { owner, estimator, a } = await setup();
    const e = (await createEvent(estimator, { projectId: a.id, date: FUTURE, startTime: "09:00" })).events[0];
    const { event: u } = await updateEvent(estimator, e.id, { type: "inspection", projectId: a.id, title: "City framing inspection", date: FUTURE, startTime: "11:00", durationMinutes: 30, location: "Back gate" });
    expect(u.title).toBe("City framing inspection");
    expect(u.location).toBe("Back gate");
    expect(u.sequence).toBe(1);
    expect((await setEventStatus(owner, e.id, "completed")).completedBy).toBe(owner.userId);
    expect((await setEventStatus(owner, e.id, "cancelled")).status).toBe("cancelled");
    expect((await setEventStatus(owner, e.id, "scheduled")).sequence).toBe(4);
    expect((await projectEvents(owner, a.id)).map((v) => v.event.id)).toEqual([e.id]);
    await deleteEvent(owner, e.id);
    await expect(getEvent(owner, e.id)).rejects.toThrow(/not found/i);
  });
});

describe("double booking", () => {
  it("warns about overlapping events per assignee, ignores back-to-back and cancelled ones", async () => {
    const { owner, tech, tech2 } = await setup();
    const first = (await createEvent(owner, { date: FUTURE, startTime: "09:00", durationMinutes: 120, assigneeIds: [tech.userId] })).events[0];
    const { conflicts } = await createEvent(owner, { date: FUTURE, startTime: "10:00", durationMinutes: 60, assigneeIds: [tech.userId, tech2.userId] });
    expect(conflicts.map((c) => [c.name, c.eventId])).toEqual([["Tom Tech", first.id]]);
    // live check (no writes), back-to-back is fine
    expect(await checkConflicts(owner, { date: FUTURE, startTime: "10:30", durationMinutes: 60, assigneeIds: [tech.userId] })).toHaveLength(2); // overlaps both
    expect(await checkConflicts(owner, { date: FUTURE, startTime: "11:00", durationMinutes: 60, assigneeIds: [tech.userId] })).toHaveLength(0); // back-to-back
    expect(await checkConflicts(owner, { date: FUTURE, startTime: "12:00", assigneeIds: [tech2.userId] })).toHaveLength(0);
    // editing an event doesn't conflict with itself
    expect((await updateEvent(owner, first.id, { date: FUTURE, startTime: "09:00", durationMinutes: 30, assigneeIds: [tech.userId] })).conflicts).toHaveLength(0);
    await setEventStatus(owner, first.id, "cancelled");
    expect(await checkConflicts(owner, { date: FUTURE, startTime: "09:00", durationMinutes: 30, assigneeIds: [tech.userId] })).toHaveLength(0);
    // all-day work day overlaps a timed visit
    await createEvent(owner, { type: "work_day", date: addDays(FUTURE, 1), allDay: true, assigneeIds: [tech2.userId] });
    expect(await checkConflicts(owner, { date: addDays(FUTURE, 1), startTime: "15:00", assigneeIds: [tech2.userId] })).toHaveLength(1);
  });
});

describe("notifications", () => {
  afterEach(() => unregisterNotificationChannel("test-push"));

  it("assign / unassign / time change / cancel notify the crew but never the actor", async () => {
    const { owner, tech, tech2 } = await setup();
    const e = (await createEvent(owner, { date: FUTURE, startTime: "09:00", assigneeIds: [owner.userId, tech.userId] })).events[0];
    expect(await notesFor(owner.userId)).toHaveLength(0);
    const [n1] = await notesFor(tech.userId);
    expect(n1.kind).toBe("schedule.assigned");
    expect(n1.link).toBe(`/app/schedule/${e.id}`);
    expect(n1.body).toContain("Tue, Mar 11");
    await updateEvent(owner, e.id, { date: FUTURE, startTime: "13:00", assigneeIds: [tech.userId, tech2.userId] });
    expect((await notesFor(tech.userId)).map((n) => n.kind).sort()).toEqual(["schedule.assigned", "schedule.changed"]);
    expect((await notesFor(tech2.userId)).map((n) => n.kind)).toEqual(["schedule.assigned"]);
    await updateEvent(owner, e.id, { date: FUTURE, startTime: "13:00", assigneeIds: [tech2.userId] });
    expect((await notesFor(tech.userId)).some((n) => n.kind === "schedule.unassigned")).toBe(true);
    await setEventStatus(owner, e.id, "cancelled");
    expect((await notesFor(tech2.userId)).some((n) => n.kind === "schedule.cancelled")).toBe(true);
  });

  it("inbox: unread count, mark read, open, only my own; dedupe; removed members get nothing; channels get rows via the queue", async () => {
    const { owner, tech } = await setup();
    const other = await makeTenant();
    const delivered: string[] = [];
    registerNotificationChannel({ id: "test-push", deliver: async (rows) => void delivered.push(...rows.map((r) => r.id)) });
    const [a] = await notify(owner, [tech.userId, other.userId], { kind: "test", title: "Hello", link: "/app/schedule", dedupeKey: "k1" });
    expect(a.userId).toBe(tech.userId); // other org's user filtered out
    expect(await notify(owner, [tech.userId], { kind: "test", title: "Hello again", dedupeKey: "k1" })).toHaveLength(0);
    await notify(owner, [tech.userId], { kind: "test", title: "Evil link", link: "https://evil.example" });
    const list = await listNotifications(tech);
    expect(list.map((n) => n.title)).toEqual(["Evil link", "Hello"]);
    expect(list[0].link).toBeNull();
    expect(await unreadCount(tech)).toBe(2);
    expect(await markNotificationsRead(owner, [a.id])).toBe(0); // not mine
    expect(await openNotification(tech, a.id)).toBe("/app/schedule");
    expect(await unreadCount(tech)).toBe(1);
    expect(await markNotificationsRead(tech)).toBe(1);
    expect(await unreadCount(tech)).toBe(0);
    await runPendingJobs(20);
    expect(delivered).toContain(a.id);
    await db.delete(memberships).where(and(eq(memberships.orgId, owner.orgId), eq(memberships.userId, tech.userId)));
    expect(await notify(owner, [tech.userId], { kind: "test", title: "Gone" })).toHaveLength(0);
  });
});

describe("reminders", () => {
  it("sweep sends once, reschedule re-arms, cancelled and past events are skipped", async () => {
    const { owner, tech, tech2 } = await setup();
    const e = (await createEvent(owner, { date: FUTURE, startTime: "09:00", assigneeIds: [tech.userId, tech2.userId], reminderMinutes: 60 })).events[0];
    const cancelled = (await createEvent(owner, { date: FUTURE, startTime: "15:00", assigneeIds: [tech.userId] })).events[0];
    await setEventStatus(owner, cancelled.id, "cancelled");
    const before = new Date(e.reminderAt!.getTime() - 60_000);
    await sweepDueReminders(before);
    expect((await notesFor(tech.userId)).filter((n) => n.kind === "schedule.reminder")).toHaveLength(0);

    const at = new Date(e.reminderAt!.getTime() + 30_000);
    await Promise.all([sweepDueReminders(at), sweepDueReminders(at)]); // concurrent sweeps
    await sweepDueReminders(new Date(at.getTime() + 60_000));
    const rem = (await notesFor(tech.userId)).filter((n) => n.kind === "schedule.reminder");
    expect(rem).toHaveLength(1);
    expect(rem[0].title).toBe(`Coming up: ${e.title}`);
    expect((await notesFor(tech2.userId)).filter((n) => n.kind === "schedule.reminder")).toHaveLength(1);
    const [stamped] = await db.select().from(scheduleEvents).where(eq(scheduleEvents.id, e.id));
    expect(stamped.reminderSentAt).not.toBeNull();

    // Reschedule to the next day → re-armed, a second reminder for the new time
    const { event: moved } = await updateEvent(owner, e.id, { date: addDays(FUTURE, 1), startTime: "09:00", assigneeIds: [tech.userId, tech2.userId], reminderMinutes: 60 });
    expect(moved.reminderSentAt).toBeNull();
    await sweepDueReminders(new Date(moved.reminderAt!.getTime() + 1000));
    expect((await notesFor(tech.userId)).filter((n) => n.kind === "schedule.reminder")).toHaveLength(2);
    // Cancelled event never reminded
    expect((await notesFor(tech.userId)).some((n) => n.kind === "schedule.reminder" && n.entityId === cancelled.id)).toBe(false);

    // Event that already started when the sweep runs: marked, not sent
    const late = (await createEvent(owner, { date: addDays(FUTURE, 3), startTime: "09:00", assigneeIds: [tech.userId] })).events[0];
    const r = await sweepDueReminders(new Date(late.startsAt.getTime() + 60_000));
    expect(r.skipped).toBeGreaterThanOrEqual(1);
    expect((await notesFor(tech.userId)).some((n) => n.kind === "schedule.reminder" && n.entityId === late.id)).toBe(false);
  });

  it("a reminder whose time already passed when saved is not sent; all-day reminders anchor at 7:00 local", () => {
    const now = new Date("2031-03-11T14:30:00Z");
    expect(reminderFor({ startsAt: new Date("2031-03-11T15:00:00Z"), allDay: false, reminderMinutes: 60 }, "UTC", now).reminderSentAt).toEqual(now);
    expect(reminderFor({ startsAt: new Date("2031-03-11T16:00:00Z"), allDay: false, reminderMinutes: 15 }, "UTC", now).reminderSentAt).toBeNull();
    const ad = reminderFor({ startsAt: new Date("2031-03-12T04:00:00Z"), allDay: true, reminderMinutes: 60 }, "America/New_York", now);
    expect(ad.reminderAt!.toISOString()).toBe("2031-03-12T10:00:00.000Z"); // 7:00 EDT − 1h = 6:00 EDT
  });
});

describe("roles and tenancy", () => {
  it("field techs see only events they're on or on their projects; can complete only their own; can't edit", async () => {
    const { owner, tech, tech2, viewer, a, b } = await setup();
    const onA = (await createEvent(owner, { projectId: a.id, date: FUTURE, startTime: "08:00", assigneeIds: [tech2.userId] })).events[0]; // A: tech not on event
    await setProjectCrew(owner, a.id, [tech.userId]);
    const mineNoProject = (await createEvent(owner, { type: "meeting", date: FUTURE, startTime: "12:00", assigneeIds: [tech.userId] })).events[0];
    const onB = (await createEvent(owner, { projectId: b.id, date: FUTURE, startTime: "14:00" })).events[0];
    const range = { from: new Date("2031-03-01T00:00:00Z"), to: new Date("2031-04-01T00:00:00Z") };
    expect((await listEvents(tech, range)).map((v) => v.event.id).sort()).toEqual([onA.id, mineNoProject.id].sort());
    expect((await listEvents(tech, { ...range, mine: true })).map((v) => v.event.id)).toEqual([mineNoProject.id]);
    expect(await listEvents(viewer, range)).toHaveLength(3);
    await expect(getEvent(tech, onB.id)).rejects.toThrow(/not found/i);
    await expect(createEvent(tech, { date: FUTURE, startTime: "09:00" })).rejects.toThrow(/permission/i);
    await expect(createEvent(viewer, { date: FUTURE, startTime: "09:00" })).rejects.toThrow(/permission/i);
    await expect(updateEvent(tech, mineNoProject.id, { date: FUTURE, startTime: "10:00" })).rejects.toThrow(/permission/i);
    await expect(scheduleFormOptions(tech)).rejects.toThrow(/permission/i);
    await expect(setEventStatus(tech, onA.id, "completed")).rejects.toThrow(/only complete events you're assigned to/i);
    await expect(setEventStatus(tech, mineNoProject.id, "cancelled")).rejects.toThrow(/permission/i);
    expect((await setEventStatus(tech, mineNoProject.id, "completed")).status).toBe("completed");
    expect((await setEventStatus(tech, mineNoProject.id, "scheduled")).status).toBe("scheduled");
    await expect(setEventStatus(viewer, mineNoProject.id, "completed")).rejects.toThrow(/permission/i);
    await expect(deleteEvent(tech, mineNoProject.id)).rejects.toThrow(/permission/i);
    // Home card: field techs see their own day
    expect((await todaySchedule(tech, new Date("2031-03-11T15:00:00Z"))).events.map((v) => v.event.id)).toEqual([mineNoProject.id]);
    expect((await todaySchedule(owner, new Date("2031-03-11T15:00:00Z"))).events).toHaveLength(3);
  });

  it("another org gets not found for events, projects, assignees and feeds", async () => {
    const { owner, a } = await setup();
    const other = await makeTenant({ plan: "business" });
    const e = (await createEvent(owner, { projectId: a.id, date: FUTURE, startTime: "09:00" })).events[0];
    await expect(getEvent(other, e.id)).rejects.toThrow(/not found/i);
    await expect(updateEvent(other, e.id, { date: FUTURE, startTime: "10:00" })).rejects.toThrow(/not found/i);
    await expect(setEventStatus(other, e.id, "cancelled")).rejects.toThrow(/not found/i);
    await expect(deleteEvent(other, e.id)).rejects.toThrow(/not found/i);
    await expect(eventCalendar(other, e.id)).rejects.toThrow(/not found/i);
    await expect(createEvent(other, { projectId: a.id, date: FUTURE, startTime: "09:00" })).rejects.toThrow(/not found/i);
    await expect(projectEvents(other, a.id)).rejects.toThrow(/not found/i);
    expect(await listEvents(other, { from: new Date("2031-01-01"), to: new Date("2032-01-01") })).toHaveLength(0);
    const [o] = await db.select().from(organizations).where(eq(organizations.id, other.orgId));
    expect(o.timeZone).toBeNull();
  });
});

describe("calendar feed (ICS)", () => {
  it("token works, is hashed at rest, follows scope and role, regenerate + revoke kill old URLs", async () => {
    const { owner, tech, viewer, a } = await setup();
    const mine = (await createEvent(owner, { projectId: a.id, title: "Walkthrough, Kessler; phase 1", notes: "Bring ladder\nGate code 1234", date: FUTURE, startTime: "09:00", assigneeIds: [tech.userId, owner.userId] })).events[0];
    const notMine = (await createEvent(owner, { date: FUTURE, startTime: "14:00" })).events[0];
    const now = new Date("2031-03-01T12:00:00Z");

    const { url } = await createFeed(tech);
    const token = tokenOf(url);
    const stored = await db.execute<{ token_hash: string }>(`select token_hash from calendar_feeds where user_id = '${tech.userId}'`);
    expect(stored.rows[0].token_hash).not.toContain(token);
    const ics = (await feedCalendar(token, now))!;
    expect(ics).toMatch(/^BEGIN:VCALENDAR\r\n/);
    const evs = parseIcs(ics);
    expect(evs.map((e) => e.UID)).toEqual([`${mine.id}@paporwerk-scope`]);
    expect(unescapeText(evs[0].SUMMARY)).toBe("Walkthrough, Kessler; phase 1");
    expect(evs[0].DTSTART).toMatch(/^\d{8}T\d{6}Z$/);
    expect(unescapeText(evs[0].DESCRIPTION)).toContain("Gate code 1234");
    expect(unescapeText(evs[0].LOCATION)).toBe("14 Oak Lane, Springfield, IL 62704");
    expect((await getFeedStatus(tech))!.accessCount).toBe(1);

    // field techs can't subscribe to everything; office roles can
    await expect(createFeed(tech, "all")).rejects.toThrow(/office roles/i);
    const all = tokenOf((await createFeed(viewer, "all")).url);
    expect(parseIcs((await feedCalendar(all, now))!).map((e) => e.UID).sort()).toEqual([`${mine.id}@paporwerk-scope`, `${notMine.id}@paporwerk-scope`].sort());

    // cancelled events stay in the feed as STATUS:CANCELLED (calendars remove them)
    await setEventStatus(owner, mine.id, "cancelled");
    expect(parseIcs((await feedCalendar(token, now))!)[0].STATUS).toBe("CANCELLED");

    // regenerate → old URL dead
    const token2 = tokenOf((await createFeed(tech)).url);
    expect(await feedCalendar(token, now)).toBeNull();
    expect(await feedCalendar(token2, now)).not.toBeNull();
    // revoke
    expect(await revokeFeed(tech)).toBe(true);
    expect(await feedCalendar(token2, now)).toBeNull();
    expect(await getFeedStatus(tech)).toBeNull();
    // removed from the org → feed dead
    const token3 = tokenOf((await createFeed(tech)).url);
    await db.delete(projectMembers).where(eq(projectMembers.userId, tech.userId));
    await db.delete(memberships).where(and(eq(memberships.orgId, owner.orgId), eq(memberships.userId, tech.userId)));
    expect(await feedCalendar(token3, now)).toBeNull();
    expect(await feedCalendar("not-a-token", now)).toBeNull();
  });

  it("single-event download", async () => {
    const { owner } = await setup();
    const e = (await createEvent(owner, { type: "estimate_appointment", title: "Estimate: Lee bathroom", date: FUTURE, allDay: true, days: 2 })).events[0];
    const { body, filename } = await eventCalendar(owner, e.id);
    expect(filename).toBe("Estimate Lee bathroom.ics");
    const [v] = parseIcs(body);
    expect(v["DTSTART;VALUE=DATE"]).toBe("20310311");
    expect(v["DTEND;VALUE=DATE"]).toBe("20310313");
  });
});
