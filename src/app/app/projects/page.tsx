import Link from "next/link";
import { Camera, ClipboardList, FolderKanban, MapPin, Plus, Search } from "lucide-react";
import { Badge, EmptyState, Input, LinkButton, PageHeader } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import { requireCtx } from "@/server/auth/session";
import { listProjects } from "@/server/services/projects";
import { crewByProject } from "@/server/services/project-crew";
import { can } from "@/server/context";
import { AvatarStack } from "@/components/team/avatar";
import { ProjectStatusBadge } from "@/components/projects/status-badge";
import { modeLabel, relativeTime } from "@/components/projects/format";

export const metadata = { title: "Projects" };

const FILTERS = [
  { v: "active", label: "Active" },
  { v: "completed", label: "Completed" },
  { v: "archived", label: "Archived" },
] as const;

export default async function ProjectsPage({ searchParams }: { searchParams: Promise<{ q?: string; status?: string }> }) {
  const ctx = await requireCtx();
  const sp = await searchParams;
  const q = (sp.q ?? "").trim().slice(0, 100);
  const status = FILTERS.some((f) => f.v === sp.status) ? sp.status! : "active";
  const rows = await listProjects(ctx, { q: q || undefined, status });
  const crew = await crewByProject(ctx, rows.map((r) => r.project.id));
  const canCreate = can(ctx, "projects.create");
  const assignedOnly = !can(ctx, "projects.viewAll");
  const href = (s: string) => `/app/projects?${new URLSearchParams({ ...(q ? { q } : {}), status: s })}`;

  return (
    <div>
      <PageHeader title="Projects" subtitle={assignedOnly ? "Projects you're assigned to" : undefined}
        actions={canCreate ? <LinkButton href="/app/projects/new"><Plus className="size-5" /> New project</LinkButton> : undefined} />

      <form role="search" className="relative mb-3" action="/app/projects">
        <Search className="pointer-events-none absolute top-1/2 left-3.5 size-5 -translate-y-1/2 text-subtle" />
        <Input name="q" type="search" defaultValue={q} placeholder="Search by name, reference or property" aria-label="Search projects" className="pl-11" />
        <input type="hidden" name="status" value={status} />
      </form>
      <nav className="mb-5 flex gap-2 overflow-x-auto" aria-label="Filter by status">
        {FILTERS.map((f) => (
          <Link key={f.v} href={href(f.v)} aria-current={status === f.v ? "page" : undefined}
            className={cn("flex h-10 shrink-0 items-center rounded-full border px-4 text-sm font-medium", status === f.v ? "border-brand bg-brand text-brand-fg" : "border-border bg-surface text-muted hover:text-text")}>
            {f.label}
          </Link>
        ))}
      </nav>

      {rows.length === 0 ? (
        <EmptyState
          icon={<FolderKanban />}
          title={q ? "No matching projects" : status === "active" ? "No active projects" : `No ${status} projects`}
          body={q ? "Try a different search." : assignedOnly ? "When someone assigns you to a project, it shows up here." : status === "active" ? "Start a project to walk a property, capture notes and photos, and produce a scope of work." : undefined}
          action={!q && status === "active" && canCreate ? <LinkButton href="/app/projects/new" size="lg"><Plus className="size-5" /> New project</LinkButton> : undefined}
        />
      ) : (
        <ul className="grid gap-3 md:grid-cols-2">
          {rows.map((r) => (
            <li key={r.project.id}>
              <Link href={`/app/projects/${r.project.id}`} className="block h-full rounded-2xl border border-border bg-surface p-4 shadow-card transition-colors hover:border-border-strong">
                <div className="flex items-center gap-2">
                  <span className="font-mono text-xs text-muted">{r.project.referenceNumber}</span>
                  <Badge tone="accent">{modeLabel(r.project.mode)}</Badge>
                  {r.project.status !== "active" && <ProjectStatusBadge status={r.project.status} />}
                  <span className="ml-auto text-xs text-subtle">{relativeTime(r.project.updatedAt)}</span>
                </div>
                <h2 className="mt-1.5 truncate text-[17px] font-semibold">{r.project.name}</h2>
                {(r.propertyName || r.customerName) && (
                  <p className="mt-0.5 flex items-center gap-1.5 truncate text-sm text-muted">
                    <MapPin className="size-3.5 shrink-0" />
                    <span className="truncate">{[r.propertyAddress || r.propertyName, r.customerName].filter(Boolean).join(" · ")}</span>
                  </p>
                )}
                <div className="mt-3 flex gap-4 text-sm text-muted">
                  <span className="inline-flex items-center gap-1.5"><ClipboardList className="size-4" /> {r.itemCount} {r.itemCount === 1 ? "item" : "items"}</span>
                  <span className="inline-flex items-center gap-1.5"><Camera className="size-4" /> {r.photoCount} {r.photoCount === 1 ? "photo" : "photos"}</span>
                  {crew.get(r.project.id)?.length ? <span className="ml-auto"><AvatarStack names={crew.get(r.project.id)!.map((c) => c.name)} max={3} /></span> : null}
                </div>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
