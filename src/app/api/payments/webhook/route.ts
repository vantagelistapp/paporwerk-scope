import { NextResponse, type NextRequest } from "next/server";
import { readBodyLimited } from "@/server/auth/api";
import { verifyStripeSignature } from "@/server/billing/core";
import type { StripeEvent } from "@/server/billing/stripe";
import { AppError } from "@/server/errors";
import { paymentsConfig, processPaymentEvent } from "@/server/payments";

export const dynamic = "force-dynamic";

/**
 * Stripe Connect webhook: <APP_URL>/api/payments/webhook (endpoint listening to events on Connected
 * accounts). The Stripe-Signature HMAC over the RAW body is the authentication; processing is
 * idempotent per event id. Non-2xx makes Stripe retry.
 */
export async function POST(req: NextRequest) {
  const cfg = paymentsConfig();
  if (!cfg.enabled || !cfg.webhookSecret) return NextResponse.json({ error: "Online payments are not enabled" }, { status: 503 });
  let raw: Buffer;
  try {
    raw = await readBodyLimited(req, 1024 * 1024, "Payload too large");
  } catch (e) {
    return NextResponse.json({ error: e instanceof AppError ? e.message : "Bad body" }, { status: 413 });
  }
  const sig = verifyStripeSignature(raw, req.headers.get("stripe-signature"), cfg.webhookSecret);
  if (!sig.ok) {
    console.warn(`[payments] webhook signature rejected: ${sig.reason}`);
    return NextResponse.json({ error: "Invalid signature" }, { status: 400 });
  }
  let event: StripeEvent & { account?: string };
  try {
    event = JSON.parse(raw.toString("utf8"));
    if (typeof event?.id !== "string" || typeof event.type !== "string" || typeof event.created !== "number" || !event.data?.object) throw new Error("shape");
  } catch {
    return NextResponse.json({ error: "Invalid payload" }, { status: 400 });
  }
  if (typeof event.livemode === "boolean" && event.livemode !== (cfg.mode === "live")) {
    console.error(`[payments] ignoring ${event.livemode ? "LIVE" : "test"} event ${event.id} on a ${cfg.mode}-mode deployment`);
    return NextResponse.json({ received: true, ignored: "mode_mismatch" });
  }
  try {
    const r = await processPaymentEvent(event);
    return NextResponse.json({ received: true, duplicate: r.duplicate });
  } catch (e) {
    console.error(`[payments] webhook ${event.id} (${event.type}) failed`, e);
    return NextResponse.json({ error: "Processing failed" }, { status: 500 });
  }
}
