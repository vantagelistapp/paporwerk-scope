import Link from "next/link";
import { ChevronRight, Folder, FolderPlus } from "lucide-react";
import { EmptyState } from "@/components/ui";
import { ScreenBar } from "@/components/documents/screen-bar";
import { requirePermission } from "@/server/auth/session";
import { listProjects } from "@/server/services/projects";

export const metadata = { title: "New report" };

/** "New report" entry from the Reports tab: pick the project, then choose the report type there. */
export default async function NewReportPage() {
  const ctx = (await requirePermission("documents.create")).ctx;
  const projects = await listProjects(ctx, { limit: 100 });
  return (
    <div className="mx-auto max-w-xl">
      <ScreenBar close="/app/documents" title="New report" />
      <p className="mb-4 text-[15px] text-muted">Which project is this report for?</p>
      {projects.length ? (
        <ul className="space-y-2.5">
          {projects.map(({ project, propertyName, itemCount, photoCount }) => (
            <li key={project.id}>
              <Link
                href={`/app/projects/${project.id}/documents#generate`}
                className="flex min-h-[68px] items-center gap-3.5 rounded-2xl border border-border bg-surface px-3.5 py-3 hover:border-border-strong hover:bg-surface-2"
              >
                <span className="flex size-11 shrink-0 items-center justify-center rounded-xl border border-border bg-surface-2 text-brand">
                  <Folder className="size-5" strokeWidth={1.75} />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[15px] font-semibold">{project.name}</span>
                  <span className="block truncate text-[13px] text-muted">
                    {[propertyName, `${itemCount} item${itemCount === 1 ? "" : "s"}`, `${photoCount} photo${photoCount === 1 ? "" : "s"}`].filter(Boolean).join(" · ")}
                  </span>
                </span>
                <ChevronRight className="size-5 shrink-0 text-subtle" />
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <EmptyState
          icon={<FolderPlus />}
          title="No projects yet"
          body="Reports are generated from a project's scope items, photos and notes."
          action={
            <Link href="/app/projects" className="text-sm font-medium text-brand">
              Go to projects
            </Link>
          }
        />
      )}
    </div>
  );
}
