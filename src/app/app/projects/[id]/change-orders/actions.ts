"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireCtx } from "@/server/auth/session";
import { toResult, type ActionResult } from "@/server/action";
import {
  addChangeOrderLine,
  copyScopeItemsToChangeOrder,
  createChangeOrder,
  deleteChangeOrder,
  linkChangeOrderLinePhoto,
  markChangeOrderStatus,
  removeChangeOrderLine,
  unlinkChangeOrderLinePhoto,
  updateChangeOrder,
  updateChangeOrderLine,
  type ChangeOrderInputT,
  type ChangeOrderLineInputT,
} from "@/server/services/change-orders";
import { updateScopeItemPricing, type ScopeItemPricingInputT } from "@/server/services/estimates";
import { toClientItem, type ClientItem, type ItemPatch } from "@/components/pricing/types";

const reval = (projectId: string, coId?: string) => {
  revalidatePath(`/app/projects/${projectId}/change-orders`);
  if (coId) revalidatePath(`/app/projects/${projectId}/change-orders/${coId}`);
};

export async function createChangeOrderAction(projectId: string, _: unknown, fd: FormData): Promise<ActionResult<null>> {
  let id: string | null = null;
  const r = await toResult(async () => {
    const ctx = await requireCtx();
    const co = await createChangeOrder(ctx, projectId, {
      title: String(fd.get("title") ?? ""),
      reason: (String(fd.get("reason") ?? "") || null) as ChangeOrderInputT["reason"],
    });
    id = co.id;
    reval(projectId);
    return null;
  });
  if (!r.ok) return r;
  redirect(`/app/projects/${projectId}/change-orders/${id}`);
}

export async function updateChangeOrderAction(projectId: string, coId: string, input: Partial<ChangeOrderInputT>): Promise<ActionResult<null>> {
  return toResult(async () => {
    await updateChangeOrder(await requireCtx(), coId, input);
    reval(projectId, coId);
    return null;
  });
}

export async function setChangeOrderStatusAction(projectId: string, coId: string, status: "issued" | "acknowledged" | "declined" | "void" | "draft"): Promise<ActionResult<string>> {
  return toResult(async () => {
    const co = await markChangeOrderStatus(await requireCtx(), coId, status);
    reval(projectId, coId);
    return co.status;
  });
}

export async function deleteChangeOrderAction(projectId: string, coId: string): Promise<ActionResult<null>> {
  const r = await toResult(async () => {
    await deleteChangeOrder(await requireCtx(), coId);
    reval(projectId);
    return null;
  });
  if (!r.ok) return r;
  redirect(`/app/projects/${projectId}/change-orders`);
}

export async function addLineAction(projectId: string, coId: string, input: ChangeOrderLineInputT): Promise<ActionResult<ClientItem>> {
  return toResult(async () => {
    const row = await addChangeOrderLine(await requireCtx(), coId, input);
    reval(projectId, coId);
    return toClientItem(row);
  });
}

export async function copyLinesAction(projectId: string, coId: string, itemIds: string[], mode: "add" | "credit"): Promise<ActionResult<ClientItem[]>> {
  return toResult(async () => {
    const rows = await copyScopeItemsToChangeOrder(await requireCtx(), coId, itemIds, mode);
    reval(projectId, coId);
    return rows.map(toClientItem);
  });
}

export async function updateLineTextAction(projectId: string, coId: string, itemId: string, proposedAction: string): Promise<ActionResult<null>> {
  return toResult(async () => {
    await updateChangeOrderLine(await requireCtx(), itemId, { proposedAction });
    reval(projectId, coId);
    return null;
  });
}

export async function updateLinePricingAction(projectId: string, coId: string, itemId: string, patch: ItemPatch): Promise<ActionResult<ClientItem>> {
  return toResult(async () => {
    const row = await updateScopeItemPricing(await requireCtx(), itemId, patch as ScopeItemPricingInputT);
    reval(projectId, coId);
    return toClientItem(row);
  });
}

export async function removeLineAction(projectId: string, coId: string, itemId: string): Promise<ActionResult<null>> {
  return toResult(async () => {
    await removeChangeOrderLine(await requireCtx(), itemId);
    reval(projectId, coId);
    return null;
  });
}

export async function linkPhotoAction(projectId: string, coId: string, itemId: string, photoId: string, linked: boolean): Promise<ActionResult<null>> {
  return toResult(async () => {
    const ctx = await requireCtx();
    if (linked) await linkChangeOrderLinePhoto(ctx, itemId, photoId);
    else await unlinkChangeOrderLinePhoto(ctx, itemId, photoId);
    reval(projectId, coId);
    return null;
  });
}
