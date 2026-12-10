import "server-only";
import { mappingsOf, queueEventSync } from "./google/sync";
import { queueQboSync } from "./quickbooks/sync";

/**
 * Called by the invoice / payment / schedule services AFTER their transaction committed. They queue
 * background sync jobs only when the integration is on and connected, and never throw: a sync
 * problem must not break sending an invoice or saving an event (it shows on the Integrations screen).
 */
const quiet = async (what: string, fn: () => Promise<unknown>) => {
  try {
    await fn();
  } catch (e) {
    console.error(`[integrations] queueing ${what} failed`, e);
  }
};

export const afterInvoiceChange = (orgId: string, invoiceId: string) => quiet("invoice sync", () => queueQboSync(orgId, "invoice", invoiceId));
export const afterPaymentChange = (orgId: string, paymentId: string) => quiet("payment sync", () => queueQboSync(orgId, "payment", paymentId));
export const afterEventsChange = (orgId: string, eventIds: string[]) => quiet("calendar sync", () => queueEventSync(orgId, eventIds));

/** Read the event's calendar mappings BEFORE deleting it (they cascade away), then call the returned function after the delete. */
export async function beforeEventDelete(orgId: string, eventId: string): Promise<() => Promise<void>> {
  let maps: Awaited<ReturnType<typeof mappingsOf>> = [];
  await quiet("calendar mappings", async () => {
    maps = await mappingsOf(orgId, eventId);
  });
  return () => quiet("calendar delete", () => queueEventSync(orgId, [], maps));
}
