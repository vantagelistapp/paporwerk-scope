import Link from "next/link";
import { ChevronRight, FolderPlus, MapPin, Mic } from "lucide-react";
import { requireCtx } from "@/server/auth/session";
import { canEdit } from "@/server/context";
import { listProjects } from "@/server/services/projects";
import { PROJECT_MODE_LABELS, type ProjectMode } from "@/lib/contracts/domain";
import { PageHeader, Section, EmptyState } from "@/components/ui";
import { QuickScopeButton } from "@/components/capture/quick-scope-button";
import { relativeTime } from "@/components/projects/format";
import { quickScopeAction } from "./actions";

export const metadata = { title: "Capture" };

export default async function CaptureLauncherPage() {
  const ctx = await requireCtx();
  const editable = canEdit(ctx);
  const recent = (await listProjects(ctx, { status: "active" })).slice(0, 8);

  return (
    <div className="mx-auto max-w-2xl">
      <PageHeader title="Capture" subtitle="Walk, talk, and photograph. Scope items are drafted as you go." />

      {editable ? (
        <div className="mb-8 space-y-3">
          <QuickScopeButton action={quickScopeAction} />
          <Link
            href="/app/projects/new"
            className="flex h-14 items-center gap-3 rounded-2xl border border-border bg-surface px-4 font-medium text-text shadow-card hover:bg-surface-2"
          >
            <FolderPlus className="size-5 text-muted" /> New project
            <span className="ml-auto text-sm font-normal text-muted">walkthrough, condition report…</span>
          </Link>
        </div>
      ) : (
        <p className="mb-8 rounded-2xl border border-border bg-surface px-4 py-3 text-sm text-muted">You have view-only access. Ask an admin for member access to capture.</p>
      )}

      <Section title="Continue">
        {recent.length ? (
          <ul className="divide-y divide-border overflow-hidden rounded-2xl border border-border bg-surface shadow-card">
            {recent.map(({ project, propertyName, propertyAddress, itemCount }) => (
              <li key={project.id}>
                <Link href={`/app/projects/${project.id}/capture`} className="flex min-h-16 items-center gap-3 px-4 py-3 hover:bg-surface-2">
                  <span className="inline-flex size-10 shrink-0 items-center justify-center rounded-xl bg-accent-soft text-accent">
                    <Mic className="size-5" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium text-text">{project.name}</span>
                    <span className="flex items-center gap-1 truncate text-sm text-muted">
                      {propertyName || propertyAddress ? (
                        <>
                          <MapPin className="size-3.5 shrink-0" />
                          <span className="truncate">{propertyAddress ?? propertyName}</span>
                          <span aria-hidden>·</span>
                        </>
                      ) : null}
                      <span className="shrink-0">{PROJECT_MODE_LABELS[project.mode as ProjectMode] ?? project.mode}</span>
                      <span aria-hidden>·</span>
                      <span className="shrink-0">{itemCount} item{itemCount === 1 ? "" : "s"}</span>
                      <span aria-hidden>·</span>
                      <span className="shrink-0">{relativeTime(project.updatedAt)}</span>
                    </span>
                  </span>
                  <ChevronRight className="size-5 shrink-0 text-subtle" />
                </Link>
              </li>
            ))}
          </ul>
        ) : (
          <EmptyState icon={<Mic />} title="No active projects yet" body="Tap Quick Scope to start capturing right away. You can name the project and attach a property later." />
        )}
      </Section>
    </div>
  );
}
