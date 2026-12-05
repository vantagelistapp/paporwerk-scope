import Link from "next/link";
import { ChevronLeft, ChevronRight, History } from "lucide-react";
import { Card, EmptyState, buttonClass } from "@/components/ui";
import { listProjectActivity } from "@/server/services/projects";
import { activityLabel } from "@/components/projects/activity-labels";
import { formatDateTime, relativeTime } from "@/components/projects/format";
import { loadProject } from "../_data";

export const metadata = { title: "Activity" };

export default async function ProjectActivityPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ page?: string }> }) {
  const [{ id }, sp] = await Promise.all([params, searchParams]);
  const { ctx } = await loadProject(id);
  const page = Math.max(1, Number.parseInt(sp.page ?? "1", 10) || 1);
  const { items, hasMore } = await listProjectActivity(ctx, id, page);
  const base = `/app/projects/${id}/activity`;

  if (items.length === 0 && page === 1)
    return <EmptyState icon={<History />} title="No activity yet" body="Changes to this project — captures, scope edits, documents — will be listed here." />;

  // Group by calendar day for scannability.
  const groups = new Map<string, typeof items>();
  for (const it of items) {
    const day = it.event.createdAt.toLocaleDateString("en-US", { weekday: "long", month: "short", day: "numeric", year: "numeric" });
    groups.set(day, [...(groups.get(day) ?? []), it]);
  }

  return (
    <div className="space-y-6">
      {[...groups.entries()].map(([day, rows]) => (
        <section key={day}>
          <h2 className="mb-2 text-sm font-semibold tracking-wide text-muted uppercase">{day}</h2>
          <Card>
            <ol className="divide-y divide-border">
              {rows.map(({ event, userName }) => (
                <li key={event.id} className="flex items-start gap-3 px-4 py-3">
                  <span className="mt-2 size-2 shrink-0 rounded-full bg-brand/60" aria-hidden />
                  <div className="min-w-0 flex-1">
                    <p className="text-[15px]">{activityLabel(event.action, event.metadata as Record<string, unknown> | null)}</p>
                    <p className="text-sm text-muted">
                      {userName ?? "System"} · <time dateTime={event.createdAt.toISOString()} title={formatDateTime(event.createdAt)}>{relativeTime(event.createdAt)}</time>
                    </p>
                  </div>
                </li>
              ))}
            </ol>
          </Card>
        </section>
      ))}
      {items.length === 0 && <p className="text-sm text-muted">No more activity.</p>}
      {(page > 1 || hasMore) && (
        <nav className="flex justify-between gap-2" aria-label="Activity pages">
          {page > 1 ? <Link className={buttonClass("secondary")} href={`${base}?page=${page - 1}`}><ChevronLeft className="size-4" /> Newer</Link> : <span />}
          {hasMore ? <Link className={buttonClass("secondary")} href={`${base}?page=${page + 1}`}>Older <ChevronRight className="size-4" /></Link> : <span />}
        </nav>
      )}
    </div>
  );
}
