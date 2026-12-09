"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireCtx } from "@/server/auth/session";
import { asCapture } from "@/server/context";
import { toResult, type ActionResult } from "@/server/action";
import {
  completeWalkthrough, createArea, deleteArea, renameArea, reorderAreas, startWalkthrough, updateProject,
} from "@/server/services/projects";
import { updateProjectNotes } from "@/server/services/project-notes";
import { setProjectCrew } from "@/server/services/project-crew";

const refresh = (projectId: string) => revalidatePath(`/app/projects/${projectId}`, "layout");

export async function addAreaAction(projectId: string, name: string): Promise<ActionResult<void>> {
  const ctx = asCapture(await requireCtx());
  const r = await toResult(async () => { await createArea(ctx, projectId, { name }); });
  if (r.ok) refresh(projectId);
  return r;
}

export async function renameAreaAction(projectId: string, areaId: string, name: string): Promise<ActionResult<void>> {
  const ctx = await requireCtx();
  const r = await toResult(async () => { await renameArea(ctx, areaId, name); });
  if (r.ok) refresh(projectId);
  return r;
}

export async function deleteAreaAction(projectId: string, areaId: string): Promise<ActionResult<void>> {
  const ctx = await requireCtx();
  const r = await toResult(() => deleteArea(ctx, areaId));
  if (r.ok) refresh(projectId);
  return r;
}

export async function reorderAreasAction(projectId: string, orderedIds: string[]): Promise<ActionResult<void>> {
  const ctx = await requireCtx();
  const r = await toResult(() => reorderAreas(ctx, projectId, orderedIds));
  if (r.ok) refresh(projectId);
  return r;
}

export async function startWalkthroughAction(projectId: string): Promise<ActionResult<void>> {
  const ctx = asCapture(await requireCtx());
  const r = await toResult(() => startWalkthrough(ctx, projectId, {}));
  if (!r.ok) return r;
  refresh(projectId);
  redirect(`/app/projects/${projectId}/capture?walkthrough=${r.data.id}`);
}

export async function completeWalkthroughAction(projectId: string, walkthroughId: string): Promise<ActionResult<void>> {
  const ctx = asCapture(await requireCtx());
  const r = await toResult(async () => { await completeWalkthrough(ctx, walkthroughId); });
  if (r.ok) refresh(projectId);
  return r;
}

export async function updateProjectAction(projectId: string, _prev: unknown, fd: FormData): Promise<ActionResult<void>> {
  const ctx = await requireCtx();
  const s = (k: string) => (typeof fd.get(k) === "string" ? String(fd.get(k)) : undefined);
  const r = await toResult(async () => {
    await updateProject(ctx, projectId, {
      name: s("name"),
      description: s("description") ?? null,
      status: s("status"),
      organizeBy: s("organizeBy"),
      propertyId: s("propertyId") ?? null,
      customerId: s("customerId") ?? null,
    });
  });
  if (r.ok) {
    refresh(projectId);
    revalidatePath("/app/projects");
    revalidatePath("/app");
  }
  return r;
}

/** Autosave for the project Notes tab. No revalidation: the textarea owns its state while editing. */
export async function saveProjectNotesAction(projectId: string, notes: string): Promise<ActionResult<{ savedAt: string }>> {
  const ctx = asCapture(await requireCtx(), "notes.edit");
  return toResult(async () => {
    const r = await updateProjectNotes(ctx, projectId, notes);
    return { savedAt: r.updatedAt.toISOString() };
  });
}

/** Assign crew: replaces the project's crew with the selected team members. */
export async function setProjectCrewAction(projectId: string, userIds: string[]): Promise<ActionResult<void>> {
  const ctx = await requireCtx();
  const r = await toResult(async () => { await setProjectCrew(ctx, projectId, userIds); });
  if (r.ok) {
    refresh(projectId);
    revalidatePath("/app/projects");
  }
  return r;
}
