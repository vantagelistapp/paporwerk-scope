"use server";
import { revalidatePath } from "next/cache";
import { requireCtx } from "@/server/auth/session";
import { toResult, type ActionResult } from "@/server/action";
import { disconnect, retryInvoiceSync, saveQboSettings, syncNow } from "@/server/services/integrations";
import type { IntegrationProvider } from "@/server/integrations/config";

const reval = () => revalidatePath("/app/more/integrations");
const asProvider = (p: string): IntegrationProvider => (p === "quickbooks" ? "quickbooks" : "google_calendar");

export async function disconnectAction(provider: string): Promise<ActionResult<{ revoked: boolean }>> {
  return toResult(async () => {
    const r = await disconnect(await requireCtx(), asProvider(provider));
    reval();
    return r;
  });
}

export async function syncNowAction(provider: string): Promise<ActionResult<null>> {
  return toResult(async () => {
    await syncNow(await requireCtx(), asProvider(provider));
    reval();
    return null;
  });
}

export async function saveQboSettingsAction(input: { itemId: string; taxMode: "send_total" | "qbo_calculates"; autoSync: boolean }): Promise<ActionResult<{ itemName: string }>> {
  return toResult(async () => {
    const r = await saveQboSettings(await requireCtx(), input);
    reval();
    return r;
  });
}

export async function retryInvoiceSyncAction(invoiceId: string): Promise<ActionResult<null>> {
  return toResult(async () => {
    await retryInvoiceSync(await requireCtx(), invoiceId);
    revalidatePath(`/app/invoices/${invoiceId}`);
    reval();
    return null;
  });
}
