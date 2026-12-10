/**
 * Time-zone math for scheduling (pure, isomorphic, no dependencies). Events are stored as UTC
 * instants (timestamptz); days, week strips and month grids are computed in the ORGANIZATION's
 * IANA time zone so a crew in Denver and an office in New York see the same "Tuesday".
 *
 * Day keys are ISO calendar dates "YYYY-MM-DD" (time-zone free); calendar arithmetic on them is
 * done in UTC so it never drifts across DST changes.
 */
export const DEFAULT_TIME_ZONE = "America/New_York";

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/;

export function isValidTimeZone(tz: string | null | undefined): tz is string {
  if (!tz || tz.length > 64) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}
export const orgTimeZone = (tz: string | null | undefined) => (isValidTimeZone(tz) ? tz : DEFAULT_TIME_ZONE);

export function isDayKey(s: unknown): s is string {
  if (typeof s !== "string" || !ISO_DAY.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}
export const isHhmm = (s: unknown): s is string => typeof s === "string" && HHMM.test(s);

const partsCache = new Map<string, Intl.DateTimeFormat>();
function partsFormatter(tz: string) {
  let f = partsCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
    partsCache.set(tz, f);
  }
  return f;
}

/** Wall-clock parts of `date` in `tz`. */
export function zonedParts(date: Date, tz: string) {
  const p: Record<string, number> = {};
  for (const x of partsFormatter(tz).formatToParts(date)) if (x.type !== "literal") p[x.type] = Number(x.value);
  return { year: p.year, month: p.month, day: p.day, hour: p.hour === 24 ? 0 : p.hour, minute: p.minute, second: p.second };
}

const pad = (n: number, w = 2) => String(n).padStart(w, "0");

/** The calendar day ("YYYY-MM-DD") `date` falls on in `tz`. */
export function dayKey(date: Date, tz: string): string {
  const p = zonedParts(date, tz);
  return `${pad(p.year, 4)}-${pad(p.month)}-${pad(p.day)}`;
}
/** "HH:MM" wall-clock time of `date` in `tz`. */
export function hhmm(date: Date, tz: string): string {
  const p = zonedParts(date, tz);
  return `${pad(p.hour)}:${pad(p.minute)}`;
}
/** Minutes since local midnight of `date` in `tz`. */
export function minutesOfDay(date: Date, tz: string): number {
  const p = zonedParts(date, tz);
  return p.hour * 60 + p.minute;
}

/** Offset of `tz` from UTC at `date`, in minutes (e.g. -300 for New York in winter). */
export function tzOffsetMinutes(date: Date, tz: string): number {
  const p = zonedParts(date, tz);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return Math.round((asUtc - Math.floor(date.getTime() / 1000) * 1000) / 60000);
}

/**
 * The UTC instant of wall-clock `day` + `time` in `tz`. Handles DST: a time in the spring-forward
 * gap resolves to the instant one hour later (like most calendars); an ambiguous fall-back time
 * resolves to the first occurrence.
 */
export function zonedToUtc(day: string, time: string, tz: string): Date {
  if (!isDayKey(day)) throw new Error(`Invalid day ${day}`);
  if (!isHhmm(time)) throw new Error(`Invalid time ${time}`);
  const [y, m, d] = day.split("-").map(Number);
  const [h, mi] = time.split(":").map(Number);
  const naive = Date.UTC(y, m - 1, d, h, mi);
  // Two passes converge for every real zone (offset at the guess, then at the corrected instant).
  const t1 = naive - tzOffsetMinutes(new Date(naive), tz) * 60000;
  const t2 = naive - tzOffsetMinutes(new Date(t1), tz) * 60000;
  const ok = (x: number) => dayKey(new Date(x), tz) === day && hhmm(new Date(x), tz) === time;
  const matches = [t1, t2].filter(ok);
  // Ambiguous (fall back): the first occurrence. Gap (spring forward): the later instant.
  const t = matches.length ? Math.min(...matches) : Math.max(t1, t2);
  return new Date(t);
}

/** UTC instant of local midnight starting `day` in `tz`. */
export const startOfDay = (day: string, tz: string) => zonedToUtc(day, "00:00", tz);

/** Calendar arithmetic on day keys. */
export function addDays(day: string, n: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
/** 0 = Sunday … 6 = Saturday. */
export const weekday = (day: string) => new Date(`${day}T00:00:00Z`).getUTCDay();
/** Sunday that starts the week containing `day` (US calendars start on Sunday). */
export const weekStart = (day: string) => addDays(day, -weekday(day));
export const monthStart = (day: string) => `${day.slice(0, 7)}-01`;
export function addMonths(day: string, n: number): string {
  const [y, m] = day.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  return d.toISOString().slice(0, 10);
}
/** Whole days from a to b (b − a). */
export const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 864e5);
export const isWeekend = (day: string) => weekday(day) === 0 || weekday(day) === 6;
/** The next `n` workdays (Mon–Fri) after `day`, not including it. */
export function nextWorkdays(day: string, n: number): string[] {
  const out: string[] = [];
  for (let d = addDays(day, 1); out.length < n; d = addDays(d, 1)) if (!isWeekend(d)) out.push(d);
  return out;
}

/** 6×7 (or 5×7) grid of day keys covering the month of `day`, starting on Sunday. */
export function monthGrid(day: string): string[][] {
  const first = monthStart(day);
  const start = weekStart(first);
  const nextMonth = addMonths(first, 1);
  const weeks: string[][] = [];
  for (let w = start; w < nextMonth; w = addDays(w, 7)) weeks.push(Array.from({ length: 7 }, (_, i) => addDays(w, i)));
  return weeks;
}

/* ─────────── Display (en-US) ─────────── */
const fmtCache = new Map<string, Intl.DateTimeFormat>();
function fmt(key: string, opts: Intl.DateTimeFormatOptions) {
  let f = fmtCache.get(key);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", opts);
    fmtCache.set(key, f);
  }
  return f;
}
/** "9:00 AM" in `tz`. */
export const fmtTime = (date: Date, tz: string) => fmt(`t:${tz}`, { timeZone: tz, hour: "numeric", minute: "2-digit" }).format(date);
/** Compact "9a" / "9:30a" for dense grids. */
export function fmtTimeShort(date: Date, tz: string) {
  const p = zonedParts(date, tz);
  const h = p.hour % 12 || 12;
  return `${h}${p.minute ? `:${pad(p.minute)}` : ""}${p.hour < 12 ? "a" : "p"}`;
}
/** Day key → "Tue, Dec 15" (calendar date, time-zone free). */
export const fmtDay = (day: string, opts: Intl.DateTimeFormatOptions = { weekday: "short", month: "short", day: "numeric" }) =>
  fmt(`d:${JSON.stringify(opts)}`, { ...opts, timeZone: "UTC" }).format(new Date(`${day}T12:00:00Z`));
export const fmtMonth = (day: string) => fmtDay(day, { month: "long", year: "numeric" });
/** Short zone name, e.g. "EST" / "MDT", at `date`. */
export function tzAbbrev(date: Date, tz: string) {
  return fmt(`z:${tz}`, { timeZone: tz, timeZoneName: "short" }).formatToParts(date).find((p) => p.type === "timeZoneName")?.value ?? tz;
}

/** "Today" / "Tomorrow" / "Yesterday" / "Tue, Dec 15". */
export function relativeDayLabel(day: string, today: string) {
  const diff = daysBetween(today, day);
  if (diff === 0) return "Today";
  if (diff === 1) return "Tomorrow";
  if (diff === -1) return "Yesterday";
  return fmtDay(day, { weekday: "long", month: "short", day: "numeric" });
}

/** Common US zones first, for pickers. The full list comes from Intl when available. */
export const COMMON_TIME_ZONES: { id: string; label: string }[] = [
  { id: "America/New_York", label: "Eastern (New York)" },
  { id: "America/Chicago", label: "Central (Chicago)" },
  { id: "America/Denver", label: "Mountain (Denver)" },
  { id: "America/Phoenix", label: "Mountain, no DST (Phoenix)" },
  { id: "America/Los_Angeles", label: "Pacific (Los Angeles)" },
  { id: "America/Anchorage", label: "Alaska (Anchorage)" },
  { id: "Pacific/Honolulu", label: "Hawaii (Honolulu)" },
  { id: "America/Puerto_Rico", label: "Atlantic (Puerto Rico)" },
  { id: "America/Toronto", label: "Eastern (Toronto)" },
  { id: "America/Vancouver", label: "Pacific (Vancouver)" },
  { id: "Europe/London", label: "UK (London)" },
  { id: "Europe/Berlin", label: "Central Europe (Berlin)" },
  { id: "Australia/Sydney", label: "Australia Eastern (Sydney)" },
];
export function allTimeZones(): string[] {
  const i = Intl as unknown as { supportedValuesOf?: (k: string) => string[] };
  try {
    return i.supportedValuesOf ? i.supportedValuesOf("timeZone") : COMMON_TIME_ZONES.map((z) => z.id);
  } catch {
    return COMMON_TIME_ZONES.map((z) => z.id);
  }
}
