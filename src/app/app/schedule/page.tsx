import Link from "next/link";
import { CalendarSync, ChevronLeft, ChevronRight } from "lucide-react";
import { cn } from "@/components/ui/cn";
import { requirePermission } from "@/server/auth/session";
import { can } from "@/server/context";
import { crewFilterOptions, getOrgTimeZone, listEvents, scheduleFormOptions } from "@/server/services/schedule";
import { dayRange, groupByDay } from "@/lib/schedule/events";
import { addDays, addMonths, dayKey, fmtDay, fmtMonth, isDayKey, monthGrid, weekStart } from "@/lib/schedule/time";
import { Agenda, MonthGrid, WeekGrid, toCal } from "@/components/schedule/views";
import { ScheduleEventButton } from "@/components/schedule/event-sheet";
import { newDraft } from "@/components/schedule/draft";
import { NotificationBell } from "@/components/schedule/notification-bell";
import { CrewFilter } from "@/components/schedule/crew-filter";

export const metadata = { title: "Schedule" };

const VIEWS = ["week", "month", "agenda"] as const;
type View = (typeof VIEWS)[number];
const AGENDA_DAYS = 14;
const UUID = /^[0-9a-f-]{36}$/i;

export default async function SchedulePage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const s = await requirePermission("schedule.view");
  const ctx = s.ctx;
  const sp = await searchParams;
  const str = (k: string) => (typeof sp[k] === "string" ? (sp[k] as string) : "");
  const tz = await getOrgTimeZone(ctx);
  const today = dayKey(new Date(), tz);
  const anchor = isDayKey(str("d")) ? str("d") : today;
  const view: View = (VIEWS as readonly string[]).includes(str("view")) ? (str("view") as View) : "week";
  const mine = str("mine") === "1";
  const crew = UUID.test(str("crew")) ? str("crew") : "";

  const wk = weekStart(anchor);
  const weeks = monthGrid(anchor);
  const from = [wk, weeks[0][0], anchor].sort()[0];
  const to = [addDays(anchor, AGENDA_DAYS - 1), addDays(wk, 6), weeks[weeks.length - 1][6]].sort().reverse()[0];
  const range = dayRange(from, to, tz);
  const editor = can(ctx, "schedule.edit");
  const [views, members, options] = await Promise.all([
    listEvents(ctx, { from: range.start, to: range.end, mine, assigneeId: crew || null }),
    crewFilterOptions(ctx),
    editor ? scheduleFormOptions(ctx) : Promise.resolve(null),
  ]);
  const events = views.map(toCal);
  const busy = groupByDay(events, tz, { from: wk, to: addDays(wk, 6) });

  const query = (over: Record<string, string | null>) => {
    const p = new URLSearchParams();
    const cur: Record<string, string> = { d: anchor === today ? "" : anchor, view: view === "week" ? "" : view, mine: mine ? "1" : "", crew };
    for (const [k, v] of Object.entries({ ...cur, ...over })) if (v) p.set(k, v);
    return p.toString();
  };
  const href = (over: Record<string, string | null>) => {
    const q = query(over);
    return q ? `/app/schedule?${q}` : "/app/schedule";
  };
  const step = view === "month" ? { prev: addMonths(anchor, -1), next: addMonths(anchor, 1) } : { prev: addDays(anchor, -7), next: addDays(anchor, 7) };
  const mobileStep = { prev: addDays(anchor, -7), next: addDays(anchor, 7) };
  const title = fmtMonth(view === "month" ? anchor : addDays(wk, 3));
  const iconBtn = "flex size-11 items-center justify-center rounded-xl border border-border bg-surface text-text shadow-card hover:bg-surface-2";
  const draft = options ? newDraft(anchor < today ? today : anchor, null, { meId: ctx.userId }) : null;
  const sheetOptions = options ? { ...options, meId: ctx.userId } : null;

  return (
    <div className="mx-auto max-w-6xl">
      <header className="mb-4 flex min-h-12 items-center gap-2">
        <h1 className="min-w-0 flex-1 truncate text-[22px] font-bold tracking-tight lg:text-[28px]">Schedule</h1>
        <Link href="/app/schedule/subscribe" aria-label="Subscribe in your calendar app" title="Subscribe in your calendar app" className="flex size-11 items-center justify-center rounded-xl text-text hover:bg-surface-2">
          <CalendarSync className="size-6" />
        </Link>
        <NotificationBell className="lg:hidden" />
        {sheetOptions && draft ? <div className="hidden lg:block"><ScheduleEventButton options={sheetOptions} initial={draft} label="Schedule" testId="schedule-new-desktop" /></div> : null}
      </header>

      {/* Period navigation */}
      <div className="mb-3 flex items-center gap-2">
        <h2 className="min-w-0 flex-1 truncate text-[17px] font-semibold" data-testid="period-title">{title}</h2>
        <Link href={href({ d: anchor === today ? null : today })} className="inline-flex h-11 items-center rounded-xl border border-border bg-surface px-3.5 text-[15px] font-medium shadow-card hover:bg-surface-2">Today</Link>
        <Link href={href({ d: mobileStep.prev })} aria-label="Previous week" className={cn(iconBtn, "lg:hidden")}><ChevronLeft className="size-5" /></Link>
        <Link href={href({ d: mobileStep.next })} aria-label="Next week" className={cn(iconBtn, "lg:hidden")}><ChevronRight className="size-5" /></Link>
        <Link href={href({ d: step.prev })} aria-label={view === "month" ? "Previous month" : "Previous week"} className={cn(iconBtn, "hidden lg:flex")}><ChevronLeft className="size-5" /></Link>
        <Link href={href({ d: step.next })} aria-label={view === "month" ? "Next month" : "Next week"} className={cn(iconBtn, "hidden lg:flex")}><ChevronRight className="size-5" /></Link>
      </div>

      {/* Mobile week strip / day switcher */}
      <nav aria-label="Days" className="mb-4 grid grid-cols-7 gap-1 rounded-2xl border border-border bg-surface p-1.5 shadow-card lg:hidden" data-testid="week-strip">
        {Array.from({ length: 7 }, (_, i) => addDays(wk, i)).map((d) => {
          const sel = d === anchor;
          const n = busy.get(d)?.length ?? 0;
          return (
            <Link key={d} href={href({ d: d === today ? null : d })} aria-current={sel ? "date" : undefined} aria-label={`${fmtDay(d, { weekday: "long", month: "long", day: "numeric" })}${n ? `, ${n} event${n === 1 ? "" : "s"}` : ""}`}
              className={cn("flex h-16 flex-col items-center justify-center rounded-xl transition-colors", sel ? "bg-brand bg-cta text-brand-fg shadow-glow" : "hover:bg-surface-2")}>
              <span className={cn("text-[11px] font-medium uppercase", sel ? "text-brand-fg/90" : d === today ? "text-brand" : "text-muted")}>{fmtDay(d, { weekday: "narrow" })}</span>
              <span className={cn("text-[17px] font-semibold tabular", !sel && d === today && "text-brand")}>{Number(d.slice(8))}</span>
              <span className={cn("mt-0.5 size-1.5 rounded-full", n ? (sel ? "bg-brand-fg" : "bg-brand") : "bg-transparent")} />
            </Link>
          );
        })}
      </nav>

      {/* Filters */}
      <div className="mb-4 flex items-center gap-2">
        <Link href={href({ mine: mine ? null : "1", crew: null })} aria-pressed={mine} data-testid="my-schedule"
          className={cn("inline-flex h-11 shrink-0 items-center rounded-xl px-3.5 text-[15px] font-medium", mine ? "bg-brand bg-cta text-brand-fg" : "border border-border bg-surface text-muted shadow-card hover:text-text")}>
          My schedule
        </Link>
        {members.length > 1 ? <CrewFilter members={members} value={crew} baseQuery={query({})} className="min-w-0 flex-1 lg:max-w-64 lg:flex-none" /> : <span className="flex-1" />}
        <div className="ml-auto hidden gap-1 rounded-xl border border-border bg-surface p-1 lg:flex" role="tablist" aria-label="View">
          {VIEWS.map((v) => (
            <Link key={v} href={href({ view: v === "week" ? null : v })} role="tab" aria-selected={view === v}
              className={cn("inline-flex h-9 items-center rounded-lg px-3.5 text-sm font-medium capitalize", view === v ? "bg-brand bg-cta text-brand-fg" : "text-muted hover:text-text")}>
              {v}
            </Link>
          ))}
        </div>
      </div>

      {/* Mobile: agenda from the selected day */}
      <div className="pb-16 lg:hidden">
        <Agenda events={events} tz={tz} from={anchor} days={AGENDA_DAYS} today={today} selected={anchor} emptyHint={mine || crew ? "Nothing scheduled for this filter" : undefined} />
        {sheetOptions && draft ? (
          <ScheduleEventButton options={sheetOptions} initial={draft} label="Schedule" size="lg" testId="schedule-new"
            className="fixed right-4 bottom-[calc(5.5rem+env(safe-area-inset-bottom))] z-30 rounded-full px-5 shadow-pop" />
        ) : null}
      </div>

      {/* Desktop */}
      <div className="hidden lg:block">
        {view === "week" && <WeekGrid events={events} tz={tz} weekStartDay={wk} today={today} />}
        {view === "month" && <MonthGrid events={events} tz={tz} weeks={weeks} month={anchor} today={today} dayHref={(d) => href({ d, view: "agenda" })} />}
        {view === "agenda" && <div className="max-w-3xl"><Agenda events={events} tz={tz} from={anchor} days={AGENDA_DAYS} today={today} selected={anchor} /></div>}
      </div>
      <p className="mt-6 text-center text-xs text-subtle">Times in {tz.replace(/_/g, " ")}{can(ctx, "org.settings") ? <> · <Link href="/app/more/company#time-zone" className="underline-offset-2 hover:underline">change</Link></> : null}</p>
    </div>
  );
}
