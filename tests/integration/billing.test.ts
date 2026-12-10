import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { makeTenant } from "../helpers/ctx";
import { db } from "@/server/db";
import { auditEvents, billingEvents, organizations, projects } from "@/server/db/schema";
import type { OrgContext } from "@/server/context";
import { billingOverview, createCheckoutSession, createPortalSession, enforceBillingGrace, processStripeEvent } from "@/server/billing";
import { signStripePayload } from "@/server/billing/core";
import type { StripeEvent } from "@/server/billing/stripe";
import { POST as webhookPOST } from "@/app/api/billing/webhook/route";
import { createProject } from "@/server/services/projects";

const BILLING_ENV = {
  BILLING_ENABLED: "true",
  STRIPE_SECRET_KEY: "sk_test_fake_for_tests",
  STRIPE_WEBHOOK_SECRET: "whsec_fake_for_tests",
  STRIPE_PRICE_SOLO: "price_solo_m",
  STRIPE_PRICE_PRO: "price_pro_m",
  STRIPE_PRICE_BUSINESS: "price_biz_m",
  STRIPE_PRICE_PRO_ANNUAL: "price_pro_y",
  APP_URL: "https://scope.test",
};
const saved: Record<string, string | undefined> = {};
beforeAll(() => {
  for (const [k, v] of Object.entries(BILLING_ENV)) {
    saved[k] = process.env[k];
    process.env[k] = v;
  }
});
afterAll(() => {
  for (const k of Object.keys(BILLING_ENV)) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

/* ── fetch mock: records Stripe calls and answers like Stripe would ── */
type Call = { url: string; method: string; headers: Record<string, string>; body: URLSearchParams };
let calls: Call[] = [];
let subscriptions: Record<string, unknown> = {};
let failNext = false;
let checkoutSessions: Record<string, string> = {};
let csSeq = 0;
let cancelFails = false;
beforeEach(() => {
  calls = [];
  subscriptions = {};
  failNext = false;
  checkoutSessions = {};
  csSeq = 0;
  cancelFails = false;
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
    const call = { url, method: init.method ?? "GET", headers: init.headers as Record<string, string>, body: new URLSearchParams(String(init.body ?? "")) };
    calls.push(call);
    if (failNext) {
      failNext = false;
      return new Response(JSON.stringify({ error: { message: "boom", code: "api_error" } }), { status: 500 });
    }
    const json = (o: unknown) => new Response(JSON.stringify(o), { status: 200, headers: { "content-type": "application/json" } });
    const path = url.replace(/\?.*$/, "");
    if (path.endsWith("/v1/customers")) return json({ id: `cus_${randomUUID().slice(0, 8)}` });
    if (path.endsWith("/v1/checkout/sessions")) {
      const id = `cs_test_${++csSeq}`;
      checkoutSessions[id] = "open";
      return json({ id, url: `https://checkout.stripe.com/c/pay/${id}` });
    }
    const cs = /\/v1\/checkout\/sessions\/([^/]+)(\/expire)?$/.exec(path);
    if (cs && checkoutSessions[cs[1]]) {
      if (cs[2]) checkoutSessions[cs[1]] = "expired";
      return json({ id: cs[1], status: checkoutSessions[cs[1]] });
    }
    if (path.endsWith("/v1/billing_portal/sessions")) return json({ url: "https://billing.stripe.com/p/session/test_1" });
    if (path.endsWith("/v1/subscriptions") && call.method === "GET") {
      const customer = new URL(url).searchParams.get("customer");
      return json({ data: Object.values(subscriptions).filter((x) => (x as { customer: string }).customer === customer) });
    }
    const m = /\/v1\/subscriptions\/([^?]+)/.exec(path);
    if (m && call.method === "DELETE") {
      if (cancelFails || !subscriptions[m[1]]) return new Response(JSON.stringify({ error: { message: "cannot cancel" } }), { status: cancelFails ? 500 : 404 });
      subscriptions[m[1]] = { ...(subscriptions[m[1]] as object), status: "canceled" };
      return json(subscriptions[m[1]]);
    }
    if (m && subscriptions[m[1]]) return json(subscriptions[m[1]]);
    return new Response(JSON.stringify({ error: { message: "No such resource" } }), { status: 404 });
  }));
});
afterEach(() => vi.unstubAllGlobals());

const org = async (id: string) => (await db.select().from(organizations).where(eq(organizations.id, id)))[0];
let seq = 0;
const evt = (type: string, object: Record<string, unknown>, created = Math.floor(Date.now() / 1000) + seq): StripeEvent => ({ id: `evt_${randomUUID()}`, type, created: created + seq++, livemode: false, data: { object } });
const sub = (o: { id: string; customer: string; status?: string; price?: string; orgId?: string; cancel?: boolean; periodEnd?: number }) => ({
  id: o.id,
  object: "subscription",
  customer: o.customer,
  status: o.status ?? "active",
  cancel_at_period_end: o.cancel ?? false,
  metadata: o.orgId ? { org_id: o.orgId } : {},
  items: { data: [{ price: { id: o.price ?? "price_pro_m" }, current_period_end: o.periodEnd ?? 1_900_000_000 }] },
});
async function subscribedTenant(plan: "solo" | "pro" | "business" = "pro", price = "price_pro_m") {
  const ctx = await makeTenant({ plan: "free" });
  const customer = `cus_${randomUUID().slice(0, 10)}`;
  const subId = `sub_${randomUUID().slice(0, 10)}`;
  await db.update(organizations).set({ stripeCustomerId: customer }).where(eq(organizations.id, ctx.orgId));
  await processStripeEvent(evt("customer.subscription.created", sub({ id: subId, customer, price, orgId: ctx.orgId })));
  const o = await org(ctx.orgId);
  expect(o.plan).toBe(plan);
  return { ctx: { ...ctx, plan } as OrgContext, customer, subId };
}

describe("checkout session creation", () => {
  it("owner creates a subscription Checkout Session with the right params and a per-org customer", async () => {
    const ctx = await makeTenant({ plan: "free" });
    const r = await createCheckoutSession(ctx, { plan: "pro" });
    expect(r.url).toBe("https://checkout.stripe.com/c/pay/cs_test_1");
    expect(calls.map((c) => c.url.replace("https://api.stripe.com", ""))).toEqual(["/v1/customers", "/v1/checkout/sessions"]);
    for (const c of calls) {
      expect(c.headers.Authorization).toBe("Bearer sk_test_fake_for_tests");
      expect(c.headers["Stripe-Version"]).toMatch(/^\d{4}-\d{2}-\d{2}/);
    }
    expect(calls[0].body.get("metadata[org_id]")).toBe(ctx.orgId);
    const b = calls[1].body;
    expect(b.get("mode")).toBe("subscription");
    expect(b.get("client_reference_id")).toBe(ctx.orgId);
    expect(b.get("line_items[0][price]")).toBe("price_pro_m");
    expect(b.get("line_items[0][quantity]")).toBe("1");
    expect(b.get("allow_promotion_codes")).toBe("true");
    expect(b.get("automatic_tax[enabled]")).toBe("false");
    expect(b.get("subscription_data[metadata][org_id]")).toBe(ctx.orgId);
    expect(b.has("subscription_data[trial_period_days]")).toBe(false);
    expect(b.get("success_url")).toBe("https://scope.test/app/more/plan?checkout=success&session_id={CHECKOUT_SESSION_ID}");
    expect(b.get("cancel_url")).toBe("https://scope.test/app/more/plan?checkout=canceled");
    const o = await org(ctx.orgId);
    expect(b.get("customer")).toBe(o.stripeCustomerId);
    expect(o.plan).toBe("free"); // nothing granted until Stripe confirms

    // Second checkout reuses the customer, checks Stripe for live subscriptions and expires the first session
    calls = [];
    await createCheckoutSession(ctx, { plan: "solo" });
    expect(calls.map((c) => `${c.method} ${c.url.split("/v1")[1].replace(/\?.*$/, "")}`)).toEqual([
      "GET /subscriptions", "GET /checkout/sessions/cs_test_1", "POST /checkout/sessions/cs_test_1/expire", "POST /checkout/sessions",
    ]);
    expect(calls.at(-1)!.body.get("customer")).toBe(o.stripeCustomerId);
    expect(checkoutSessions.cs_test_1).toBe("expired");
    expect((await org(ctx.orgId)).lastCheckoutSessionId).toBe("cs_test_2");
  });

  it("annual interval uses the annual price; unconfigured interval is refused; trial days pass through", async () => {
    const ctx = await makeTenant({ plan: "free", role: "admin" });
    await createCheckoutSession(ctx, { plan: "pro", interval: "year" });
    expect(calls.at(-1)!.body.get("line_items[0][price]")).toBe("price_pro_y");
    await expect(createCheckoutSession(ctx, { plan: "solo", interval: "year" })).rejects.toThrow(/annual/);
    await expect(createCheckoutSession(ctx, { plan: "free" as "pro" })).rejects.toThrow();
    process.env.STRIPE_TRIAL_DAYS = "14";
    try {
      await createCheckoutSession(ctx, { plan: "business" });
      expect(calls.at(-1)!.body.get("subscription_data[trial_period_days]")).toBe("14");
    } finally {
      delete process.env.STRIPE_TRIAL_DAYS;
    }
  });

  it("member and viewer are refused before any Stripe call", async () => {
    for (const role of ["member", "viewer"] as const) {
      const ctx = await makeTenant({ plan: "free", role });
      await expect(createCheckoutSession(ctx, { plan: "pro" })).rejects.toThrow(/permission/i);
      await expect(createPortalSession(ctx)).rejects.toThrow(/permission/i);
    }
    expect(calls).toHaveLength(0);
  });

  it("tenant isolation: each org gets its own customer; the portal only ever opens the caller's customer", async () => {
    const a = await makeTenant({ plan: "free" });
    const b = await makeTenant({ plan: "free" });
    await createCheckoutSession(a, { plan: "pro" });
    await expect(createPortalSession(b)).rejects.toThrow(/no billing account/i);
    await createCheckoutSession(b, { plan: "pro" });
    const [oa, ob] = [await org(a.orgId), await org(b.orgId)];
    expect(oa.stripeCustomerId).not.toBe(ob.stripeCustomerId);
    calls = [];
    const p = await createPortalSession(b);
    expect(p.url).toMatch(/^https:\/\/billing\.stripe\.com\//);
    expect(calls[0].body.get("customer")).toBe(ob.stripeCustomerId);
    expect(calls[0].body.get("return_url")).toBe("https://scope.test/app/more/plan");
    // Overview never leaks the other org's state
    const ov = await billingOverview(b);
    expect(ov).toMatchObject({ enabled: true, hasCustomer: true, canManage: true, mode: "test" });
  });

  it("refuses a second checkout while a subscription is live", async () => {
    const { ctx } = await subscribedTenant();
    await expect(createCheckoutSession(ctx, { plan: "business" })).rejects.toThrow(/already have a subscription/);
  });

  it("is refused honestly when billing is off, and Stripe errors don't leak", async () => {
    const ctx = await makeTenant({ plan: "free" });
    process.env.BILLING_ENABLED = "false";
    try {
      await expect(createCheckoutSession(ctx, { plan: "pro" })).rejects.toThrow(/isn't switched on/);
      expect((await billingOverview(ctx)).enabled).toBe(false);
    } finally {
      process.env.BILLING_ENABLED = "true";
    }
    failNext = true;
    await expect(createCheckoutSession(ctx, { plan: "pro" })).rejects.toThrow(/Nothing was charged/);
  });

  it("live key without approval keeps billing off (no Stripe call)", async () => {
    const ctx = await makeTenant({ plan: "free" });
    process.env.STRIPE_SECRET_KEY = "sk_live_should_never_be_used";
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      await expect(createCheckoutSession(ctx, { plan: "pro" })).rejects.toThrow(/isn't switched on/);
      const ov = await billingOverview(ctx);
      expect(ov.enabled).toBe(false);
      expect(ov.setupIssue).toMatch(/LIVE key/);
      expect(calls).toHaveLength(0);
    } finally {
      process.env.STRIPE_SECRET_KEY = BILLING_ENV.STRIPE_SECRET_KEY;
      err.mockRestore();
    }
  });
});

describe("webhook route", () => {
  const post = (body: string, header?: string) =>
    webhookPOST(new Request("https://scope.test/api/billing/webhook", { method: "POST", body, headers: header ? { "stripe-signature": header } : {} }) as never);

  it("rejects bad / missing / stale signatures without touching the DB", async () => {
    const ctx = await makeTenant({ plan: "free" });
    const body = JSON.stringify(evt("customer.subscription.created", sub({ id: "sub_x", customer: "cus_x", orgId: ctx.orgId })));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    expect((await post(body)).status).toBe(400);
    expect((await post(body, signStripePayload(body, "whsec_wrong"))).status).toBe(400);
    expect((await post(body, signStripePayload(body, BILLING_ENV.STRIPE_WEBHOOK_SECRET, Math.floor(Date.now() / 1000) - 600))).status).toBe(400);
    warn.mockRestore();
    expect((await org(ctx.orgId)).plan).toBe("free");
  });

  it("applies a signed event once; replays are acknowledged but not re-applied", async () => {
    const ctx = await makeTenant({ plan: "free" });
    const e = evt("customer.subscription.created", sub({ id: `sub_${randomUUID().slice(0, 8)}`, customer: `cus_${randomUUID().slice(0, 8)}`, orgId: ctx.orgId }));
    const body = JSON.stringify(e);
    const r1 = await post(body, signStripePayload(body, BILLING_ENV.STRIPE_WEBHOOK_SECRET));
    expect(r1.status).toBe(200);
    expect(await r1.json()).toEqual({ received: true, duplicate: false });
    expect((await org(ctx.orgId)).plan).toBe("pro");
    const changes1 = await db.select().from(auditEvents).where(and(eq(auditEvents.orgId, ctx.orgId), eq(auditEvents.action, "organization.plan_change")));
    const r2 = await post(body, signStripePayload(body, BILLING_ENV.STRIPE_WEBHOOK_SECRET));
    expect(await r2.json()).toEqual({ received: true, duplicate: true });
    const changes2 = await db.select().from(auditEvents).where(and(eq(auditEvents.orgId, ctx.orgId), eq(auditEvents.action, "organization.plan_change")));
    expect(changes2).toHaveLength(changes1.length);
    const rows = await db.select().from(billingEvents).where(eq(billingEvents.id, e.id));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ orgId: ctx.orgId, outcome: "applied" });
  });

  it("ignores a livemode event on a test-mode deployment", async () => {
    const ctx = await makeTenant({ plan: "free" });
    const e = { ...evt("customer.subscription.created", sub({ id: "sub_live", customer: `cus_${randomUUID().slice(0, 8)}`, orgId: ctx.orgId })), livemode: true };
    const body = JSON.stringify(e);
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const r = await post(body, signStripePayload(body, BILLING_ENV.STRIPE_WEBHOOK_SECRET));
    err.mockRestore();
    expect((await r.json()).ignored).toBe("mode_mismatch");
    expect((await org(ctx.orgId)).plan).toBe("free");
  });

  it("returns 503 when billing is disabled", async () => {
    process.env.BILLING_ENABLED = "false";
    try {
      expect((await post("{}", "t=1,v1=00")).status).toBe(503);
    } finally {
      process.env.BILLING_ENABLED = "true";
    }
  });
});

describe("subscription lifecycle", () => {
  it("checkout.session.completed links customer + subscription and syncs the plan immediately", async () => {
    const ctx = await makeTenant({ plan: "free" });
    await createCheckoutSession(ctx, { plan: "business" });
    const customer = (await org(ctx.orgId)).stripeCustomerId!;
    subscriptions.sub_new = sub({ id: "sub_new", customer, price: "price_biz_m", orgId: ctx.orgId, status: "trialing", periodEnd: 1_900_000_000 });
    const r = await processStripeEvent(evt("checkout.session.completed", { id: "cs_test_1", mode: "subscription", customer, subscription: "sub_new", client_reference_id: ctx.orgId, metadata: { org_id: ctx.orgId } }));
    expect(r).toMatchObject({ duplicate: false, outcome: "applied", orgId: ctx.orgId });
    const o = await org(ctx.orgId);
    expect(o).toMatchObject({ plan: "business", planSource: "subscription", stripeSubscriptionId: "sub_new", subscriptionStatus: "trialing", subscriptionPlan: "business", subscriptionInterval: "month" });
    expect(o.currentPeriodEnd?.getTime()).toBe(1_900_000_000_000);
  });

  it("checkout completion still records the link if the subscription fetch fails", async () => {
    const ctx = await makeTenant({ plan: "free" });
    const customer = `cus_${randomUUID().slice(0, 8)}`;
    await db.update(organizations).set({ stripeCustomerId: customer }).where(eq(organizations.id, ctx.orgId));
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await processStripeEvent(evt("checkout.session.completed", { id: "cs_2", mode: "subscription", customer, subscription: "sub_missing", client_reference_id: ctx.orgId }));
    err.mockRestore();
    expect(await org(ctx.orgId)).toMatchObject({ plan: "free", stripeSubscriptionId: "sub_missing" });
  });

  it("plan change via subscription.updated, then cancel at period end, then deletion → Free (data kept)", async () => {
    const { ctx, customer, subId } = await subscribedTenant();
    const p = await createProject(ctx, { name: "Keeps existing" });
    await processStripeEvent(evt("customer.subscription.updated", sub({ id: subId, customer, price: "price_biz_m" })));
    expect((await org(ctx.orgId)).plan).toBe("business");

    await processStripeEvent(evt("customer.subscription.updated", sub({ id: subId, customer, price: "price_biz_m", cancel: true, periodEnd: 1_950_000_000 })));
    let o = await org(ctx.orgId);
    expect(o).toMatchObject({ plan: "business", cancelAtPeriodEnd: true, subscriptionStatus: "active" });
    expect(o.currentPeriodEnd?.getTime()).toBe(1_950_000_000_000);
    const ov = await billingOverview({ ...ctx, plan: "business" });
    expect(ov).toMatchObject({ cancelAtPeriodEnd: true, hasLiveSubscription: true });

    await processStripeEvent(evt("customer.subscription.deleted", sub({ id: subId, customer, price: "price_biz_m", status: "canceled" })));
    o = await org(ctx.orgId);
    expect(o).toMatchObject({ plan: "free", subscriptionStatus: "canceled", cancelAtPeriodEnd: false });
    expect((await db.select().from(projects).where(eq(projects.id, p.id)))[0].status).toBe("active");
    const audits = await db.select().from(auditEvents).where(and(eq(auditEvents.orgId, ctx.orgId), eq(auditEvents.action, "organization.plan_change")));
    expect(audits.map((a) => (a.metadata as { to: string }).to)).toEqual(["pro", "business", "free"]);
  });

  it("drops out-of-order (older) subscription events", async () => {
    const { ctx, customer, subId } = await subscribedTenant();
    const later = evt("customer.subscription.updated", sub({ id: subId, customer, price: "price_biz_m" }), Math.floor(Date.now() / 1000) + 1000);
    const earlier = evt("customer.subscription.updated", sub({ id: subId, customer, price: "price_solo_m" }), Math.floor(Date.now() / 1000) + 10);
    await processStripeEvent(later);
    expect(await processStripeEvent(earlier)).toMatchObject({ outcome: "ignored" });
    expect((await org(ctx.orgId)).plan).toBe("business");
  });

  it("unknown price never grants a plan", async () => {
    const ctx = await makeTenant({ plan: "free" });
    const customer = `cus_${randomUUID().slice(0, 8)}`;
    await db.update(organizations).set({ stripeCustomerId: customer }).where(eq(organizations.id, ctx.orgId));
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await processStripeEvent(evt("customer.subscription.created", sub({ id: "sub_u", customer, price: "price_someone_elses" })));
    err.mockRestore();
    expect((await org(ctx.orgId)).plan).toBe("free");
  });

  it("tenant isolation: metadata naming another org cannot hijack it; unknown customers are ignored", async () => {
    const victim = await makeTenant({ plan: "free" });
    const { customer } = await subscribedTenant();
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined);
    // Customer belongs to the attacker's org, metadata points at the victim → refused
    const r = await processStripeEvent(evt("customer.subscription.updated", sub({ id: "sub_evil", customer, price: "price_biz_m", orgId: victim.orgId })));
    err.mockRestore();
    expect(r).toMatchObject({ outcome: "ignored", orgId: null });
    expect((await org(victim.orgId)).plan).toBe("free");
    // Victim already has its own customer: metadata can't re-point it to a foreign customer
    await db.update(organizations).set({ stripeCustomerId: `cus_${randomUUID().slice(0, 8)}` }).where(eq(organizations.id, victim.orgId));
    expect(await processStripeEvent(evt("customer.subscription.created", sub({ id: "sub_evil2", customer: "cus_unlinked", orgId: victim.orgId })))).toMatchObject({ outcome: "ignored" });
    expect(await processStripeEvent(evt("invoice.paid", { id: "in_1", customer: "cus_nobody", subscription: "sub_nobody" }))).toMatchObject({ outcome: "ignored", orgId: null });
    expect((await org(victim.orgId)).plan).toBe("free");
  });
});

describe("payment failure grace → downgrade", () => {
  it("keeps paid features during grace, downgrades to Free after it, and restores on payment", async () => {
    const { ctx, customer, subId } = await subscribedTenant();
    const failed = evt("invoice.payment_failed", { id: "in_f1", customer, parent: { subscription_details: { subscription: subId } }, attempt_count: 1 });
    await processStripeEvent(failed);
    let o = await org(ctx.orgId);
    expect(o).toMatchObject({ plan: "pro", subscriptionStatus: "past_due" });
    expect(o.pastDueSince).not.toBeNull();
    // Stripe's own status update during grace doesn't reset the clock or drop features
    await processStripeEvent(evt("customer.subscription.updated", sub({ id: subId, customer, status: "past_due" })));
    o = await org(ctx.orgId);
    expect(o.plan).toBe("pro");
    expect(o.pastDueSince!.getTime()).toBe(failed.created * 1000);
    expect((await billingOverview(ctx)).graceEndsAt?.getTime()).toBe(o.pastDueSince!.getTime() + 7 * 864e5);

    // Day 6: still within grace
    const since = o.pastDueSince!.getTime();
    expect(await enforceBillingGrace(ctx.orgId, new Date(since + 6 * 864e5))).toBe(0);
    expect((await org(ctx.orgId)).plan).toBe("pro");
    // Day 8: grace over → Free (projects untouched)
    const p = await createProject(ctx, { name: "Still here" });
    expect(await enforceBillingGrace(ctx.orgId, new Date(since + 8 * 864e5))).toBe(1);
    o = await org(ctx.orgId);
    expect(o).toMatchObject({ plan: "free", subscriptionPlan: "pro", subscriptionStatus: "past_due" });
    expect((await db.select().from(projects).where(eq(projects.id, p.id)))[0].status).toBe("active");
    // Idempotent
    expect(await enforceBillingGrace(ctx.orgId, new Date(since + 9 * 864e5))).toBe(0);

    // Customer fixes their card → invoice.paid restores Pro and clears the delinquency
    await processStripeEvent(evt("invoice.paid", { id: "in_ok", customer, subscription: subId }));
    o = await org(ctx.orgId);
    expect(o).toMatchObject({ plan: "pro", subscriptionStatus: "active", pastDueSince: null });
  });

  it("invoice events for a different subscription are ignored", async () => {
    const { ctx, customer } = await subscribedTenant();
    await processStripeEvent(evt("invoice.payment_failed", { id: "in_other", customer, subscription: "sub_old_one" }));
    expect(await org(ctx.orgId)).toMatchObject({ plan: "pro", subscriptionStatus: "active", pastDueSince: null });
  });

  it("operator comps are untouched by grace enforcement", async () => {
    const ctx = await makeTenant({ plan: "business" });
    await db.update(organizations).set({ planSource: "operator" }).where(eq(organizations.id, ctx.orgId));
    await enforceBillingGrace(undefined, new Date(Date.now() + 365 * 864e5));
    expect((await org(ctx.orgId)).plan).toBe("business");
  });
});

describe("review fixes: duplicate checkouts, re-fetch, trials, comps", () => {
  const auditsOf = async (orgId: string, action: string) => db.select().from(auditEvents).where(and(eq(auditEvents.orgId, orgId), eq(auditEvents.action, action)));

  it("a second completed checkout never re-points the org; the newer subscription is cancelled via the API", async () => {
    const { ctx, customer, subId } = await subscribedTenant();
    subscriptions.sub_dup = sub({ id: "sub_dup", customer, price: "price_biz_m", orgId: ctx.orgId });
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const r = await processStripeEvent(evt("checkout.session.completed", { id: "cs_dup", mode: "subscription", customer, subscription: "sub_dup", client_reference_id: ctx.orgId }));
    err.mockRestore();
    expect(r).toMatchObject({ duplicate: false, orgId: ctx.orgId });
    expect(await org(ctx.orgId)).toMatchObject({ stripeSubscriptionId: subId, plan: "pro" });
    expect(calls.some((c) => c.method === "DELETE" && c.url.endsWith("/v1/subscriptions/sub_dup"))).toBe(true);
    expect((subscriptions.sub_dup as { status: string }).status).toBe("canceled");
    expect(await auditsOf(ctx.orgId, "billing.duplicate_subscription")).toHaveLength(1);
    expect(await auditsOf(ctx.orgId, "billing.duplicate_subscription_canceled")).toHaveLength(1);
    // The duplicate's own subscription events can't take over either
    await processStripeEvent(evt("customer.subscription.created", subscriptions.sub_dup as Record<string, unknown>));
    expect((await org(ctx.orgId)).stripeSubscriptionId).toBe(subId);
  });

  it("flags the duplicate for manual review when the cancel fails", async () => {
    const { ctx, customer, subId } = await subscribedTenant();
    subscriptions.sub_dup2 = sub({ id: "sub_dup2", customer, orgId: ctx.orgId });
    cancelFails = true;
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await processStripeEvent(evt("checkout.session.completed", { id: "cs_dup2", mode: "subscription", customer, subscription: "sub_dup2", client_reference_id: ctx.orgId }));
    err.mockRestore();
    expect((await org(ctx.orgId)).stripeSubscriptionId).toBe(subId);
    const review = await auditsOf(ctx.orgId, "billing.duplicate_subscription_review");
    expect(review).toHaveLength(1);
    expect(review[0].metadata).toMatchObject({ needsManualReview: true, subscriptionId: "sub_dup2" });
  });

  it("checkout is refused when Stripe already has a live subscription we haven't synced, or the last session just completed", async () => {
    const ctx = await makeTenant({ plan: "free" });
    await createCheckoutSession(ctx, { plan: "pro" });
    const customer = (await org(ctx.orgId)).stripeCustomerId!;
    checkoutSessions.cs_test_1 = "complete";
    await expect(createCheckoutSession(ctx, { plan: "pro" })).rejects.toThrow(/previous checkout just completed/);
    subscriptions.sub_unsynced = sub({ id: "sub_unsynced", customer, status: "trialing" });
    calls = [];
    await expect(createCheckoutSession(ctx, { plan: "pro" })).rejects.toThrow(/already have a subscription/);
    expect(calls.some((c) => c.url.endsWith("/v1/checkout/sessions"))).toBe(false);
  });

  it("subscription events apply Stripe's current state, not the (possibly stale) payload", async () => {
    const { ctx, customer, subId } = await subscribedTenant();
    // Stripe says canceled now; a late "updated: active on Business" event arrives
    subscriptions[subId] = sub({ id: subId, customer, status: "canceled", price: "price_pro_m" });
    await processStripeEvent(evt("customer.subscription.updated", sub({ id: subId, customer, price: "price_biz_m" })));
    expect(await org(ctx.orgId)).toMatchObject({ plan: "free", subscriptionStatus: "canceled", subscriptionPlan: "pro" });
    expect(calls.some((c) => c.method === "GET" && c.url.endsWith(`/v1/subscriptions/${subId}`))).toBe(true);
  });

  it("a transient Stripe failure while re-fetching makes the event retryable (not recorded)", async () => {
    const { ctx, customer, subId } = await subscribedTenant();
    subscriptions[subId] = sub({ id: subId, customer, price: "price_biz_m" });
    const e = evt("customer.subscription.updated", sub({ id: subId, customer, price: "price_biz_m" }));
    failNext = true;
    await expect(processStripeEvent(e)).rejects.toThrow();
    expect(await db.select().from(billingEvents).where(eq(billingEvents.id, e.id))).toHaveLength(0);
    await processStripeEvent(e);
    expect((await org(ctx.orgId)).plan).toBe("business");
  });

  it("free trial only on the org's first subscription", async () => {
    process.env.STRIPE_TRIAL_DAYS = "14";
    try {
      const fresh = await makeTenant({ plan: "free" });
      expect((await billingOverview(fresh)).trialDays).toBe(14);
      await createCheckoutSession(fresh, { plan: "pro" });
      expect(calls.at(-1)!.body.get("subscription_data[trial_period_days]")).toBe("14");

      const { ctx, customer, subId } = await subscribedTenant();
      expect((await org(ctx.orgId)).firstSubscribedAt).not.toBeNull();
      await processStripeEvent(evt("customer.subscription.deleted", sub({ id: subId, customer, status: "canceled" })));
      subscriptions = {};
      const free = { ...ctx, plan: "free" as const };
      expect((await billingOverview(free)).trialDays).toBe(0);
      await createCheckoutSession(free, { plan: "pro" });
      expect(calls.at(-1)!.body.has("subscription_data[trial_period_days]")).toBe(false);
    } finally {
      delete process.env.STRIPE_TRIAL_DAYS;
    }
  });

  it("comped (operator) orgs can't start checkout until the operator sets them back to Free", async () => {
    const ctx = await makeTenant({ plan: "business" });
    await db.update(organizations).set({ planSource: "operator" }).where(eq(organizations.id, ctx.orgId));
    await expect(createCheckoutSession(ctx, { plan: "pro" })).rejects.toThrow(/complimentary/);
    expect(calls).toHaveLength(0);
    expect((await billingOverview(ctx)).complimentary).toBe(true);
    await db.update(organizations).set({ plan: "free" }).where(eq(organizations.id, ctx.orgId));
    const free = { ...ctx, plan: "free" as const };
    expect((await billingOverview(free)).complimentary).toBe(false);
    await createCheckoutSession(free, { plan: "pro" });
  });
});
