"use server";
import { headers } from "next/headers";
import { toResult, type ActionResult } from "@/server/action";
import { rateLimit } from "@/server/auth/rate-limit";
import { ipFromHeaders } from "@/server/auth/ip";
import { AppError } from "@/server/errors";
import { resolveInvoiceToken } from "@/server/services/invoice-public";
import { createInvoiceCheckout } from "@/server/payments";

/**
 * "Pay now" on the public invoice page: starts a Stripe Checkout Session on the contractor's
 * connected account and returns its URL (the page navigates there; a form redirect to Stripe would be
 * blocked by our CSP form-action 'self').
 */
export async function startInvoicePaymentAction(token: string): Promise<ActionResult<{ url: string }>> {
  return toResult(async () => {
    const ip = ipFromHeaders(await headers());
    if (!(await rateLimit(`invoice-pay:${ip ?? "unknown"}`, 10, 10 * 60_000))) throw new AppError("limit", "Too many attempts. Please wait a few minutes and try again.");
    const r = await resolveInvoiceToken(token);
    if (r.state !== "ok") throw new AppError("not_found", "This invoice link is no longer valid.");
    return createInvoiceCheckout(r.invoice.id, token);
  });
}
