"use server";
import { revalidatePath } from "next/cache";
import { after } from "next/server";
import {
  acceptDraftSuggestions,
  getDraftRun,
  kickDraftQueue,
  previewDraft,
  rejectDraftSuggestion,
  startDraft,
  type DraftPreview,
  type DraftProgress,
  type DraftRun,
  type DraftScopeInput,
  type DraftSummary,
} from "@/server/services/ai-drafting";
import { requireCtx } from "@/server/auth/session";
import { toResult, type ActionResult } from "@/server/action";
import {
  bulkUpdateScopeItems,
  confirmScopeItem,
  createManualScopeItem,
  deleteScopeItem,
  duplicateScopeItem,
  getScopeItem,
  reorderScopeItems,
  resolveScopeItemFlag,
  updateScopeItem,
  type BulkPatch,
  type ScopeItemCreate,
  type ScopeItemPatch,
} from "@/server/services/scope-items";
import { addSavedPhrase, applyTemplate, createTemplateFromItems, deleteSavedPhrase, recordSavedPhraseUse, type PhraseKind } from "@/server/services/templates";
import { linkPhotoToScopeItem, unlinkPhotoFromScopeItem } from "@/server/services/photos";
import { updateProject } from "@/server/services/projects";
import { notFound } from "@/server/errors";
import type { OrganizeBy } from "@/lib/contracts/domain";
import type { ReviewFlagCode } from "@/lib/contracts/trace";
import type { z } from "zod";

const reval = (projectId: string, itemId?: string) => {
  revalidatePath(`/app/projects/${projectId}/scope`);
  if (itemId) revalidatePath(`/app/projects/${projectId}/scope/${itemId}`);
  revalidatePath(`/app/projects/${projectId}`);
};

/** Guards that an item belongs to the project in the URL (ids are already org-scoped by the service). */
async function itemInProject(projectId: string, id: string) {
  const ctx = await requireCtx();
  const d = await getScopeItem(ctx, id);
  if (d.item.projectId !== projectId) throw notFound("Scope item");
  return ctx;
}

export async function setOrganizeByAction(projectId: string, organizeBy: OrganizeBy): Promise<ActionResult<null>> {
  return toResult(async () => {
    await updateProject(await requireCtx(), projectId, { organizeBy });
    reval(projectId);
    return null;
  });
}

export async function createScopeItemAction(projectId: string, input: z.input<typeof ScopeItemCreate>): Promise<ActionResult<string>> {
  return toResult(async () => {
    const row = await createManualScopeItem(await requireCtx(), projectId, input);
    reval(projectId);
    return row.id;
  });
}

export async function updateScopeItemAction(projectId: string, id: string, patch: ScopeItemPatch): Promise<ActionResult<null>> {
  return toResult(async () => {
    await updateScopeItem(await itemInProject(projectId, id), id, patch);
    reval(projectId, id);
    return null;
  });
}

export async function confirmScopeItemAction(projectId: string, id: string): Promise<ActionResult<null>> {
  return toResult(async () => {
    await confirmScopeItem(await itemInProject(projectId, id), id);
    reval(projectId, id);
    return null;
  });
}

export async function resolveFlagAction(projectId: string, id: string, code: ReviewFlagCode): Promise<ActionResult<null>> {
  return toResult(async () => {
    await resolveScopeItemFlag(await itemInProject(projectId, id), id, code);
    reval(projectId, id);
    return null;
  });
}

export async function deleteScopeItemAction(projectId: string, id: string): Promise<ActionResult<null>> {
  return toResult(async () => {
    await deleteScopeItem(await itemInProject(projectId, id), id);
    reval(projectId);
    return null;
  });
}

export async function duplicateScopeItemAction(projectId: string, id: string): Promise<ActionResult<string>> {
  return toResult(async () => {
    const row = await duplicateScopeItem(await itemInProject(projectId, id), id);
    reval(projectId);
    return row.id;
  });
}

export async function bulkUpdateAction(projectId: string, ids: string[], patch: z.input<typeof BulkPatch>): Promise<ActionResult<number>> {
  return toResult(async () => {
    const n = await bulkUpdateScopeItems(await requireCtx(), projectId, ids, patch);
    reval(projectId);
    return n;
  });
}

export async function bulkConfirmAction(projectId: string, ids: string[]): Promise<ActionResult<number>> {
  return toResult(async () => {
    for (const id of ids) await confirmScopeItem(await itemInProject(projectId, id), id);
    reval(projectId);
    return ids.length;
  });
}

export async function bulkDeleteAction(projectId: string, ids: string[]): Promise<ActionResult<number>> {
  return toResult(async () => {
    for (const id of ids) await deleteScopeItem(await itemInProject(projectId, id), id);
    reval(projectId);
    return ids.length;
  });
}

export async function reorderScopeAction(projectId: string, orderedIds: string[]): Promise<ActionResult<null>> {
  return toResult(async () => {
    await reorderScopeItems(await requireCtx(), projectId, orderedIds);
    reval(projectId);
    return null;
  });
}

/** `requestId`: client nonce per apply, so a double submit doesn't add the items twice. */
export async function applyTemplateAction(projectId: string, templateId: string, itemKeys: string[], areaId: string | null, requestId?: string | null): Promise<ActionResult<number>> {
  return toResult(async () => {
    const ids = await applyTemplate(await requireCtx(), projectId, templateId, itemKeys, areaId, { requestId });
    reval(projectId);
    return ids.length;
  });
}

export async function saveAsTemplateAction(projectId: string, input: { name: string; trade: string; description?: string | null; scopeItemIds: string[] }): Promise<ActionResult<string>> {
  return toResult(async () => {
    const ctx = await requireCtx();
    for (const id of input.scopeItemIds) await itemInProject(projectId, id);
    const t = await createTemplateFromItems(ctx, input as Parameters<typeof createTemplateFromItems>[1]);
    revalidatePath("/app/more/templates");
    return t.id;
  });
}

export async function linkScopePhotoAction(projectId: string, id: string, photoId: string, linked: boolean): Promise<ActionResult<null>> {
  return toResult(async () => {
    const ctx = await itemInProject(projectId, id);
    if (linked) await linkPhotoToScopeItem(ctx, photoId, id);
    else await unlinkPhotoFromScopeItem(ctx, photoId, id);
    reval(projectId, id);
    return null;
  });
}

/** Links freshly uploaded photos (from the item screen's "+" tile) to the item. */
export async function linkUploadedPhotosAction(projectId: string, id: string, photoIds: string[]): Promise<ActionResult<null>> {
  return toResult(async () => {
    const ctx = await itemInProject(projectId, id);
    for (const photoId of photoIds.slice(0, 50)) await linkPhotoToScopeItem(ctx, photoId, id);
    reval(projectId, id);
    revalidatePath(`/app/projects/${projectId}/photos`);
    return null;
  });
}

export async function addPhraseAction(kind: PhraseKind, text: string, trade: string | null): Promise<ActionResult<{ id: string; text: string }>> {
  return toResult(async () => {
    const p = await addSavedPhrase(await requireCtx(), { kind, text, trade: trade as never });
    revalidatePath("/app/more/templates");
    return { id: p.id, text: p.text };
  });
}

export async function recordPhraseUseAction(id: string): Promise<ActionResult<null>> {
  return toResult(async () => {
    await recordSavedPhraseUse(await requireCtx(), id);
    return null;
  });
}

export async function deletePhraseAction(id: string): Promise<ActionResult<null>> {
  return toResult(async () => {
    await deleteSavedPhrase(await requireCtx(), id);
    revalidatePath("/app/more/templates");
    return null;
  });
}

/* ─────────── Draft scope (AI or built-in) ─────────── */

export interface DraftRunView {
  id: string;
  status: string;
  progress: DraftProgress | null;
  engine: string | null;
  fallbackReason: string | null;
  summary: DraftSummary | null;
  error: string | null;
  costMicros: number;
}
const runView = (r: DraftRun): DraftRunView => ({
  id: r.id, status: r.status, progress: (r.progress as DraftProgress | null) ?? null, engine: r.engine, fallbackReason: r.fallbackReason,
  summary: (r.summary as DraftSummary | null) ?? null, error: r.error, costMicros: r.costMicros,
});

export async function previewDraftAction(projectId: string, input: DraftScopeInput): Promise<ActionResult<DraftPreview>> {
  return toResult(async () => previewDraft(await requireCtx(), projectId, input));
}

export async function startDraftAction(projectId: string, input: DraftScopeInput): Promise<ActionResult<DraftRunView>> {
  return toResult(async () => {
    const run = await startDraft(await requireCtx(), projectId, input);
    after(kickDraftQueue);
    return runView(run);
  });
}

export async function draftRunStatusAction(projectId: string, runId: string): Promise<ActionResult<DraftRunView>> {
  return toResult(async () => {
    const run = await getDraftRun(await requireCtx(), projectId, runId);
    // if nothing picked the job up (no worker, after() cut short), drain it from this request
    if (run.status === "queued" && Date.now() - run.createdAt.getTime() > 3000) after(kickDraftQueue);
    if (run.status === "done") reval(projectId);
    return runView(run);
  });
}

export async function acceptSuggestionsAction(projectId: string, input: { ids: string[] } | { highConfidence: true }): Promise<ActionResult<number>> {
  return toResult(async () => {
    const n = await acceptDraftSuggestions(await requireCtx(), projectId, input);
    reval(projectId);
    return n;
  });
}

export async function rejectSuggestionAction(projectId: string, id: string): Promise<ActionResult<null>> {
  return toResult(async () => {
    await rejectDraftSuggestion(await requireCtx(), projectId, id);
    reval(projectId);
    return null;
  });
}
