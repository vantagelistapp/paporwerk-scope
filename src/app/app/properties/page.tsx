import Link from "next/link";
import { Building2, ChevronRight, Plus, Search, Users } from "lucide-react";
import { EmptyState, Input, LinkButton, PageHeader } from "@/components/ui";
import { requirePermission } from "@/server/auth/session";
import { listProperties } from "@/server/services/projects";
import { formatAddress, plural } from "@/components/projects/format";

export const metadata = { title: "Properties" };

export default async function PropertiesPage({ searchParams }: { searchParams: Promise<{ q?: string }> }) {
  const ctx = (await requirePermission("customers.view")).ctx;
  const q = ((await searchParams).q ?? "").trim().slice(0, 100);
  const rows = await listProperties(ctx, q || undefined);
  return (
    <div>
      <PageHeader
        title="Properties"
        actions={<>
          <LinkButton href="/app/customers" variant="secondary"><Users className="size-4" /> Customers</LinkButton>
          <LinkButton href="/app/properties/new"><Plus className="size-5" /> Add property</LinkButton>
        </>}
      />
      <form role="search" className="relative mb-5" action="/app/properties">
        <Search className="pointer-events-none absolute top-1/2 left-3.5 size-5 -translate-y-1/2 text-subtle" />
        <Input name="q" type="search" defaultValue={q} placeholder="Search by name or address" aria-label="Search properties" className="pl-11" />
      </form>
      {rows.length === 0 ? (
        <EmptyState icon={<Building2 />} title={q ? "No matching properties" : "No properties yet"}
          body={q ? "Try a different search." : "Properties are added when you create a project, or you can add one here."}
          action={!q ? <LinkButton href="/app/properties/new" size="lg"><Plus className="size-5" /> Add property</LinkButton> : undefined} />
      ) : (
        <ul className="divide-y divide-border rounded-2xl border border-border bg-surface shadow-card">
          {rows.map(({ p, customerName, projectCount }) => (
            <li key={p.id}>
              <Link href={`/app/properties/${p.id}`} className="flex min-h-16 items-center gap-3 px-4 py-3 hover:bg-surface-2/60">
                <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-surface-2 text-muted"><Building2 className="size-5" /></span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[15px] font-semibold">{p.name}</span>
                  <span className="block truncate text-sm text-muted">
                    {[formatAddress(p) !== p.name ? formatAddress(p) : null, customerName, plural(projectCount, "project")].filter(Boolean).join(" · ")}
                  </span>
                </span>
                <ChevronRight className="size-5 shrink-0 text-subtle" />
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
