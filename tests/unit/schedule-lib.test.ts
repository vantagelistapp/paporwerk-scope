import { describe, it, expect } from "vitest";
import {
  addDays, dayKey, fmtTime, hhmm, isDayKey, isValidTimeZone, monthGrid, nextWorkdays, orgTimeZone, startOfDay, weekStart, zonedToUtc,
} from "@/lib/schedule/time";
import { eventDays, groupByDay, mapsUrl, overlaps } from "@/lib/schedule/events";
import { buildCalendar, escapeText, foldLine, icsUtc, parseIcs, unescapeText } from "@/lib/schedule/ics";
import { roleCan } from "@/lib/permissions";

const NY = "America/New_York";
const LA = "America/Los_Angeles";

describe("time zones", () => {
  it("converts wall-clock times to UTC across DST", () => {
    expect(zonedToUtc("2027-01-15", "09:00", NY).toISOString()).toBe("2027-01-15T14:00:00.000Z"); // EST −5
    expect(zonedToUtc("2027-07-15", "09:00", NY).toISOString()).toBe("2027-07-15T13:00:00.000Z"); // EDT −4
    expect(zonedToUtc("2027-07-15", "09:00", LA).toISOString()).toBe("2027-07-15T16:00:00.000Z");
    // Spring forward gap (2:30 doesn't exist on 2027-03-14 in NY) → the later instant (3:30 EDT)
    expect(zonedToUtc("2027-03-14", "02:30", NY).toISOString()).toBe("2027-03-14T07:30:00.000Z");
    // Fall back ambiguity (1:30 happens twice on 2027-11-07) → first occurrence (EDT)
    expect(zonedToUtc("2027-11-07", "01:30", NY).toISOString()).toBe("2027-11-07T05:30:00.000Z");
    expect(startOfDay("2027-11-07", NY).toISOString()).toBe("2027-11-07T04:00:00.000Z");
  });

  it("puts an instant on the right local day", () => {
    const late = new Date("2027-01-16T03:30:00Z"); // 10:30 pm Jan 15 in NY, 7:30 pm in LA
    expect(dayKey(late, NY)).toBe("2027-01-15");
    expect(dayKey(late, "UTC")).toBe("2027-01-16");
    expect(hhmm(late, LA)).toBe("19:30");
    expect(fmtTime(late, NY)).toBe("10:30 PM");
  });

  it("calendar arithmetic", () => {
    expect(addDays("2027-02-28", 1)).toBe("2027-03-01");
    expect(weekStart("2027-01-13")).toBe("2027-01-10"); // Wednesday → Sunday
    expect(nextWorkdays("2027-01-14", 3)).toEqual(["2027-01-15", "2027-01-18", "2027-01-19"]); // Thu → Fri, Mon, Tue
    const g = monthGrid("2027-02-10");
    expect(g[0][0]).toBe("2027-01-31");
    expect(g.flat()).toContain("2027-02-28");
    expect(g.every((w) => w.length === 7)).toBe(true);
    expect(isDayKey("2027-02-30")).toBe(false);
    expect(isDayKey("2027-02-28")).toBe(true);
    expect(isValidTimeZone("Not/AZone")).toBe(false);
    expect(orgTimeZone(null)).toBe(NY);
  });
});

describe("events", () => {
  const span = (a: string, b: string) => ({ startsAt: new Date(a), endsAt: new Date(b) });
  it("overlap is half-open (back-to-back is fine)", () => {
    expect(overlaps(span("2027-01-15T14:00Z", "2027-01-15T15:00Z"), span("2027-01-15T14:30Z", "2027-01-15T16:00Z"))).toBe(true);
    expect(overlaps(span("2027-01-15T14:00Z", "2027-01-15T15:00Z"), span("2027-01-15T15:00Z", "2027-01-15T16:00Z"))).toBe(false);
    expect(overlaps(span("2027-01-15T05:00Z", "2027-01-16T05:00Z"), span("2027-01-15T14:00Z", "2027-01-15T15:00Z"))).toBe(true);
  });

  it("groups by local day in the org zone, multi-day events on every day", () => {
    const evening = { id: "a", ...span("2027-01-16T02:00Z", "2027-01-16T03:00Z") }; // Jan 15, 9pm NY
    const allDay2 = { id: "b", startsAt: startOfDay("2027-01-15", NY), endsAt: startOfDay("2027-01-17", NY) };
    const g = groupByDay([evening, allDay2], NY);
    expect([...g.keys()]).toEqual(["2027-01-15", "2027-01-16"]);
    expect(g.get("2027-01-15")!.map((e) => e.id)).toEqual(["b", "a"]);
    expect(g.get("2027-01-16")!.map((e) => e.id)).toEqual(["b"]);
    expect([...groupByDay([evening], "UTC").keys()]).toEqual(["2027-01-16"]);
    expect(eventDays(allDay2, NY)).toEqual(["2027-01-15", "2027-01-16"]);
  });

  it("maps link is plain https", () => {
    expect(mapsUrl("14 Oak Lane, Springfield, IL")).toBe("https://www.google.com/maps/search/?api=1&query=14%20Oak%20Lane%2C%20Springfield%2C%20IL");
  });
});

describe("ICS", () => {
  it("escapes text and folds long lines at 75 octets", () => {
    expect(escapeText("a,b;c\\d\nnext")).toBe("a\\,b\\;c\\\\d\\nnext");
    expect(unescapeText(escapeText("a,b;c\\d\nnext"))).toBe("a,b;c\\d\nnext");
    const long = `DESCRIPTION:${"é".repeat(100)}`;
    const folded = foldLine(long);
    for (const l of folded.split("\r\n")) expect(new TextEncoder().encode(l).length).toBeLessThanOrEqual(75);
    expect(folded.replace(/\r\n /g, "")).toBe(long);
  });

  it("builds a valid calendar with UTC times, all-day dates, cancellations and alarms", () => {
    const now = new Date("2027-01-10T12:00:00Z");
    const ics = buildCalendar({
      name: "Crew, Inc; schedule",
      now,
      refreshMinutes: 60,
      events: [
        { uid: "1@x", sequence: 2, title: "Site visit, Kessler; kitchen", description: "Line 1\nLine 2", location: "14 Oak Lane, Springfield", url: "https://app.example/app/schedule/1", startsAt: new Date("2027-01-15T14:00:00Z"), endsAt: new Date("2027-01-15T15:30:00Z"), status: "scheduled", createdAt: now, updatedAt: now, reminderMinutes: 60, categories: ["Site visit"] },
        { uid: "2@x", sequence: 0, title: "Work day", startsAt: startOfDay("2027-01-18", NY), endsAt: startOfDay("2027-01-20", NY), allDay: { startDay: "2027-01-18", endDay: "2027-01-20" }, status: "cancelled", createdAt: now, updatedAt: now, reminderMinutes: 60 },
      ],
    });
    expect(ics.startsWith("BEGIN:VCALENDAR\r\nVERSION:2.0\r\n")).toBe(true);
    expect(ics.endsWith("END:VCALENDAR\r\n")).toBe(true);
    expect(ics.split("\r\n").every((l) => new TextEncoder().encode(l).length <= 75)).toBe(true);
    expect(ics).not.toMatch(/[^\r]\n/);
    expect(ics).toContain("X-WR-CALNAME:Crew\\, Inc\\; schedule");
    const [a, b] = parseIcs(ics);
    expect(a.UID).toBe("1@x");
    expect(a.DTSTART).toBe("20270115T140000Z");
    expect(a.DTEND).toBe("20270115T153000Z");
    expect(a.DTSTAMP).toBe(icsUtc(now));
    expect(a.SEQUENCE).toBe("2");
    expect(unescapeText(a.SUMMARY)).toBe("Site visit, Kessler; kitchen");
    expect(unescapeText(a.DESCRIPTION)).toBe("Line 1\nLine 2");
    expect(a.STATUS).toBe("CONFIRMED");
    expect(ics).toContain("TRIGGER:-PT60M");
    expect(b["DTSTART;VALUE=DATE"]).toBe("20270118");
    expect(b["DTEND;VALUE=DATE"]).toBe("20270120");
    expect(b.STATUS).toBe("CANCELLED");
    expect((ics.match(/BEGIN:VALARM/g) ?? []).length).toBe(1); // no alarm on the cancelled event
  });
});

describe("schedule permissions", () => {
  it("matrix", () => {
    for (const r of ["owner", "admin", "member", "field_tech", "viewer"]) expect(roleCan(r, "schedule.view")).toBe(true);
    expect(["owner", "admin", "member"].every((r) => roleCan(r, "schedule.edit"))).toBe(true);
    expect(roleCan("field_tech", "schedule.edit")).toBe(false);
    expect(roleCan("viewer", "schedule.edit")).toBe(false);
    expect(roleCan("field_tech", "schedule.complete")).toBe(true);
    expect(roleCan("viewer", "schedule.complete")).toBe(false);
    expect(roleCan("field_tech", "schedule.feedAll")).toBe(false);
    expect(roleCan("viewer", "schedule.feedAll")).toBe(true);
  });
});
