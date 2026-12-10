"use server";
import { revalidatePath } from "next/cache";
import { requireCtx } from "@/server/auth/session";
import { asCapture } from "@/server/context";
import { toResult, type ActionResult } from "@/server/action";
import { invalid } from "@/server/errors";
import { completeWalkthrough, createArea, startWalkthrough } from "@/server/services/projects";
import { deleteRecording } from "@/server/services/recordings";
import { listScopeItems } from "@/server/services/scope-items";
import {
  deleteTranscript,
  editTranscript,
  processTranscriptSafe,
  provideRecordingText,
  transcribeRecording,
  type ProcessOutcome,
} from "@/server/services/transcripts";

const refresh = (projectId: string) => {
  revalidatePath(`/app/projects/${projectId}/capture`);
  revalidatePath(`/app/projects/${projectId}/scope`);
};

/** Result of an action that (re)ran scope processing: the save succeeded even if processing failed. */
export interface ProcessedSave {
  transcriptId: string;
  processingError: string | null;
  itemCount: number;
  scopeItemIds: string[];
}
const summarize = (transcriptId: string, o: ProcessOutcome): ProcessedSave => ({
  transcriptId,
  processingError: o.ok ? null : o.error,
  itemCount: o.ok ? o.result.scopeItemIds.length : 0,
  scopeItemIds: o.ok ? o.result.scopeItemIds : [],
});

/** Lean view of drafted scope items for the Dictate Work summary. */
export interface CaptureItemSummary {
  id: string;
  trade: string;
  proposedAction: string;
  quantity: string | null;
  unit: string | null;
  location: string | null;
  needsReview: boolean;
}

export async function captureItemsSummaryAction(projectId: string, ids: string[]): Promise<ActionResult<CaptureItemSummary[]>> {
  const ctx = asCapture(await requireCtx());
  return toResult(async () => {
    const want = new Set(ids.slice(0, 200));
    if (!want.size) return [];
    const rows = await listScopeItems(ctx, projectId, { changeOrderId: "any" });
    return rows
      .filter((r) => want.has(r.item.id))
      .map((r) => ({
        id: r.item.id,
        trade: r.item.trade,
        proposedAction: r.item.proposedAction,
        quantity: r.item.quantity,
        unit: r.item.unit,
        location: r.item.locationLabel ?? r.areaName,
        needsReview: r.item.needsReview,
      }));
  });
}

export async function addCaptureAreaAction(projectId: string, name: string): Promise<ActionResult<{ id: string; name: string }>> {
  const ctx = asCapture(await requireCtx());
  const r = await toResult(async () => {
    const a = await createArea(ctx, projectId, { name });
    return { id: a.id, name: a.name };
  });
  if (r.ok) revalidatePath(`/app/projects/${projectId}`, "layout");
  return r;
}

export async function editTranscriptAction(projectId: string, transcriptId: string, text: string): Promise<ActionResult<ProcessedSave>> {
  const ctx = asCapture(await requireCtx());
  const r = await toResult(async () => {
    const t = await editTranscript(ctx, transcriptId, text);
    if (t.projectId !== projectId) throw invalid("Transcript belongs to a different project.");
    return summarize(t.id, await processTranscriptSafe(ctx, t.id));
  });
  refresh(projectId);
  return r;
}

export async function retryProcessingAction(projectId: string, transcriptId: string): Promise<ActionResult<ProcessedSave>> {
  const ctx = asCapture(await requireCtx());
  const r = await toResult(async () => summarize(transcriptId, await processTranscriptSafe(ctx, transcriptId)));
  refresh(projectId);
  return r;
}

export async function provideRecordingTextAction(projectId: string, recordingId: string, text: string): Promise<ActionResult<ProcessedSave>> {
  const ctx = asCapture(await requireCtx());
  const r = await toResult(async () => {
    const { transcript, outcome } = await provideRecordingText(ctx, recordingId, text);
    return summarize(transcript.id, outcome);
  });
  refresh(projectId);
  return r;
}

export async function transcribeRecordingAction(projectId: string, recordingId: string): Promise<ActionResult<ProcessedSave | { unavailable: true } | { error: string }>> {
  const ctx = asCapture(await requireCtx());
  const r = await toResult(async () => {
    const out = await transcribeRecording(ctx, recordingId);
    if (out.status === "unavailable") return { unavailable: true as const };
    if (out.status !== "ok") return { error: out.error };
    return summarize(out.transcript.id, await processTranscriptSafe(ctx, out.transcript.id));
  });
  refresh(projectId);
  return r;
}

export async function deleteCaptureAction(projectId: string, target: { recordingId?: string | null; transcriptId?: string | null }): Promise<ActionResult<void>> {
  const ctx = asCapture(await requireCtx());
  const r = await toResult(async () => {
    if (target.recordingId) await deleteRecording(ctx, target.recordingId);
    else if (target.transcriptId) await deleteTranscript(ctx, target.transcriptId);
  });
  refresh(projectId);
  return r;
}

export async function startWalkthroughAction(projectId: string): Promise<ActionResult<{ id: string }>> {
  const ctx = asCapture(await requireCtx());
  const r = await toResult(async () => ({ id: (await startWalkthrough(ctx, projectId, {})).id }));
  if (r.ok) revalidatePath(`/app/projects/${projectId}`, "layout");
  return r;
}

export async function completeWalkthroughAction(projectId: string, walkthroughId: string): Promise<ActionResult<void>> {
  const ctx = asCapture(await requireCtx());
  const r = await toResult(async () => {
    await completeWalkthrough(ctx, walkthroughId);
  });
  if (r.ok) revalidatePath(`/app/projects/${projectId}`, "layout");
  return r;
}
