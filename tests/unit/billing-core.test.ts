import { describe, expect, it } from "vitest";
import { createHmac } from "node:crypto";
import { entitledPlan, isLiveKey, planForPrice, resolveBillingConfig, signStripePayload, verifyStripeSignature } from "@/server/billing/core";
import { encodeForm, invoiceSubscriptionId, subscriptionPeriodEnd, type StripeSubscription } from "@/server/billing/stripe";

const SECRET = "whsec_test_secret_value";
const BODY = JSON.stringify({ id: "evt_1", type: "invoice.paid" });
const NOW = 1_800_000_000;
const sig = (body: string, t: number, secret = SECRET) => createHmac("sha256", secret).update(`${t}.${body}`).digest("hex");

const fullEnv = {
  BILLING_ENABLED: "true",
  STRIPE_SECRET_KEY: "sk_test_abc",
  STRIPE_WEBHOOK_SECRET: SECRET,
  STRIPE_PRICE_SOLO: "price_solo_m",
  STRIPE_PRICE_PRO: "price_pro_m",
  STRIPE_PRICE_BUSINESS: "price_biz_m",
  STRIPE_PRICE_PRO_ANNUAL: "price_pro_y",
  APP_URL: "https://scope.example.com/",
};

describe("webhook signature verification", () => {
  it("accepts a valid signature", () => {
    const r = verifyStripeSignature(BODY, `t=${NOW},v1=${sig(BODY, NOW)}`, SECRET, { nowSeconds: NOW + 10 });
    expect(r).toEqual({ ok: true, timestamp: NOW });
  });
  it("accepts a Buffer body and the signStripePayload helper", () => {
    const h = signStripePayload(BODY, SECRET, NOW);
    expect(verifyStripeSignature(Buffer.from(BODY), h, SECRET, { nowSeconds: NOW }).ok).toBe(true);
  });
  it("rejects a bad signature, wrong secret, and a tampered body", () => {
    expect(verifyStripeSignature(BODY, `t=${NOW},v1=${"0".repeat(64)}`, SECRET, { nowSeconds: NOW })).toEqual({ ok: false, reason: "mismatch" });
    expect(verifyStripeSignature(BODY, `t=${NOW},v1=${sig(BODY, NOW, "whsec_other")}`, SECRET, { nowSeconds: NOW }).ok).toBe(false);
    expect(verifyStripeSignature(BODY + " ", `t=${NOW},v1=${sig(BODY, NOW)}`, SECRET, { nowSeconds: NOW }).ok).toBe(false);
    // A signature for a different timestamp can't be replayed with a fresh t
    expect(verifyStripeSignature(BODY, `t=${NOW + 1},v1=${sig(BODY, NOW)}`, SECRET, { nowSeconds: NOW }).ok).toBe(false);
  });
  it("rejects stale (and far-future) timestamps beyond 5 minutes", () => {
    const h = `t=${NOW},v1=${sig(BODY, NOW)}`;
    expect(verifyStripeSignature(BODY, h, SECRET, { nowSeconds: NOW + 300 }).ok).toBe(true);
    expect(verifyStripeSignature(BODY, h, SECRET, { nowSeconds: NOW + 301 })).toEqual({ ok: false, reason: "stale" });
    expect(verifyStripeSignature(BODY, h, SECRET, { nowSeconds: NOW - 301 })).toEqual({ ok: false, reason: "stale" });
  });
  it("accepts when any of multiple v1 signatures matches (secret rotation) and ignores v0", () => {
    const h = `t=${NOW},v1=${sig(BODY, NOW, "whsec_old")},v0=${sig(BODY, NOW)},v1=${sig(BODY, NOW)}`;
    expect(verifyStripeSignature(BODY, h, SECRET, { nowSeconds: NOW }).ok).toBe(true);
    const onlyV0 = `t=${NOW},v0=${sig(BODY, NOW)}`;
    expect(verifyStripeSignature(BODY, onlyV0, SECRET, { nowSeconds: NOW })).toEqual({ ok: false, reason: "no_signatures" });
  });
  it("rejects missing / malformed headers and odd-length hex", () => {
    expect(verifyStripeSignature(BODY, null, SECRET)).toEqual({ ok: false, reason: "missing_header" });
    expect(verifyStripeSignature(BODY, "v1=abc", SECRET)).toEqual({ ok: false, reason: "malformed_header" });
    expect(verifyStripeSignature(BODY, "t=abc,v1=00", SECRET)).toEqual({ ok: false, reason: "malformed_header" });
    expect(verifyStripeSignature(BODY, `t=${NOW},v1=abc`, SECRET, { nowSeconds: NOW })).toEqual({ ok: false, reason: "mismatch" });
  });
});

describe("billing config + live-key guard", () => {
  it("is off by default", () => {
    const c = resolveBillingConfig({});
    expect(c.enabled).toBe(false);
    expect(c.requested).toBe(false);
    expect(c.disabledReason).toMatch(/BILLING_ENABLED/);
  });
  it("enables with a test key, webhook secret and prices; trims APP_URL", () => {
    const c = resolveBillingConfig(fullEnv);
    expect(c).toMatchObject({ enabled: true, mode: "test", disabledReason: null, trialDays: 0, graceDays: 7, appUrl: "https://scope.example.com" });
  });
  it("REFUSES live keys unless BILLING_LIVE_APPROVED=true", () => {
    for (const key of ["sk_live_123", "rk_live_456"]) {
      expect(isLiveKey(key)).toBe(true);
      const c = resolveBillingConfig({ ...fullEnv, STRIPE_SECRET_KEY: key });
      expect(c.enabled).toBe(false);
      expect(c.mode).toBe("live");
      expect(c.disabledReason).toMatch(/LIVE key/);
      expect(resolveBillingConfig({ ...fullEnv, STRIPE_SECRET_KEY: key, BILLING_LIVE_APPROVED: "1" }).enabled).toBe(false);
      expect(resolveBillingConfig({ ...fullEnv, STRIPE_SECRET_KEY: key, BILLING_LIVE_APPROVED: "true" }).enabled).toBe(true);
    }
    expect(isLiveKey("sk_test_1")).toBe(false);
  });
  it("stays off when a required piece is missing or the key is not a Stripe key", () => {
    expect(resolveBillingConfig({ ...fullEnv, STRIPE_SECRET_KEY: "" }).disabledReason).toMatch(/STRIPE_SECRET_KEY/);
    expect(resolveBillingConfig({ ...fullEnv, STRIPE_SECRET_KEY: "pk_test_1" }).enabled).toBe(false);
    expect(resolveBillingConfig({ ...fullEnv, STRIPE_WEBHOOK_SECRET: " " }).disabledReason).toMatch(/WEBHOOK/);
    expect(resolveBillingConfig({ ...fullEnv, STRIPE_PRICE_SOLO: "", STRIPE_PRICE_PRO: "", STRIPE_PRICE_BUSINESS: "", STRIPE_PRICE_PRO_ANNUAL: "" }).disabledReason).toMatch(/PRICE/);
    expect(resolveBillingConfig({ ...fullEnv, BILLING_ENABLED: "1" }).enabled).toBe(false);
  });
  it("parses trial and grace days defensively", () => {
    expect(resolveBillingConfig({ ...fullEnv, STRIPE_TRIAL_DAYS: "14", BILLING_GRACE_DAYS: "3" })).toMatchObject({ trialDays: 14, graceDays: 3 });
    expect(resolveBillingConfig({ ...fullEnv, STRIPE_TRIAL_DAYS: "-4", BILLING_GRACE_DAYS: "x" })).toMatchObject({ trialDays: 0, graceDays: 7 });
    expect(resolveBillingConfig({ ...fullEnv, STRIPE_TRIAL_DAYS: "9999" }).trialDays).toBe(90);
  });
});

describe("price → plan mapping", () => {
  const cfg = resolveBillingConfig(fullEnv);
  it("maps monthly and annual prices", () => {
    expect(planForPrice(cfg, "price_solo_m")).toEqual({ plan: "solo", interval: "month" });
    expect(planForPrice(cfg, "price_pro_m")).toEqual({ plan: "pro", interval: "month" });
    expect(planForPrice(cfg, "price_biz_m")).toEqual({ plan: "business", interval: "month" });
    expect(planForPrice(cfg, "price_pro_y")).toEqual({ plan: "pro", interval: "year" });
  });
  it("never guesses for unknown or empty prices", () => {
    expect(planForPrice(cfg, "price_unknown")).toBeNull();
    expect(planForPrice(cfg, null)).toBeNull();
    expect(planForPrice(cfg, "")).toBeNull();
  });
});

describe("entitlement rules", () => {
  const base = { plan: "pro", planSource: "subscription", subscriptionPlan: "pro", subscriptionStatus: "active", pastDueSince: null as Date | null };
  const now = new Date("2026-12-09T12:00:00Z");
  it("non-subscription orgs keep their stored plan (operator comps, defaults)", () => {
    expect(entitledPlan({ ...base, planSource: "operator", subscriptionStatus: null, plan: "business" }, 7, now)).toBe("business");
    expect(entitledPlan({ ...base, planSource: null, plan: "bogus" }, 7, now)).toBe("free");
  });
  it("active / trialing → subscribed plan", () => {
    expect(entitledPlan(base, 7, now)).toBe("pro");
    expect(entitledPlan({ ...base, subscriptionStatus: "trialing", subscriptionPlan: "solo" }, 7, now)).toBe("solo");
  });
  it("past_due keeps the plan during grace, then Free", () => {
    const pd = { ...base, subscriptionStatus: "past_due", pastDueSince: new Date("2026-12-03T12:00:00Z") };
    expect(entitledPlan(pd, 7, now)).toBe("pro");
    expect(entitledPlan(pd, 7, new Date("2026-12-10T12:00:01Z"))).toBe("free");
    expect(entitledPlan({ ...pd, subscriptionStatus: "unpaid" }, 7, new Date("2026-12-11T00:00:00Z"))).toBe("free");
  });
  it("canceled / expired / paused → Free; incomplete keeps prior plan", () => {
    for (const s of ["canceled", "incomplete_expired", "paused"]) expect(entitledPlan({ ...base, subscriptionStatus: s }, 7, now)).toBe("free");
    expect(entitledPlan({ ...base, plan: "free", subscriptionStatus: "incomplete" }, 7, now)).toBe("free");
  });
});

describe("Stripe helpers", () => {
  it("form-encodes nested params Stripe-style and skips nulls", () => {
    const s = encodeForm({ mode: "subscription", line_items: [{ price: "p_1", quantity: 1 }], metadata: { org_id: "o" }, automatic_tax: { enabled: false }, x: null });
    expect(decodeURIComponent(s)).toBe("mode=subscription&line_items[0][price]=p_1&line_items[0][quantity]=1&metadata[org_id]=o&automatic_tax[enabled]=false");
  });
  it("reads period end and invoice subscription in old and new API shapes", () => {
    expect(subscriptionPeriodEnd({ current_period_end: 100 } as StripeSubscription)?.getTime()).toBe(100_000);
    expect(subscriptionPeriodEnd({ items: { data: [{ current_period_end: 200 }] } } as StripeSubscription)?.getTime()).toBe(200_000);
    expect(invoiceSubscriptionId({ subscription: "sub_a" })).toBe("sub_a");
    expect(invoiceSubscriptionId({ parent: { subscription_details: { subscription: "sub_b" } } })).toBe("sub_b");
    expect(invoiceSubscriptionId({})).toBeNull();
  });
});
