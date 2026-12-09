import { requirePermission } from "@/server/auth/session";
import { listCustomers, listProperties, projectLimitStatus } from "@/server/services/projects";
import { NewProjectForm } from "@/components/projects/new-project-form";
import { ScreenTopBar } from "@/components/capture/top-bar";
import { formatAddress } from "@/components/projects/format";
import { PROJECT_MODES, type ProjectMode } from "@/lib/contracts/domain";
import { can } from "@/server/context";
import { listTemplates } from "@/server/services/templates";
import { libraryList } from "@/components/templates/types";

export const metadata = { title: "New project" };

export default async function NewProjectPage({ searchParams }: { searchParams: Promise<{ mode?: string; propertyId?: string; template?: string }> }) {
  const ctx = (await requirePermission("projects.create")).ctx;
  const sp = await searchParams;
  const [props, custs, lim, tpl] = await Promise.all([listProperties(ctx), listCustomers(ctx), projectLimitStatus(ctx), can(ctx, "scope.edit") ? listTemplates(ctx) : null]);
  const lib = tpl ? libraryList(tpl) : null;
  const mode = (PROJECT_MODES as readonly string[]).includes(sp.mode ?? "") ? (sp.mode as ProjectMode) : "quick_scope";
  const propertyId = props.some((p) => p.p.id === sp.propertyId) ? sp.propertyId : undefined;
  return (
    <div className="mx-auto max-w-xl">
      <ScreenTopBar title="New Project" close="/app/projects" />
      <NewProjectForm
        defaultMode={mode}
        defaultPropertyId={propertyId}
        properties={props.map((r) => ({ id: r.p.id, name: r.p.name, address: formatAddress(r.p) || null, customerId: r.p.customerId }))}
        customers={custs.map((c) => ({ id: c.id, name: c.name }))}
        templates={lib?.templates ?? null}
        recentTemplateIds={lib?.recentIds ?? []}
        defaultTemplateId={lib?.templates.some((t) => t.id === sp.template) ? sp.template : undefined}
        limitMessage={lim.allowed ? null : `You have ${lim.active} active projects — the ${lim.planName} plan includes ${lim.limit}. Complete or archive a project, or change plans.`}
      />
    </div>
  );
}
