import { Search } from "lucide-react";
import { Input, PageHeader } from "@/components/ui";
import { requirePermission } from "@/server/auth/session";
import { canEdit } from "@/server/context";
import { listCustomers } from "@/server/services/projects";
import { CustomerList } from "@/components/customers/customer-list";

export const metadata = { title: "Customers" };

export default async function CustomersPage({ searchParams }: { searchParams: Promise<{ q?: string }> }) {
  const ctx = (await requirePermission("customers.view")).ctx;
  const q = ((await searchParams).q ?? "").trim().slice(0, 100);
  const rows = await listCustomers(ctx, q || undefined);
  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader title="Customers" back={{ href: "/app/properties", label: "Properties" }} subtitle="Who your documents are prepared for." />
      <form role="search" className="relative mb-4" action="/app/customers">
        <Search className="pointer-events-none absolute top-1/2 left-3.5 size-5 -translate-y-1/2 text-subtle" />
        <Input name="q" type="search" defaultValue={q} placeholder="Search customers" aria-label="Search customers" className="pl-11" />
      </form>
      <CustomerList canEdit={canEdit(ctx)} customers={rows.map((c) => ({ id: c.id, name: c.name, company: c.company, email: c.email, phone: c.phone, addressLine1: c.addressLine1, city: c.city, region: c.region, postalCode: c.postalCode, notes: c.notes }))} />
    </div>
  );
}
