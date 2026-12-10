"use server";
import { redirect } from "next/navigation";
import { requireCtx } from "@/server/auth/session";
import { toResult, type ActionResult } from "@/server/action";
import { createCheckoutSession, createPortalSession } from "@/server/billing";

/** Owner/admin → Stripe Checkout. Redirects off-site on success; returns the error otherwise. */
export async function startCheckoutAction(_prev: unknown, fd: FormData): Promise<ActionResult<{ url: string }>> {
  const ctx = await requireCtx();
  const r = await toResult(() => createCheckoutSession(ctx, { plan: String(fd.get("plan") ?? "") as "pro", interval: fd.get("interval") === "year" ? "year" : "month" }));
  if (r.ok) redirect(r.data.url);
  return r;
}

/** Owner/admin → Stripe Customer Portal (change/cancel plan, card, invoices). */
export async function openBillingPortalAction(): Promise<ActionResult<{ url: string }>> {
  const ctx = await requireCtx();
  const r = await toResult(() => createPortalSession(ctx));
  if (r.ok) redirect(r.data.url);
  return r;
}
