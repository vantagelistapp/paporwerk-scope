/**
 * Online invoice payments — pure configuration (no DB, no network). Stripe Connect: each contractor
 * onboards their OWN Stripe account (Express by default) and clients pay invoices through a Checkout
 * Session created ON that connected account, so the money goes to the contractor, never the platform.
 *
 * OFF unless INVOICE_PAYMENTS_ENABLED=true, STRIPE_SECRET_KEY is a Stripe key and
 * STRIPE_CONNECT_WEBHOOK_SECRET is set. Same live-key guard as subscription billing: a sk_live_/rk_live_
 * key is refused unless BILLING_LIVE_APPROVED=true. Unit-tested in tests/unit/payments-core.test.ts.
 */
import { isLiveKey } from "@/server/billing/core";

export interface PaymentsConfig {
  enabled: boolean;
  /** Operator-facing reason (never contains secrets). Null when enabled. */
  disabledReason: string | null;
  requested: boolean;
  mode: "test" | "live" | null;
  secretKey: string | null;
  webhookSecret: string | null;
  accountType: "express" | "standard";
  country: string;
  appUrl: string;
}

type EnvLike = Record<string, string | undefined>;
const val = (e: EnvLike, k: string) => {
  const v = e[k];
  return v && v.trim() ? v.trim() : null;
};

export function resolvePaymentsConfig(e: EnvLike): PaymentsConfig {
  const requested = e.INVOICE_PAYMENTS_ENABLED === "true";
  const secretKey = val(e, "STRIPE_SECRET_KEY");
  const webhookSecret = val(e, "STRIPE_CONNECT_WEBHOOK_SECRET");
  const country = (val(e, "STRIPE_CONNECT_COUNTRY") ?? "US").toUpperCase();
  const base = {
    requested,
    secretKey,
    webhookSecret,
    accountType: val(e, "STRIPE_CONNECT_ACCOUNT_TYPE") === "standard" ? ("standard" as const) : ("express" as const),
    country: /^[A-Z]{2}$/.test(country) ? country : "US",
    appUrl: (val(e, "APP_URL") ?? "http://localhost:3000").replace(/\/+$/, ""),
    mode: secretKey ? (isLiveKey(secretKey) ? ("live" as const) : ("test" as const)) : null,
  };
  const off = (disabledReason: string): PaymentsConfig => ({ ...base, enabled: false, disabledReason });
  if (!requested) return off("INVOICE_PAYMENTS_ENABLED is not true");
  if (!secretKey) return off("STRIPE_SECRET_KEY is not set");
  if (!/^(sk|rk)_(test|live)_/.test(secretKey)) return off("STRIPE_SECRET_KEY is not a Stripe secret or restricted key");
  if (isLiveKey(secretKey) && e.BILLING_LIVE_APPROVED !== "true")
    return off("STRIPE_SECRET_KEY is a LIVE key but BILLING_LIVE_APPROVED is not true — live payments need the owner's approval");
  if (!webhookSecret) return off("STRIPE_CONNECT_WEBHOOK_SECRET is not set");
  return { ...base, enabled: true, disabledReason: null };
}

/** Stripe Checkout amounts are integer minor units; we only take payments in 2-decimal currencies. */
const TWO_DECIMAL = new Set(["USD", "CAD", "AUD", "EUR", "GBP", "NZD"]);
export const onlinePaymentCurrencySupported = (c: string) => TWO_DECIMAL.has(c.toUpperCase());

/** Connected-account state from a Stripe Account object. */
export function connectStatusOf(a: { charges_enabled?: boolean; details_submitted?: boolean; requirements?: { disabled_reason?: string | null } | null }): "active" | "pending" | "restricted" {
  if (a.charges_enabled) return "active";
  if (a.details_submitted || a.requirements?.disabled_reason) return "restricted";
  return "pending";
}

/** https URLs only (or http on localhost for development); no credentials, ≤ 500 chars. */
export function normalizePaymentLink(raw: string | null | undefined): { ok: true; url: string | null } | { ok: false; error: string } {
  const s = (raw ?? "").trim();
  if (!s) return { ok: true, url: null };
  if (s.length > 500) return { ok: false, error: "That link is too long." };
  let u: URL;
  try {
    u = new URL(/^[a-z]+:\/\//i.test(s) ? s : `https://${s}`);
  } catch {
    return { ok: false, error: "Enter a valid web address, e.g. https://pay.example.com/your-company" };
  }
  const local = u.hostname === "localhost" || u.hostname === "127.0.0.1";
  if (u.protocol !== "https:" && !(u.protocol === "http:" && local)) return { ok: false, error: "The payment link must start with https://" };
  if (u.username || u.password) return { ok: false, error: "The payment link can't contain a user name or password." };
  if (!u.hostname.includes(".") && !local) return { ok: false, error: "Enter a full web address." };
  return { ok: true, url: u.toString() };
}
