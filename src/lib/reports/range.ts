/**
 * Business reports: date ranges (pure, isomorphic). Every range is a pair of calendar days in the
 * ORGANIZATION's time zone ("YYYY-MM-DD", both inclusive); the server turns them into UTC instants
 * with `startOfDay(day, tz)` and buckets timestamps with `AT TIME ZONE tz` in SQL, so a payment
 * made at 11 pm on Jan 31 in Denver counts in January for a Denver company.
 *
 * Each range carries its "previous equivalent period" for the KPI comparisons:
 *  - this month (1st → today)        → last month, same number of days (clamped to that month)
 *  - last month                      → the month before
 *  - this quarter (1st → today)      → last quarter, same number of days (clamped)
 *  - year to date                    → last year, Jan 1 → same day (Feb 29 → Feb 28)
 *  - last 12 months (incl. this one) → the 12 months before
 *  - custom                          → the same number of days right before it
 */
import { addDays, addMonths, daysBetween, isDayKey, monthStart, weekStart } from "@/lib/schedule/time";

export const RANGE_PRESETS = ["this_month", "last_month", "this_quarter", "ytd", "last_12_months", "custom"] as const;
export type RangePreset = (typeof RANGE_PRESETS)[number];
export const RANGE_PRESET_LABELS: Record<RangePreset, string> = {
  this_month: "This month",
  last_month: "Last month",
  this_quarter: "This quarter",
  ytd: "Year to date",
  last_12_months: "Last 12 months",
  custom: "Custom",
};
export const DEFAULT_PRESET: RangePreset = "this_month";
/** Longest custom range (keeps the queries and the charts sensible). */
export const MAX_RANGE_DAYS = 3 * 366;
/** Ranges up to this many days chart by week, longer ones by month. */
export const WEEKLY_MAX_DAYS = 92;

export type Granularity = "week" | "month";

export interface ReportRange {
  preset: RangePreset;
  /** Inclusive calendar days in the org time zone. */
  from: string;
  to: string;
  prevFrom: string;
  prevTo: string;
  /** Number of days in the range (inclusive). */
  days: number;
  granularity: Granularity;
}

const daysInMonth = (day: string) => Number(addDays(addMonths(monthStart(day), 1), -1).slice(8, 10));
/** `day` moved by n calendar months, the day-of-month clamped to the target month (Mar 31 − 1 → Feb 28). */
export function shiftMonthsClamped(day: string, n: number): string {
  const first = addMonths(monthStart(day), n);
  const d = Math.min(Number(day.slice(8, 10)), daysInMonth(first));
  return `${first.slice(0, 8)}${String(d).padStart(2, "0")}`;
}
const minDay = (a: string, b: string) => (a < b ? a : b);
const quarterStart = (day: string) => {
  const m = Number(day.slice(5, 7));
  return `${day.slice(0, 5)}${String(m - ((m - 1) % 3)).padStart(2, "0")}-01`;
};

function build(preset: RangePreset, from: string, to: string, prevFrom: string, prevTo: string): ReportRange {
  const days = daysBetween(from, to) + 1;
  return { preset, from, to, prevFrom, prevTo, days, granularity: days <= WEEKLY_MAX_DAYS ? "week" : "month" };
}

/**
 * Resolves a preset (or a custom from/to) against `today` (the org's local date). Invalid input
 * falls back to this month; a custom range is ordered, capped at MAX_RANGE_DAYS and never ends in the future.
 */
export function resolveRange(input: { preset?: string | null; from?: string | null; to?: string | null }, today: string): ReportRange {
  const preset = (RANGE_PRESETS as readonly string[]).includes(input.preset ?? "") ? (input.preset as RangePreset) : DEFAULT_PRESET;
  const span = (from: string, to: string) => daysBetween(from, to);
  switch (preset) {
    case "last_month": {
      const from = addMonths(monthStart(today), -1);
      const to = addDays(monthStart(today), -1);
      const prevFrom = addMonths(from, -1);
      return build(preset, from, to, prevFrom, addDays(from, -1));
    }
    case "this_quarter": {
      const from = quarterStart(today);
      const prevFrom = addMonths(from, -3);
      return build(preset, from, today, prevFrom, minDay(addDays(prevFrom, span(from, today)), addDays(from, -1)));
    }
    case "ytd": {
      const from = `${today.slice(0, 4)}-01-01`;
      const prevFrom = `${String(Number(today.slice(0, 4)) - 1).padStart(4, "0")}-01-01`;
      return build(preset, from, today, prevFrom, shiftMonthsClamped(today, -12));
    }
    case "last_12_months": {
      const from = addMonths(monthStart(today), -11);
      const prevFrom = addMonths(from, -12);
      return build(preset, from, today, prevFrom, addDays(from, -1));
    }
    case "custom": {
      let from = isDayKey(input.from) ? input.from : null;
      let to = isDayKey(input.to) ? input.to : null;
      if (!from || !to) return resolveRange({ preset: DEFAULT_PRESET }, today);
      if (from > to) [from, to] = [to, from];
      if (to > today) to = today;
      if (from > to) from = to;
      if (span(from, to) + 1 > MAX_RANGE_DAYS) from = addDays(to, -(MAX_RANGE_DAYS - 1));
      const prevTo = addDays(from, -1);
      return build(preset, from, to, addDays(prevTo, -span(from, to)), prevTo);
    }
    case "this_month":
    default: {
      const from = monthStart(today);
      const prevFrom = addMonths(from, -1);
      return build("this_month", from, today, prevFrom, minDay(addDays(prevFrom, span(from, today)), addDays(from, -1)));
    }
  }
}

/** The bucket (week starting Sunday, or month) a calendar day falls in. */
export const bucketOf = (day: string, g: Granularity) => (g === "week" ? weekStart(day) : monthStart(day));

/** Every bucket key from the range's first to last day, in order (empty buckets included). */
export function bucketsFor(r: Pick<ReportRange, "from" | "to" | "granularity">): string[] {
  const out: string[] = [];
  const last = bucketOf(r.to, r.granularity);
  for (let b = bucketOf(r.from, r.granularity); b <= last && out.length < 200; b = r.granularity === "week" ? addDays(b, 7) : addMonths(b, 1)) out.push(b);
  return out;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** Short axis label: "Dec 7" for a week, "Dec" for a month ("Jan '26" when the chart spans years). */
export function bucketLabel(key: string, g: Granularity, spansYears = false): string {
  const m = MONTHS[Number(key.slice(5, 7)) - 1];
  if (g === "week") return `${m} ${Number(key.slice(8, 10))}`;
  return spansYears && key.slice(5, 7) === "01" ? `${m} '${key.slice(2, 4)}` : m;
}
/** Long label for tooltips and tables: "Week of Dec 7, 2026" / "December 2026". */
export function bucketTitle(key: string, g: Granularity): string {
  const d = new Date(`${key}T12:00:00Z`);
  if (g === "week") return `Week of ${d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" })}`;
  return d.toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
}

/** "Dec 1 – 10, 2026", "Nov 1 – Dec 10, 2026", "Dec 11, 2025 – Dec 10, 2026". */
export function formatRange(from: string, to: string): string {
  const f = (day: string, o: Intl.DateTimeFormatOptions) => new Date(`${day}T12:00:00Z`).toLocaleDateString("en-US", { ...o, timeZone: "UTC" });
  if (from === to) return f(from, { month: "short", day: "numeric", year: "numeric" });
  if (from.slice(0, 4) !== to.slice(0, 4)) return `${f(from, { month: "short", day: "numeric", year: "numeric" })} – ${f(to, { month: "short", day: "numeric", year: "numeric" })}`;
  if (from.slice(0, 7) === to.slice(0, 7)) return `${f(from, { month: "short", day: "numeric" })} – ${Number(to.slice(8, 10))}, ${to.slice(0, 4)}`;
  return `${f(from, { month: "short", day: "numeric" })} – ${f(to, { month: "short", day: "numeric" })}, ${to.slice(0, 4)}`;
}
