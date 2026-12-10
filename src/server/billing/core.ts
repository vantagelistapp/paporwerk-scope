/**
 * Pure billing logic (no DB, no network): configuration + live-key safety guard,
 * Stripe price → plan mapping, webhook signature verification, and the rules that
 * decide which plan an organization is entitled to from its subscription state.
 * Everything here is unit-tested in tests/unit/billing-core.test.ts.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { PLAN_IDS, type PlanId } from "@/lib/plans";

/** Pinned Stripe API version sent on every request (Stripe-Version header). */
export const STRIPE_API_VERSION = "2025-03-31.basil";

export type PaidPlanId = Exclude<PlanId, "free">;
export const PAID_PLAN_IDS = PLAN_IDS.filter((p): p is PaidPlanId => p !== "free");
export type BillingInterval = "month" | "year";

export interface BillingConfig {
  /** True only when checkout/webhooks may run. */
  enabled: boolean;
  /** Why billing is off (operator-facing; never contains secrets). Null when enabled. */
  disabledReason: string | null;
  /** True when BILLING_ENABLED=true was requested (so the UI can say "being set up"). */
  requested: boolean;
  mode: "test" | "live" | null;
  secretKey: string | null;
  webhookSecret: string | null;
  /** price id → plan, both intervals. */
  prices: Partial<Record<PaidPlanId, Partial<Record<BillingInterval, string>>>>;
  trialDays: number;
  graceDays: number;
  appUrl: string;
}

type EnvLike = Record<string, string | undefined>;
const val = (e: EnvLike, k: string) => {
  const v = e[k];
  return v && v.trim() ? v.trim() : null;
};
const nonNegInt = (raw: string | null, dflt: number, max: number) => {
  if (raw === null || !/^\d+$/.test(raw)) return dflt;
  return Math.min(Number(raw), max);
};

/** True for keys that can move real money. */
export function isLiveKey(key: string | null | undefined): boolean {
  return !!key && /^(sk|rk)_live_/.test(key);
}

/**
 * Builds the billing configuration from env. HARD SAFETY: a live secret key (sk_live_/rk_live_)
 * disables billing unless BILLING_LIVE_APPROVED=true is also set.
 */
export function resolveBillingConfig(e: EnvLike): BillingConfig {
  const requested = e.BILLING_ENABLED === "true";
  const secretKey = val(e, "STRIPE_SECRET_KEY");
  const webhookSecret = val(e, "STRIPE_WEBHOOK_SECRET");
  const prices: BillingConfig["prices"] = {};
  for (const p of PAID_PLAN_IDS) {
    const month = val(e, `STRIPE_PRICE_${p.toUpperCase()}`);
    const year = val(e, `STRIPE_PRICE_${p.toUpperCase()}_ANNUAL`);
    if (month || year) prices[p] = { ...(month ? { month } : {}), ...(year ? { year } : {}) };
  }
  const base = {
    requested,
    secretKey,
    webhookSecret,
    prices,
    trialDays: nonNegInt(val(e, "STRIPE_TRIAL_DAYS"), 0, 90),
    graceDays: nonNegInt(val(e, "BILLING_GRACE_DAYS"), 7, 60),
    appUrl: (val(e, "APP_URL") ?? "http://localhost:3000").replace(/\/+$/, ""),
    mode: secretKey ? (isLiveKey(secretKey) ? ("live" as const) : ("test" as const)) : null,
  };
  const off = (disabledReason: string): BillingConfig => ({ ...base, enabled: false, disabledReason });
  if (!requested) return off("BILLING_ENABLED is not true");
  if (!secretKey) return off("STRIPE_SECRET_KEY is not set");
  if (!/^(sk|rk)_(test|live)_/.test(secretKey)) return off("STRIPE_SECRET_KEY is not a Stripe secret or restricted key");
  if (isLiveKey(secretKey) && e.BILLING_LIVE_APPROVED !== "true")
    return off("STRIPE_SECRET_KEY is a LIVE key but BILLING_LIVE_APPROVED is not true — live billing needs the owner's approval");
  if (!webhookSecret) return off("STRIPE_WEBHOOK_SECRET is not set");
  if (!Object.keys(prices).length) return off("No STRIPE_PRICE_* ids are set");
  return { ...base, enabled: true, disabledReason: null };
}

/** Maps a Stripe price id to the plan it sells. Unknown prices → null (never guessed). */
export function planForPrice(cfg: Pick<BillingConfig, "prices">, priceId: string | null | undefined): { plan: PaidPlanId; interval: BillingInterval } | null {
  if (!priceId) return null;
  for (const p of PAID_PLAN_IDS) {
    const pr = cfg.prices[p];
    if (!pr) continue;
    if (pr.month === priceId) return { plan: p, interval: "month" };
    if (pr.year === priceId) return { plan: p, interval: "year" };
  }
  return null;
}

/* ───────────────────────── Webhook signatures ───────────────────────── */

export const SIGNATURE_TOLERANCE_SECONDS = 300;

export type SignatureResult = { ok: true; timestamp: number } | { ok: false; reason: "missing_header" | "malformed_header" | "no_signatures" | "stale" | "mismatch" };

/**
 * Verifies a Stripe-Signature header: `t=<unix>,v1=<hex>[,v1=<hex>…][,v0=…]`.
 * Expected v1 = HMAC-SHA256(secret, `${t}.${rawBody}`). Any matching v1 passes (Stripe sends
 * several while a secret is being rolled). Constant-time comparison; |now - t| ≤ tolerance.
 */
export function verifyStripeSignature(rawBody: string | Buffer, header: string | null | undefined, secret: string, opts: { nowSeconds?: number; toleranceSeconds?: number } = {}): SignatureResult {
  if (!header) return { ok: false, reason: "missing_header" };
  let t: number | null = null;
  const v1: string[] = [];
  for (const part of header.split(",")) {
    const i = part.indexOf("=");
    if (i <= 0) continue;
    const k = part.slice(0, i).trim();
    const v = part.slice(i + 1).trim();
    if (k === "t" && /^\d{1,12}$/.test(v)) t = Number(v);
    else if (k === "v1" && /^[0-9a-f]+$/i.test(v)) v1.push(v.toLowerCase());
  }
  if (t === null) return { ok: false, reason: "malformed_header" };
  if (!v1.length) return { ok: false, reason: "no_signatures" };
  const expected = createHmac("sha256", secret).update(`${t}.`).update(typeof rawBody === "string" ? Buffer.from(rawBody, "utf8") : rawBody).digest();
  let match = false;
  for (const s of v1) {
    const got = Buffer.from(s, "hex");
    // Always run the comparison for every candidate (no early exit on first match).
    if (got.length === expected.length && timingSafeEqual(got, expected)) match = true;
  }
  if (!match) return { ok: false, reason: "mismatch" };
  const now = opts.nowSeconds ?? Math.floor(Date.now() / 1000);
  if (Math.abs(now - t) > (opts.toleranceSeconds ?? SIGNATURE_TOLERANCE_SECONDS)) return { ok: false, reason: "stale" };
  return { ok: true, timestamp: t };
}

/** Builds a valid header (tests / local tooling only). */
export function signStripePayload(rawBody: string, secret: string, timestamp = Math.floor(Date.now() / 1000)): string {
  return `t=${timestamp},v1=${createHmac("sha256", secret).update(`${timestamp}.${rawBody}`).digest("hex")}`;
}

/* ───────────────────────── Entitlement rules ───────────────────────── */

export const PAYING_STATUSES = ["active", "trialing"] as const;
export const DELINQUENT_STATUSES = ["past_due", "unpaid"] as const;
/** Statuses for which the org still has a live subscription (don't start a second checkout). */
export const LIVE_SUBSCRIPTION_STATUSES = ["active", "trialing", "past_due", "unpaid", "incomplete", "paused"] as const;

export interface SubscriptionState {
  plan: string;
  planSource: string | null;
  subscriptionPlan: string | null;
  subscriptionStatus: string | null;
  pastDueSince: Date | null;
}

export function graceEndsAt(pastDueSince: Date, graceDays: number): Date {
  return new Date(pastDueSince.getTime() + graceDays * 864e5);
}

/**
 * The plan an organization is entitled to right now. For subscription-managed orgs that are
 * past due, paid features continue until the grace period ends, then fall back to Free.
 * Nothing is ever deleted on downgrade — limits only block NEW work (see docs/BILLING_SETUP.md).
 */
export function entitledPlan(s: SubscriptionState, graceDays: number, now = new Date()): PlanId {
  const known = (p: string | null): PlanId => ((PLAN_IDS as readonly string[]).includes(p ?? "") ? (p as PlanId) : "free");
  if (s.planSource !== "subscription") return known(s.plan);
  const status = s.subscriptionStatus ?? "";
  if ((PAYING_STATUSES as readonly string[]).includes(status)) return known(s.subscriptionPlan);
  if ((DELINQUENT_STATUSES as readonly string[]).includes(status)) {
    if (!s.pastDueSince) return known(s.subscriptionPlan);
    return now < graceEndsAt(s.pastDueSince, graceDays) ? known(s.subscriptionPlan) : "free";
  }
  // First payment still pending: keep whatever the org had (don't grant before payment).
  if (status === "incomplete") return known(s.plan);
  // canceled, incomplete_expired, paused, unknown
  return "free";
}
