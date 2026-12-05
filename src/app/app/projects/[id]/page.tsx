import Link from "next/link";
import { AlertTriangle, Camera, ClipboardList, FileText, Layers, ListChecks, MessageSquareText, Mic } from "lucide-react";
import { Card, CardBody, CardHeader, LinkButton } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import { canEdit } from "@/server/context";
import { getProjectSummary, listCustomers, listProperties } from "@/server/services/projects";
import { AreaManager } from "@/components/projects/area-manager";
import { WalkthroughList } from "@/components/projects/walkthrough-list";
import { EditProjectButton } from "@/components/projects/edit-project-sheet";
import { loadProject } from "./_data";

export default async function ProjectOverviewPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { ctx, project, areas, walkthroughs } = await loadProject(id);
  const editable = canEdit(ctx);
  const [summary, props, custs] = await Promise.all([
    getProjectSummary(ctx, id),
    editable ? listProperties(ctx) : Promise.resolve([]),
    editable ? listCustomers(ctx) : Promise.resolve([]),
  ]);
  const base = `/app/projects/${id}`;
  const stats = [
    { label: "Areas", value: summary.areas, icon: Layers, href: `${base}#areas` },
    { label: "Observations", value: summary.observations, icon: MessageSquareText, href: `${base}/capture` },
    { label: "Scope items", value: summary.scopeItems, icon: ClipboardList, href: `${base}/scope` },
    { label: "Need review", value: summary.needsReview, icon: AlertTriangle, href: `${base}/scope`, warn: summary.needsReview > 0 },
    { label: "Photos", value: summary.photos, icon: Camera, href: `${base}/photos` },
    { label: "Documents", value: summary.documents, icon: FileText, href: `${base}/documents` },
  ];

  return (
    <div className="space-y-6">
      {/* Quick actions */}
      <div className="grid gap-2 sm:grid-cols-[2fr_1fr_1fr]">
        <LinkButton href={`${base}/capture`} variant="accent" size="xl" className="w-full">
          <Mic className="size-6" /> Capture
        </LinkButton>
        <LinkButton href={`${base}/scope`} variant="secondary" size="xl" className="w-full text-base">
          <ListChecks className="size-5" /> Review scope
          {summary.needsReview > 0 && <span className="rounded-full bg-warning-soft px-2 py-0.5 text-xs font-semibold text-warning">{summary.needsReview}</span>}
        </LinkButton>
        <LinkButton href={`${base}/documents`} variant="secondary" size="xl" className="w-full text-base">
          <FileText className="size-5" /> Generate document
        </LinkButton>
      </div>

      {/* Stats */}
      <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
        {stats.map((s) => (
          <li key={s.label}>
            <Link href={s.href} className={cn("flex h-full flex-col gap-1 rounded-2xl border bg-surface p-3.5 shadow-card transition-colors hover:border-border-strong", s.warn ? "border-warning/40" : "border-border")}>
              <span className={cn("flex items-center gap-1.5 text-xs font-medium", s.warn ? "text-warning" : "text-muted")}>
                <s.icon className="size-4" /> {s.label}
              </span>
              <span className="tabular text-2xl font-semibold">{s.value}</span>
            </Link>
          </li>
        ))}
      </ul>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader
            title="Project details"
            description={project.description ? undefined : "Add a description, change status, property or customer."}
            action={editable ? (
              <EditProjectButton
                project={{ id: project.id, name: project.name, description: project.description, status: project.status, organizeBy: project.organizeBy, propertyId: project.propertyId, customerId: project.customerId }}
                properties={props.map((p) => ({ id: p.p.id, name: p.p.name }))}
                customers={custs.map((c) => ({ id: c.id, name: c.name }))}
              />
            ) : undefined}
          />
          <CardBody className="space-y-3 text-[15px]">
            {project.description && <p className="whitespace-pre-line text-text">{project.description}</p>}
            <dl className="grid grid-cols-2 gap-3 text-sm">
              <div><dt className="text-muted">Organized by</dt><dd className="font-medium">{{ area: "Area / room", trade: "Trade", sequence: "Work sequence" }[project.organizeBy] ?? project.organizeBy}</dd></div>
              <div><dt className="text-muted">Created</dt><dd className="font-medium">{project.createdAt.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}</dd></div>
            </dl>
          </CardBody>
        </Card>

        <Card>
          <CardHeader title="Walkthroughs" description="Each site visit groups its notes, photos and measurements." />
          <CardBody>
            <WalkthroughList
              projectId={project.id}
              canEdit={editable}
              walkthroughs={walkthroughs.map((w) => ({ id: w.id, title: w.title, status: w.status, startedAt: w.startedAt, completedAt: w.completedAt }))}
            />
          </CardBody>
        </Card>

        <Card id="areas" className="scroll-mt-16 lg:col-span-2">
          <CardHeader title="Areas" description="Rooms and zones used to organize observations, photos and scope items." />
          <CardBody>
            <AreaManager projectId={project.id} canEdit={editable} areas={areas.map((a) => ({ id: a.id, name: a.name, kind: a.kind }))} />
          </CardBody>
        </Card>
      </div>
    </div>
  );
}
