import Link from "next/link";
import { Building2, MapPin, User } from "lucide-react";
import { Badge } from "@/components/ui";
import { can, canEdit } from "@/server/context";
import { listCustomers, listProperties } from "@/server/services/projects";
import { ProjectChrome } from "@/components/projects/project-chrome";
import { ProjectStatusBadge } from "@/components/projects/status-badge";
import { AreaManager } from "@/components/projects/area-manager";
import { WalkthroughList } from "@/components/projects/walkthrough-list";
import { EditProjectButton } from "@/components/projects/edit-project-sheet";
import { formatAddress, modeLabel } from "@/components/projects/format";
import { loadProject } from "./_data";

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { project } = await loadProject(id);
  return { title: project.name };
}

const ORGANIZE_LABELS: Record<string, string> = { area: "Area / room", trade: "Trade", sequence: "Work sequence" };

export default async function ProjectLayout({ children, params }: { children: React.ReactNode; params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { ctx, project, property, customer, areas, walkthroughs } = await loadProject(id);
  const editable = canEdit(ctx);
  const [props, custs] = editable ? await Promise.all([listProperties(ctx), listCustomers(ctx)]) : [[], []];
  const address = formatAddress(property);

  const overview = (
    <div className="space-y-4 text-[15px]">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-mono text-xs tracking-wide text-muted">{project.referenceNumber}</span>
        <Badge tone="accent">{modeLabel(project.mode)}</Badge>
        <ProjectStatusBadge status={project.status} />
      </div>
      <dl className="divide-y divide-border overflow-hidden rounded-2xl border border-border bg-surface">
        <div className="flex items-start gap-3 px-4 py-3">
          {address ? <MapPin className="mt-0.5 size-5 shrink-0 text-muted" /> : <Building2 className="mt-0.5 size-5 shrink-0 text-muted" />}
          <div className="min-w-0 flex-1">
            <dt className="text-xs text-muted">Property</dt>
            <dd className="truncate">
              {property ? (
                can(ctx, "customers.view") ? (
                  <Link href={`/app/properties/${property.id}`} className="hover:text-brand">
                    {address ? `${property.name !== property.addressLine1 ? `${property.name} · ` : ""}${address}` : property.name}
                  </Link>
                ) : <span>{address ? `${property.name !== property.addressLine1 ? `${property.name} · ` : ""}${address}` : property.name}</span>
              ) : <span className="text-muted">No property</span>}
            </dd>
          </div>
        </div>
        <div className="flex items-start gap-3 px-4 py-3">
          <User className="mt-0.5 size-5 shrink-0 text-muted" />
          <div className="min-w-0 flex-1">
            <dt className="text-xs text-muted">Customer</dt>
            <dd className="truncate">{customer ? (customer.company ? `${customer.name} · ${customer.company}` : customer.name) : <span className="text-muted">No customer</span>}</dd>
          </div>
        </div>
        <div className="grid grid-cols-2 gap-3 px-4 py-3 text-sm">
          <div><dt className="text-xs text-muted">Organized by</dt><dd>{ORGANIZE_LABELS[project.organizeBy] ?? project.organizeBy}</dd></div>
          <div><dt className="text-xs text-muted">Created</dt><dd>{project.createdAt.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}</dd></div>
        </div>
      </dl>
      {project.description && <p className="whitespace-pre-line text-text">{project.description}</p>}
      {editable && (
        <EditProjectButton
          project={{ id: project.id, name: project.name, description: project.description, status: project.status, organizeBy: project.organizeBy, propertyId: project.propertyId, customerId: project.customerId }}
          properties={props.map((p) => ({ id: p.p.id, name: p.p.name }))}
          customers={custs.map((c) => ({ id: c.id, name: c.name }))}
        />
      )}
    </div>
  );

  return (
    <div>
      <ProjectChrome
        projectId={project.id}
        name={project.name}
        overview={overview}
        hiddenSections={[
          ...(can(ctx, "pricing.view") ? [] : ["pricing"]),
          ...(can(ctx, "changeOrders.view") ? [] : ["change-orders"]),
          ...(can(ctx, "documents.view") ? [] : ["documents"]),
          ...(can(ctx, "invoices.view") ? [] : ["invoices"]),
        ]}
        areas={<AreaManager projectId={project.id} canEdit={editable} areas={areas.map((a) => ({ id: a.id, name: a.name, kind: a.kind }))} />}
        walkthroughs={
          <WalkthroughList
            projectId={project.id}
            canEdit={can(ctx, "capture")}
            walkthroughs={walkthroughs.map((w) => ({ id: w.id, title: w.title, status: w.status, startedAt: w.startedAt, completedAt: w.completedAt }))}
          />
        }
        counts={{ areas: areas.length, walkthroughs: walkthroughs.length }}
      />
      {children}
    </div>
  );
}
