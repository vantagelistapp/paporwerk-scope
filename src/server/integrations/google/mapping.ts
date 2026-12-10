/**
 * Google Calendar event payloads — pure, unit-tested (tests/unit/gcal-mapping.test.ts).
 *
 * - Timed events: start/end `dateTime` as local wall-clock time WITH the UTC offset of the company
 *   time zone at that instant (RFC 3339), plus `timeZone` (IANA) so Google displays and edits them in
 *   the company's zone across DST.
 * - All-day events: `date` (YYYY-MM-DD) in the company zone; Google's end date is exclusive, exactly
 *   like ours (local midnight after the last day).
 * - Event id: our UUID without dashes (32 chars of 0-9a-f, a subset of Google's base32hex alphabet,
 *   length 5–1024). A retried insert therefore can't create a duplicate: Google answers 409.
 * - Cancelled events (and people taken off an event) are DELETED from the person's calendar.
 */
import { dayKey, tzOffsetMinutes, zonedParts } from "@/lib/schedule/time";

export interface CalendarEventSource {
  id: string;
  title: string;
  notes: string | null;
  location: string | null;
  startsAt: Date;
  endsAt: Date;
  allDay: boolean;
  status: string; // scheduled | completed | cancelled
  reminderMinutes: number | null;
  projectName?: string | null;
}

export const googleEventId = (eventId: string) => eventId.replace(/-/g, "").toLowerCase();
export const isValidGoogleEventId = (id: string) => /^[a-v0-9]{5,1024}$/.test(id);

const pad = (n: number, w = 2) => String(Math.abs(n)).padStart(w, "0");
/** "2026-12-10T09:00:00-06:00" for `d` in `tz`. */
export function localRfc3339(d: Date, tz: string): string {
  const p = zonedParts(d, tz);
  const off = tzOffsetMinutes(d, tz);
  const sign = off < 0 ? "-" : "+";
  return `${pad(p.year, 4)}-${pad(p.month)}-${pad(p.day)}T${pad(p.hour)}:${pad(p.minute)}:${pad(p.second)}${sign}${pad(Math.floor(Math.abs(off) / 60))}:${pad(Math.abs(off) % 60)}`;
}

/** Whether the event belongs on the person's calendar at all (cancelled → delete). */
export const shouldExist = (e: Pick<CalendarEventSource, "status">) => e.status !== "cancelled";

/** Google popup reminder; all-day reminders are anchored at 7:00 like ours, so may be impossible (Google can't remind after the start). */
export function reminderOverride(e: Pick<CalendarEventSource, "allDay" | "reminderMinutes">): number | null {
  if (e.reminderMinutes == null) return null;
  const m = e.allDay ? e.reminderMinutes - 7 * 60 : e.reminderMinutes;
  return m >= 0 && m <= 40320 ? m : null;
}

export function buildGoogleEvent(e: CalendarEventSource, o: { timeZone: string; appUrl: string; orgName?: string | null }) {
  const link = `${o.appUrl.replace(/\/+$/, "")}/app/schedule/${e.id}`;
  const description = [
    e.status === "completed" ? "Marked completed in Paporwerk Scope." : null,
    e.projectName ? `Project: ${e.projectName}` : null,
    e.notes,
    `Open in Paporwerk Scope: ${link}`,
    "This calendar is updated automatically. Changes made here are overwritten by Paporwerk Scope.",
  ].filter(Boolean).join("\n\n");
  const rem = reminderOverride(e);
  return {
    id: googleEventId(e.id),
    summary: (e.status === "completed" ? `Completed: ${e.title}` : e.title).slice(0, 1024),
    description: description.slice(0, 8000),
    ...(e.location ? { location: e.location.slice(0, 1024) } : {}),
    start: e.allDay ? { date: dayKey(e.startsAt, o.timeZone) } : { dateTime: localRfc3339(e.startsAt, o.timeZone), timeZone: o.timeZone },
    end: e.allDay ? { date: dayKey(e.endsAt, o.timeZone) } : { dateTime: localRfc3339(e.endsAt, o.timeZone), timeZone: o.timeZone },
    status: "confirmed",
    transparency: "opaque",
    reminders: rem == null ? { useDefault: false, overrides: [] } : { useDefault: false, overrides: [{ method: "popup", minutes: rem }] },
    source: { title: "Paporwerk Scope", url: link },
    extendedProperties: { private: { paporwerkEventId: e.id } },
  };
}

export const calendarSummary = (orgName: string) => `Paporwerk Scope · ${orgName}`.slice(0, 200);
