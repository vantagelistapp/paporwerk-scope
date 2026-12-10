import Link from "next/link";
import { CalendarDays, ChevronRight, MapPin } from "lucide-react";
import { cn } from "@/components/ui/cn";
import { Badge } from "@/components/ui";
import { AvatarStack } from "@/components/team/avatar";
import { EVENT_TYPE_META, groupByDay, type EventType } from "@/lib/schedule/events";
import { addDays, dayKey, fmtDay, fmtTime, fmtTimeShort, minutesOfDay, relativeDayLabel } from "@/lib/schedule/time";

/** Plain event shape the views render (from EventView). */
export interface CalEvent {
  id: string;
  type: string;
  title: string;
  startsAt: Date;
  endsAt: Date;
  allDay: boolean;
  status: string;
  location: string | null;
  projectName: string | null;
  crew: string[];
}

/** Type accent: a left bar + soft background, from design tokens. */
const TONE_BAR: Record<string, string> = {
  brand: "border-l-brand bg-brand-soft/70",
  accent: "border-l-accent bg-accent-soft/70",
  info: "border-l-info bg-info-soft/70",
  warning: "border-l-warning bg-warning-soft/70",
  success: "border-l-success bg-success-soft/70",
  neutral: "border-l-border-strong bg-surface-2",
};
const TONE_DOT: Record<string, string> = { brand: "bg-brand", accent: "bg-accent", info: "bg-info", warning: "bg-warning", success: "bg-success", neutral: "bg-subtle" };
const tone = (t: string) => EVENT_TYPE_META[t as EventType]?.tone ?? "neutral";
export const typeLabel = (t: string) => EVENT_TYPE_META[t as EventType]?.label ?? "Event";
export const eventHref = (id: string) => `/app/schedule/${id}`;

export function timeRange(e: Pick<CalEvent, "startsAt" | "endsAt" | "allDay">, tz: string, day?: string) {
  if (e.allDay) return "All day";
  const sDay = dayKey(e.startsAt, tz);
  const eDay = dayKey(new Date(e.endsAt.getTime() - 1), tz);
  if (day && sDay !== eDay) {
    if (day === sDay) return `${fmtTime(e.startsAt, tz)} →`;
    if (day === eDay) return `→ ${fmtTime(e.endsAt, tz)}`;
    return "All day";
  }
  return `${fmtTime(e.startsAt, tz)} – ${fmtTime(e.endsAt, tz)}`;
}

export function StatusBadge({ status }: { status: string }) {
  if (status === "completed") return <Badge tone="success">Completed</Badge>;
  if (status === "cancelled") return <Badge tone="danger">Cancelled</Badge>;
  return null;
}

/** One agenda row. */
export function EventRow({ e, tz, day }: { e: CalEvent; tz: string; day?: string }) {
  const done = e.status !== "scheduled";
  return (
    <Link href={eventHref(e.id)} data-testid="event-row" className={cn("flex min-h-[72px] items-stretch gap-3 rounded-2xl border border-border bg-surface p-3 pl-0 shadow-card transition-colors hover:border-border-strong", done && "opacity-70")}>
      <span className={cn("w-1 shrink-0 rounded-r-full", TONE_DOT[tone(e.type)])} aria-hidden />
      <span className="w-[4.6rem] shrink-0 pt-0.5 text-[13px] leading-tight">
        {e.allDay ? <span className="font-semibold">All day</span> : (
          <>
            <span className="block font-semibold tabular">{fmtTime(e.startsAt, tz)}</span>
            <span className="block text-muted tabular">{timeRange(e, tz, day).includes("→") ? timeRange(e, tz, day) : fmtTime(e.endsAt, tz)}</span>
          </>
        )}
      </span>
      <span className="min-w-0 flex-1">
        <span className={cn("block truncate text-[15px] font-semibold", e.status === "cancelled" && "line-through")}>{e.title}</span>
        <span className="mt-0.5 block truncate text-[13px] text-muted">{typeLabel(e.type)}{e.projectName && !e.title.includes(e.projectName) ? ` · ${e.projectName}` : ""}</span>
        {e.location ? <span className="mt-0.5 flex items-center gap-1 truncate text-[13px] text-muted"><MapPin className="size-3.5 shrink-0" /><span className="truncate">{e.location}</span></span> : null}
      </span>
      <span className="flex shrink-0 flex-col items-end justify-between gap-1">
        <StatusBadge status={e.status} />
        {e.crew.length ? <AvatarStack names={e.crew} max={3} /> : <span />}
      </span>
    </Link>
  );
}

/** Agenda: days from `from` for `days` days; the selected day always shows (even when empty). */
export function Agenda({ events, tz, from, days, today, selected, emptyHint }: { events: CalEvent[]; tz: string; from: string; days: number; today: string; selected: string; emptyHint?: string }) {
  const to = addDays(from, days - 1);
  const groups = groupByDay(events, tz, { from, to });
  if (!groups.has(selected)) groups.set(selected, []);
  const ordered = [...groups.entries()].sort(([a], [b]) => (a < b ? -1 : 1));
  return (
    <div className="space-y-5" data-testid="agenda">
      {ordered.map(([day, list]) => (
        <section key={day} aria-label={fmtDay(day, { weekday: "long", month: "long", day: "numeric" })} data-day={day}>
          <h2 className={cn("mb-2 flex items-baseline gap-2 px-1 text-[13px] font-semibold tracking-wide uppercase", day === today ? "text-brand" : "text-muted")}>
            {relativeDayLabel(day, today)}
            {Math.abs(Date.parse(day) - Date.parse(today)) <= 864e5 ? <span className="font-medium normal-case tracking-normal text-subtle">{fmtDay(day)}</span> : null}
          </h2>
          {list.length ? (
            <ul className="space-y-2.5">{list.map((e) => <li key={`${day}-${e.id}`}><EventRow e={e} tz={tz} day={day} /></li>)}</ul>
          ) : (
            <p className="flex min-h-14 items-center gap-2 rounded-2xl border border-dashed border-border-strong px-4 text-sm text-muted">
              <CalendarDays className="size-4" /> {emptyHint ?? "Nothing scheduled"}
            </p>
          )}
        </section>
      ))}
    </div>
  );
}

/* ─────────── Desktop week grid ─────────── */

const HOUR_PX = 48;

interface Placed { e: CalEvent; top: number; height: number; lane: number; lanes: number }
function placeDay(events: CalEvent[], day: string, tz: string, startHour: number, endHour: number): Placed[] {
  const items = events
    .filter((e) => !e.allDay)
    .map((e) => {
      const sDay = dayKey(e.startsAt, tz);
      const eDay = dayKey(new Date(e.endsAt.getTime() - 1), tz);
      const s = sDay < day ? 0 : minutesOfDay(e.startsAt, tz);
      const en = eDay > day ? 24 * 60 : Math.max(s + 15, minutesOfDay(e.endsAt, tz) || 24 * 60);
      const from = Math.max(s, startHour * 60);
      const to = Math.min(Math.max(en, from + 20), endHour * 60);
      return { e, s: from, en: to };
    })
    .sort((a, b) => a.s - b.s || b.en - a.en);
  // Greedy lanes within overlapping clusters.
  const out: Placed[] = [];
  let cluster: { item: (typeof items)[number]; lane: number }[] = [];
  let clusterEnd = -1;
  const flush = () => {
    const lanes = Math.max(1, ...cluster.map((c) => c.lane + 1));
    for (const c of cluster) out.push({ e: c.item.e, top: ((c.item.s - startHour * 60) / 60) * HOUR_PX, height: Math.max(22, ((c.item.en - c.item.s) / 60) * HOUR_PX - 2), lane: c.lane, lanes });
    cluster = [];
  };
  for (const it of items) {
    if (it.s >= clusterEnd && cluster.length) flush();
    const laneEnds: number[] = [];
    for (const c of cluster) laneEnds[c.lane] = Math.max(laneEnds[c.lane] ?? 0, c.item.en);
    let lane = laneEnds.findIndex((end) => end <= it.s);
    if (lane < 0) lane = laneEnds.length;
    cluster.push({ item: it, lane });
    clusterEnd = Math.max(clusterEnd, it.en);
  }
  if (cluster.length) flush();
  return out;
}

export function WeekGrid({ events, tz, weekStartDay, today, newHref }: { events: CalEvent[]; tz: string; weekStartDay: string; today: string; newHref?: (day: string) => string }) {
  const days = Array.from({ length: 7 }, (_, i) => addDays(weekStartDay, i));
  const byDay = groupByDay(events, tz, { from: days[0], to: days[6] });
  let startHour = 6;
  let endHour = 20;
  for (const [day, list] of byDay) {
    for (const e of list) {
      if (e.allDay) continue;
      if (dayKey(e.startsAt, tz) === day) startHour = Math.min(startHour, Math.floor(minutesOfDay(e.startsAt, tz) / 60));
      if (dayKey(new Date(e.endsAt.getTime() - 1), tz) === day) endHour = Math.max(endHour, Math.ceil(minutesOfDay(new Date(e.endsAt.getTime() - 1), tz) / 60));
    }
  }
  const hours = Array.from({ length: endHour - startHour }, (_, i) => startHour + i);
  const hasAllDay = [...byDay.values()].some((l) => l.some((e) => e.allDay));
  return (
    <div className="overflow-hidden rounded-2xl border border-border bg-surface shadow-card" data-testid="week-grid">
      <div className="grid grid-cols-[3.5rem_repeat(7,minmax(0,1fr))] border-b border-border">
        <div />
        {days.map((d) => (
          <div key={d} className={cn("border-l border-border px-2 py-2 text-center", d === today && "bg-brand-soft/50")}>
            <p className={cn("text-xs font-medium uppercase", d === today ? "text-brand" : "text-muted")}>{fmtDay(d, { weekday: "short" })}</p>
            <p className={cn("text-lg font-semibold tabular", d === today && "text-brand")}>{Number(d.slice(8))}</p>
          </div>
        ))}
      </div>
      {hasAllDay && (
        <div className="grid grid-cols-[3.5rem_repeat(7,minmax(0,1fr))] border-b border-border">
          <div className="px-1 py-1.5 text-right text-[11px] text-muted">All day</div>
          {days.map((d) => (
            <div key={d} className="min-w-0 space-y-1 border-l border-border p-1">
              {(byDay.get(d) ?? []).filter((e) => e.allDay).map((e) => (
                <Link key={e.id} href={eventHref(e.id)} className={cn("block truncate rounded-md border-l-[3px] px-1.5 py-0.5 text-xs font-medium", TONE_BAR[tone(e.type)], e.status === "cancelled" && "line-through opacity-60")}>{e.title}</Link>
              ))}
            </div>
          ))}
        </div>
      )}
      <div className="grid grid-cols-[3.5rem_repeat(7,minmax(0,1fr))]">
        <div className="relative" style={{ height: hours.length * HOUR_PX }}>
          {hours.map((h, i) => (
            <span key={h} className="absolute right-2 -translate-y-1/2 text-[11px] text-muted tabular" style={{ top: i * HOUR_PX }}>{i === 0 ? "" : `${h % 12 || 12}${h < 12 ? "a" : "p"}`}</span>
          ))}
        </div>
        {days.map((d) => (
          <div key={d} className={cn("relative border-l border-border", d === today && "bg-brand-soft/20")} style={{ height: hours.length * HOUR_PX }}>
            {hours.map((h, i) => <div key={h} className="absolute inset-x-0 border-t border-border/60" style={{ top: i * HOUR_PX }} />)}
            {newHref ? <Link href={newHref(d)} aria-label={`Schedule on ${fmtDay(d)}`} className="absolute inset-0" tabIndex={-1} /> : null}
            {placeDay(byDay.get(d) ?? [], d, tz, startHour, endHour).map((p) => (
              <Link
                key={p.e.id}
                href={eventHref(p.e.id)}
                title={`${p.e.title} · ${timeRange(p.e, tz)}`}
                className={cn("absolute overflow-hidden rounded-md border-l-[3px] px-1.5 py-0.5 text-xs leading-tight shadow-card hover:brightness-95", TONE_BAR[tone(p.e.type)], p.e.status === "cancelled" && "line-through opacity-60")}
                style={{ top: p.top + 1, height: p.height, left: `calc(${(p.lane / p.lanes) * 100}% + 2px)`, width: `calc(${100 / p.lanes}% - 4px)` }}
              >
                <span className="block font-semibold tabular">{fmtTimeShort(p.e.startsAt, tz)}</span>
                <span className="block truncate font-medium">{p.e.title}</span>
              </Link>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}

/* ─────────── Month grid ─────────── */

export function MonthGrid({ events, tz, weeks, month, today, dayHref }: { events: CalEvent[]; tz: string; weeks: string[][]; month: string; today: string; dayHref: (day: string) => string }) {
  const byDay = groupByDay(events, tz, { from: weeks[0][0], to: weeks[weeks.length - 1][6] });
  return (
    <div className="overflow-hidden rounded-2xl border border-border bg-surface shadow-card" data-testid="month-grid">
      <div className="grid grid-cols-7 border-b border-border">
        {weeks[0].map((d) => <div key={d} className="px-2 py-2 text-center text-xs font-medium text-muted uppercase">{fmtDay(d, { weekday: "short" })}</div>)}
      </div>
      {weeks.map((w) => (
        <div key={w[0]} className="grid grid-cols-7 border-b border-border last:border-b-0">
          {w.map((d) => {
            const list = byDay.get(d) ?? [];
            const inMonth = d.slice(0, 7) === month.slice(0, 7);
            return (
              <div key={d} className={cn("min-h-28 min-w-0 border-l border-border p-1.5 first:border-l-0", !inMonth && "bg-surface-2/50")}>
                <Link href={dayHref(d)} className={cn("mb-1 inline-flex size-7 items-center justify-center rounded-full text-sm tabular hover:bg-surface-2", d === today ? "bg-brand font-semibold text-brand-fg hover:bg-brand" : inMonth ? "text-text" : "text-subtle")}>
                  {Number(d.slice(8))}
                </Link>
                <ul className="space-y-0.5">
                  {list.slice(0, 3).map((e) => (
                    <li key={e.id}>
                      <Link href={eventHref(e.id)} className={cn("flex items-center gap-1 truncate rounded px-1 py-0.5 text-xs hover:bg-surface-2", e.status === "cancelled" && "line-through opacity-60")}>
                        <span className={cn("size-1.5 shrink-0 rounded-full", TONE_DOT[tone(e.type)])} />
                        {!e.allDay && <span className="shrink-0 text-muted tabular">{fmtTimeShort(e.startsAt, tz)}</span>}
                        <span className="truncate">{e.title}</span>
                      </Link>
                    </li>
                  ))}
                  {list.length > 3 && <li><Link href={dayHref(d)} className="block px-1 text-xs font-medium text-brand">+{list.length - 3} more</Link></li>}
                </ul>
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
}

/** Compact list for Home / project cards. */
export function MiniEventList({ events, tz, showDay }: { events: CalEvent[]; tz: string; showDay?: boolean }) {
  return (
    <ul className="divide-y divide-border">
      {events.map((e) => (
        <li key={e.id}>
          <Link href={eventHref(e.id)} className="flex min-h-14 items-center gap-3 px-4 py-2.5 hover:bg-surface-2/60 sm:px-5">
            <span className={cn("h-9 w-1 shrink-0 rounded-full", TONE_DOT[tone(e.type)])} aria-hidden />
            <span className={cn("shrink-0 text-[13px] leading-tight whitespace-nowrap", showDay ? "w-[5.6rem]" : "w-[4.2rem]")}>
              {showDay ? <span className="block font-semibold">{fmtDay(dayKey(e.startsAt, tz), { weekday: "short", month: "short", day: "numeric" })}</span> : null}
              <span className={cn("block tabular", showDay ? "text-muted" : "font-semibold")}>{e.allDay ? "All day" : fmtTime(e.startsAt, tz)}</span>
            </span>
            <span className="min-w-0 flex-1">
              <span className={cn("block truncate text-[15px] font-medium", e.status === "cancelled" && "line-through")}>{e.title}</span>
              <span className="block truncate text-xs text-muted">{[e.location, e.crew.length ? e.crew.join(", ") : null].filter(Boolean).join(" · ") || typeLabel(e.type)}</span>
            </span>
            <StatusBadge status={e.status} />
            <ChevronRight className="size-5 shrink-0 text-subtle" />
          </Link>
        </li>
      ))}
    </ul>
  );
}

/** EventView → CalEvent. */
export function toCal(v: { event: { id: string; type: string; title: string; startsAt: Date; endsAt: Date; allDay: boolean; status: string; location: string | null }; project: { name: string } | null; assignees: { name: string }[] }): CalEvent {
  const e = v.event;
  return { id: e.id, type: e.type, title: e.title, startsAt: e.startsAt, endsAt: e.endsAt, allDay: e.allDay, status: e.status, location: e.location, projectName: v.project?.name ?? null, crew: v.assignees.map((a) => a.name) };
}
