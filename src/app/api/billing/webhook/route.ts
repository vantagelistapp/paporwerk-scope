import { NextResponse, type NextRequest } from "next/server";
import { readBodyLimited } from "@/server/auth/api";
import { billingConfig, processStripeEvent } from "@/server/billing";
import { verifyStripeSignature } from "@/server/billing/core";
import type { StripeEvent } from "@/server/billing/stripe";
import { AppError } from "@/server/errors";

export const dynamic = "force-dynamic";

/**
 * Stripe webhook endpoint: <APP_URL>/api/billing/webhook. No session/origin check — the
 * Stripe-Signature HMAC over the RAW body is the authentication. Non-2xx makes Stripe retry.
 */
export async function POST(req: NextRequest) {
  const cfg = billingConfig();
  if (!cfg.enabled || !cfg.webhookSecret) return NextResponse.json({ error: "Billing is not enabled" }, { status: 503 });
  let raw: Buffer;
  try {
    raw = await readBodyLimited(req, 1024 * 1024, "Payload too large");
  } catch (e) {
    return NextResponse.json({ error: e instanceof AppError ? e.message : "Bad body" }, { status: 413 });
  }
  const sig = verifyStripeSignature(raw, req.headers.get("stripe-signature"), cfg.webhookSecret);
  if (!sig.ok) {
    console.warn(`[billing] webhook signature rejected: ${sig.reason}`);
    return NextResponse.json({ error: "Invalid signature" }, { status: 400 });
  }
  let event: StripeEvent;
  try {
    event = JSON.parse(raw.toString("utf8")) as StripeEvent;
    if (typeof event?.id !== "string" || typeof event.type !== "string" || typeof event.created !== "number" || !event.data?.object) throw new Error("shape");
  } catch {
    return NextResponse.json({ error: "Invalid payload" }, { status: 400 });
  }
  // Defence in depth: a live-mode event can never be applied by a test-mode deployment (and vice versa).
  if (typeof event.livemode === "boolean" && event.livemode !== (cfg.mode === "live")) {
    console.error(`[billing] ignoring ${event.livemode ? "LIVE" : "test"} event ${event.id} on a ${cfg.mode}-mode deployment`);
    return NextResponse.json({ received: true, ignored: "mode_mismatch" });
  }
  try {
    const r = await processStripeEvent(event, { cfg });
    return NextResponse.json({ received: true, duplicate: r.duplicate });
  } catch (e) {
    console.error(`[billing] webhook ${event.id} (${event.type}) failed`, e);
    return NextResponse.json({ error: "Processing failed" }, { status: 500 });
  }
}
