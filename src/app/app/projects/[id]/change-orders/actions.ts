"use server";
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { env } from "@/server/env";
import { requireCtx } from "@/server/auth/session";
import { toResult, type ActionResult } from "@/server/action";
import {
  addBaselineChanges,
  addChangeOrderLine,
  approveChangeOrder,
  lineMeta,
  setModifyLineQuantity,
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
import { sendChangeOrderForSignature } from "@/server/services/change-order-signoff";
import { toClientItem, type ClientItem, type ItemPatch } from "@/components/pricing/types";

const reval = (projectId: string, coId?: string) => {
  revalidatePath(`/app/projects/${projectId}/change-orders`);
  revalidatePath(`/app/projects/${projectId}`);
  if (coId) revalidatePath(`/app/projects/${projectId}/change-orders/${coId}`);
};

async function origin(): Promise<string> {
  // Production: canonical APP_URL only (never a client-influenced Host header).
  if (process.env.NODE_ENV === "production") return env().APP_URL.replace(/\/$/, "");
  const h = await headers();
  const host = h.get("x-forwarded-host") ?? h.get("host");
  if (!host) return env().APP_URL.replace(/\/$/, "");
  const proto = h.get("x-forwarded-proto") ?? (host.startsWith("localhost") || host.startsWith("127.") ? "http" : "https");
  return `${proto}://${host}`;
}

export type LineMeta = ReturnType<typeof lineMeta>;
export type CoLine = ClientItem & { meta: LineMeta };
const toLine = (row: Parameters<typeof toClientItem>[0] & Parameters<typeof lineMeta>[0]): CoLine => ({ ...toClientItem(row), meta: lineMeta(row) });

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

export async function setChangeOrderStatusAction(projectId: string, coId: string, status: "issued" | "declined" | "void" | "draft", reason?: string): Promise<ActionResult<string>> {
  return toResult(async () => {
    const co = await markChangeOrderStatus(await requireCtx(), coId, status, { reason });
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

export async function addLineAction(projectId: string, coId: string, input: ChangeOrderLineInputT): Promise<ActionResult<CoLine>> {
  return toResult(async () => {
    const row = await addChangeOrderLine(await requireCtx(), coId, input);
    reval(projectId, coId);
    return toLine(row);
  });
}

export async function copyLinesAction(projectId: string, coId: string, itemIds: string[], mode: "add" | "credit"): Promise<ActionResult<CoLine[]>> {
  return toResult(async () => {
    const rows = await copyScopeItemsToChangeOrder(await requireCtx(), coId, itemIds, mode);
    reval(projectId, coId);
    return rows.map(toLine);
  });
}

export async function baselineChangesAction(
  projectId: string,
  coId: string,
  changes: ({ action: "remove"; itemId: string } | { action: "modify"; itemId: string; newQuantity: string })[],
): Promise<ActionResult<CoLine[]>> {
  return toResult(async () => {
    const rows = await addBaselineChanges(await requireCtx(), coId, changes);
    reval(projectId, coId);
    return rows.map(toLine);
  });
}

export async function setNewQuantityAction(projectId: string, coId: string, itemId: string, newQuantity: string): Promise<ActionResult<CoLine>> {
  return toResult(async () => {
    const row = await setModifyLineQuantity(await requireCtx(), itemId, newQuantity);
    reval(projectId, coId);
    return toLine(row);
  });
}

export async function approveChangeOrderAction(projectId: string, coId: string, method: "internal" | "paper", note: string): Promise<ActionResult<string>> {
  return toResult(async () => {
    const co = await approveChangeOrder(await requireCtx(), coId, { method, note });
    reval(projectId, coId);
    return co.status;
  });
}

export async function sendForSignatureAction(
  projectId: string,
  coId: string,
  input: { signerName: string; signerEmail: string; signerPhone: string; message: string; expiresInDays: number | null },
): Promise<ActionResult<{ url: string; requestId: string; documentId: string; revisionCode: string }>> {
  return toResult(async () => {
    const r = await sendChangeOrderForSignature(await requireCtx(), coId, input);
    reval(projectId, coId);
    revalidatePath(`/app/documents/${r.documentId}`);
    return { url: `${await origin()}${r.path}`, requestId: r.requestId, documentId: r.documentId, revisionCode: r.revisionCode };
  });
}

export async function updateLineTextAction(projectId: string, coId: string, itemId: string, proposedAction: string): Promise<ActionResult<null>> {
  return toResult(async () => {
    await updateChangeOrderLine(await requireCtx(), itemId, { proposedAction });
    reval(projectId, coId);
    return null;
  });
}

export async function updateLinePricingAction(projectId: string, coId: string, itemId: string, patch: ItemPatch): Promise<ActionResult<CoLine>> {
  return toResult(async () => {
    const row = await updateScopeItemPricing(await requireCtx(), itemId, patch as ScopeItemPricingInputT);
    reval(projectId, coId);
    return toLine(row);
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
