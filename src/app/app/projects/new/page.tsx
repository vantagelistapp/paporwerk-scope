import { PageHeader } from "@/components/ui";
import { requireCtx } from "@/server/auth/session";
import { listCustomers, listProperties, projectLimitStatus } from "@/server/services/projects";
import { NewProjectForm } from "@/components/projects/new-project-form";
import { formatAddress } from "@/components/projects/format";
import { PROJECT_MODES, type ProjectMode } from "@/lib/contracts/domain";

export const metadata = { title: "New project" };

export default async function NewProjectPage({ searchParams }: { searchParams: Promise<{ mode?: string; propertyId?: string }> }) {
  const ctx = await requireCtx();
  const sp = await searchParams;
  const [props, custs, lim] = await Promise.all([listProperties(ctx), listCustomers(ctx), projectLimitStatus(ctx)]);
  const mode = (PROJECT_MODES as readonly string[]).includes(sp.mode ?? "") ? (sp.mode as ProjectMode) : "quick_scope";
  const propertyId = props.some((p) => p.p.id === sp.propertyId) ? sp.propertyId : undefined;
  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader title="New project" back={{ href: "/app/projects", label: "Projects" }} />
      <NewProjectForm
        defaultMode={mode}
        defaultPropertyId={propertyId}
        properties={props.map((r) => ({ id: r.p.id, name: r.p.name, address: formatAddress(r.p) || null, customerId: r.p.customerId }))}
        customers={custs.map((c) => ({ id: c.id, name: c.name }))}
        limitMessage={lim.allowed ? null : `You have ${lim.active} active projects — the ${lim.planName} plan includes ${lim.limit}. Complete or archive a project, or change plans.`}
      />
    </div>
  );
}
