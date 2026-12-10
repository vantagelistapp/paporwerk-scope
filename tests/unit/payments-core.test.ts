import { describe, expect, it } from "vitest";
import { connectStatusOf, normalizePaymentLink, onlinePaymentCurrencySupported, resolvePaymentsConfig } from "@/server/payments/core";
import { deriveEstimateStatus } from "@/lib/invoicing/estimate-status";
import { PLANS } from "@/lib/plans";

describe("online payments config (off by default, live keys guarded)", () => {
  const ok = { INVOICE_PAYMENTS_ENABLED: "true", STRIPE_SECRET_KEY: "sk_test_abc", STRIPE_CONNECT_WEBHOOK_SECRET: "whsec_x", APP_URL: "https://scope.test/" };
  it("is off with no configuration", () => {
    const c = resolvePaymentsConfig({});
    expect(c.enabled).toBe(false);
    expect(c.disabledReason).toMatch(/INVOICE_PAYMENTS_ENABLED/);
  });
  it("needs the switch, a Stripe key and the Connect webhook secret", () => {
    expect(resolvePaymentsConfig({ ...ok, INVOICE_PAYMENTS_ENABLED: "false" }).enabled).toBe(false);
    expect(resolvePaymentsConfig({ ...ok, STRIPE_SECRET_KEY: "" }).disabledReason).toMatch(/STRIPE_SECRET_KEY is not set/);
    expect(resolvePaymentsConfig({ ...ok, STRIPE_SECRET_KEY: "pk_test_abc" }).disabledReason).toMatch(/not a Stripe secret/);
    expect(resolvePaymentsConfig({ ...ok, STRIPE_CONNECT_WEBHOOK_SECRET: "" }).disabledReason).toMatch(/WEBHOOK_SECRET/);
    const c = resolvePaymentsConfig(ok);
    expect(c).toMatchObject({ enabled: true, mode: "test", accountType: "express", country: "US", appUrl: "https://scope.test" });
  });
  it("refuses a live key unless the owner approved live billing", () => {
    const live = { ...ok, STRIPE_SECRET_KEY: "sk_live_abc" };
    expect(resolvePaymentsConfig(live).enabled).toBe(false);
    expect(resolvePaymentsConfig(live).disabledReason).toMatch(/LIVE key/);
    expect(resolvePaymentsConfig({ ...live, BILLING_LIVE_APPROVED: "true" })).toMatchObject({ enabled: true, mode: "live" });
    expect(resolvePaymentsConfig({ ...ok, STRIPE_SECRET_KEY: "rk_live_abc" }).enabled).toBe(false);
  });
  it("account type and country", () => {
    expect(resolvePaymentsConfig({ ...ok, STRIPE_CONNECT_ACCOUNT_TYPE: "standard", STRIPE_CONNECT_COUNTRY: "ca" })).toMatchObject({ accountType: "standard", country: "CA" });
    expect(resolvePaymentsConfig({ ...ok, STRIPE_CONNECT_COUNTRY: "Canada" }).country).toBe("US");
  });
  it("currencies and connected-account state", () => {
    expect(onlinePaymentCurrencySupported("usd")).toBe(true);
    expect(onlinePaymentCurrencySupported("JPY")).toBe(false);
    expect(connectStatusOf({ charges_enabled: true })).toBe("active");
    expect(connectStatusOf({ details_submitted: true })).toBe("restricted");
    expect(connectStatusOf({})).toBe("pending");
  });
});

describe("external payment link", () => {
  it("accepts https links (adds the scheme) and clears on empty", () => {
    expect(normalizePaymentLink("pay.example.com/acme")).toEqual({ ok: true, url: "https://pay.example.com/acme" });
    expect(normalizePaymentLink("  ")).toEqual({ ok: true, url: null });
    expect(normalizePaymentLink("http://localhost:3000/pay")).toEqual({ ok: true, url: "http://localhost:3000/pay" });
  });
  it("rejects unsafe or bogus links", () => {
    expect(normalizePaymentLink("http://pay.example.com").ok).toBe(false);
    expect(normalizePaymentLink("javascript:alert(1)").ok).toBe(false);
    expect(normalizePaymentLink("https://user:pw@pay.example.com").ok).toBe(false);
    expect(normalizePaymentLink("https://intranet").ok).toBe(false);
    expect(normalizePaymentLink(`https://x.com/${"a".repeat(600)}`).ok).toBe(false);
  });
});

describe("estimate status", () => {
  const t0 = new Date("2026-12-01T12:00:00Z");
  const day = 864e5;
  const approved = { id: "rev2", approvedAt: t0, clientSignedAt: null, validDays: 30 };
  const base = { approved, sentAt: null, response: null, signatures: [], shareLinksCreatedAt: [] };
  it("draft until approved, then ready to send", () => {
    expect(deriveEstimateStatus({ ...base, approved: null }).status).toBe("draft");
    const s = deriveEstimateStatus({ ...base, now: t0 });
    expect(s).toMatchObject({ status: "draft", readyToSend: true });
  });
  it("sent by mark-sent, share link or signature request; expires after the validity days", () => {
    const sent = new Date(t0.getTime() + day);
    expect(deriveEstimateStatus({ ...base, sentAt: sent, now: new Date(sent.getTime() + 5 * day) }).status).toBe("sent");
    expect(deriveEstimateStatus({ ...base, shareLinksCreatedAt: [sent], now: new Date(sent.getTime() + 31 * day) }).status).toBe("expired");
    // a "sent" mark from before this revision was approved doesn't count
    expect(deriveEstimateStatus({ ...base, sentAt: new Date(t0.getTime() - day), now: t0 }).status).toBe("draft");
    expect(deriveEstimateStatus({ ...base, approved: { ...approved, validDays: null }, sentAt: sent, now: new Date(sent.getTime() + 400 * day) }).status).toBe("sent");
  });
  it("accepted by e-signature or a recorded answer for THIS revision; declined likewise", () => {
    expect(deriveEstimateStatus({ ...base, approved: { ...approved, clientSignedAt: t0 } })).toMatchObject({ status: "accepted", responseMethod: "signature" });
    expect(deriveEstimateStatus({ ...base, response: { kind: "accepted", at: t0, revisionId: "rev2", method: "paper" } })).toMatchObject({ status: "accepted", responseMethod: "paper" });
    expect(deriveEstimateStatus({ ...base, response: { kind: "accepted", at: t0, revisionId: "rev1", method: "paper" }, now: t0 }).status).toBe("draft");
    expect(deriveEstimateStatus({ ...base, response: { kind: "declined", at: t0, revisionId: "rev2", method: "phone" } }).status).toBe("declined");
    expect(deriveEstimateStatus({ ...base, signatures: [{ status: "declined", issuedAt: t0, respondedAt: t0 }] }).status).toBe("declined");
  });
});

describe("plan features", () => {
  it("invoicing on Solo+, online payments on Pro+", () => {
    expect([PLANS.free, PLANS.solo, PLANS.pro, PLANS.business].map((p) => p.features.invoicing)).toEqual([false, true, true, true]);
    expect([PLANS.free, PLANS.solo, PLANS.pro, PLANS.business].map((p) => p.features.onlinePayments)).toEqual([false, false, true, true]);
  });
});
