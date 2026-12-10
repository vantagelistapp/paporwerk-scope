/**
 * E2E: Integrations (QuickBooks Online + Google Calendar) — PRODUCTION build.
 *   npm run build && APP_SECRET=… APP_URL=http://localhost:3100 PORT=3100 npm start &
 *   BASE=http://localhost:3100 node tests/e2e/integrations.mjs
 *
 * Part 1 (the running server at BASE, no integration config): More → Integrations shows both
 * integrations honestly as "not set up".
 * Part 2: this script starts a local MOCK of Intuit + Google (tests/e2e/mock-integrations.mjs) and a
 * SECOND production server (port $PORT2, default 3101, same build) configured with fake credentials
 * and endpoint overrides pointing at the mock (INTEGRATIONS_ALLOW_ENDPOINT_OVERRIDE=true). Nothing
 * ever reaches Intuit or Google. Then, in a real browser:
 *   connect QuickBooks (OAuth round trip through the mock) → send an invoice before choosing an item
 *   → "Sync failed — retry" → choose the QuickBooks item → Retry → "Synced to QuickBooks" (the
 *   mock holds the customer + invoice with exact amounts) → record a payment → pushed and linked;
 *   connect Google Calendar → the assigned visit is backfilled into a new "Paporwerk Scope" calendar
 *   → cancel the visit → it is removed from the calendar; disconnect both (tokens revoked at the mock).
 * Needs DATABASE_URL (default dev DB). Screenshots → $OUT (default /mnt/project-files/paporwerk-scope/features/integrations/).
 */
import { chromium, devices } from "@playwright/test";
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import pg from "pg";
import { startMockServer } from "./mock-integrations.mjs";

const BASE = process.env.BASE ?? "http://localhost:3100";
const PORT2 = Number(process.env.PORT2 ?? 3101);
const BASE2 = `http://localhost:${PORT2}`;
const OUT = process.env.OUT ?? "/mnt/project-files/paporwerk-scope/features/integrations/";
const DB = process.env.DATABASE_URL ?? "postgres://scope:scope@localhost:5432/scope_dev";
fs.mkdirSync(OUT, { recursive: true });
const shot = (name) => path.join(OUT, name);
let server2 = null;
let mock = null;
const cleanup = async () => {
  if (server2 && server2.exitCode === null) {
    try { process.kill(-server2.pid, "SIGTERM"); } catch { /* already gone */ }
  }
  if (mock) await mock.close().catch(() => {});
};
const fail = async (msg) => {
  console.error("FAIL:", msg);
  if (serverLog) console.error("--- configured server log (tail) ---\n" + serverLog.slice(-4000));
  await cleanup();
  process.exit(1);
};
const ok = (msg) => console.log("ok -", msg);
let serverLog = "";
for (const ev of ["uncaughtException", "unhandledRejection"]) {
  process.on(ev, async (e) => {
    console.error(e);
    if (serverLog) console.error("--- configured server log (tail) ---\n" + serverLog.slice(-4000));
    if (mock) console.error("--- mock calls ---\n" + mock.state.calls.map((c) => `${c.method} ${c.path} → ${c.status}`).join("\n"));
    await cleanup();
    process.exit(1);
  });
}
const until = async (what, fn, ms = 20000) => {
  const t = Date.now();
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() - t > ms) await fail(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 400));
  }
};

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH ?? "/opt/pw-browsers/chromium-1243/chrome-linux64/chrome" });
const phone = { ...devices["iPhone 13"], viewport: { width: 390, height: 844 }, timezoneId: "America/Chicago" };
const errors = [];
const watch = (p, tag) => {
  p.on("pageerror", (e) => errors.push(`${tag} pageerror at ${p.url()}: ${e.message.slice(0, 80)}`));
  p.on("console", (m) => m.type() === "error" && !/Failed to load resource/.test(m.text()) && errors.push(`${tag} console: ${m.text()}`));
};

/* ── Part 1: no configuration ── */
const ctx1 = await browser.newContext({ ...phone, baseURL: BASE });
const page = await ctx1.newPage();
watch(page, "owner");
const stamp = Date.now();
const email = `integ-${stamp}@example.test`;
const password = "correct-horse-battery";
await page.goto("/register");
await page.fill("#name", "Dana Field");
await page.fill("#companyName", "Northline Renovation");
await page.fill("#email", email);
await page.fill("#password", password);
await page.check('input[name="accept"]');
await page.click('button[type="submit"]');
await page.waitForURL(/\/app/);
await page.goto("/app/projects/new");
await page.fill("#np-name", "Kessler kitchen refresh");
await page.click('button[type="submit"]');
await page.waitForURL(/\/app\/projects\/[0-9a-f-]{36}/, { timeout: 20000 });
const pid = /\/projects\/([0-9a-f-]{36})/.exec(page.url())[1];
const pool = new pg.Pool({ connectionString: DB });
const orgId = (await pool.query("select org_id from projects where id = $1", [pid])).rows[0].org_id;
const userId = (await pool.query("select id from users where email = $1", [email])).rows[0].id;
execFileSync("npx", ["tsx", "scripts/set-plan.ts", orgId, "pro"], { stdio: "inherit", env: { ...process.env, DATABASE_URL: DB } });

await page.goto("/app/more");
const row = page.getByRole("link", { name: /Integrations/ });
await row.waitFor();
await row.scrollIntoViewIfNeeded();
await page.screenshot({ path: shot("01-more-integrations-row.png") });
await row.click();
await page.waitForURL(/\/app\/more\/integrations/);
await page.getByTestId("qbo-off").waitFor();
await page.getByTestId("gcal-off").waitFor();
if (await page.getByTestId("qbo-connect").count()) await fail("connect button shown while QuickBooks is not configured");
await page.screenshot({ path: shot("02-not-set-up.png"), fullPage: true });
ok("without configuration both integrations say 'not set up' honestly");

/* ── Part 2: mock providers + a configured second server ── */
mock = await startMockServer(0, { companyName: "Sandbox Company_US_1", googleEmail: "dana.field@gmail.test" });
const MOCK = `http://127.0.0.1:${mock.port}`;
server2 = spawn("npx", ["next", "start", "-p", String(PORT2)], {
  detached: true,
  stdio: ["ignore", "pipe", "pipe"],
  env: {
    ...process.env,
    DATABASE_URL: DB,
    APP_URL: BASE2,
    PORT: String(PORT2),
    APP_SECRET: process.env.APP_SECRET ?? "x".repeat(40),
    QUICKBOOKS_ENABLED: "true",
    QBO_CLIENT_ID: "ABfakeE2EclientId",
    QBO_CLIENT_SECRET: "fake-e2e-secret",
    QBO_ENVIRONMENT: "sandbox",
    GOOGLE_CALENDAR_ENABLED: "true",
    GOOGLE_CLIENT_ID: "fake-e2e.apps.googleusercontent.com",
    GOOGLE_CLIENT_SECRET: "fake-e2e-google-secret",
    INTEGRATIONS_ALLOW_ENDPOINT_OVERRIDE: "true",
    QBO_OAUTH_BASE: MOCK,
    QBO_API_BASE: MOCK,
    GOOGLE_OAUTH_BASE: MOCK,
    GOOGLE_CALENDAR_API_BASE: MOCK,
  },
});
server2.stdout.on("data", (d) => (serverLog += d));
server2.stderr.on("data", (d) => (serverLog += d));
await until("second server", async () => (await fetch(`${BASE2}/api/health`).catch(() => null))?.ok, 60000);
ok(`configured server on ${BASE2} talking to mock providers on ${MOCK}`);

const ctx2 = await browser.newContext({ ...phone, baseURL: BASE2 });
const p2 = await ctx2.newPage();
watch(p2, "owner@configured");
await p2.goto("/login");
await p2.fill("#email", email);
await p2.fill("#password", password);
await p2.click('button[type="submit"]');
await p2.waitForURL(/\/app/);
await p2.goto("/app/more/integrations");
await p2.getByTestId("qbo-connect").waitFor();
await p2.getByTestId("gcal-connect").waitFor();
await p2.screenshot({ path: shot("03-ready-to-connect.png"), fullPage: true });

// Customer + draft invoice (data setup via SQL; sending happens in the UI).
const cust = await pool.query("insert into customers (org_id, name, email, city, region) values ($1, 'Pat O''Brien', 'pat@example.com', 'Springfield', 'IL') returning id", [orgId]);
await pool.query("update projects set customer_id = $1 where id = $2", [cust.rows[0].id, pid]);
await pool.query("insert into org_counters (org_id, key, value) values ($1, 'invoice', 1) on conflict (org_id, key) do update set value = 1", [orgId]);
const invRow = await pool.query(
  `insert into invoices (org_id, project_id, customer_id, number, status, billing_type, title, issue_date, terms, due_date, currency, subtotal, tax_total, total, balance_due, bill_to, created_by)
   values ($1, $2, $3, 'INV-0001', 'draft', 'lines', 'Cabinet install', current_date, 'net_15', current_date + 15, 'USD', '1484.50', '0', '1484.50', '1484.50', $4, $5) returning id`,
  [orgId, pid, cust.rows[0].id, JSON.stringify({ name: "Pat O'Brien", email: "pat@example.com", addressLines: ["14 Oak Lane", "Springfield, IL"] }), userId],
);
const invId = invRow.rows[0].id;
await pool.query("insert into invoice_lines (org_id, invoice_id, sort_order, kind, description, quantity, unit, unit_price, amount) values ($1, $2, 0, 'custom', 'Install upper and lower cabinets', '12.5', 'lf', '98.76', '1234.50'), ($1, $2, 1, 'custom', 'Haul-away and site cleanup', '1', null, '250.00', '250.00')", [orgId, invId]);

// Connect QuickBooks: real OAuth redirects through the mock's consent endpoint.
await p2.getByTestId("qbo-connect").click();
await p2.waitForURL(/\/app\/more\/integrations\?connected=quickbooks/, { timeout: 20000 });
await p2.getByTestId("integration-connected-banner").waitFor();
if ((await p2.getByTestId("qbo-company").innerText()).trim() !== "Sandbox Company_US_1") await fail("company name not shown");
await p2.getByTestId("qbo-settings").waitFor();
await p2.screenshot({ path: shot("04-quickbooks-connected-choose-item.png"), fullPage: true });
const conn = (await pool.query("select * from integration_connections where org_id = $1 and provider = 'quickbooks'", [orgId])).rows[0];
if (!conn || conn.status !== "connected" || !conn.refresh_token_enc?.startsWith("v1.") || conn.refresh_token_enc.includes("qbo_rt")) await fail("connection not stored encrypted");
ok("QuickBooks connected through the OAuth round trip (tokens encrypted at rest)");

// Send the invoice BEFORE choosing an item → honest failure on the invoice.
await p2.goto(`/app/invoices/${invId}`);
await p2.getByTestId("invoice-send").click();
await p2.getByTestId("invoice-link").waitFor({ timeout: 15000 });
await until("failed badge", async () => {
  await p2.reload();
  return (await p2.getByTestId("qbo-invoice-sync").getAttribute("data-state").catch(() => null)) === "failed";
});
await p2.getByTestId("qbo-invoice-sync").scrollIntoViewIfNeeded();
await p2.screenshot({ path: shot("05-invoice-sync-failed.png") });
ok("invoice sent before setup → 'Sync failed — retry' with the reason");

// Choose the item, then retry from the invoice.
await p2.goto("/app/more/integrations");
await p2.getByTestId("qbo-item").selectOption({ label: "Remodeling" });
await p2.getByTestId("qbo-settings-save").click();
await p2.getByTestId("qbo-settings-save").getByText("Saved").waitFor({ timeout: 15000 });
await p2.screenshot({ path: shot("06-quickbooks-settings-saved.png"), fullPage: true });
await p2.goto(`/app/invoices/${invId}`);
await p2.getByTestId("qbo-retry").click();
await until("synced badge", async () => {
  await p2.reload();
  return (await p2.getByTestId("qbo-invoice-sync").getAttribute("data-state").catch(() => null)) === "synced";
});
await p2.getByTestId("qbo-invoice-sync").scrollIntoViewIfNeeded();
await p2.screenshot({ path: shot("07-invoice-synced.png") });
const qInv = mock.state.qbo.invoices;
if (qInv.length !== 1 || qInv[0].DocNumber !== "INV-0001" || qInv[0].TotalAmt !== 1484.5) await fail(`QBO invoice wrong: ${JSON.stringify(qInv)}`);
const post = mock.state.calls.find((c) => c.method === "POST" && c.path.endsWith("/invoice"));
if (!post.body.includes('"Amount":1234.50') || !post.body.includes('"Qty":12.5,"UnitPrice":98.76') || !post.body.includes('"ItemRef":{"value":"21"}')) await fail(`payload not exact: ${post.body}`);
if (post.query.minorversion !== "75" || !/^pw-/.test(post.query.requestid ?? "")) await fail("minorversion / requestid missing");
if (mock.state.qbo.customers.length !== 1 || mock.state.qbo.customers[0].DisplayName !== "Pat O'Brien") await fail("customer not created once");
ok("retry → invoice + customer in QuickBooks with exact decimal amounts, minorversion 75, requestid");

// Record a payment in the UI → pushed and applied to the QBO invoice.
await p2.getByTestId("record-payment").click();
await p2.getByTestId("payment-amount").fill("500");
await p2.getByTestId("payment-method").selectOption("check");
await p2.getByTestId("payment-save").click();
await p2.getByTestId("payments-list").waitFor({ timeout: 15000 });
await until("payment in QBO", async () => mock.state.qbo.payments.length === 1);
const qp = mock.state.qbo.payments[0];
if (qp.TotalAmt !== 500 || qp.Line[0].LinkedTxn[0].TxnId !== qInv[0].Id) await fail(`payment wrong: ${JSON.stringify(qp)}`);
ok("payment pushed and linked to the QuickBooks invoice");

/* ── Google Calendar ── */
const tomorrow = new Date(Date.now() + 864e5);
const start = new Date(Date.UTC(tomorrow.getUTCFullYear(), tomorrow.getUTCMonth(), tomorrow.getUTCDate(), 15, 0));
const ev = await pool.query(
  "insert into schedule_events (org_id, project_id, type, title, starts_at, ends_at, location, status, created_by) values ($1, $2, 'site_visit', 'Site visit · Kessler kitchen refresh', $3, $4, '14 Oak Lane, Springfield, IL', 'scheduled', $5) returning id",
  [orgId, pid, start, new Date(start.getTime() + 90 * 60e3), userId],
);
const evId = ev.rows[0].id;
await pool.query("insert into schedule_event_assignees (org_id, event_id, user_id) values ($1, $2, $3)", [orgId, evId, userId]);
await pool.query("update organizations set time_zone = 'America/Chicago' where id = $1", [orgId]);

await p2.goto("/app/more/integrations");
await p2.getByTestId("gcal-connect").click();
await p2.waitForURL(/connected=google-calendar/, { timeout: 20000 });
const gConn = await until("calendar created", async () => (await pool.query("select settings from integration_connections where org_id = $1 and provider = 'google_calendar' and user_id = $2", [orgId, userId])).rows[0]?.settings?.calendarId && (await pool.query("select settings from integration_connections where org_id = $1 and provider = 'google_calendar'", [orgId])).rows[0]);
const calId = gConn.settings.calendarId;
await until("event in Google", async () => mock.liveEvents(calId).length === 1);
const gev = mock.liveEvents(calId)[0];
if (gev.id !== evId.replace(/-/g, "") || !gev.start.dateTime.endsWith("-06:00") || gev.start.timeZone !== "America/Chicago") await fail(`google event wrong: ${JSON.stringify(gev)}`);
const auth = mock.state.calls.find((c) => c.path === "/token" && c.method === "POST");
if (!auth.body.includes("code_verifier=")) await fail("PKCE verifier not sent");
await p2.reload();
await p2.getByTestId("gcal-account").waitFor();
await p2.getByTestId("gcal-panel").scrollIntoViewIfNeeded();
await p2.screenshot({ path: shot("08-google-calendar-connected.png"), fullPage: true });
ok("Google Calendar connected (separate consent, PKCE) and the assigned visit backfilled into a dedicated calendar");

// Cancel the visit in the app → removed from Google.
await p2.goto(`/app/schedule/${evId}`);
await p2.getByTestId("event-cancel").click();
await until("event removed from Google", async () => mock.liveEvents(calId).length === 0);
ok("cancelling the visit removes it from Google Calendar");

await p2.goto("/app/more/integrations");
await p2.getByTestId("gcal-panel").getByTestId("sync-log").waitFor();
await p2.screenshot({ path: shot("09-activity.png"), fullPage: true });

// Desktop layout
const desk = await browser.newContext({ viewport: { width: 1280, height: 900 }, baseURL: BASE2, storageState: await ctx2.storageState() });
const dp = await desk.newPage();
watch(dp, "desktop");
await dp.goto("/app/more/integrations");
await dp.getByTestId("qbo-panel").waitFor();
await dp.screenshot({ path: shot("10-desktop.png"), fullPage: true });

// Disconnect both → revoked at the providers, tokens cleared.
await p2.getByTestId("quickbooks-disconnect").click();
await p2.getByTestId("quickbooks-disconnect-confirm").click();
await p2.getByTestId("qbo-connect").waitFor({ timeout: 15000 });
await p2.getByTestId("google_calendar-disconnect").click();
await p2.screenshot({ path: shot("11-disconnect-confirm.png"), fullPage: false });
await p2.getByTestId("google_calendar-disconnect-confirm").click();
await p2.getByTestId("gcal-connect").waitFor({ timeout: 15000 });
if (mock.state.qbo.revoked.length !== 1 || mock.state.google.revoked.length !== 1) await fail("tokens not revoked at the providers");
const left = (await pool.query("select count(*)::int n from integration_connections where org_id = $1 and (access_token_enc is not null or refresh_token_enc is not null)", [orgId])).rows[0].n;
if (left !== 0) await fail("tokens left after disconnect");
await p2.screenshot({ path: shot("12-disconnected.png"), fullPage: true });
ok("disconnect revokes both connections and clears the stored tokens");

await browser.close();
await pool.end();
await cleanup();
if (errors.length) {
  console.error(errors.join("\n"));
  console.error(serverLog.slice(-3000));
  process.exit(1);
}
console.log(`E2E integrations OK — screenshots in ${OUT}`);
