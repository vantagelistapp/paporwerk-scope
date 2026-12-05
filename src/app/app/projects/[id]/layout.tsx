import Link from "next/link";
import { Building2, ChevronLeft, MapPin, User } from "lucide-react";
import { Badge } from "@/components/ui";
import { ProjectTabs } from "@/components/projects/project-tabs";
import { ProjectStatusBadge } from "@/components/projects/status-badge";
import { formatAddress, modeLabel } from "@/components/projects/format";
import { loadProject } from "./_data";

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { project } = await loadProject(id);
  return { title: project.name };
}

export default async function ProjectLayout({ children, params }: { children: React.ReactNode; params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { project, property, customer } = await loadProject(id);
  const address = formatAddress(property);
  return (
    <div>
      <header className="mb-3">
        <Link href="/app/projects" className="-ml-1 mb-2 inline-flex h-9 items-center gap-1 rounded-lg pr-2 text-sm text-muted hover:text-text">
          <ChevronLeft className="size-4" /> Projects
        </Link>
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-mono text-xs tracking-wide text-muted">{project.referenceNumber}</span>
          <Badge tone="accent">{modeLabel(project.mode)}</Badge>
          <ProjectStatusBadge status={project.status} />
        </div>
        <h1 className="mt-1.5 text-2xl font-semibold tracking-tight text-text sm:text-[28px]">{project.name}</h1>
        {(property || customer) && (
          <div className="mt-1.5 flex flex-col gap-1 text-[15px] text-muted sm:flex-row sm:flex-wrap sm:gap-x-5">
            {property && (
              <Link href={`/app/properties/${property.id}`} className="inline-flex min-w-0 items-center gap-1.5 hover:text-text">
                {address ? <MapPin className="size-4 shrink-0" /> : <Building2 className="size-4 shrink-0" />}
                <span className="truncate">{address ? `${property.name !== property.addressLine1 ? `${property.name} · ` : ""}${address}` : property.name}</span>
              </Link>
            )}
            {customer && (
              <span className="inline-flex min-w-0 items-center gap-1.5">
                <User className="size-4 shrink-0" />
                <span className="truncate">{customer.company ? `${customer.name} · ${customer.company}` : customer.name}</span>
              </span>
            )}
          </div>
        )}
      </header>
      <ProjectTabs projectId={project.id} />
      {children}
    </div>
  );
}
