import Link from "next/link";
import { notFound } from "next/navigation";
import { Bell, Building2, CalendarClock, ChevronRight, MapPin, Navigation, StickyNote, Users } from "lucide-react";
import { Badge, Card } from "@/components/ui";
import { ScreenBar } from "@/components/documents/screen-bar";
import { Avatar } from "@/components/team/avatar";
import { StatusBadge, typeLabel } from "@/components/schedule/views";
import { EventActions } from "@/components/schedule/event-actions";
import { requirePermission } from "@/server/auth/session";
import { can, effectiveRole } from "@/server/context";
import { AppError } from "@/server/errors";
import { owned } from "@/server/tenancy";
import { projects } from "@/server/db/schema";
import { getEvent, getOrgTimeZone, scheduleFormOptions } from "@/server/services/schedule";
import { ROLE_META, isRole } from "@/lib/contracts/domain";
import { EVENT_TYPE_META, isEventType, mapsUrl, reminderLabel } from "@/lib/schedule/events";
import { dayKey, daysBetween, fmtDay, fmtTime, hhmm, tzAbbrev } from "@/lib/schedule/time";

export const metadata = { title: "Event" };

export default async function EventPage({ params }: { params: Promise<{ eventId: string }> }) {
  const { eventId } = await params;
  const ctx = (await requirePermission("schedule.view")).ctx;
  let v;
  try {
    v = await getEvent(ctx, eventId);
  } catch (e) {
    if (e instanceof AppError && e.code === "not_found") notFound();
    throw e;
  }
  const e = v.event;
  const tz = await getOrgTimeZone(ctx);
  const editor = can(ctx, "schedule.edit");
  const onCrew = v.assignees.some((a) => a.userId === ctx.userId);
  const canComplete = editor || (can(ctx, "schedule.complete") && onCrew && effectiveRole(ctx) !== "viewer");
  const projectVisible = v.project ? await owned(ctx, projects, v.project.id).then(() => true, () => false) : false;
  const options = editor ? await scheduleFormOptions(ctx) : null;
  const startDay = dayKey(e.startsAt, tz);
  const lastDay = dayKey(new Date(e.endsAt.getTime() - 1), tz);
  const when = e.allDay
    ? startDay === lastDay ? "All day" : `All day, through ${fmtDay(lastDay, { weekday: "long", month: "short", day: "numeric" })}`
    : `${fmtTime(e.startsAt, tz)} – ${fmtTime(e.endsAt, tz)}${startDay !== lastDay ? ` (${fmtDay(lastDay)})` : ""} ${tzAbbrev(e.startsAt, tz)}`;
  const draft = {
    id: e.id, type: isEventType(e.type) ? e.type : "other" as const, projectId: e.projectId, title: e.title, notes: e.notes ?? "", date: startDay, allDay: e.allDay,
    startTime: e.allDay ? "09:00" : hhmm(e.startsAt, tz), durationMinutes: Math.min(1440, Math.max(5, Math.round((e.endsAt.getTime() - e.startsAt.getTime()) / 60000))),
    days: e.allDay ? Math.max(1, daysBetween(startDay, dayKey(e.endsAt, tz))) : 1, location: e.location ?? "", assigneeIds: v.assignees.map((a) => a.userId), reminderMinutes: e.reminderMinutes,
  };
  const row = "flex items-start gap-3 px-4 py-3.5";

  return (
    <div className="mx-auto max-w-2xl">
      <ScreenBar back="/app/schedule" backLabel="Back to schedule" title={EVENT_TYPE_META[draft.type].label} />
      <div className="mb-4">
        <div className="mb-2 flex flex-wrap items-center gap-2">
          <Badge tone={EVENT_TYPE_META[draft.type].tone}>{typeLabel(e.type)}</Badge>
          <StatusBadge status={e.status} />
        </div>
        <h2 className={`text-2xl font-bold tracking-tight ${e.status === "cancelled" ? "line-through opacity-70" : ""}`} data-testid="event-title">{e.title}</h2>
      </div>

      <Card className="mb-4 divide-y divide-border overflow-hidden">
        <div className={row}>
          <CalendarClock className="mt-0.5 size-5 shrink-0 text-muted" />
          <div className="min-w-0">
            <p className="text-[15px] font-semibold">{fmtDay(startDay, { weekday: "long", month: "long", day: "numeric", year: "numeric" })}</p>
            <p className="text-[15px] text-muted" data-testid="event-when">{when}</p>
          </div>
        </div>
        {e.location ? (
          <a href={mapsUrl(e.location)} target="_blank" rel="noopener noreferrer" className={`${row} hover:bg-surface-2/60`} data-testid="event-location">
            <MapPin className="mt-0.5 size-5 shrink-0 text-muted" />
            <span className="min-w-0 flex-1">
              <span className="block text-[15px]">{e.location}</span>
              <span className="mt-0.5 inline-flex items-center gap-1 text-sm font-medium text-brand"><Navigation className="size-3.5" /> Open in Maps</span>
            </span>
          </a>
        ) : null}
        {v.project ? (
          projectVisible ? (
            <Link href={`/app/projects/${v.project.id}`} className={`${row} items-center hover:bg-surface-2/60`}>
              <Building2 className="size-5 shrink-0 text-muted" />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[15px] font-medium">{v.project.name}</span>
                <span className="block font-mono text-xs text-muted">{v.project.referenceNumber}</span>
              </span>
              <ChevronRight className="size-5 text-subtle" />
            </Link>
          ) : (
            <div className={row}><Building2 className="mt-0.5 size-5 shrink-0 text-muted" /><span className="text-[15px]">{v.project.name}</span></div>
          )
        ) : null}
        <div className={row}>
          <Users className="mt-0.5 size-5 shrink-0 text-muted" />
          <div className="min-w-0 flex-1">
            <p className="mb-1 text-xs text-muted">Crew</p>
            {v.assignees.length ? (
              <ul className="space-y-2" data-testid="event-crew">
                {v.assignees.map((a) => (
                  <li key={a.userId} className="flex items-center gap-2.5">
                    <Avatar name={a.name} size="sm" />
                    <span className="min-w-0 flex-1 truncate text-[15px]">{a.name}{a.userId === ctx.userId ? " (you)" : ""}</span>
                    <span className="text-xs text-muted">{isRole(a.role) ? ROLE_META[a.role].label : a.role}</span>
                  </li>
                ))}
              </ul>
            ) : <p className="text-[15px] text-muted">Nobody assigned</p>}
          </div>
        </div>
        <div className={row}>
          <Bell className="mt-0.5 size-5 shrink-0 text-muted" />
          <p className="text-[15px]">{reminderLabel(e.reminderMinutes)}{e.reminderSentAt && e.reminderMinutes != null && e.status === "scheduled" ? <span className="text-muted"> · sent</span> : null}</p>
        </div>
        {e.notes ? (
          <div className={row}>
            <StickyNote className="mt-0.5 size-5 shrink-0 text-muted" />
            <p className="min-w-0 text-[15px] whitespace-pre-line">{e.notes}</p>
          </div>
        ) : null}
      </Card>

      <EventActions
        eventId={e.id}
        projectId={e.projectId}
        status={e.status}
        canEdit={editor}
        canComplete={canComplete}
        options={options ? { ...options, meId: ctx.userId } : null}
        draft={draft}
      />
    </div>
  );
}
