import { Card, CardBody, PageHeader } from "@/components/ui";
import { requireCtx } from "@/server/auth/session";
import { listCustomers } from "@/server/services/projects";
import { NewPropertyForm } from "@/components/properties/property-form";

export const metadata = { title: "Add property" };

export default async function NewPropertyPage() {
  const ctx = await requireCtx();
  const customers = await listCustomers(ctx);
  return (
    <div className="mx-auto max-w-2xl">
      <PageHeader title="Add property" back={{ href: "/app/properties", label: "Properties" }} />
      <Card><CardBody><NewPropertyForm customers={customers.map((c) => ({ id: c.id, name: c.name }))} /></CardBody></Card>
    </div>
  );
}
