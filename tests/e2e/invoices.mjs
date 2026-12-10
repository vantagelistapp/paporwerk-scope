/**
 * E2E: estimates & invoices — PRODUCTION server.
 *   npm run build && APP_SECRET=… APP_URL=http://localhost:3100 PORT=3100 npm start &
 *   BASE=http://localhost:3100 node tests/e2e/invoices.mjs
 * Flow: priced scope → estimate from scope → approve → mark sent → client accepted (recorded) →
 * deposit invoice (30 % of the accepted estimate) → send (client link) → public /invoice/[token] →
 * record payment → paid → org-wide invoices list → Payments settings (online payments honestly off,
 * own payment link saved) → Home "Outstanding invoices" → desktop invoice view.
 * Needs DATABASE_URL (default: dev DB) to upgrade the throwaway org to Pro and seed priced scope items.
 * Screenshots → $OUT (default /mnt/project-files/paporwerk-scope/features/invoices/).
 */
import { chromium, devices } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import pg from "pg";

const BASE = process.env.BASE ?? "http://localhost:3100";
const OUT = process.env.OUT ?? "/mnt/project-files/paporwerk-scope/features/invoices/";
const DB = process.env.DATABASE_URL ?? "postgres://scope:scope@localhost:5432/scope_dev";
fs.mkdirSync(OUT, { recursive: true });
const shot = (name) => path.join(OUT, name);
const fail = (msg) => {
  console.error("FAIL:", msg);
  process.exit(1);
};

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH ?? "/opt/pw-browsers/chromium-1243/chrome-linux64/chrome" });
const phone = { ...devices["iPhone 13"], viewport: { width: 390, height: 844 } };
const errors = [];
const watch = (p, tag) => {
  p.on("pageerror", (e) => errors.push(`${tag} pageerror: ${e.message}`));
  p.on("console", (m) => m.type() === "error" && errors.push(`${tag} console: ${m.text()}`));
};

/* ── Contractor: register, project with a customer, priced scope, Pro plan ── */
const contractor = await browser.newContext({ ...phone, baseURL: BASE, acceptDownloads: true });
const page = await contractor.newPage();
watch(page, "contractor");
await page.goto("/register");
await page.fill("#name", "Dana Field");
await page.fill("#companyName", "Northline Renovation");
await page.fill("#email", `inv-${Date.now()}@example.test`);
await page.fill("#password", "correct-horse-battery");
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
await pool.query("update organizations set plan = 'pro', phone = '(555) 201-4400', email = 'office@northline.example', address_line1 = '88 Mill Rd', city = 'Springfield', region = 'IL', postal_code = '62701' where id = $1", [orgId]);
const cust = await pool.query(
  "insert into customers (org_id, name, email, phone, address_line1, city, region, postal_code) values ($1, 'Pat Kessler', 'pat@example.test', '(555) 010-2233', '14 Oak Lane', 'Springfield', 'IL', '62704') returning id",
  [orgId],
);
await pool.query("update projects set customer_id = $1 where id = $2", [cust.rows[0].id, pid]);
await pool.query("insert into estimates (org_id, project_id, tax_rate_pct) values ($1, $2, '8')", [orgId, pid]);
const ins = `insert into scope_items (org_id, project_id, trade, category, proposed_action, quantity, unit, quantity_status, trace, pricing_enabled, material_unit_cost, labor_unit_cost, sort_order)
             values ($1, $2, $3, $4, $5, $6, $7, 'confirmed', '[{"kind":"user_instruction"}]'::jsonb, true, $8, $9, $10)`;
await pool.query(ins, [orgId, pid, "drywall", "repair", "Repair water-stained ceiling drywall near sink, prime and paint", "24", "sf", "2.50", "3.00", 0]); // 132.00
await pool.query(ins, [orgId, pid, "electrical", "replace", "Replace 3 countertop outlets with GFCI receptacles", "3", "ea", null, "45", 1]); // 135.00
await pool.query(ins, [orgId, pid, "paint", "paint", "Paint kitchen walls, two coats", "1", "ls", "180", null, 2]); // 180.00
// 447.00 + 8 % tax = 482.76

/* ── Pricing → Estimates & invoices entry point ── */
await page.goto(`/app/projects/${pid}/pricing`);
await page.getByTestId("pricing-to-estimates").waitFor();
await page.screenshot({ path: shot("01-pricing-entry.png") });
await page.getByTestId("pricing-to-estimates").click();
await page.waitForURL(/\/invoices$/);
await page.getByText("No estimates yet").waitFor();
await page.screenshot({ path: shot("02-project-section-empty.png"), fullPage: true });

/* ── Estimate from scope → approve → mark sent → client accepted ── */
await page.getByTestId("create-estimate").click();
await page.waitForURL(/\/app\/documents\/[0-9a-f-]{36}/, { timeout: 30000 });
await page.getByRole("button", { name: /Approve revision/ }).click();
const anyway = page.getByRole("button", { name: /Approve anyway/ });
if (await anyway.isVisible({ timeout: 3000 }).catch(() => false)) await anyway.click();
await page.getByTestId("estimate-mark-sent").waitFor({ timeout: 15000 });
await page.getByTestId("estimate-status-panel").scrollIntoViewIfNeeded();
await page.screenshot({ path: shot("03-estimate-approved.png") });
await page.getByTestId("estimate-mark-sent").click();
await page.getByTestId("estimate-mark-sent").waitFor({ state: "detached", timeout: 15000 });
await page.getByTestId("estimate-accept").click();
await page.getByTestId("estimate-response-method").selectOption("paper");
await page.getByLabel("Note (optional)").fill("Signed copy filed in the job folder");
await page.screenshot({ path: shot("04-record-acceptance.png") });
await page.getByTestId("estimate-response-save").click();
await page.getByTestId("estimate-status-panel").getByText("Accepted", { exact: true }).waitFor({ timeout: 15000 });
await page.getByTestId("estimate-status-panel").scrollIntoViewIfNeeded();
await page.screenshot({ path: shot("05-estimate-accepted.png") });

/* ── Project section: contract = accepted estimate; new deposit invoice ── */
await page.getByTestId("estimate-to-invoices").click();
await page.waitForURL(/\/invoices$/);
const contractTotal = (await page.getByTestId("contract-total").innerText()).trim();
if (contractTotal !== "$482.76") fail(`contract total ${contractTotal} (expected $482.76)`);
await page.screenshot({ path: shot("06-project-section-accepted.png"), fullPage: true });
await page.getByRole("button", { name: /New invoice/ }).click();
await page.waitForFunction(() => document.querySelector('[data-testid="new-invoice-total"]')?.textContent?.includes("$"), null, { timeout: 15000 });
const depTotal = (await page.getByTestId("new-invoice-total").innerText()).trim();
if (depTotal !== "$144.83") fail(`30 % deposit preview ${depTotal} (expected $144.83)`);
await page.screenshot({ path: shot("07-new-invoice-deposit.png") });
await page.getByRole("button", { name: /Create draft/ }).click();
await page.waitForURL(/\/app\/invoices\/[0-9a-f-]{36}/, { timeout: 20000 });
const invoiceUrl = page.url();
await page.getByTestId("invoice-paper").waitFor();
await page.screenshot({ path: shot("08-invoice-draft.png"), fullPage: true });

/* ── Send: client link (copy / share — no email) ── */
await page.getByTestId("invoice-send").click();
await page.getByTestId("invoice-link").waitFor({ timeout: 15000 });
const link = await page.getByTestId("invoice-link").inputValue();
if (!/\/invoice\/[A-Za-z0-9_-]{32,}$/.test(link)) fail(`bad client link ${link}`);
await page.screenshot({ path: shot("09-invoice-sent-link.png") });

/* ── Client opens the public invoice page (no account) ── */
const client = await browser.newContext({ ...phone });
const cpage = await client.newPage();
watch(cpage, "client");
await cpage.goto(link);
await cpage.getByTestId("invoice-paper").waitFor();
const due = (await cpage.getByTestId("amount-due").innerText()).trim();
if (due !== "$144.83") fail(`public page amount due ${due}`);
await cpage.screenshot({ path: shot("10-public-invoice.png"), fullPage: true });
const pdfResp = await cpage.request.get(`${link}/pdf`);
if (pdfResp.status() !== 200 || !(await pdfResp.body()).subarray(0, 5).toString().startsWith("%PDF")) fail("public PDF did not download");

/* ── Record payment → paid ── */
await page.goto(invoiceUrl);
await page.getByTestId("record-payment").click();
await page.getByTestId("payment-amount").fill("100");
await page.getByTestId("payment-method").selectOption("check");
await page.getByLabel("Check number").fill("1042");
await page.screenshot({ path: shot("11-record-payment.png") });
await page.getByTestId("payment-save").click();
await page.getByTestId("payments-list").waitFor({ timeout: 15000 });
await page.waitForFunction(() => document.querySelector('[data-testid="balance-due"]')?.textContent?.includes("44.83"), null, { timeout: 15000 });
await page.getByTestId("record-payment").click();
await page.getByTestId("payment-method").selectOption("ach");
await page.getByTestId("payment-save").click();
await page.getByTestId("invoice-paper").getByText("Paid in full").waitFor({ timeout: 15000 });
await page.screenshot({ path: shot("12-invoice-paid.png"), fullPage: true });
await cpage.reload();
await cpage.getByText("Paid in full — thank you.").waitFor();
await cpage.screenshot({ path: shot("13-public-paid.png") });

/* ── A progress invoice left open (for the list / home totals) ── */
await page.goto(`/app/projects/${pid}/invoices`);
await page.getByRole("button", { name: /New invoice/ }).click();
await page.getByRole("button", { name: /Progress/ }).click();
await page.locator("#inv-progress").fill("70");
// 70 % of $482.76 = $337.93, less $144.83 already invoiced
await page.waitForFunction(() => document.querySelector('[data-testid="new-invoice-total"]')?.textContent?.trim() === "$193.10", null, { timeout: 15000 });
await page.getByRole("button", { name: /Create draft/ }).click();
await page.waitForURL(/\/app\/invoices\/[0-9a-f-]{36}/, { timeout: 20000 });
await page.getByRole("button", { name: /Mark as sent without a link/ }).click();
await page.getByTestId("record-payment").waitFor({ timeout: 15000 });
await page.goto(`/app/projects/${pid}/invoices`);
await page.screenshot({ path: shot("14-project-section-invoices.png"), fullPage: true });

/* ── Org-wide list with filters + totals ── */
await page.goto("/app/more");
await page.getByRole("link", { name: /Invoices/ }).first().click();
await page.waitForURL(/\/app\/invoices$/);
await page.getByTestId("invoice-totals").waitFor();
if ((await page.getByTestId("invoice-rows").locator("a").count()) !== 2) fail("invoices list should show 2 invoices");
await page.screenshot({ path: shot("15-invoices-list.png"), fullPage: true });
await page.getByRole("link", { name: "Paid", exact: true }).click();
await page.waitForURL(/filter=paid/);
if ((await page.getByTestId("invoice-rows").locator("a").count()) !== 1) fail("paid filter should show 1 invoice");
await page.screenshot({ path: shot("16-invoices-paid-filter.png") });

/* ── Payments settings: online payments honestly off; own payment link ── */
await page.goto("/app/more/payments");
await page.getByTestId("online-payments-off").waitFor();
await page.getByTestId("payment-link-input").fill("pay.example.com/northline");
await page.getByTestId("payment-link-save").click();
await page.getByText(/Shown as “Pay online”/).waitFor({ timeout: 15000 });
await page.screenshot({ path: shot("17-payments-settings.png"), fullPage: true });

/* ── Home: Outstanding invoices ── */
await page.goto("/app");
await page.getByTestId("home-invoices").waitFor();
await page.getByTestId("home-invoices").scrollIntoViewIfNeeded();
await page.screenshot({ path: shot("18-home-outstanding.png") });

/* ── Desktop invoice view ── */
const desk = await browser.newContext({ viewport: { width: 1440, height: 1000 }, baseURL: BASE, storageState: await contractor.storageState() });
const dpage = await desk.newPage();
watch(dpage, "desktop");
await dpage.goto(invoiceUrl);
await dpage.getByTestId("invoice-paper").waitFor();
await dpage.screenshot({ path: shot("19-desktop-invoice.png"), fullPage: true });
await dpage.goto("/app/invoices");
await dpage.screenshot({ path: shot("20-desktop-invoices-list.png") });

await pool.end();
await browser.close();
const real = errors.filter((e) => !/Failed to load resource.*(404|401)/.test(e));
if (real.length) fail(`console/page errors:\n${real.join("\n")}`);
console.log(`E2E invoices OK — screenshots in ${OUT}`);
