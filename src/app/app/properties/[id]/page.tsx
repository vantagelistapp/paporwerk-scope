import Link from "next/link";
import { notFound } from "next/navigation";
import { ChevronRight, FolderKanban, Mail, MapPin, Phone, Plus, User } from "lucide-react";
import { Badge, Card, CardBody, CardHeader, LinkButton, PageHeader } from "@/components/ui";
import { requirePermission } from "@/server/auth/session";
import { canEdit } from "@/server/context";
import { AppError } from "@/server/errors";
import { getProperty, listCustomers } from "@/server/services/projects";
import { EditPropertyButton, PROPERTY_TYPES } from "@/components/properties/property-form";
import { ProjectStatusBadge } from "@/components/projects/status-badge";
import { formatAddress, modeLabel, relativeTime } from "@/components/projects/format";

async function load(id: string) {
  const ctx = (await requirePermission("customers.view")).ctx;
  try {
    return { ctx, ...(await getProperty(ctx, id)) };
  } catch (e) {
    if (e instanceof AppError && e.code === "not_found") notFound();
    throw e;
  }
}

export default async function PropertyPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { ctx, property: p, projects, customer } = await load(id);
  const editable = canEdit(ctx);
  const customers = editable ? await listCustomers(ctx) : [];
  const address = formatAddress(p);
  const type = PROPERTY_TYPES.find(([k]) => k === p.propertyType)?.[1];
  return (
    <div>
      <PageHeader
        title={p.name}
        back={{ href: "/app/properties", label: "Properties" }}
        subtitle={address && address !== p.name ? <span className="inline-flex items-center gap-1.5"><MapPin className="size-4" />{address}</span> : undefined}
        actions={editable ? (
          <>
            <EditPropertyButton id={p.id} customers={customers.map((c) => ({ id: c.id, name: c.name }))}
              values={{ name: p.name, propertyType: p.propertyType, customerId: p.customerId, addressLine1: p.addressLine1, addressLine2: p.addressLine2, city: p.city, region: p.region, postalCode: p.postalCode, country: p.country, notes: p.notes }} />
            <LinkButton href={`/app/projects/new?propertyId=${p.id}`}><Plus className="size-5" /> New project</LinkButton>
          </>
        ) : undefined}
      />
      <div className="grid gap-6 lg:grid-cols-[1fr_2fr]">
        <Card className="self-start">
          <CardHeader title="Details" />
          <CardBody className="space-y-3 text-[15px]">
            {type && <div><div className="text-sm text-muted">Type</div><div>{type}</div></div>}
            {address && <div><div className="text-sm text-muted">Address</div><div>{address}</div></div>}
            <div>
              <div className="text-sm text-muted">Owner / customer</div>
              {customer ? (
                <div className="space-y-0.5">
                  <div className="inline-flex items-center gap-1.5"><User className="size-4 text-muted" />{customer.name}{customer.company ? ` · ${customer.company}` : ""}</div>
                  {customer.email && <a href={`mailto:${customer.email}`} className="flex items-center gap-1.5 text-sm text-muted hover:text-text"><Mail className="size-3.5" />{customer.email}</a>}
                  {customer.phone && <a href={`tel:${customer.phone}`} className="flex items-center gap-1.5 text-sm text-muted hover:text-text"><Phone className="size-3.5" />{customer.phone}</a>}
                </div>
              ) : <div className="text-muted">None</div>}
            </div>
            {p.notes && <div><div className="text-sm text-muted">Notes</div><p className="whitespace-pre-line">{p.notes}</p></div>}
          </CardBody>
        </Card>
        <section>
          <h2 className="mb-3 text-sm font-semibold tracking-wide text-muted uppercase">Projects at this property</h2>
          {projects.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-border-strong px-6 py-10 text-center">
              <FolderKanban className="mx-auto mb-2 size-8 text-subtle" />
              <p className="text-sm text-muted">No projects yet for this property.</p>
              {editable && <LinkButton href={`/app/projects/new?propertyId=${p.id}`} className="mt-4" size="lg"><Plus className="size-5" /> Start a project</LinkButton>}
            </div>
          ) : (
            <ul className="divide-y divide-border rounded-2xl border border-border bg-surface shadow-card">
              {projects.map((pr) => (
                <li key={pr.id}>
                  <Link href={`/app/projects/${pr.id}`} className="flex min-h-16 items-center gap-3 px-4 py-3 hover:bg-surface-2/60">
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[15px] font-semibold">{pr.name}</span>
                      <span className="mt-0.5 flex flex-wrap items-center gap-2 text-sm text-muted">
                        <span className="font-mono text-xs">{pr.referenceNumber}</span>
                        <Badge tone="accent">{modeLabel(pr.mode)}</Badge>
                        <ProjectStatusBadge status={pr.status} />
                        <span>{relativeTime(pr.updatedAt)}</span>
                      </span>
                    </span>
                    <ChevronRight className="size-5 shrink-0 text-subtle" />
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}
