"use server";
import { revalidatePath } from "next/cache";
import { requireCtx } from "@/server/auth/session";
import { toResult, type ActionResult } from "@/server/action";
import { disconnectConnectAccount, refreshConnectAccount, saveInvoiceDefaults, savePaymentLink, startConnectOnboarding } from "@/server/payments";

const reval = () => {
  revalidatePath("/app/more/payments");
  revalidatePath("/app/invoices");
};

export async function saveInvoiceDefaultsAction(input: { terms: string; notes: string }): Promise<ActionResult<null>> {
  return toResult(async () => {
    await saveInvoiceDefaults(await requireCtx(), input);
    reval();
    return null;
  });
}

export async function savePaymentLinkAction(url: string): Promise<ActionResult<{ url: string | null }>> {
  return toResult(async () => {
    const saved = await savePaymentLink(await requireCtx(), url);
    reval();
    return { url: saved };
  });
}

export async function startConnectAction(): Promise<ActionResult<{ url: string }>> {
  return toResult(async () => startConnectOnboarding(await requireCtx()));
}

export async function refreshConnectAction(): Promise<ActionResult<null>> {
  return toResult(async () => {
    await refreshConnectAccount(await requireCtx());
    reval();
    return null;
  });
}

export async function disconnectConnectAction(): Promise<ActionResult<null>> {
  return toResult(async () => {
    await disconnectConnectAccount(await requireCtx());
    reval();
    return null;
  });
}
