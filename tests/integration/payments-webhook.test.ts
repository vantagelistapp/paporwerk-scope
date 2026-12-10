import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { makeTenant } from "../helpers/ctx";
import { db } from "@/server/db";
import { auditEvents, invoicePayments, invoices, notifications, organizations, paymentEvents } from "@/server/db/schema";
import type { OrgContext } from "@/server/context";
import { signStripePayload } from "@/server/billing/core";
import { createProject } from "@/server/services/projects";
import { addInvoiceLine, createInvoice, createInvoiceLink, recordPayment, reopenInvoice, voidInvoice } from "@/server/services/invoices";
import { resolveInvoiceToken } from "@/server/services/invoice-public";
import { createInvoiceCheckout, onlinePaymentMode, paymentsConfig, startConnectOnboarding } from "@/server/payments";
import { POST as webhookPOST } from "@/app/api/payments/webhook/route";

/** Fixtures only — no request ever reaches Stripe (fetch is mocked). */
const ENV = {
  INVOICE_PAYMENTS_ENABLED: "true",
  STRIPE_SECRET_KEY: "sk_test_fake_for_tests",
  STRIPE_CONNECT_WEBHOOK_SECRET: "whsec_connect_fake",
  APP_URL: "https://scope.test",
};
const saved: Record<string, string | undefined> = {};
beforeAll(() => {
  for (const [k, v] of Object.entries(ENV)) {
    saved[k] = process.env[k];
    process.env[k] = v;
  }
});
afterAll(() => {
  for (const k of Object.keys(ENV)) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});
type Call = { url: string; method: string; headers: Record<string, string>; body: URLSearchParams };
let calls: Call[] = [];
afterEach(() => {
  vi.unstubAllGlobals();
  calls = [];
});
function mockStripe(reply: (c: Call) => unknown) {
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
    const c = { url, method: init.method ?? "GET", headers: init.headers as Record<string, string>, body: new URLSearchParams(String(init.body ?? "")) };
    calls.push(c);
    return new Response(JSON.stringify(reply(c)), { status: 200, headers: { "Content-Type": "application/json" } });
  }));
}

/** Pro org with an active connected account and a sent $250.00 invoice with a client link. */
async function setup() {
  const ctx = await makeTenant({ plan: "pro" });
  const acct = `acct_${randomUUID().slice(0, 12)}`;
  await db.update(organizations).set({ stripeConnectAccountId: acct, stripeConnectStatus: "active", stripeConnectChargesEnabled: true, stripeConnectDetailsSubmitted: true }).where(eq(organizations.id, ctx.orgId));
  const p = await createProject(ctx, { name: "Online pay job" });
  const inv = await createInvoice(ctx, p.id, { type: "deposit", amount: "250" });
  const { token } = await createInvoiceLink(ctx, inv.id);
  return { ctx, acct, inv, token };
}

const session = (o: { id?: string; invoiceId: string; orgId: string; amount: number; status?: string; currency?: string }) => ({
  id: o.id ?? `cs_test_${randomUUID().slice(0, 10)}`,
  object: "checkout.session",
  mode: "payment",
  payment_status: o.status ?? "paid",
  amount_total: o.amount,
  currency: o.currency ?? "usd",
  payment_intent: `pi_${randomUUID().slice(0, 10)}`,
  metadata: { invoice_id: o.invoiceId, org_id: o.orgId },
});
const evt = (type: string, object: unknown, account: string) => ({ id: `evt_${randomUUID().replace(/-/g, "").slice(0, 20)}`, type, created: Math.floor(Date.now() / 1000), livemode: false, account, data: { object } });
const post = (body: string, header?: string) =>
  webhookPOST(new Request("https://scope.test/api/payments/webhook", { method: "POST", body, headers: header ? { "stripe-signature": header } : {} }) as never);
const signed = (body: string) => signStripePayload(body, ENV.STRIPE_CONNECT_WEBHOOK_SECRET);
const inv = async (id: string) => (await db.select().from(invoices).where(eq(invoices.id, id)))[0];

describe("Connect webhook /api/payments/webhook", () => {
  it("is off (503) unless online payments are configured", async () => {
    const prev = process.env.INVOICE_PAYMENTS_ENABLED;
    process.env.INVOICE_PAYMENTS_ENABLED = "false";
    try {
      const err = vi.spyOn(console, "error").mockImplementation(() => undefined);
      expect((await post("{}", signed("{}"))).status).toBe(503);
      err.mockRestore();
      expect(paymentsConfig().enabled).toBe(false);
    } finally {
      process.env.INVOICE_PAYMENTS_ENABLED = prev;
    }
  });

  it("rejects missing, wrong and stale signatures without touching the DB", async () => {
    const { ctx, acct, inv: i } = await setup();
    const body = JSON.stringify(evt("checkout.session.completed", session({ invoiceId: i.id, orgId: ctx.orgId, amount: 25000 }), acct));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    expect((await post(body)).status).toBe(400);
    expect((await post(body, signStripePayload(body, "whsec_wrong"))).status).toBe(400);
    expect((await post(body, signStripePayload(body, ENV.STRIPE_CONNECT_WEBHOOK_SECRET, Math.floor(Date.now() / 1000) - 600))).status).toBe(400);
    warn.mockRestore();
    expect((await inv(i.id)).status).toBe("sent");
  });

  it("records a paid Checkout Session once; duplicates and replays are no-ops", async () => {
    const { ctx, acct, inv: i } = await setup();
    const s = session({ invoiceId: i.id, orgId: ctx.orgId, amount: 10000 });
    const e = evt("checkout.session.completed", s, acct);
    const body = JSON.stringify(e);
    const r1 = await post(body, signed(body));
    expect(await r1.json()).toEqual({ received: true, duplicate: false });
    expect(await inv(i.id)).toMatchObject({ status: "partially_paid", amountPaid: "100.0000", balanceDue: "150.0000" });
    expect(await (await post(body, signed(body))).json()).toEqual({ received: true, duplicate: true });
    // same session delivered under a different event id (async_payment_succeeded): still one payment
    const e2 = { ...evt("checkout.session.async_payment_succeeded", s, acct) };
    const b2 = JSON.stringify(e2);
    await post(b2, signed(b2));
    const pays = await db.select().from(invoicePayments).where(eq(invoicePayments.invoiceId, i.id));
    expect(pays).toHaveLength(1);
    expect(pays[0]).toMatchObject({ source: "stripe", method: "stripe", stripeCheckoutSessionId: s.id, amount: "100.0000" });
    const [ev] = await db.select().from(paymentEvents).where(eq(paymentEvents.id, e.id));
    expect(ev).toMatchObject({ outcome: "applied", orgId: ctx.orgId, invoiceId: i.id, account: acct });
    const [ev2] = await db.select().from(paymentEvents).where(eq(paymentEvents.id, e2.id));
    expect(ev2.outcome).toBe("ignored");

    const rest = JSON.stringify(evt("checkout.session.completed", session({ invoiceId: i.id, orgId: ctx.orgId, amount: 15000 }), acct));
    await post(rest, signed(rest));
    expect(await inv(i.id)).toMatchObject({ status: "paid", balanceDue: "0.0000" });
    const audits = await db.select().from(auditEvents).where(and(eq(auditEvents.entityId, i.id), eq(auditEvents.action, "invoice.payment_online")));
    expect(audits).toHaveLength(2);
  });

  it("never trusts metadata alone: wrong account, unpaid or wrong currency are ignored; a void invoice's payment is recorded but flagged", async () => {
    const { ctx, acct, inv: i } = await setup();
    const other = await setup();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const send = async (o: unknown, account: string) => {
      const b = JSON.stringify(evt("checkout.session.completed", o, account));
      return (await post(b, signed(b))).status;
    };
    expect(await send(session({ invoiceId: i.id, orgId: ctx.orgId, amount: 100 }), other.acct)).toBe(200); // another contractor's account
    expect(await send(session({ invoiceId: i.id, orgId: ctx.orgId, amount: 100, status: "unpaid" }), acct)).toBe(200);
    expect(await send(session({ invoiceId: i.id, orgId: ctx.orgId, amount: 100, currency: "eur" }), acct)).toBe(200);
    expect(await send(session({ invoiceId: "not-a-uuid", orgId: ctx.orgId, amount: 100 }), acct)).toBe(200);
    expect((await inv(i.id)).amountPaid).toBe("0.0000");

    await voidInvoice(ctx, i.id, "Wrong client");
    expect(await send(session({ invoiceId: i.id, orgId: ctx.orgId, amount: 100 }), acct)).toBe(200);
    warn.mockRestore();
    expect(await inv(i.id)).toMatchObject({ status: "void", amountPaid: "1.0000", balanceDue: "0.0000" });
    const [pay] = await db.select().from(invoicePayments).where(eq(invoicePayments.invoiceId, i.id));
    expect(pay.note).toMatch(/Needs review/);
    const flagged = await db.select().from(auditEvents).where(and(eq(auditEvents.entityId, i.id), eq(auditEvents.action, "invoice.payment_on_void")));
    expect(flagged).toHaveLength(1);
    expect((flagged[0].metadata as Record<string, unknown>).needsManualReview).toBe(true);
    const [n] = await db.select().from(notifications).where(and(eq(notifications.orgId, ctx.orgId), eq(notifications.kind, "invoice.payment_review")));
    expect(n.title).toMatch(/void invoice/);
  });

  it("a payment landing on a draft keeps it a draft (flagged), and overpayment says 'overpaid by'", async () => {
    const { ctx, acct, inv: i } = await setup();
    await reopenInvoice(ctx, i.id);
    const b = JSON.stringify(evt("checkout.session.completed", session({ invoiceId: i.id, orgId: ctx.orgId, amount: 25000 }), acct));
    await post(b, signed(b));
    expect(await inv(i.id)).toMatchObject({ status: "draft", amountPaid: "250.0000", balanceDue: "0.0000" });
    const [review] = await db.select().from(notifications).where(and(eq(notifications.orgId, ctx.orgId), eq(notifications.kind, "invoice.payment_review")));
    expect(review.title).toMatch(/draft invoice/);

    const o = await setup();
    const b1 = JSON.stringify(evt("checkout.session.completed", session({ invoiceId: o.inv.id, orgId: o.ctx.orgId, amount: 20000 }), o.acct));
    await post(b1, signed(b1));
    const b2 = JSON.stringify(evt("checkout.session.completed", session({ invoiceId: o.inv.id, orgId: o.ctx.orgId, amount: 10000 }), o.acct)); // a stale session
    await post(b2, signed(b2));
    expect(await inv(o.inv.id)).toMatchObject({ status: "paid", balanceDue: "-50.0000" });
    const ns = await db.select().from(notifications).where(eq(notifications.orgId, o.ctx.orgId));
    expect(ns.map((x) => x.title)).toContain(`Invoice ${o.inv.number} overpaid by $50.00`);
    expect(ns.map((x) => x.title).some((t) => /paid in full/.test(t))).toBe(false);
  });

  it("charge.refunded: full refund removes the payment, partial refund keeps the net; re-deliveries are no-ops", async () => {
    const { ctx, acct, inv: i } = await setup();
    const s = session({ invoiceId: i.id, orgId: ctx.orgId, amount: 25000 });
    const b = JSON.stringify(evt("checkout.session.completed", s, acct));
    await post(b, signed(b));
    expect((await inv(i.id)).status).toBe("paid");
    const charge = (refunded: number) => ({ id: "ch_1", object: "charge", amount: 25000, amount_refunded: refunded, currency: "usd", payment_intent: s.payment_intent, refunded: refunded === 25000 });
    const r1 = JSON.stringify(evt("charge.refunded", charge(5000), acct));
    expect(await (await post(r1, signed(r1))).json()).toEqual({ received: true, duplicate: false });
    expect(await inv(i.id)).toMatchObject({ status: "partially_paid", amountPaid: "200.0000", balanceDue: "50.0000" });
    let pays = await db.select().from(invoicePayments).where(eq(invoicePayments.invoiceId, i.id));
    expect(pays.filter((p) => p.status === "recorded").map((p) => p.amount)).toEqual(["200.0000"]);
    expect(pays.find((p) => p.status === "removed")!.removeReason).toBe("Partially refunded in Stripe ($50.00 of $250.00)");
    // A second event with the same cumulative state changes nothing.
    const again = JSON.stringify(evt("charge.refunded", charge(5000), acct));
    await post(again, signed(again));
    expect(await db.select().from(invoicePayments).where(eq(invoicePayments.invoiceId, i.id))).toHaveLength(2);
    // Another tenant's account can't touch it.
    const other = await setup();
    const forged = JSON.stringify(evt("charge.refunded", charge(25000), other.acct));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await post(forged, signed(forged));
    warn.mockRestore();
    expect((await inv(i.id)).amountPaid).toBe("200.0000");

    const full = JSON.stringify(evt("charge.refunded", charge(25000), acct));
    await post(full, signed(full));
    expect(await inv(i.id)).toMatchObject({ status: "sent", amountPaid: "0.0000", balanceDue: "250.0000" });
    pays = await db.select().from(invoicePayments).where(eq(invoicePayments.invoiceId, i.id));
    expect(pays.every((p) => p.status === "removed")).toBe(true);
    const ns = await db.select().from(notifications).where(and(eq(notifications.orgId, ctx.orgId), eq(notifications.kind, "invoice.refund")));
    expect(ns.map((n) => n.title).sort()).toEqual([`Partial refund on ${i.number}: $50.00`, `Refund on ${i.number}: $250.00`].sort());
    expect(await db.select().from(auditEvents).where(and(eq(auditEvents.entityId, i.id), eq(auditEvents.action, "invoice.payment_refund")))).toHaveLength(2);
  });

  it("disputes hold the payment off the invoice; won restores it, lost keeps it removed", async () => {
    for (const outcome of ["won", "lost"] as const) {
      const { ctx, acct, inv: i } = await setup();
      const s = session({ invoiceId: i.id, orgId: ctx.orgId, amount: 25000 });
      const b = JSON.stringify(evt("checkout.session.completed", s, acct));
      await post(b, signed(b));
      const dispute = (status: string) => ({ id: "dp_1", object: "dispute", amount: 25000, currency: "usd", charge: "ch_1", payment_intent: s.payment_intent, reason: "fraudulent", status });
      const d1 = JSON.stringify(evt("charge.dispute.created", dispute("needs_response"), acct));
      await post(d1, signed(d1));
      expect(await inv(i.id)).toMatchObject({ status: "sent", amountPaid: "0.0000" });
      const [held] = await db.select().from(invoicePayments).where(eq(invoicePayments.invoiceId, i.id));
      expect(held).toMatchObject({ status: "removed" });
      expect(held.removeReason).toMatch(/^Disputed in Stripe \(dp_1\): the client disputed the charge \(fraudulent\)/);
      const d2 = JSON.stringify(evt("charge.dispute.closed", dispute(outcome), acct));
      await post(d2, signed(d2));
      expect(await inv(i.id)).toMatchObject(outcome === "won" ? { status: "paid", amountPaid: "250.0000" } : { status: "sent", amountPaid: "0.0000" });
      const ns = await db.select().from(notifications).where(and(eq(notifications.orgId, ctx.orgId), eq(notifications.kind, "invoice.dispute")));
      expect(ns).toHaveLength(2);
    }
  });

  it("account.updated refreshes the connected account state", async () => {
    const { ctx, acct } = await setup();
    const b = JSON.stringify(evt("account.updated", { id: acct, charges_enabled: false, details_submitted: true, requirements: { disabled_reason: "requirements.past_due" } }, acct));
    await post(b, signed(b));
    const [o] = await db.select().from(organizations).where(eq(organizations.id, ctx.orgId));
    expect(o).toMatchObject({ stripeConnectStatus: "restricted", stripeConnectChargesEnabled: false });
    expect(onlinePaymentMode(o).kind).toBe("none");
  });
});

describe("Pay now / onboarding (mocked Stripe)", () => {
  it("creates Checkout on the CONTRACTOR's account for the exact balance", async () => {
    const { acct, inv: i, token } = await setup();
    const r = await resolveInvoiceToken(token);
    expect(r.state === "ok" && r.document.payOnline.kind).toBe("stripe");
    mockStripe(() => ({ id: "cs_test_123", url: "https://checkout.stripe.com/c/pay/cs_test_123" }));
    const { url } = await createInvoiceCheckout(i.id, token);
    expect(url).toContain("checkout.stripe.com");
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toContain("/v1/checkout/sessions");
    expect(calls[0].headers["Stripe-Account"]).toBe(acct);
    expect(calls[0].body.get("line_items[0][price_data][unit_amount]")).toBe("25000");
    expect(calls[0].body.get("metadata[invoice_id]")).toBe(i.id);
    expect((await inv(i.id)).lastCheckoutSessionId).toBe("cs_test_123");
  });

  it("only offers Pay now for an invoice in a 2-decimal currency (the invoice's, not the org's)", async () => {
    const { inv: i, token } = await setup();
    await db.update(invoices).set({ currency: "JPY" }).where(eq(invoices.id, i.id));
    const r = await resolveInvoiceToken(token);
    expect(r.state === "ok" && r.document.payOnline.kind).toBe("none");
    mockStripe(() => ({ id: "cs_x", url: "https://checkout.stripe.com/c/pay/cs_x" }));
    await expect(createInvoiceCheckout(i.id, token)).rejects.toThrow(/JPY/);
    expect(calls).toHaveLength(0);
  });

  it("sessions are short-lived; a new session, manual payment, reopen, line edit or void expires the open one", async () => {
    const { ctx, acct, inv: i, token } = await setup();
    await db.update(invoices).set({ lastCheckoutSessionId: "cs_old" }).where(eq(invoices.id, i.id));
    let n = 0;
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
      const c = { url, method: init.method ?? "GET", headers: init.headers as Record<string, string>, body: new URLSearchParams(String(init.body ?? "")) };
      calls.push(c);
      // Already-expired sessions answer 400 — tolerated.
      if (url.endsWith("/cs_old/expire")) return new Response(JSON.stringify({ error: { message: "Only Checkout Sessions with a status in [\"open\"] can be expired.", type: "invalid_request_error" } }), { status: 400 });
      if (url.endsWith("/expire")) return new Response(JSON.stringify({ id: "x", status: "expired" }), { status: 200 });
      n++;
      return new Response(JSON.stringify({ id: `cs_new_${n}`, url: `https://checkout.stripe.com/c/pay/cs_new_${n}` }), { status: 200 });
    }));
    const t0 = Math.floor(Date.now() / 1000);
    await createInvoiceCheckout(i.id, token);
    const exp = Number(calls[0].body.get("expires_at"));
    expect(exp - t0).toBeGreaterThanOrEqual(30 * 60);
    expect(exp - t0).toBeLessThanOrEqual(71 * 60);
    expect(calls[1].url).toMatch(/\/v1\/checkout\/sessions\/cs_old\/expire$/);
    expect(calls[1].headers["Stripe-Account"]).toBe(acct);
    expect((await inv(i.id)).lastCheckoutSessionId).toBe("cs_new_1");

    calls = [];
    await recordPayment(ctx, i.id, { amount: "10", method: "cash", receivedOn: "2026-12-01" });
    expect(calls.map((c) => c.url.replace(/^.*\/v1/, ""))).toEqual(["/checkout/sessions/cs_new_1/expire"]);
    expect((await inv(i.id)).lastCheckoutSessionId).toBeNull();

    // reopen → draft, line edit, void each expire whatever session is open at that moment
    const j = await setup();
    const exp2 = async (fn: () => Promise<unknown>) => {
      await db.update(invoices).set({ lastCheckoutSessionId: "cs_live" }).where(eq(invoices.id, j.inv.id));
      calls = [];
      await fn();
      expect(calls.map((c) => c.url.replace(/^.*\/v1/, ""))).toEqual(["/checkout/sessions/cs_live/expire"]);
    };
    await exp2(() => reopenInvoice(j.ctx, j.inv.id));
    await exp2(() => addInvoiceLine(j.ctx, j.inv.id, { description: "Extra", unitPrice: "5", taxable: false }));
    await exp2(() => voidInvoice(j.ctx, j.inv.id, "Duplicate"));
  });

  it("refuses Pay now on plans without online payments, and onboarding when off", async () => {
    const { ctx, inv: i, token } = await setup();
    await db.update(organizations).set({ plan: "solo" }).where(eq(organizations.id, ctx.orgId));
    await expect(createInvoiceCheckout(i.id, token)).rejects.toThrow(/isn't available/);
    const prev = process.env.INVOICE_PAYMENTS_ENABLED;
    process.env.INVOICE_PAYMENTS_ENABLED = "false";
    try {
      await expect(startConnectOnboarding({ ...ctx } as OrgContext)).rejects.toThrow(/switched on/);
    } finally {
      process.env.INVOICE_PAYMENTS_ENABLED = prev;
    }
  });

  it("onboarding creates the connected account once and returns Stripe's link", async () => {
    const ctx = await makeTenant({ plan: "pro" });
    mockStripe((c) => (c.url.endsWith("/accounts") ? { id: `acct_${randomUUID().slice(0, 10)}` } : { url: "https://connect.stripe.com/setup/e/abc" }));
    const { url } = await startConnectOnboarding(ctx);
    expect(url).toContain("connect.stripe.com");
    expect(calls.map((c) => c.url.replace(/^.*\/v1/, ""))).toEqual(["/accounts", "/account_links"]);
    expect(calls[1].body.get("return_url")).toBe("https://scope.test/app/more/payments?connect=return");
    await startConnectOnboarding(ctx);
    expect(calls.filter((c) => c.url.endsWith("/accounts"))).toHaveLength(1);
  });
});
