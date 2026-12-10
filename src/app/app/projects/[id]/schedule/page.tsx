import { CalendarDays } from "lucide-react";
import { Card, CardHeader, EmptyState } from "@/components/ui";
import { MiniEventList, toCal } from "@/components/schedule/views";
import { ScheduleEventButton } from "@/components/schedule/event-sheet";
import { newDraft } from "@/components/schedule/draft";
import { requirePermission } from "@/server/auth/session";
import { can } from "@/server/context";
import { formatPropertyAddress, getOrgTimeZone, projectSchedule, scheduleFormOptions } from "@/server/services/schedule";
import { dayKey } from "@/lib/schedule/time";
import { loadProject } from "../_data";

export const metadata = { title: "Schedule" };

export default async function ProjectSchedulePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  await requirePermission("schedule.view");
  const { ctx, project, property } = await loadProject(id);
  const editor = can(ctx, "schedule.edit") && project.status !== "archived";
  const [sched, tz, options] = await Promise.all([projectSchedule(ctx, id), getOrgTimeZone(ctx), editor ? scheduleFormOptions(ctx) : Promise.resolve(null)]);
  const upcoming = sched.upcoming.map(toCal);
  const past = sched.past.map(toCal);
  const address = formatPropertyAddress(property) || (property?.name ?? "");
  const button = options ? (
    <ScheduleEventButton
      options={{ ...options, meId: ctx.userId }}
      initial={newDraft(dayKey(new Date(), tz), id, { address })}
      label="Schedule visit"
      size="lg"
      className="w-full rounded-2xl"
      testId="project-schedule-visit"
    />
  ) : null;

  return (
    <div className="mx-auto max-w-3xl space-y-5 pb-4">
      {button}
      {upcoming.length ? (
        <Card data-testid="project-upcoming">
          <CardHeader title="Upcoming" description={`${upcoming.length} scheduled`} />
          <div className="mt-2 border-t border-border"><MiniEventList events={upcoming} tz={tz} showDay /></div>
        </Card>
      ) : (
        <EmptyState icon={<CalendarDays />} title="Nothing scheduled" body={options ? "Book a site visit, inspection or work days and assign the crew. They'll get a reminder before it starts." : "Visits and work days for this project will show here."} />
      )}
      {past.length > 0 && (
        <Card>
          <CardHeader title="Recent" description="Last 60 days" />
          <div className="mt-2 border-t border-border"><MiniEventList events={past} tz={tz} showDay /></div>
        </Card>
      )}
    </div>
  );
}
