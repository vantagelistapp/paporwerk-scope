"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireCtx } from "@/server/auth/session";
import { asCapture } from "@/server/context";
import { toResult, type ActionResult } from "@/server/action";
import {
  bulkUpdatePhotos, clearAnnotations, confirmAiDescription, deletePhoto, linkPhotoToScopeItem, pairPhotos, rejectAiDescription,
  saveAnnotations, suggestPhotoDescription, unlinkPhotoFromScopeItem, unpairPhoto, updatePhoto, type SuggestedDescription,
} from "@/server/services/photos";
import { measurementLineLabel, saveMarkupMeasurement, type MarkupMeasurementInputT, type MarkupMeasurementOption } from "@/server/services/photo-markup";

const refresh = (projectId: string) => revalidatePath(`/app/projects/${projectId}/photos`, "layout");

async function run<T>(projectId: string, fn: () => Promise<T>): Promise<ActionResult<T>> {
  const r = await toResult(fn);
  if (r.ok) refresh(projectId);
  return r;
}

export async function updatePhotoAction(projectId: string, photoId: string, input: { caption?: string | null; areaId?: string | null; phase?: string }): Promise<ActionResult<void>> {
  const ctx = asCapture(await requireCtx());
  return run(projectId, async () => {
    await updatePhoto(ctx, photoId, input as Parameters<typeof updatePhoto>[2]);
  });
}

export async function bulkUpdatePhotosAction(projectId: string, ids: string[], input: { areaId?: string | null; phase?: string }): Promise<ActionResult<number>> {
  const ctx = asCapture(await requireCtx());
  return run(projectId, () => bulkUpdatePhotos(ctx, projectId, ids, input));
}

export async function pairPhotosAction(projectId: string, photoId: string, otherId: string): Promise<ActionResult<void>> {
  const ctx = asCapture(await requireCtx());
  return run(projectId, async () => {
    await pairPhotos(ctx, photoId, otherId);
  });
}

export async function unpairPhotoAction(projectId: string, photoId: string): Promise<ActionResult<void>> {
  const ctx = asCapture(await requireCtx());
  return run(projectId, () => unpairPhoto(ctx, photoId));
}

export async function linkScopeItemAction(projectId: string, photoId: string, scopeItemId: string): Promise<ActionResult<void>> {
  const ctx = await requireCtx();
  const r = await run(projectId, () => linkPhotoToScopeItem(ctx, photoId, scopeItemId));
  if (r.ok) revalidatePath(`/app/projects/${projectId}/scope`);
  return r;
}

export async function unlinkScopeItemAction(projectId: string, photoId: string, scopeItemId: string): Promise<ActionResult<void>> {
  const ctx = await requireCtx();
  const r = await run(projectId, () => unlinkPhotoFromScopeItem(ctx, photoId, scopeItemId));
  if (r.ok) revalidatePath(`/app/projects/${projectId}/scope`);
  return r;
}

export async function deletePhotoAction(projectId: string, photoId: string): Promise<ActionResult<void>> {
  const ctx = await requireCtx();
  const r = await run(projectId, async () => {
    await deletePhoto(ctx, photoId);
  });
  if (!r.ok) return r;
  redirect(`/app/projects/${projectId}/photos`);
}

export async function saveAnnotationsAction(projectId: string, photoId: string, shapes: unknown): Promise<ActionResult<void>> {
  const ctx = asCapture(await requireCtx());
  return run(projectId, async () => {
    await saveAnnotations(ctx, photoId, shapes);
  });
}

/** Save a dimension line's typed length as a project measurement traced to this photo. */
export async function saveMarkupMeasurementAction(projectId: string, photoId: string, input: MarkupMeasurementInputT): Promise<ActionResult<MarkupMeasurementOption>> {
  const ctx = asCapture(await requireCtx());
  const r = await toResult(async () => {
    const m = await saveMarkupMeasurement(ctx, photoId, input);
    return { id: m.id, name: m.label, label: measurementLineLabel(m), photoId: m.photoId, approximate: m.status === "approximate" };
  });
  if (r.ok) {
    revalidatePath(`/app/projects/${projectId}/capture/measure`);
    revalidatePath(`/app/projects/${projectId}`);
  }
  return r;
}

export async function clearAnnotationsAction(projectId: string, photoId: string): Promise<ActionResult<void>> {
  const ctx = asCapture(await requireCtx());
  return run(projectId, () => clearAnnotations(ctx, photoId));
}

export async function suggestDescriptionAction(projectId: string, photoId: string): Promise<ActionResult<SuggestedDescription>> {
  const ctx = await requireCtx();
  return run(projectId, () => suggestPhotoDescription(ctx, photoId));
}

export async function confirmDescriptionAction(projectId: string, photoId: string, editedText?: string | null, copyToCaption?: boolean): Promise<ActionResult<void>> {
  const ctx = await requireCtx();
  return run(projectId, async () => {
    await confirmAiDescription(ctx, photoId, editedText, { copyToCaption });
  });
}

export async function rejectDescriptionAction(projectId: string, photoId: string): Promise<ActionResult<void>> {
  const ctx = await requireCtx();
  return run(projectId, async () => {
    await rejectAiDescription(ctx, photoId);
  });
}
