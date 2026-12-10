/**
 * Schedule event model shared by server and UI (pure). See src/server/services/schedule.ts.
 */
import { addDays, dayKey, startOfDay } from "./time";

export const EVENT_TYPES = ["site_visit", "work_day", "inspection", "estimate_appointment", "meeting", "other"] as const;
export type EventType = (typeof EVENT_TYPES)[number];
export const EVENT_TYPE_META: Record<EventType, { label: string; short: string; tone: "brand" | "accent" | "info" | "warning" | "success" | "neutral" }> = {
  site_visit: { label: "Site visit", short: "Visit", tone: "brand" },
  work_day: { label: "Work day", short: "Work", tone: "accent" },
  inspection: { label: "Inspection", short: "Inspect", tone: "warning" },
  estimate_appointment: { label: "Estimate appointment", short: "Estimate", tone: "info" },
  meeting: { label: "Meeting", short: "Meeting", tone: "success" },
  other: { label: "Other", short: "Other", tone: "neutral" },
};
export const isEventType = (v: unknown): v is EventType => typeof v === "string" && (EVENT_TYPES as readonly string[]).includes(v);

export const EVENT_STATUSES = ["scheduled", "completed", "cancelled"] as const;
export type EventStatus = (typeof EVENT_STATUSES)[number];

/** Reminder offsets in minutes before the start (null = no reminder). Default 1 hour. */
export const REMINDER_OPTIONS: { minutes: number | null; label: string }[] = [
  { minutes: null, label: "No reminder" },
  { minutes: 15, label: "15 minutes before" },
  { minutes: 60, label: "1 hour before" },
  { minutes: 1440, label: "1 day before" },
];
export const DEFAULT_REMINDER_MINUTES = 60;
export const isReminderMinutes = (v: unknown): v is number | null => v === null || REMINDER_OPTIONS.some((o) => o.minutes === v);
export const reminderLabel = (m: number | null) => REMINDER_OPTIONS.find((o) => o.minutes === m)?.label ?? `${m} minutes before`;

/** Quick durations offered in the sheet (minutes). */
export const DURATION_OPTIONS = [30, 60, 90, 120, 180, 240, 480] as const;
export function durationLabel(min: number) {
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  return m ? `${h}h ${m}m` : `${h} hr${h === 1 ? "" : "s"}`;
}

/** Most extra workdays a "repeat" can create in one go. */
export const MAX_REPEAT_WORKDAYS = 20;

export interface TimeSpan { startsAt: Date; endsAt: Date }
/** Half-open interval overlap: [a.start, a.end) ∩ [b.start, b.end) ≠ ∅. Back-to-back events don't overlap. */
export const overlaps = (a: TimeSpan, b: TimeSpan) => a.startsAt.getTime() < b.endsAt.getTime() && b.startsAt.getTime() < a.endsAt.getTime();

/**
 * Day keys (in `tz`) an event covers. endsAt is exclusive, so an event ending exactly at midnight
 * does not show on the next day; zero-length events show on their start day.
 */
export function eventDays(e: TimeSpan, tz: string): string[] {
  const first = dayKey(e.startsAt, tz);
  const lastInstant = new Date(Math.max(e.startsAt.getTime(), e.endsAt.getTime() - 1));
  const last = dayKey(lastInstant, tz);
  const out = [first];
  for (let d = addDays(first, 1); d <= last && out.length < 62; d = addDays(d, 1)) out.push(d);
  return out;
}

/** Group events by local day (multi-day events appear on every day they cover), sorted by start. */
export function groupByDay<T extends TimeSpan>(events: T[], tz: string, range?: { from: string; to: string }): Map<string, T[]> {
  const out = new Map<string, T[]>();
  const sorted = [...events].sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime() || a.endsAt.getTime() - b.endsAt.getTime());
  for (const e of sorted) {
    for (const d of eventDays(e, tz)) {
      if (range && (d < range.from || d > range.to)) continue;
      const list = out.get(d) ?? [];
      list.push(e);
      out.set(d, list);
    }
  }
  return new Map([...out.entries()].sort(([a], [b]) => (a < b ? -1 : 1)));
}

/** UTC range [from 00:00, to+1 00:00) for a span of local days. */
export const dayRange = (from: string, to: string, tz: string) => ({ start: startOfDay(from, tz), end: startOfDay(addDays(to, 1), tz) });

/** Plain https maps link (opens Apple/Google Maps apps on phones via universal links). */
export function mapsUrl(location: string) {
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(location.trim())}`;
}
