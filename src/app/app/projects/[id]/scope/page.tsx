import { canEdit } from "@/server/context";
import { listScopeItems } from "@/server/services/scope-items";
import { listTemplates } from "@/server/services/templates";
import { libraryList } from "@/components/templates/types";
import { ORGANIZE_BY, type OrganizeBy } from "@/lib/contracts/domain";
import { ScopeWorkspace, type ScopeActions } from "@/components/scope/scope-workspace";
import { toClientScopeItem } from "@/components/scope/types";
import { draftPanelData } from "@/server/services/ai-drafting";
import { DraftPanel, type DraftPanelActions, type DraftRunClient } from "@/components/scope/draft-panel";
import { loadProject } from "../_data";
import {
  acceptSuggestionsAction,
  draftRunStatusAction,
  previewDraftAction,
  rejectSuggestionAction,
  startDraftAction,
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

export default async function ScopePage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ review?: string; template?: string }> }) {
  const { id } = await params;
  const sp = await searchParams;
  const { ctx, project, areas } = await loadProject(id);
  const editable = canEdit(ctx);
  // Templates are only offered to people who can add scope (estimator+); field techs never load them.
  const [rows, tpl, draft] = await Promise.all([listScopeItems(ctx, id), editable ? listTemplates(ctx) : null, draftPanelData(ctx, id)]);
  const lib = tpl ? libraryList(tpl) : { templates: [], recentIds: [] };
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
  // Pending drafted suggestions are reviewed in the draft panel; the list below holds accepted / your own items.
  const pending = new Set(draft.suggestions.map((s) => s.id));
  const items = rows.filter((r) => !pending.has(r.item.id)).map(toClientScopeItem);
  const draftActions: DraftPanelActions = {
    preview: previewDraftAction.bind(null, id) as DraftPanelActions["preview"],
    start: startDraftAction.bind(null, id) as DraftPanelActions["start"],
    status: draftRunStatusAction.bind(null, id) as DraftPanelActions["status"],
    accept: acceptSuggestionsAction.bind(null, id),
    reject: rejectSuggestionAction.bind(null, id),
  };
  const r = draft.latestRun;
  const initialRun: DraftRunClient | null = r
    ? { id: r.id, status: r.status, progress: r.progress as DraftRunClient["progress"], engine: r.engine, fallbackReason: r.fallbackReason, summary: r.summary as DraftRunClient["summary"], error: r.error, costMicros: r.costMicros }
    : null;
  return (
    <div className="space-y-4">
      <DraftPanel
        projectId={id}
        status={{ mode: draft.status.mode, notice: draft.status.notice }}
        walkthroughs={draft.walkthroughs.map((w) => ({ id: w.id, title: w.title }))}
        visionAvailable={draft.visionAvailable}
        initialRun={initialRun}
        suggestions={draft.suggestions}
        canEdit={canEdit(ctx)}
        actions={draftActions}
      />
      <div>
        <h2 className="sr-only">Scope of work</h2>
        <p className="text-sm text-muted">
          {items.length} item{items.length === 1 ? "" : "s"}
          {pending.size ? ` · ${pending.size} suggestion${pending.size === 1 ? "" : "s"} to review above` : ""}
          {items.some((i) => i.needsReview) ? ` · ${items.filter((i) => i.needsReview).length} need review` : ""}. Quantities are only filled in when you state or enter them.
        </p>
      </div>
      <ScopeWorkspace
        projectId={id}
        items={items}
        areas={areas.map((a) => ({ id: a.id, name: a.name }))}
        organizeBy={organizeBy}
        initialReviewOnly={sp.review === "1"}
        templates={lib.templates}
        recentTemplateIds={lib.recentIds}
        initialTemplateId={sp.template}
        canEdit={editable}
        pendingSuggestions={pending.size}
        canSaveTemplates={!!tpl?.canCreate && !!tpl?.canEdit}
        templatesPlanLocked={!!tpl && !tpl.canCreate && tpl.canEdit}
        actions={actions}
      />
    </div>
  );
}
