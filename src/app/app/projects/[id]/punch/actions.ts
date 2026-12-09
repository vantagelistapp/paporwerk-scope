"use server";
import { revalidatePath } from "next/cache";
import { requireCtx } from "@/server/auth/session";
import { asCapture } from "@/server/context";
import { toResult, type ActionResult } from "@/server/action";
import {
  createPunchItemsFromScopeItems,
  deletePunchItem,
  getPunchItem,
  linkPunchPhoto,
  quickAddPunchItem,
  reorderPunchItems,
  setPunchStatus,
  togglePunchDone,
  unlinkPunchPhoto,
  updatePunchItem,
  type PunchItemInputT,
} from "@/server/services/punch";
import { signedMediaUrl } from "@/server/storage";
import type { PunchStatus } from "@/lib/contracts/domain";
import { toClientPunch, type ClientPunch } from "@/components/punch/types";

const reval = (projectId: string) => revalidatePath(`/app/projects/${projectId}/punch`);

export async function quickAddPunchAction(projectId: string, title: string, areaId: string | null): Promise<ActionResult<ClientPunch>> {
  return toResult(async () => {
    const row = await quickAddPunchItem(asCapture(await requireCtx(), "punch.update"), projectId, title, areaId);
    reval(projectId);
    return toClientPunch(row);
  });
}

export async function updatePunchAction(projectId: string, id: string, patch: Partial<PunchItemInputT>): Promise<ActionResult<ClientPunch>> {
  return toResult(async () => {
    const row = await updatePunchItem(asCapture(await requireCtx(), "punch.update"), id, patch);
    reval(projectId);
    return toClientPunch(row);
  });
}

export async function setPunchStatusAction(projectId: string, id: string, status: PunchStatus): Promise<ActionResult<ClientPunch>> {
  return toResult(async () => {
    const row = await setPunchStatus(asCapture(await requireCtx(), "punch.update"), id, status);
    reval(projectId);
    return toClientPunch(row);
  });
}

export async function togglePunchDoneAction(projectId: string, id: string): Promise<ActionResult<ClientPunch>> {
  return toResult(async () => {
    const row = await togglePunchDone(asCapture(await requireCtx(), "punch.update"), id);
    reval(projectId);
    return toClientPunch(row);
  });
}

export async function deletePunchAction(projectId: string, id: string): Promise<ActionResult<null>> {
  return toResult(async () => {
    await deletePunchItem(await requireCtx(), id);
    reval(projectId);
    return null;
  });
}

export async function reorderPunchAction(projectId: string, ids: string[]): Promise<ActionResult<null>> {
  return toResult(async () => {
    await reorderPunchItems(asCapture(await requireCtx(), "punch.update"), projectId, ids);
    reval(projectId);
    return null;
  });
}

export async function punchFromScopeAction(projectId: string, scopeItemIds: string[]): Promise<ActionResult<number>> {
  return toResult(async () => {
    const rows = await createPunchItemsFromScopeItems(asCapture(await requireCtx(), "punch.update"), projectId, scopeItemIds);
    reval(projectId);
    return rows.length;
  });
}

export async function punchPhotosAction(projectId: string, id: string): Promise<ActionResult<{ id: string; thumbUrl: string; caption: string | null }[]>> {
  return toResult(async () => {
    const d = await getPunchItem(asCapture(await requireCtx(), "punch.update"), id);
    if (d.item.projectId !== projectId) return [];
    return d.photos.map((p) => ({ id: p.id, thumbUrl: signedMediaUrl(p.thumbKey), caption: p.caption }));
  });
}

export async function linkPunchPhotoAction(projectId: string, id: string, photoId: string, linked: boolean): Promise<ActionResult<null>> {
  return toResult(async () => {
    const ctx = asCapture(await requireCtx(), "punch.update");
    if (linked) await linkPunchPhoto(ctx, id, photoId);
    else await unlinkPunchPhoto(ctx, id, photoId);
    reval(projectId);
    return null;
  });
}
