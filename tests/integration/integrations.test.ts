import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { and, eq, inArray, lte } from "drizzle-orm";
import { makeTenant } from "../helpers/ctx";
import { createMockProviders as createMockRaw } from "../e2e/mock-integrations.mjs";
import { db } from "@/server/db";
import { auditEvents, calendarFeeds, customers, integrationConnections, integrationSyncLog, invoicePayments, invoices, jobs, memberships, notifications, pushDevices, scheduleEventAssignees, scheduleEventSync, users } from "@/server/db/schema";
import { removeMember } from "@/server/services/team";
import { createFeed, feedCalendar } from "@/server/services/calendar-feed";
import type { OrgContext } from "@/server/context";
import type { Role } from "@/lib/contracts/domain";
import { createCustomer, createProject } from "@/server/services/projects";
import { createInvoice, markInvoiceSent, recordPayment, removePayment, voidInvoice } from "@/server/services/invoices";
import { createEvent, deleteEvent, setEventStatus, updateEvent } from "@/server/services/schedule";
import {
  checkState, completeGoogleConnect, completeQboConnect, disconnect, integrationsOverview, invoiceSyncStatus, retryInvoiceSync, saveQboSettings, startConnect, syncNow,
} from "@/server/services/integrations";
import { accessTokenFor, findConnection, storeConnection } from "@/server/integrations/connections";
import { qboConfig, refreshQbo } from "@/server/integrations/quickbooks/client";
import { queueQboSync, runQboJob, type QboJobPayload } from "@/server/integrations/quickbooks/sync";
import { runGcalJob, type GcalJobPayload } from "@/server/integrations/google/sync";
import { decryptToken, tokenAad } from "@/server/integrations/crypto";

/** Fixtures only — fetch is stubbed; nothing reaches Intuit or Google. */
const ENV: Record<string, string> = {
  QUICKBOOKS_ENABLED: "true",
  QBO_CLIENT_ID: "ABtestclientid",
  QBO_CLIENT_SECRET: "test-qbo-secret",
  QBO_ENVIRONMENT: "sandbox",
  GOOGLE_CALENDAR_ENABLED: "true",
  GOOGLE_CLIENT_ID: "test-client.apps.googleusercontent.com",
  GOOGLE_CLIENT_SECRET: "test-google-secret",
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

/* eslint-disable @typescript-eslint/no-explicit-any -- the mock is plain JS shared with the e2e suite */
type Mock = { state: any; handle: (m: string, u: string, h: Record<string, string>, b: string) => { status: number; headers: Record<string, string>; body: string }; liveEvents: (calId: string) => any[] };
/* eslint-enable @typescript-eslint/no-explicit-any */
const createMockProviders = createMockRaw as unknown as () => Mock;
let mock: Mock;
/** Optional per-test interceptor: return a Response to short-circuit, or undefined to pass through. */
let intercept: ((method: string, url: string, run: () => Response) => Response | undefined) | null = null;

beforeEach(() => {
  mock = createMockProviders();
  intercept = null;
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    const body = typeof init.body === "string" ? init.body : init.body ? String(init.body) : "";
    const run = () => {
      const r = mock.handle(method, String(url), (init.headers ?? {}) as Record<string, string>, body);
      return new Response(r.status === 204 || r.status === 302 ? null : r.body || null, { status: r.status, headers: r.headers });
    };
    return (intercept && intercept(method, String(url), run)) ?? run();
  }));
});
afterEach(() => vi.unstubAllGlobals());

async function joinAs(owner: OrgContext, role: Role): Promise<OrgContext> {
  const tag = randomUUID().slice(0, 8);
  const [u] = await db.insert(users).values({ email: `int-${tag}@example.test`, name: `${role} ${tag}`, passwordHash: "x" }).returning();
  await db.insert(memberships).values({ orgId: owner.orgId, userId: u.id, role });
  return { orgId: owner.orgId, userId: u.id, role, plan: owner.plan };
}

/** Runs this org's queued integration jobs that are due (the real worker would). */
async function drain(orgId: string) {
  for (let i = 0; i < 25; i++) {
    const due = await db.select().from(jobs).where(and(eq(jobs.orgId, orgId), eq(jobs.status, "queued"), inArray(jobs.type, ["qbo.sync", "gcal.sync"]), lte(jobs.runAt, new Date())));
    if (!due.length) return;
    for (const j of due) {
      await db.update(jobs).set({ status: "done" }).where(eq(jobs.id, j.id));
      if (j.type === "qbo.sync") await runQboJob(j.payload as QboJobPayload);
      else await runGcalJob(j.payload as GcalJobPayload);
    }
  }
}

const qboCalls = (pred: (c: { method: string; path: string; query: Record<string, string> }) => boolean) => mock.state.calls.filter(pred);
const invoicePosts = () => qboCalls((c) => c.method === "POST" && c.path.endsWith("/invoice"));

/** Pro org with a customer, a sent-able invoice ($250.25 + 2.5 lf × $100.10 = 500.50) and QuickBooks connected + configured. */
async function qboSetup(o: { configure?: boolean; plan?: "pro" | "business" } = {}) {
  const ctx = await makeTenant({ plan: o.plan ?? "pro" });
  const cust = await createCustomer(ctx, { name: "Pat O'Brien", email: "pat@example.com", city: "Springfield", region: "IL" });
  const p = await createProject(ctx, { name: "Oak Lane kitchen", customerId: cust.id });
  const inv = await createInvoice(ctx, p.id, { type: "lines", customLines: [{ description: "Cabinet install", quantity: "2.5", unit: "lf", unitPrice: "100.10", taxable: false }, { description: "Haul-away", quantity: "1", unitPrice: "250.25", taxable: false }] });
  await completeQboConnect(ctx, { code: "test-code-qbo", realmId: mock.state.realmId });
  if (o.configure !== false) await saveQboSettings(ctx, { itemId: "21", taxMode: "send_total", autoSync: true });
  return { ctx, cust, project: p, inv };
}

describe("QuickBooks connect", () => {
  it("stores encrypted tokens, company name and settings; the consent URL carries a verifiable state", async () => {
    const ctx = await makeTenant({ plan: "pro" });
    const { url, cookie } = startConnect(ctx, "quickbooks", "sess-hash");
    const u = new URL(url);
    expect(u.origin + u.pathname).toBe("https://appcenter.intuit.com/connect/oauth2");
    expect(u.searchParams.get("scope")).toBe("com.intuit.quickbooks.accounting");
    expect(u.searchParams.get("redirect_uri")).toBe("https://scope.test/api/integrations/quickbooks/callback");
    expect(u.searchParams.get("client_id")).toBe("ABtestclientid");
    const nonce = cookie.split(".")[0];
    expect(checkState(u.searchParams.get("state"), "quickbooks", ctx, "sess-hash", nonce).ok).toBe(true);
    expect(checkState(u.searchParams.get("state"), "quickbooks", ctx, "other-session", nonce).ok).toBe(false);
    const other = await makeTenant({ plan: "pro" });
    expect(checkState(u.searchParams.get("state"), "quickbooks", other, "sess-hash", nonce).ok).toBe(false);

    await completeQboConnect(ctx, { code: "test-code-1", realmId: mock.state.realmId });
    const c = (await findConnection(ctx.orgId, "quickbooks", null))!;
    expect(c.status).toBe("connected");
    expect(c.externalAccountName).toBe("Sandbox Company_US_1");
    expect(c.environment).toBe("sandbox");
    expect(c.refreshTokenEnc).not.toMatch(/qbo_rt/);
    expect(mock.state.qbo.refreshTokens.has(decryptToken(c.refreshTokenEnc!, tokenAad(c.id, "refresh")))).toBe(true);
    expect((c.settings as Record<string, unknown>).companyCountry).toBe("US");
    const ov = await integrationsOverview(ctx);
    expect(ov.quickbooks?.state).toBe("connected");
    expect(ov.quickbooks?.companyName).toBe("Sandbox Company_US_1");
    // Calls carried minorversion 75 and Basic auth on the token endpoint.
    expect(mock.state.calls.find((x: { path: string }) => x.path.includes("companyinfo"))?.query.minorversion).toBe("75");
    expect(mock.state.calls.find((x: { path: string }) => x.path === "/oauth2/v1/tokens/bearer")?.headers.authorization).toMatch(/^Basic /);
  });

  it("refuses production without approval, needs Pro+, and only owners/admins connect", async () => {
    const owner = await makeTenant({ plan: "pro" });
    process.env.QBO_ENVIRONMENT = "production";
    try {
      expect(() => startConnect(owner, "quickbooks", "s")).toThrow(/isn't switched on/);
      expect((await integrationsOverview(owner)).quickbooks?.state).toBe("off");
    } finally {
      process.env.QBO_ENVIRONMENT = "sandbox";
    }
    const solo = await makeTenant({ plan: "solo" });
    expect(() => startConnect(solo, "quickbooks", "s")).toThrow(/Pro and Business/);
    expect((await integrationsOverview(solo)).quickbooks?.state).toBe("plan");
    const biz = await makeTenant({ plan: "business" });
    const admin = await joinAs(biz, "admin");
    expect(() => startConnect(admin, "quickbooks", "s")).not.toThrow();
    for (const role of ["member", "viewer", "field_tech"] as const) {
      const who = await joinAs(biz, role);
      expect(() => startConnect(who, "quickbooks", "s")).toThrow(/owners and admins/);
    }
    // Field techs never see the QuickBooks card (money); everyone sees Google Calendar.
    const tech = await joinAs(biz, "field_tech");
    const ov = await integrationsOverview(tech);
    expect(ov.quickbooks).toBeNull();
    expect(ov.google.canConnect).toBe(true);
    expect((await integrationsOverview(await joinAs(biz, "viewer"))).quickbooks?.canManage).toBe(false);
  });
});

describe("token refresh", () => {
  it("refreshes once under the lock when two jobs race (rotated refresh token is never replayed)", async () => {
    const { ctx } = await qboSetup({ configure: false });
    const c = (await findConnection(ctx.orgId, "quickbooks", null))!;
    await db.update(integrationConnections).set({ accessTokenExpiresAt: new Date(Date.now() - 1000) }).where(eq(integrationConnections.id, c.id));
    const before = mock.state.qbo.tokenCalls;
    const cfg = qboConfig();
    const [a, b, d] = await Promise.all([accessTokenFor(c, refreshQbo(cfg)), accessTokenFor(c, refreshQbo(cfg)), accessTokenFor(c, refreshQbo(cfg))]);
    expect(mock.state.qbo.tokenCalls - before).toBe(1);
    expect(a).toBe(b);
    expect(b).toBe(d);
    const after = (await findConnection(ctx.orgId, "quickbooks", null))!;
    expect(after.accessTokenExpiresAt!.getTime()).toBeGreaterThan(Date.now() + 50 * 60e3);
    // The new (rotated) refresh token was stored.
    expect(mock.state.qbo.refreshTokens.has(decryptToken(after.refreshTokenEnc!, tokenAad(after.id, "refresh")))).toBe(true);
  });

  it("a 401 from the API forces one refresh and retries; a rejected refresh token marks the connection for reconnecting", async () => {
    const { ctx, inv } = await qboSetup();
    mock.state.qbo.accessTokens.clear(); // every issued access token is now invalid at "Intuit"
    const before = mock.state.qbo.tokenCalls;
    await markInvoiceSent(ctx, inv.id);
    await drain(ctx.orgId);
    expect(mock.state.qbo.tokenCalls - before).toBe(1);
    expect((await db.select().from(invoices).where(eq(invoices.id, inv.id)))[0].externalId).toBeTruthy();

    mock.state.qbo.accessTokens.clear();
    mock.state.qbo.refreshTokens.clear(); // refresh token revoked at Intuit
    await syncNow(ctx, "quickbooks");
    await db.update(invoices).set({ notes: "Changed", updatedAt: new Date(Date.now() + 1000) }).where(eq(invoices.id, inv.id));
    await drain(ctx.orgId);
    const c = (await findConnection(ctx.orgId, "quickbooks", null))!;
    expect(c.status).toBe("needs_reauth");
    expect(c.refreshTokenEnc).toBeNull();
    expect((await integrationsOverview(ctx)).quickbooks?.state).toBe("needs_reauth");
    const [n] = await db.select().from(notifications).where(and(eq(notifications.orgId, ctx.orgId), eq(notifications.kind, "integration.reauth")));
    expect(n?.title).toMatch(/QuickBooks needs to be reconnected/);
  });
});

describe("QuickBooks push", () => {
  it("sending an invoice creates the customer (matched first) and the invoice with exact amounts, idempotently", async () => {
    const { ctx, cust, inv } = await qboSetup();
    await markInvoiceSent(ctx, inv.id);
    await drain(ctx.orgId);
    expect(mock.state.qbo.customers).toHaveLength(1);
    expect(mock.state.qbo.customers[0].DisplayName).toBe("Pat O'Brien");
    const q = mock.state.qbo.invoices;
    expect(q).toHaveLength(1);
    expect(q[0].DocNumber).toBe(inv.number);
    expect(q[0].TotalAmt).toBe(500.5);
    const raw = invoicePosts()[0];
    expect(raw.query.requestid).toMatch(/^pw-[0-9a-f]{44}$/);
    expect(raw.query.minorversion).toBe("75");
    const sent = mock.state.calls.filter((c: { path: string; method: string }) => c.method === "POST" && c.path.endsWith("/invoice"))[0] as { body: string };
    expect(sent.body).toContain('"Amount":250.25');
    expect(sent.body).toContain('"Qty":2.5,"UnitPrice":100.1');
    expect(sent.body).toContain('"ItemRef":{"value":"21"}');
    const [row] = await db.select().from(invoices).where(eq(invoices.id, inv.id));
    expect(row.externalProvider).toBe("quickbooks");
    expect(row.externalId).toBe(q[0].Id);
    expect(row.externalSyncToken).toBe("0");
    const [c] = await db.select().from(customers).where(eq(customers.id, cust.id));
    expect(c.externalId).toBe(mock.state.qbo.customers[0].Id);
    expect((await invoiceSyncStatus(ctx, inv.id))?.state).toBe("synced");

    // Sync now again: nothing changed → no second invoice, no update.
    await syncNow(ctx, "quickbooks");
    await drain(ctx.orgId);
    expect(mock.state.qbo.invoices).toHaveLength(1);
    expect(invoicePosts()).toHaveLength(1);
  });

  it("matches an existing QuickBooks customer by display name instead of creating one", async () => {
    const { ctx, inv } = await qboSetup();
    mock.state.qbo.customers.push({ Id: "77", DisplayName: "Pat O'Brien", SyncToken: "3" });
    await markInvoiceSent(ctx, inv.id);
    await drain(ctx.orgId);
    expect(mock.state.qbo.customers).toHaveLength(1);
    expect(mock.state.qbo.invoices[0].CustomerRef.value).toBe("77");
    const log = await db.select().from(integrationSyncLog).where(and(eq(integrationSyncLog.orgId, ctx.orgId), eq(integrationSyncLog.entityType, "customer")));
    expect(log[0].action).toBe("match");
  });

  it("a retried create after a lost response doesn't duplicate (requestid replay)", async () => {
    const { ctx, inv } = await qboSetup();
    let lost = false;
    intercept = (method, url, run) => {
      if (!lost && method === "POST" && /\/invoice\?/.test(url) && !url.includes("operation=")) {
        lost = true;
        run(); // Intuit created it…
        return new Response("upstream timeout", { status: 503 }); // …but we never saw the answer
      }
      return undefined;
    };
    await markInvoiceSent(ctx, inv.id);
    await drain(ctx.orgId);
    const [log] = await db.select().from(integrationSyncLog).where(and(eq(integrationSyncLog.orgId, ctx.orgId), eq(integrationSyncLog.entityType, "invoice")));
    expect(log.status).toBe("retrying");
    expect((await invoiceSyncStatus(ctx, inv.id))?.state).toBe("pending");
    // Run the queued retry now (it is scheduled ~30 s out).
    const [retry] = await db.select().from(jobs).where(and(eq(jobs.orgId, ctx.orgId), eq(jobs.type, "qbo.sync"), eq(jobs.status, "queued")));
    expect((retry.payload as QboJobPayload).attempt).toBe(2);
    expect(retry.runAt.getTime()).toBeGreaterThan(Date.now() + 15_000);
    await runQboJob(retry.payload as QboJobPayload);
    expect(mock.state.qbo.invoices).toHaveLength(1);
    const ids = invoicePosts().map((c: { query: Record<string, string> }) => c.query.requestid);
    expect(ids).toHaveLength(2);
    expect(ids[0]).toBe(ids[1]);
    expect((await db.select().from(invoices).where(eq(invoices.id, inv.id)))[0].externalId).toBe(mock.state.qbo.invoices[0].Id);
  });

  it("429 is retried after Retry-After with backoff, then succeeds", async () => {
    const { ctx, inv } = await qboSetup();
    mock.state.failNext.push({ match: (c: { method: string; path: string }) => c.method === "POST" && c.path.endsWith("/invoice"), status: 429, headers: { "retry-after": "7" }, body: { fault: { error: [{ message: "ThrottleExceeded", code: "003001" }] } } });
    await markInvoiceSent(ctx, inv.id);
    await drain(ctx.orgId);
    const [log] = await db.select().from(integrationSyncLog).where(and(eq(integrationSyncLog.orgId, ctx.orgId), eq(integrationSyncLog.entityType, "invoice")));
    expect(log.status).toBe("retrying");
    expect(log.error).toMatch(/rate limited/);
    const wait = log.nextAttemptAt!.getTime() - Date.now();
    expect(wait).toBeGreaterThan(5_000);
    expect(wait).toBeLessThan(9_000);
    const [retry] = await db.select().from(jobs).where(and(eq(jobs.orgId, ctx.orgId), eq(jobs.type, "qbo.sync"), eq(jobs.status, "queued")));
    await runQboJob(retry.payload as QboJobPayload);
    expect(mock.state.qbo.invoices).toHaveLength(1);
    const logs = await db.select().from(integrationSyncLog).where(and(eq(integrationSyncLog.orgId, ctx.orgId), eq(integrationSyncLog.entityType, "invoice")));
    expect(logs.map((l) => `${l.attempt}:${l.status}`).sort()).toEqual(["1:retrying", "2:success"]);
  });

  it("gives up after the last attempt and records a final failure", async () => {
    const { ctx, inv } = await qboSetup();
    await markInvoiceSent(ctx, inv.id);
    await db.update(jobs).set({ status: "done" }).where(and(eq(jobs.orgId, ctx.orgId), eq(jobs.type, "qbo.sync")));
    mock.state.failNext.push({ match: "/invoice", status: 503 });
    await runQboJob({ orgId: ctx.orgId, kind: "invoice", id: inv.id, attempt: 6 });
    expect((await invoiceSyncStatus(ctx, inv.id))?.state).toBe("failed");
    expect(await db.select().from(jobs).where(and(eq(jobs.orgId, ctx.orgId), eq(jobs.type, "qbo.sync"), eq(jobs.status, "queued")))).toHaveLength(0);
  });

  it("an edited and re-sent invoice is updated with the current SyncToken; a stale token is re-read once", async () => {
    const { ctx, inv } = await qboSetup();
    await markInvoiceSent(ctx, inv.id);
    await drain(ctx.orgId);
    const q = mock.state.qbo.invoices[0];
    q.SyncToken = "4"; // edited by the accountant in QuickBooks meanwhile
    await db.update(invoices).set({ notes: "Updated note", updatedAt: new Date() }).where(eq(invoices.id, inv.id));
    await retryInvoiceSync(ctx, inv.id);
    await drain(ctx.orgId);
    expect(mock.state.qbo.invoices).toHaveLength(1);
    expect(q.SyncToken).toBe("5");
    expect(q.CustomerMemo.value).toContain("Updated note");
    expect((await db.select().from(invoices).where(eq(invoices.id, inv.id)))[0].externalSyncToken).toBe("5");
  });

  it("payments are applied to the QBO invoice; a removed payment is voided; a void invoice is voided (never deleted)", async () => {
    const { ctx, inv } = await qboSetup();
    await markInvoiceSent(ctx, inv.id);
    const { payment } = await recordPayment(ctx, inv.id, { amount: "200.50", method: "check", receivedOn: "2026-12-01", reference: "Check 4417" });
    await drain(ctx.orgId);
    expect(mock.state.qbo.payments).toHaveLength(1);
    const qp = mock.state.qbo.payments[0];
    expect(qp.TotalAmt).toBe(200.5);
    expect(qp.Line[0].LinkedTxn[0]).toEqual({ TxnId: mock.state.qbo.invoices[0].Id, TxnType: "Invoice" });
    const payPost = mock.state.calls.find((c: { method: string; path: string }) => c.method === "POST" && c.path.endsWith("/payment")) as { body: string };
    expect(payPost.body).toContain('"TotalAmt":200.50');
    expect((await db.select().from(invoicePayments).where(eq(invoicePayments.id, payment.id)))[0].externalId).toBe(qp.Id);

    await removePayment(ctx, payment.id, "Bounced check");
    await drain(ctx.orgId);
    expect(qp.voided).toBe(true);

    await voidInvoice(ctx, inv.id, "Billed twice");
    await drain(ctx.orgId);
    expect(mock.state.qbo.invoices[0].voided).toBe(true);
    expect(mock.state.calls.some((c: { method: string }) => c.method === "DELETE")).toBe(false);
    expect((await db.select().from(invoices).where(eq(invoices.id, inv.id)))[0].externalSyncHash).toBe("void");
  });

  it("a payment on an invoice that isn't in QuickBooks yet pushes the invoice first", async () => {
    const { ctx, inv } = await qboSetup();
    await saveQboSettings(ctx, { itemId: "21", taxMode: "send_total", autoSync: false }); // no auto-sync
    await markInvoiceSent(ctx, inv.id);
    const { payment } = await recordPayment(ctx, inv.id, { amount: "100", method: "cash", receivedOn: "2026-12-01" });
    expect(await db.select().from(jobs).where(and(eq(jobs.orgId, ctx.orgId), eq(jobs.type, "qbo.sync"), eq(jobs.status, "queued")))).toHaveLength(0);
    await runQboJob({ orgId: ctx.orgId, kind: "payment", id: payment.id });
    expect(mock.state.qbo.invoices).toHaveLength(1);
    expect(mock.state.qbo.payments).toHaveLength(1);
  });

  it("without a chosen item the sync fails with an actionable message, notifies admins, and can be retried", async () => {
    const { ctx, inv } = await qboSetup({ configure: false });
    await markInvoiceSent(ctx, inv.id);
    await drain(ctx.orgId);
    const st = await invoiceSyncStatus(ctx, inv.id);
    expect(st?.state).toBe("failed");
    expect(st?.error).toMatch(/Choose the QuickBooks product\/service/);
    const [n] = await db.select().from(notifications).where(and(eq(notifications.orgId, ctx.orgId), eq(notifications.kind, "integration.sync_failed")));
    expect(n?.link).toBe(`/app/invoices/${inv.id}`);
    await saveQboSettings(ctx, { itemId: "1", taxMode: "send_total", autoSync: true });
    await retryInvoiceSync(ctx, inv.id);
    await drain(ctx.orgId);
    expect((await invoiceSyncStatus(ctx, inv.id))?.state).toBe("synced");
    await expect(saveQboSettings(ctx, { itemId: "11", taxMode: "send_total", autoSync: true })).rejects.toThrow(/isn't in QuickBooks/); // inventory item
  });

  it("disconnect revokes the refresh token at Intuit, clears tokens and stops syncing", async () => {
    const { ctx, inv } = await qboSetup();
    const c = (await findConnection(ctx.orgId, "quickbooks", null))!;
    const rt = decryptToken(c.refreshTokenEnc!, tokenAad(c.id, "refresh"));
    await expect(disconnect(await joinAs(ctx, "member"), "quickbooks")).rejects.toThrow(/owners and admins/);
    expect(await disconnect(ctx, "quickbooks")).toEqual({ revoked: true });
    expect(mock.state.qbo.revoked).toEqual([rt]);
    const after = (await findConnection(ctx.orgId, "quickbooks", null))!;
    expect(after.status).toBe("disconnected");
    expect(after.accessTokenEnc).toBeNull();
    expect(after.refreshTokenEnc).toBeNull();
    expect(await queueQboSync(ctx.orgId, "invoice", inv.id)).toBe(false);
    expect(await invoiceSyncStatus(ctx, inv.id)).toBeNull();
    const [a] = await db.select().from(auditEvents).where(and(eq(auditEvents.orgId, ctx.orgId), eq(auditEvents.action, "integration.disconnect")));
    expect(a.metadata).toMatchObject({ provider: "quickbooks", revoked: true });
  });

  it("tenant isolation and roles on invoice sync", async () => {
    const { ctx, inv } = await qboSetup();
    const other = await makeTenant({ plan: "pro" });
    await storeConnection({ orgId: other.orgId, provider: "quickbooks", userId: null, connectedBy: other.userId, tokens: { accessToken: "a", refreshToken: "r", expiresInSec: 3600 }, externalAccountId: "1", externalAccountName: "Other" });
    await expect(retryInvoiceSync(other, inv.id)).rejects.toThrow(/not found/i);
    await expect(invoiceSyncStatus(other, inv.id)).rejects.toThrow(/not found/i);
    expect((await integrationsOverview(other)).quickbooks?.companyName).toBe("Other");
    expect((await integrationsOverview(other)).quickbooks?.log).toEqual([]);
    await expect(retryInvoiceSync(await joinAs(ctx, "viewer"), inv.id)).rejects.toThrow(/permission/);
    await expect(syncNow(await joinAs(ctx, "member"), "quickbooks")).rejects.toThrow(/permission/);
    expect(await invoiceSyncStatus(await joinAs(ctx, "field_tech"), inv.id)).toBeNull();
    await markInvoiceSent(ctx, inv.id);
    await expect(retryInvoiceSync(await joinAs(ctx, "member"), inv.id)).resolves.toBeUndefined();
    // Other org's jobs never touch this org's invoice.
    await runQboJob({ orgId: other.orgId, kind: "invoice", id: inv.id });
    const otherLog = await db.select().from(integrationSyncLog).where(eq(integrationSyncLog.orgId, other.orgId));
    expect(otherLog.every((l) => l.status === "skipped")).toBe(true);
  });

  it("switching to another QuickBooks company drops the old mappings", async () => {
    const { ctx, inv } = await qboSetup();
    await markInvoiceSent(ctx, inv.id);
    await drain(ctx.orgId);
    expect((await db.select().from(invoices).where(eq(invoices.id, inv.id)))[0].externalId).toBeTruthy();
    mock.state.realmId = "1234500000";
    await completeQboConnect(ctx, { code: "test-code-2", realmId: "1234500000" });
    expect((await db.select().from(invoices).where(eq(invoices.id, inv.id)))[0].externalId).toBeNull();
    expect((await findConnection(ctx.orgId, "quickbooks", null))!.settings).toMatchObject({ itemId: null });
  });
});

describe("Google Calendar", () => {
  async function gSetup(role: Role = "owner") {
    const owner = await makeTenant({ plan: "business" });
    const me = role === "owner" ? owner : await joinAs(owner, role);
    const tz = "America/Chicago";
    const p = await createProject(owner, { name: "Kessler kitchen" });
    const { events } = await createEvent(owner, { type: "site_visit", projectId: p.id, date: "2031-03-14", startTime: "09:00", durationMinutes: 90, assigneeIds: [me.userId], timeZone: tz, location: "14 Oak Lane" });
    return { owner, me, project: p, event: events[0] };
  }

  it("connect: separate consent (calendar.app.created + PKCE + offline), backfill creates the calendar and pushes assigned events", async () => {
    const { me, event } = await gSetup("field_tech");
    const { url, cookie } = startConnect(me, "google_calendar", "sess");
    const u = new URL(url);
    expect(u.searchParams.get("scope")).toBe("openid email https://www.googleapis.com/auth/calendar.app.created");
    expect(u.searchParams.get("include_granted_scopes")).toBe("true");
    expect(u.searchParams.get("access_type")).toBe("offline");
    expect(u.searchParams.get("code_challenge_method")).toBe("S256");
    expect(u.searchParams.get("redirect_uri")).toBe("https://scope.test/api/integrations/google-calendar/callback");
    expect(cookie.split(".")[1].length).toBeGreaterThan(40); // PKCE verifier

    expect(await completeGoogleConnect(me, { code: "test-code-g", verifier: "v".repeat(50) })).toEqual({ email: "crew.member@gmail.test" });
    await drain(me.orgId);
    const c = (await findConnection(me.orgId, "google_calendar", me.userId))!;
    const calId = (c.settings as { calendarId: string }).calendarId;
    expect(calId).toMatch(/@group.calendar.google.com$/);
    const cal = mock.state.google.calendars.get(calId);
    expect(cal.summary).toMatch(/^Paporwerk Scope · /);
    expect(cal.timeZone).toBe("America/Chicago");
    const evs = mock.liveEvents(calId);
    expect(evs).toHaveLength(1);
    expect(evs[0].id).toBe(event.id.replace(/-/g, ""));
    expect(evs[0].start).toEqual({ dateTime: "2031-03-14T09:00:00-05:00", timeZone: "America/Chicago" });
    expect(evs[0].location).toBe("14 Oak Lane");
    const [map] = await db.select().from(scheduleEventSync).where(eq(scheduleEventSync.eventId, event.id));
    expect(map).toMatchObject({ userId: me.userId, externalProvider: "google", externalCalendarId: calId, syncedSequence: event.sequence });
    expect(map.externalEtag).toBeTruthy();
    expect((await integrationsOverview(me)).google).toMatchObject({ state: "connected", accountEmail: "crew.member@gmail.test" });
  });

  it("edits update with If-Match, cancel deletes, reopen re-adds, reassign removes, delete removes", async () => {
    const { owner, me, event, project } = await gSetup();
    await completeGoogleConnect(me, { code: "test-code-g", verifier: "v".repeat(50) });
    await drain(me.orgId);
    const calId = ((await findConnection(me.orgId, "google_calendar", me.userId))!.settings as { calendarId: string }).calendarId;
    const gid = event.id.replace(/-/g, "");
    const [m0] = await db.select().from(scheduleEventSync).where(eq(scheduleEventSync.eventId, event.id));

    await updateEvent(owner, event.id, { type: "site_visit", projectId: project.id, title: "Final walkthrough", date: "2031-03-15", startTime: "13:30", durationMinutes: 60, assigneeIds: [me.userId], location: "14 Oak Lane" });
    await drain(me.orgId);
    const put = mock.state.calls.filter((c: { method: string }) => c.method === "PUT").pop() as { headers: Record<string, string> };
    expect(put.headers["if-match"]).toBe(m0.externalEtag);
    const ev = mock.liveEvents(calId)[0];
    expect(ev.summary).toBe("Final walkthrough");
    expect(ev.start.dateTime).toBe("2031-03-15T13:30:00-05:00");

    await setEventStatus(owner, event.id, "cancelled");
    await drain(me.orgId);
    expect(mock.liveEvents(calId)).toHaveLength(0);
    expect(await db.select().from(scheduleEventSync).where(eq(scheduleEventSync.eventId, event.id))).toHaveLength(0);

    await setEventStatus(owner, event.id, "scheduled");
    await drain(me.orgId);
    expect(mock.liveEvents(calId)).toHaveLength(1); // restored (PUT onto the cancelled id after the 409)

    const other = await joinAs(owner, "member");
    await updateEvent(owner, event.id, { type: "site_visit", projectId: project.id, title: "Final walkthrough", date: "2031-03-15", startTime: "13:30", durationMinutes: 60, assigneeIds: [other.userId], location: "14 Oak Lane" });
    await drain(me.orgId);
    expect(mock.liveEvents(calId)).toHaveLength(0);

    await updateEvent(owner, event.id, { type: "site_visit", projectId: project.id, title: "Final walkthrough", date: "2031-03-15", startTime: "13:30", durationMinutes: 60, assigneeIds: [me.userId], location: "14 Oak Lane" });
    await drain(me.orgId);
    expect(mock.liveEvents(calId).map((e: { id: string }) => e.id)).toEqual([gid]);
    await deleteEvent(owner, event.id);
    await drain(me.orgId);
    expect(mock.liveEvents(calId)).toHaveLength(0);
  });

  it("an event edited in Google (etag changed) is overwritten and noted; a deleted calendar is re-created", async () => {
    const { owner, me, event, project } = await gSetup();
    await completeGoogleConnect(me, { code: "test-code-g", verifier: "v".repeat(50) });
    await drain(me.orgId);
    const calId = ((await findConnection(me.orgId, "google_calendar", me.userId))!.settings as { calendarId: string }).calendarId;
    mock.state.google.calendars.get(calId).events.get(event.id.replace(/-/g, "")).etag = '"edited-in-google"';
    await updateEvent(owner, event.id, { type: "site_visit", projectId: project.id, title: "Moved", date: "2031-03-16", startTime: "08:00", assigneeIds: [me.userId] });
    await drain(me.orgId);
    const [w] = await db.select().from(integrationSyncLog).where(and(eq(integrationSyncLog.orgId, me.orgId), eq(integrationSyncLog.status, "warning")));
    expect(w.error).toMatch(/Overwrote changes/);
    expect(mock.liveEvents(calId)[0].summary).toBe("Moved");

    mock.state.google.calendars.delete(calId); // person deleted the calendar in Google
    await updateEvent(owner, event.id, { type: "site_visit", projectId: project.id, title: "Moved again", date: "2031-03-16", startTime: "09:00", assigneeIds: [me.userId] });
    await drain(me.orgId);
    const newCal = ((await findConnection(me.orgId, "google_calendar", me.userId))!.settings as { calendarId: string }).calendarId;
    expect(newCal).not.toBe(calId);
    expect(mock.liveEvents(newCal)[0].summary).toBe("Moved again");
  });

  it("all-day events and rate limits", async () => {
    const owner = await makeTenant({ plan: "business" });
    await completeGoogleConnect(owner, { code: "test-code-g", verifier: "v".repeat(50) });
    await drain(owner.orgId);
    mock.state.failNext.push({ match: (c: { method: string; path: string }) => c.method === "POST" && c.path.endsWith("/events"), status: 403, body: { error: { code: 403, message: "Rate Limit Exceeded", errors: [{ reason: "rateLimitExceeded" }] } } });
    const { events } = await createEvent(owner, { type: "work_day", date: "2031-03-17", allDay: true, days: 2, assigneeIds: [owner.userId], timeZone: "America/Chicago", reminderMinutes: null });
    await drain(owner.orgId);
    const [l] = await db.select().from(integrationSyncLog).where(and(eq(integrationSyncLog.orgId, owner.orgId), eq(integrationSyncLog.entityId, events[0].id)));
    expect(l.status).toBe("retrying");
    const [retry] = await db.select().from(jobs).where(and(eq(jobs.orgId, owner.orgId), eq(jobs.type, "gcal.sync"), eq(jobs.status, "queued")));
    await runGcalJob(retry.payload as GcalJobPayload);
    const calId = ((await findConnection(owner.orgId, "google_calendar", owner.userId))!.settings as { calendarId: string }).calendarId;
    const ev = mock.liveEvents(calId)[0];
    expect(ev.start).toEqual({ date: "2031-03-17" });
    expect(ev.end).toEqual({ date: "2031-03-19" });
  });

  it("refuses a consent without the calendar permission (and revokes it)", async () => {
    const owner = await makeTenant({ plan: "free" });
    mock.state.google.grantScopes = "openid https://www.googleapis.com/auth/userinfo.email";
    await expect(completeGoogleConnect(owner, { code: "test-code-g", verifier: "v".repeat(50) })).rejects.toThrow(/Calendar access wasn't allowed/);
    expect(mock.state.google.revoked).toHaveLength(1);
    expect(await findConnection(owner.orgId, "google_calendar", owner.userId)).toBeNull();
  });

  it("disconnect revokes at Google and clears tokens; connections are per person and per org", async () => {
    const { owner, me } = await gSetup("viewer");
    await completeGoogleConnect(me, { code: "test-code-g", verifier: "v".repeat(50) });
    expect((await integrationsOverview(owner)).google.state).toBe("not_connected"); // the owner's own card
    const otherOrg = await makeTenant({ plan: "business" });
    expect((await integrationsOverview(otherOrg)).google.state).toBe("not_connected");
    await expect(syncNow(owner, "google_calendar")).rejects.toThrow(/isn't connected/);
    expect(await disconnect(me, "google_calendar")).toEqual({ revoked: true });
    expect(mock.state.google.revoked).toHaveLength(1);
    const c = (await findConnection(me.orgId, "google_calendar", me.userId))!;
    expect(c.status).toBe("disconnected");
    expect(c.refreshTokenEnc).toBeNull();
    expect((await integrationsOverview(me)).google.state).toBe("not_connected");
  });

  const membershipOf = async (c: OrgContext) => (await db.select().from(memberships).where(and(eq(memberships.orgId, c.orgId), eq(memberships.userId, c.userId))))[0];

  it("removing a teammate deletes their Google copies, revokes Google, feeds and push devices, and drops their assignments", async () => {
    const { owner, me, event, project } = await gSetup("field_tech");
    await completeGoogleConnect(me, { code: "test-code-g", verifier: "v".repeat(50) });
    await drain(me.orgId);
    const calId = ((await findConnection(me.orgId, "google_calendar", me.userId))!.settings as { calendarId: string }).calendarId;
    expect(mock.liveEvents(calId)).toHaveLength(1);
    const feed = await createFeed(me, "mine");
    const token = feed.url.split("/").pop()!.replace(/\.ics$/, "");
    await db.insert(pushDevices).values({ orgId: me.orgId, userId: me.userId, platform: "android", token: `tok-${randomUUID()}` });

    await removeMember(owner, (await membershipOf(me)).id);
    expect(await db.select().from(scheduleEventAssignees).where(eq(scheduleEventAssignees.eventId, event.id))).toHaveLength(0);
    expect(await db.select().from(scheduleEventSync).where(eq(scheduleEventSync.userId, me.userId))).toHaveLength(0);
    expect((await db.select().from(calendarFeeds).where(eq(calendarFeeds.userId, me.userId)))[0].revokedAt).not.toBeNull();
    expect((await db.select().from(pushDevices).where(eq(pushDevices.userId, me.userId)))[0]).toMatchObject({ disabledReason: "removed" });

    // Editing the event afterwards works (no stale assignee → no "Team member not found").
    await updateEvent(owner, event.id, { type: "site_visit", projectId: project.id, title: "Client gate code 4411", date: "2031-03-15", startTime: "10:00", assigneeIds: [] });
    await drain(me.orgId);
    expect(mock.liveEvents(calId)).toHaveLength(0); // copy deleted in Google, nothing re-pushed
    expect(mock.state.calls.filter((c: { method: string; path: string }) => c.method === "PUT" || (c.method === "POST" && c.path.endsWith("/events"))).length).toBe(1); // only the original backfill insert
    expect(mock.state.google.revoked).toHaveLength(1);
    const c = (await findConnection(me.orgId, "google_calendar", me.userId))!;
    expect(c.status).toBe("disconnected");
    expect(c.refreshTokenEnc).toBeNull();

    // Re-invited: the old feed URL stays dead.
    await db.insert(memberships).values({ orgId: me.orgId, userId: me.userId, role: "field_tech" });
    expect(await feedCalendar(token)).toBeNull();
  });

  it("with sync switched off, removal clears the stored Google tokens right away", async () => {
    const { owner, me } = await gSetup("member");
    await completeGoogleConnect(me, { code: "test-code-g", verifier: "v".repeat(50) });
    process.env.GOOGLE_CALENDAR_ENABLED = "false";
    try {
      await removeMember(owner, (await membershipOf(me)).id);
    } finally {
      process.env.GOOGLE_CALENDAR_ENABLED = "true";
    }
    const c = (await findConnection(me.orgId, "google_calendar", me.userId))!;
    expect(c).toMatchObject({ status: "disconnected", refreshTokenEnc: null });
  });

  it("event sync never pushes to a connection whose owner is no longer a member", async () => {
    const { owner, me, event } = await gSetup("member");
    await completeGoogleConnect(me, { code: "test-code-g", verifier: "v".repeat(50) });
    await drain(me.orgId);
    const calls = mock.state.calls.length;
    await db.delete(memberships).where(and(eq(memberships.orgId, owner.orgId), eq(memberships.userId, me.userId))); // stale assignee row left behind
    await db.update(scheduleEventSync).set({ syncedSequence: -1 }).where(eq(scheduleEventSync.userId, me.userId));
    await runGcalJob({ kind: "event", orgId: owner.orgId, eventId: event.id });
    expect(mock.state.calls.length).toBe(calls);
  });

  it("is off without GOOGLE_CALENDAR_ENABLED", async () => {
    const owner = await makeTenant();
    process.env.GOOGLE_CALENDAR_ENABLED = "false";
    try {
      expect((await integrationsOverview(owner)).google.state).toBe("off");
      expect(() => startConnect(owner, "google_calendar", "s")).toThrow(/isn't switched on/);
    } finally {
      process.env.GOOGLE_CALENDAR_ENABLED = "true";
    }
  });
});
