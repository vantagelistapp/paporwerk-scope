"use server";
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { env } from "@/server/env";
import { requireCtx } from "@/server/auth/session";
import { toResult, type ActionResult } from "@/server/action";
import {
  OverContractError,
  addInvoiceLine,
  createInvoice,
  createInvoiceLink,
  markInvoiceSent,
  previewInvoice,
  recordPayment,
  removeInvoiceLine,
  removePayment,
  reopenInvoice,
  revokeInvoiceLink,
  updateInvoice,
  updateInvoiceLine,
  voidInvoice,
  type CustomLineInputT,
  type InvoicePreview,
  type InvoiceUpdateInputT,
  type NewInvoiceInputT,
  type PaymentInputT,
} from "@/server/services/invoices";
import { clearEstimateResponse, createEstimate, markEstimateSent, recordEstimateResponse } from "@/server/services/estimate-flow";
import type { ResponseMethod } from "@/lib/invoicing/estimate-status";

async function origin(): Promise<string> {
  if (process.env.NODE_ENV === "production") return env().APP_URL.replace(/\/$/, "");
  const h = await headers();
  const host = h.get("x-forwarded-host") ?? h.get("host");
  if (!host) return env().APP_URL.replace(/\/$/, "");
  const proto = h.get("x-forwarded-proto") ?? (host.startsWith("localhost") || host.startsWith("127.") ? "http" : "https");
  return `${proto}://${host}`;
}

const reval = (projectId: string | null, invoiceId?: string) => {
  revalidatePath("/app/invoices");
  revalidatePath("/app");
  if (projectId) revalidatePath(`/app/projects/${projectId}/invoices`);
  if (invoiceId) revalidatePath(`/app/invoices/${invoiceId}`);
};

/** Over-contract confirmation round-trip: ok with `confirm` = the warning to show. */
type Confirmable<T> = ActionResult<T | { confirm: string }>;
async function confirmable<T>(fn: () => Promise<T>): Promise<Confirmable<T>> {
  return toResult(async () => {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof OverContractError) return { confirm: e.message };
      throw e;
    }
  });
}

export async function previewInvoiceAction(projectId: string, input: NewInvoiceInputT): Promise<ActionResult<InvoicePreview>> {
  return toResult(async () => previewInvoice(await requireCtx(), projectId, input));
}

export async function createInvoiceAction(projectId: string, input: NewInvoiceInputT): Promise<Confirmable<{ id: string }>> {
  return confirmable(async () => {
    const inv = await createInvoice(await requireCtx(), projectId, input);
    reval(projectId, inv.id);
    return { id: inv.id };
  });
}

export async function updateInvoiceAction(projectId: string, invoiceId: string, input: InvoiceUpdateInputT): Promise<ActionResult<null>> {
  return toResult(async () => {
    await updateInvoice(await requireCtx(), invoiceId, input);
    reval(projectId, invoiceId);
    return null;
  });
}

export async function addLineAction(projectId: string, invoiceId: string, input: CustomLineInputT): Promise<ActionResult<null>> {
  return toResult(async () => {
    await addInvoiceLine(await requireCtx(), invoiceId, input);
    reval(projectId, invoiceId);
    return null;
  });
}

export async function updateLineAction(projectId: string, invoiceId: string, lineId: string, input: Partial<CustomLineInputT>): Promise<ActionResult<null>> {
  return toResult(async () => {
    await updateInvoiceLine(await requireCtx(), lineId, input);
    reval(projectId, invoiceId);
    return null;
  });
}

export async function removeLineAction(projectId: string, invoiceId: string, lineId: string): Promise<ActionResult<null>> {
  return toResult(async () => {
    await removeInvoiceLine(await requireCtx(), lineId);
    reval(projectId, invoiceId);
    return null;
  });
}

export async function sendInvoiceAction(projectId: string, invoiceId: string, opts: { createLink: boolean; confirmOverContract?: boolean }): Promise<Confirmable<{ url: string | null }>> {
  return confirmable(async () => {
    const ctx = await requireCtx();
    let url: string | null = null;
    if (opts.createLink) url = `${await origin()}${(await createInvoiceLink(ctx, invoiceId, { confirmOverContract: opts.confirmOverContract })).path}`;
    else await markInvoiceSent(ctx, invoiceId, { confirmOverContract: opts.confirmOverContract });
    reval(projectId, invoiceId);
    return { url };
  });
}

export async function revokeLinkAction(projectId: string, invoiceId: string): Promise<ActionResult<null>> {
  return toResult(async () => {
    await revokeInvoiceLink(await requireCtx(), invoiceId);
    reval(projectId, invoiceId);
    return null;
  });
}

export async function reopenInvoiceAction(projectId: string, invoiceId: string): Promise<ActionResult<null>> {
  return toResult(async () => {
    await reopenInvoice(await requireCtx(), invoiceId);
    reval(projectId, invoiceId);
    return null;
  });
}

export async function voidInvoiceAction(projectId: string, invoiceId: string, reason: string): Promise<ActionResult<null>> {
  return toResult(async () => {
    await voidInvoice(await requireCtx(), invoiceId, reason);
    reval(projectId, invoiceId);
    return null;
  });
}

export async function recordPaymentAction(projectId: string, invoiceId: string, input: PaymentInputT, opts: { confirmOverContract?: boolean } = {}): Promise<Confirmable<{ status: string; balance: string }>> {
  return confirmable(async () => {
    const r = await recordPayment(await requireCtx(), invoiceId, input, { confirmOverContract: opts.confirmOverContract });
    reval(projectId, invoiceId);
    return { status: r.invoice.status, balance: r.invoice.balanceDue };
  });
}

export async function removePaymentAction(projectId: string, invoiceId: string, paymentId: string, reason: string): Promise<ActionResult<null>> {
  return toResult(async () => {
    await removePayment(await requireCtx(), paymentId, reason);
    reval(projectId, invoiceId);
    return null;
  });
}

/* ── estimates ── */

export async function createEstimateAction(projectId: string): Promise<ActionResult<null>> {
  let docId: string | null = null;
  const r = await toResult(async () => {
    const { document } = await createEstimate(await requireCtx(), projectId);
    docId = document.id;
    reval(projectId);
    return null;
  });
  if (!r.ok) return r;
  redirect(`/app/documents/${docId}`);
}

export async function markEstimateSentAction(projectId: string, documentId: string): Promise<ActionResult<null>> {
  return toResult(async () => {
    await markEstimateSent(await requireCtx(), documentId);
    reval(projectId);
    revalidatePath(`/app/documents/${documentId}`);
    return null;
  });
}

export async function recordEstimateResponseAction(projectId: string, documentId: string, input: { response: "accepted" | "declined"; method: ResponseMethod; note: string }): Promise<ActionResult<null>> {
  return toResult(async () => {
    await recordEstimateResponse(await requireCtx(), documentId, input);
    reval(projectId);
    revalidatePath(`/app/documents/${documentId}`);
    return null;
  });
}

export async function clearEstimateResponseAction(projectId: string, documentId: string): Promise<ActionResult<null>> {
  return toResult(async () => {
    await clearEstimateResponse(await requireCtx(), documentId);
    reval(projectId);
    return null;
  });
}
