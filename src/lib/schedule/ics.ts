/**
 * iCalendar (RFC 5545) output for calendar subscriptions and "Add to calendar" downloads (pure).
 * Times are written in UTC ("Z") so every client converts correctly without VTIMEZONE blocks;
 * all-day events use VALUE=DATE with an exclusive DTEND. Lines end in CRLF and are folded at 75
 * octets (UTF-8 safe); TEXT values escape backslash, semicolon, comma and newlines.
 */
export interface IcsEvent {
  uid: string;
  sequence: number;
  title: string;
  description?: string | null;
  location?: string | null;
  url?: string | null;
  startsAt: Date;
  endsAt: Date;
  /** All-day: the local calendar days (YYYY-MM-DD), end exclusive. */
  allDay?: { startDay: string; endDay: string } | null;
  status: "scheduled" | "completed" | "cancelled";
  updatedAt: Date;
  createdAt: Date;
  categories?: string[];
  /** Alarm minutes before start (null = none). */
  reminderMinutes?: number | null;
}

export function escapeText(v: string): string {
  return v.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r\n|\r|\n/g, "\\n");
}

/** Fold a content line to ≤75 octets per physical line (continuations start with one space). */
export function foldLine(line: string): string {
  const enc = new TextEncoder();
  if (enc.encode(line).length <= 75) return line;
  const out: string[] = [];
  let cur = "";
  let curLen = 0;
  for (const ch of line) {
    const n = enc.encode(ch).length;
    const limit = out.length === 0 ? 75 : 74; // continuation lines carry a leading space
    if (curLen + n > limit) {
      out.push(cur);
      cur = "";
      curLen = 0;
    }
    cur += ch;
    curLen += n;
  }
  out.push(cur);
  return out.join("\r\n ");
}

const pad = (n: number) => String(n).padStart(2, "0");
export function icsUtc(d: Date): string {
  return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`;
}
const icsDate = (day: string) => day.replace(/-/g, "");

function eventLines(e: IcsEvent, stamp: Date): string[] {
  const l: string[] = ["BEGIN:VEVENT", `UID:${e.uid}`, `DTSTAMP:${icsUtc(stamp)}`, `SEQUENCE:${Math.max(0, Math.trunc(e.sequence))}`];
  if (e.allDay) l.push(`DTSTART;VALUE=DATE:${icsDate(e.allDay.startDay)}`, `DTEND;VALUE=DATE:${icsDate(e.allDay.endDay)}`);
  else l.push(`DTSTART:${icsUtc(e.startsAt)}`, `DTEND:${icsUtc(e.endsAt.getTime() > e.startsAt.getTime() ? e.endsAt : new Date(e.startsAt.getTime() + 60_000))}`);
  l.push(`SUMMARY:${escapeText(e.title)}`);
  if (e.location) l.push(`LOCATION:${escapeText(e.location)}`);
  if (e.description) l.push(`DESCRIPTION:${escapeText(e.description)}`);
  if (e.url && /^https?:\/\//.test(e.url)) l.push(`URL:${e.url.replace(/[\r\n]/g, "")}`);
  if (e.categories?.length) l.push(`CATEGORIES:${e.categories.map(escapeText).join(",")}`);
  l.push(`STATUS:${e.status === "cancelled" ? "CANCELLED" : "CONFIRMED"}`, "TRANSP:OPAQUE", `CREATED:${icsUtc(e.createdAt)}`, `LAST-MODIFIED:${icsUtc(e.updatedAt)}`);
  if (e.reminderMinutes && e.status === "scheduled") {
    l.push("BEGIN:VALARM", "ACTION:DISPLAY", `DESCRIPTION:${escapeText(e.title)}`, `TRIGGER:-PT${Math.trunc(e.reminderMinutes)}M`, "END:VALARM");
  }
  l.push("END:VEVENT");
  return l;
}

export function buildCalendar(opts: { name: string; events: IcsEvent[]; now?: Date; refreshMinutes?: number; method?: "PUBLISH" }): string {
  const now = opts.now ?? new Date();
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//PAPORWERK//Scope Schedule//EN",
    "CALSCALE:GREGORIAN",
    `METHOD:${opts.method ?? "PUBLISH"}`,
    `X-WR-CALNAME:${escapeText(opts.name)}`,
    ...(opts.refreshMinutes ? [`REFRESH-INTERVAL;VALUE=DURATION:PT${opts.refreshMinutes}M`, `X-PUBLISHED-TTL:PT${opts.refreshMinutes}M`] : []),
    ...opts.events.flatMap((e) => eventLines(e, now)),
    "END:VCALENDAR",
  ];
  return lines.map(foldLine).join("\r\n") + "\r\n";
}

/** Minimal parser (tests + e2e sanity): unfolds lines and returns VEVENT property maps. */
export function parseIcs(text: string): Record<string, string>[] {
  const unfolded = text.replace(/\r\n[ \t]/g, "").split("\r\n").filter(Boolean);
  const events: Record<string, string>[] = [];
  let cur: Record<string, string> | null = null;
  let depth = 0;
  for (const line of unfolded) {
    if (line === "BEGIN:VEVENT") { cur = {}; continue; }
    if (line === "END:VEVENT") { if (cur) events.push(cur); cur = null; continue; }
    if (!cur) continue;
    if (line.startsWith("BEGIN:")) { depth++; continue; }
    if (line.startsWith("END:")) { depth--; continue; }
    if (depth > 0) continue;
    const i = line.indexOf(":");
    if (i < 0) continue;
    cur[line.slice(0, i)] = line.slice(i + 1);
  }
  return events;
}
export const unescapeText = (v: string) => v.replace(/\\([\\;,nN])/g, (_m, c: string) => (c === "n" || c === "N" ? "\n" : c));
