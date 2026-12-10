import Link from "next/link";
import { Camera, ChevronRight, FolderOpen, FolderPlus, MapPin } from "lucide-react";
import { requireCtx } from "@/server/auth/session";
import { can, canEdit } from "@/server/context";
import { listProjects } from "@/server/services/projects";
import { EmptyState } from "@/components/ui";
import { QuickScopeButton } from "@/components/capture/quick-scope-button";
import { ScreenTopBar } from "@/components/capture/top-bar";
import { modeLabel, relativeTime } from "@/components/projects/format";
import { quickScopeAction } from "./actions";

export const metadata = { title: "Capture" };

export default async function CaptureLauncherPage() {
  const ctx = await requireCtx();
  const editable = canEdit(ctx);
  const recent = (await listProjects(ctx, { status: "active" })).slice(0, 8);

  return (
    <div className="mx-auto max-w-xl">
      <ScreenTopBar title="Capture" />

      {editable ? (
        <div className="mb-8 space-y-3">
          <Link
            href="/app/projects/new?mode=walkthrough"
            className="bg-cta flex h-16 items-center gap-3 rounded-2xl bg-brand px-5 text-lg font-semibold text-brand-fg shadow-glow transition hover:brightness-110 active:scale-[0.99]"
          >
            <Camera className="size-6" /> New Site Walk
            <ChevronRight className="ml-auto size-6" />
          </Link>
          <QuickScopeButton action={quickScopeAction} />
          <Link
            href="/app/projects/new"
            className="flex min-h-16 items-center gap-3 rounded-2xl border border-border bg-surface px-4 py-3 shadow-card transition hover:border-brand/50"
          >
            <span className="inline-flex size-11 shrink-0 items-center justify-center rounded-xl bg-surface-2 text-muted">
              <FolderPlus className="size-6" />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block font-semibold text-text">New project</span>
              <span className="block text-sm text-muted">Condition report, punch list, change order…</span>
            </span>
            <ChevronRight className="size-5 shrink-0 text-subtle" />
          </Link>
        </div>
      ) : can(ctx, "capture") ? (
        <p className="mb-6 rounded-2xl border border-border bg-surface px-4 py-3 text-sm text-muted">Pick one of your assigned projects to capture photos, voice notes and measurements.</p>
      ) : (
        <p className="mb-8 rounded-2xl border border-border bg-surface px-4 py-3 text-sm text-muted">You have view-only access. Ask an admin for member access to capture.</p>
      )}

      <section className="mb-8">
        <h2 className="mb-3 text-sm font-semibold tracking-wide text-muted uppercase">Continue a project</h2>
        {recent.length ? (
          <ul className="space-y-2">
            {recent.map(({ project, propertyName, propertyAddress, itemCount }) => (
              <li key={project.id}>
                <Link href={`/app/projects/${project.id}/capture`} className="flex min-h-16 items-center gap-3 rounded-2xl border border-border bg-surface px-4 py-3 shadow-card hover:border-border-strong">
                  <FolderOpen className="size-5 shrink-0 text-muted" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-semibold text-text">{project.name}</span>
                    <span className="flex items-center gap-1 truncate text-sm text-muted">
                      {propertyName || propertyAddress ? (
                        <>
                          <MapPin className="size-3.5 shrink-0" />
                          <span className="truncate">{propertyAddress ?? propertyName}</span>
                          <span aria-hidden>·</span>
                        </>
                      ) : null}
                      <span className="shrink-0">{modeLabel(project.mode)}</span>
                    </span>
                  </span>
                  <span className="shrink-0 text-right text-xs text-muted">
                    <span className="block">{itemCount} item{itemCount === 1 ? "" : "s"}</span>
                    <span className="block text-subtle">{relativeTime(project.updatedAt)}</span>
                  </span>
                  <ChevronRight className="size-5 shrink-0 text-subtle" />
                </Link>
              </li>
            ))}
          </ul>
        ) : (
          <EmptyState icon={<Camera />} title={can(ctx, "projects.viewAll") ? "No active projects yet" : "No assigned projects"}
            body={can(ctx, "projects.viewAll") ? "Start a site walk, or tap Quick Scope to start talking right away. You can name the project and attach a property later." : "When someone assigns you to a project, it shows up here."} />
        )}
      </section>
    </div>
  );
}
