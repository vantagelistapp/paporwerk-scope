import "server-only";
import { STRIPE_API_VERSION, type BillingConfig } from "./core";

/**
 * Minimal Stripe REST client over fetch (form-encoded), so no SDK dependency is needed.
 * Only reached when billing is enabled (see billingConfig()); tests stub global fetch.
 */
export const STRIPE_API_BASE = "https://api.stripe.com/v1";

export class StripeError extends Error {
  constructor(public status: number, public stripeCode: string | null, message: string) {
    super(message);
  }
}

type Param = string | number | boolean | null | undefined | Param[] | { [k: string]: Param };

/** Stripe's bracket encoding: a[b][0][c]=v. null/undefined are skipped. */
export function encodeForm(params: Record<string, Param>): string {
  const out = new URLSearchParams();
  const walk = (prefix: string, v: Param) => {
    if (v === null || v === undefined) return;
    if (Array.isArray(v)) v.forEach((x, i) => walk(`${prefix}[${i}]`, x));
    else if (typeof v === "object") for (const [k, x] of Object.entries(v)) walk(`${prefix}[${k}]`, x);
    else out.append(prefix, String(v));
  };
  for (const [k, v] of Object.entries(params)) walk(k, v);
  return out.toString();
}

export async function stripeRequest<T = Record<string, unknown>>(
  cfg: Pick<BillingConfig, "enabled" | "secretKey">,
  method: "GET" | "POST" | "DELETE",
  path: string,
  params: Record<string, Param> = {},
  opts: { idempotencyKey?: string; /** Connect: act on this connected account (Stripe-Account header). */ stripeAccount?: string } = {},
): Promise<T> {
  if (!cfg.enabled || !cfg.secretKey) throw new StripeError(0, "billing_disabled", "Billing is not enabled");
  const body = method === "POST" ? encodeForm(params) : undefined;
  const qs = method !== "POST" && Object.keys(params).length ? `?${encodeForm(params)}` : "";
  const res = await fetch(`${STRIPE_API_BASE}${path}${qs}`, {
    method,
    headers: {
      Authorization: `Bearer ${cfg.secretKey}`,
      "Stripe-Version": STRIPE_API_VERSION,
      ...(body !== undefined ? { "Content-Type": "application/x-www-form-urlencoded" } : {}),
      ...(opts.idempotencyKey ? { "Idempotency-Key": opts.idempotencyKey } : {}),
      ...(opts.stripeAccount ? { "Stripe-Account": opts.stripeAccount } : {}),
    },
    body,
    signal: AbortSignal.timeout(20_000),
  });
  let json: Record<string, unknown> = {};
  try {
    json = (await res.json()) as Record<string, unknown>;
  } catch {
    /* non-JSON error body */
  }
  if (!res.ok) {
    const err = (json.error ?? {}) as { message?: string; code?: string };
    throw new StripeError(res.status, err.code ?? null, err.message ?? `Stripe request failed (${res.status})`);
  }
  return json as T;
}

/* Shapes we read (subset). Handles both pre-2025 and "basil" layouts. */
export interface StripeSubscription {
  id: string;
  object: "subscription";
  customer: string | { id: string };
  status: string;
  cancel_at_period_end?: boolean;
  current_period_end?: number;
  metadata?: Record<string, string>;
  items?: { data?: { price?: { id?: string; recurring?: { interval?: string } | null }; current_period_end?: number }[] };
}
export interface StripeEvent {
  id: string;
  type: string;
  created: number;
  livemode?: boolean;
  data: { object: Record<string, unknown> };
}

export const idOf = (v: unknown): string | null => (typeof v === "string" ? v : v && typeof v === "object" && typeof (v as { id?: unknown }).id === "string" ? (v as { id: string }).id : null);

export function subscriptionPriceId(s: StripeSubscription): string | null {
  return s.items?.data?.[0]?.price?.id ?? null;
}
export function subscriptionPeriodEnd(s: StripeSubscription): Date | null {
  const t = s.current_period_end ?? s.items?.data?.[0]?.current_period_end;
  return typeof t === "number" ? new Date(t * 1000) : null;
}
/** invoice.subscription (old API) or invoice.parent.subscription_details.subscription (basil+). */
export function invoiceSubscriptionId(inv: Record<string, unknown>): string | null {
  const direct = idOf(inv.subscription);
  if (direct) return direct;
  const parent = inv.parent as { subscription_details?: { subscription?: unknown } } | undefined;
  return idOf(parent?.subscription_details?.subscription);
}
