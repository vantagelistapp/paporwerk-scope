import { canEdit } from "@/server/context";
import { listScopeItems } from "@/server/services/scope-items";
import { listTemplates } from "@/server/services/templates";
import { ORGANIZE_BY, type OrganizeBy } from "@/lib/contracts/domain";
import { ScopeWorkspace, type ScopeActions } from "@/components/scope/scope-workspace";
import { toClientScopeItem } from "@/components/scope/types";
import { loadProject } from "../_data";
import {
  applyTemplateAction,
  bulkConfirmAction,
  bulkDeleteAction,
  bulkUpdateAction,
  confirmScopeItemAction,
  createScopeItemAction,
  deleteScopeItemAction,
  duplicateScopeItemAction,
  reorderScopeAction,
  resolveFlagAction,
  saveAsTemplateAction,
  setOrganizeByAction,
  updateScopeItemAction,
} from "./actions";

export const metadata = { title: "Scope" };

export default async function ScopePage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ review?: string }> }) {
  const { id } = await params;
  const sp = await searchParams;
  const { ctx, project, areas } = await loadProject(id);
  const [rows, tpl] = await Promise.all([listScopeItems(ctx, id), listTemplates(ctx)]);
  const organizeBy: OrganizeBy = (ORGANIZE_BY as readonly string[]).includes(project.organizeBy) ? (project.organizeBy as OrganizeBy) : "area";
  const actions: ScopeActions = {
    setOrganizeBy: setOrganizeByAction.bind(null, id),
    create: createScopeItemAction.bind(null, id) as ScopeActions["create"],
    update: updateScopeItemAction.bind(null, id) as ScopeActions["update"],
    confirm: confirmScopeItemAction.bind(null, id),
    resolveFlag: resolveFlagAction.bind(null, id),
    remove: deleteScopeItemAction.bind(null, id),
    duplicate: duplicateScopeItemAction.bind(null, id),
    bulkUpdate: bulkUpdateAction.bind(null, id) as ScopeActions["bulkUpdate"],
    bulkConfirm: bulkConfirmAction.bind(null, id),
    bulkDelete: bulkDeleteAction.bind(null, id),
    reorder: reorderScopeAction.bind(null, id),
    applyTemplate: applyTemplateAction.bind(null, id),
    saveAsTemplate: saveAsTemplateAction.bind(null, id),
  };
  const items = rows.map(toClientScopeItem);
  return (
    <div className="space-y-4">
      <div>
        <h2 className="text-lg font-semibold">Scope of work</h2>
        <p className="text-sm text-muted">
          {items.length} item{items.length === 1 ? "" : "s"}
          {items.some((i) => i.needsReview) ? ` · ${items.filter((i) => i.needsReview).length} need review` : ""}. Quantities are only filled in when you state or enter them.
        </p>
      </div>
      <ScopeWorkspace
        projectId={id}
        items={items}
        areas={areas.map((a) => ({ id: a.id, name: a.name }))}
        organizeBy={organizeBy}
        initialReviewOnly={sp.review === "1"}
        templates={[...tpl.org, ...tpl.system].map((t) => ({ id: t.id, name: t.name, trade: t.trade, description: t.description, system: t.system, items: t.items.map((i) => ({ key: i.key, proposedAction: i.proposedAction, trade: i.trade, unit: i.unit })) }))}
        canEdit={canEdit(ctx)}
        canSaveTemplates={tpl.canCreate && canEdit(ctx)}
        actions={actions}
      />
    </div>
  );
}
