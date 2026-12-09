import { notFound } from "next/navigation";
import { FolderPlus } from "lucide-react";
import { Badge, LinkButton, PageHeader } from "@/components/ui";
import { requirePermission } from "@/server/auth/session";
import { can } from "@/server/context";
import { AppError } from "@/server/errors";
import { getTemplate, orgTemplatesAllowed } from "@/server/services/templates";
import { listProjects } from "@/server/services/projects";
import { groupLabel } from "@/lib/templates/system";
import { tradeLabel } from "@/components/scope/format";
import { TradeChip } from "@/components/scope/trade-chip";
import { itemDetails } from "@/components/templates/item-details";
import { TemplateDetailActions } from "@/components/templates/detail-actions";
import { UpgradeNote } from "@/components/templates/upgrade-note";
import { unitShort } from "@/components/scope/types";
import { deleteTemplateAction, duplicateTemplateAction } from "../actions";

export const metadata = { title: "Template" };

export default async function TemplateDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const ctx = (await requirePermission("templates.view")).ctx;
  const t = await getTemplate(ctx, id).catch((e) => {
    if (e instanceof AppError && e.code === "not_found") notFound();
    throw e;
  });
  const canEdit = can(ctx, "templates.edit");
  const planOk = orgTemplatesAllowed(ctx);
  const canStart = can(ctx, "projects.create");
  const projects = canEdit ? (await listProjects(ctx, { limit: 30 })).map((p) => ({ id: p.project.id, name: p.project.name, sub: p.propertyName ?? p.customerName ?? null })) : [];
  return (
    <div className="mx-auto max-w-3xl pb-8">
      <PageHeader
        title={t.name}
        back={{ href: "/app/more/templates", label: "Templates" }}
        subtitle={
          <span className="mt-1 flex flex-wrap items-center gap-2">
            <TradeChip trade={t.trade} />
            {groupLabel(t.group) !== tradeLabel(t.trade) ? <Badge>{groupLabel(t.group)}</Badge> : null}
            <Badge tone={t.system ? "neutral" : "brand"}>{t.system ? "Built-in" : "Your company"}</Badge>
            {t.useCount ? <span className="text-sm">Used {t.useCount}×</span> : null}
          </span>
        }
      />
      {t.description ? <p className="-mt-2 mb-5 text-[15px] text-muted">{t.description}</p> : null}

      <div className="mb-6 grid gap-2 sm:grid-cols-2">
        {canStart ? <LinkButton href={`/app/projects/new?template=${t.id}`} size="lg" className="w-full"><FolderPlus className="size-5" /> Start a new project</LinkButton> : null}
        {canEdit ? (
          <TemplateDetailActions
            templateId={t.id}
            system={t.system}
            planOk={planOk}
            projects={projects}
            actions={{ duplicate: duplicateTemplateAction, remove: deleteTemplateAction }}
          />
        ) : null}
      </div>
      {canEdit && !planOk ? <UpgradeNote className="mb-6" /> : null}

      <h2 className="mb-2 text-sm font-semibold tracking-wide text-muted uppercase">{t.items.length} line items</h2>
      <ol className="divide-y divide-border overflow-hidden rounded-2xl border border-border bg-surface shadow-card">
        {t.items.map((i, idx) => {
          const details = itemDetails(i);
          return (
            <li key={i.key} className="flex gap-3 px-4 py-3">
              <span className="tabular w-6 shrink-0 pt-0.5 text-sm text-subtle">{idx + 1}</span>
              <div className="min-w-0 flex-1">
                <p className="text-[15px] leading-snug">{i.proposedAction}</p>
                <p className="mt-0.5 text-xs text-muted">{tradeLabel(i.trade)}{i.unit ? ` · per ${unitShort(i.unit)}` : ""}</p>
                {details.length ? (
                  <dl className="mt-1.5 space-y-0.5 text-sm">
                    {details.map((d) => <div key={d.label} className="flex gap-2"><dt className="shrink-0 text-muted">{d.label}:</dt><dd className="min-w-0">{d.text}</dd></div>)}
                  </dl>
                ) : null}
              </div>
            </li>
          );
        })}
      </ol>
      <p className="mt-3 text-sm text-muted">Quantities are never pre-filled. Measurable items are flagged so you enter what applies to each job.</p>
    </div>
  );
}
