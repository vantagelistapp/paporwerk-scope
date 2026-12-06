import Link from "next/link";
import { History } from "lucide-react";
import { Card, EmptyState, PageHeader } from "@/components/ui";
import { requireCtx } from "@/server/auth/session";
import { listOrgActivity } from "@/server/services/projects";
import { activityLabel } from "@/components/projects/activity-labels";
import { formatDateTime, relativeTime } from "@/components/projects/format";

export const metadata = { title: "Activity" };

/** Latest changes across all of the organization's projects (newest first). */
export default async function OrgActivityPage() {
  const ctx = await requireCtx();
  const items = await listOrgActivity(ctx, { limit: 100 });

  const groups = new Map<string, typeof items>();
  for (const it of items) {
    const day = it.event.createdAt.toLocaleDateString("en-US", { weekday: "long", month: "short", day: "numeric", year: "numeric" });
    groups.set(day, [...(groups.get(day) ?? []), it]);
  }

  return (
    <div className="mx-auto max-w-2xl">
      <PageHeader title="Activity" subtitle="Latest changes across your projects." back={{ href: "/app", label: "Home" }} />
      {items.length === 0 ? (
        <EmptyState icon={<History />} title="No activity yet" body="Captures, scope edits and documents across your projects will be listed here." />
      ) : (
        <div className="space-y-6">
          {[...groups.entries()].map(([day, rows]) => (
            <section key={day}>
              <h2 className="mb-2 text-sm font-semibold tracking-wide text-muted uppercase">{day}</h2>
              <Card>
                <ol className="divide-y divide-border">
                  {rows.map(({ event, userName, projectName }) => (
                    <li key={event.id}>
                      <Link href={`/app/projects/${event.projectId}/activity`} className="flex items-start gap-3 px-4 py-3 hover:bg-surface-2/60">
                        <span className="mt-2 size-2 shrink-0 rounded-full bg-brand/60" aria-hidden />
                        <span className="min-w-0 flex-1">
                          <span className="block text-[15px]">{activityLabel(event.action, event.metadata as Record<string, unknown> | null)}</span>
                          <span className="block truncate text-sm text-muted">
                            <span className="font-medium text-text/80">{projectName}</span> · {userName ?? "System"} ·{" "}
                            <time dateTime={event.createdAt.toISOString()} title={formatDateTime(event.createdAt)}>{relativeTime(event.createdAt)}</time>
                          </span>
                        </span>
                      </Link>
                    </li>
                  ))}
                </ol>
              </Card>
            </section>
          ))}
          {items.length >= 100 && <p className="text-sm text-muted">Showing the latest 100 events. Open a project&apos;s activity for its full history.</p>}
        </div>
      )}
    </div>
  );
}
