/**
 * E2E: change orders against an approved contract, signed by the client — PRODUCTION server.
 *   npm run build && APP_SECRET=… APP_URL=http://localhost:3100 PORT=3100 npm start &
 *   BASE=http://localhost:3100 node tests/e2e/change-orders.mjs
 * Flow: approved SOW (= contract baseline) → CO adding one field item, removing another contract item
 * and changing a contract quantity → Send for client signature → client signs on the public page →
 * CO approved + price locked → contract summary shows the revised total → CSV log export.
 * Needs DATABASE_URL (default: dev DB) to upgrade the throwaway org to Pro and seed priced scope items.
 * Screenshots → $OUT (default /mnt/project-files/paporwerk-scope/features/change-orders/).
 */
import { chromium, devices } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import pg from "pg";

const BASE = process.env.BASE ?? "http://localhost:3100";
const OUT = process.env.OUT ?? "/mnt/project-files/paporwerk-scope/features/change-orders/";
const DB = process.env.DATABASE_URL ?? "postgres://scope:scope@localhost:5432/scope_dev";
fs.mkdirSync(OUT, { recursive: true });
const shot = (name) => path.join(OUT, name);
const fail = (msg) => {
  console.error("FAIL:", msg);
  process.exit(1);
};

const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {});
const phone = { ...devices["iPhone 13"], viewport: { width: 390, height: 844 } };
const errors = [];
const watch = (p, tag) => {
  p.on("pageerror", (e) => errors.push(`${tag} pageerror: ${e.message}`));
  p.on("console", (m) => m.type() === "error" && errors.push(`${tag} console: ${m.text()}`));
};

/* ── Contractor: register, project, seed priced scope, Pro plan ── */
const contractor = await browser.newContext({ ...phone, baseURL: BASE, acceptDownloads: true });
const page = await contractor.newPage();
watch(page, "contractor");
await page.goto("/register");
await page.fill("#name", "Dana Field");
await page.fill("#companyName", "Northline Renovation");
await page.fill("#email", `co-${Date.now()}@example.test`);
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
await pool.query("update organizations set plan = 'pro' where id = $1", [orgId]);
await pool.query("insert into estimates (org_id, project_id, tax_rate_pct) values ($1, $2, '8')", [orgId, pid]);
const ins = `insert into scope_items (org_id, project_id, trade, category, proposed_action, quantity, unit, quantity_status, trace, pricing_enabled, material_unit_cost, labor_unit_cost, sort_order)
             values ($1, $2, $3, $4, $5, $6, $7, 'confirmed', '[{"kind":"user_instruction"}]'::jsonb, true, $8, $9, $10)`;
await pool.query(ins, [orgId, pid, "drywall", "repair", "Repair water-stained ceiling drywall near sink, prime and paint", "24", "sf", "2.50", "3.00", 0]); // 132.00
await pool.query(ins, [orgId, pid, "electrical", "replace", "Replace 3 countertop outlets with GFCI receptacles", "3", "ea", null, "45", 1]); // 135.00
await pool.query(ins, [orgId, pid, "paint", "paint", "Paint kitchen walls, two coats", "1", "ls", "180", null, 2]); // 180.00

/* ── Generate + approve the Scope of Work (= contract baseline) ── */
await page.goto(`/app/projects/${pid}/documents`);
await page.getByText("Scope of Work", { exact: true }).first().click();
await page.getByRole("button", { name: /Generate draft/ }).click();
await page.waitForURL(/\/app\/documents\/[0-9a-f-]{36}/, { timeout: 30000 });
await page.getByRole("button", { name: /Approve revision/ }).click();
const anyway = page.getByRole("button", { name: /Approve anyway/ });
if (await anyway.isVisible({ timeout: 3000 }).catch(() => false)) await anyway.click();
await page.waitForTimeout(2500);

// A field capture after the contract was approved: hidden condition found on site.
await pool.query(ins, [orgId, pid, "plumbing", "replace", "Replace corroded shutoff valve under sink", "1", "ea", "28", "95", 3]); // 123.00

/* ── Contract summary before any change ── */
await page.goto(`/app/projects/${pid}/change-orders`);
const revised = async () => (await page.getByTestId("revised-total").innerText()).trim();
if ((await revised()) !== "$482.76") fail(`original contract shown as ${await revised()} (expected $482.76)`);

/* ── Create CO-001 ── */
await page.getByRole("button", { name: /New change order/ }).click();
await page.fill("#co-title", "Valve, outlets and ceiling patch");
await page.selectOption("#co-reason", "hidden_condition");
await page.getByRole("button", { name: /Create draft/ }).click();
await page.waitForURL(/\/change-orders\/[0-9a-f-]{36}/, { timeout: 20000 });
const coUrl = page.url();

// add the field item
await page.getByRole("button", { name: /New field items/ }).click();
await page.getByText("Replace corroded shutoff valve under sink").click();
await page.getByRole("button", { name: /Add 1 as new work/ }).click();
await page.getByText("Replace corroded shutoff valve under sink").first().waitFor();
// remove one contract item + change one contract quantity
await page.getByRole("button", { name: /Change contract item/ }).click();
const sheet = page.locator("dialog[open]");
const outlets = sheet.locator("li", { hasText: "countertop outlets" });
await outlets.getByRole("button", { name: /Remove/ }).click();
const drywall = sheet.locator("li", { hasText: "ceiling drywall" });
await drywall.getByRole("button", { name: /Change qty/ }).click();
await drywall.getByRole("textbox").fill("30");
await page.waitForTimeout(200);
await page.screenshot({ path: shot("01b-contract-items-sheet.png") });
await sheet.getByRole("button", { name: /Add 2 changes/ }).click();
await page.getByText("+$123.00").first().waitFor({ timeout: 10000 });
await page.getByText("−$135.00").first().waitFor();
await page.getByText("+$33.00").first().waitFor();
await page.fill("#co-days", "1");
await page.waitForTimeout(1500); // autosave
await page.evaluate(() => window.scrollTo(0, 0));
await page.waitForTimeout(300);
await page.screenshot({ path: shot("02-co-editor-deltas.png") });
await page.getByText("countertop outlets").first().scrollIntoViewIfNeeded();
await page.evaluate(() => window.scrollBy(0, 200));
await page.waitForTimeout(300);
await page.screenshot({ path: shot("02b-co-editor-contract-changes.png") });

/* ── Send for client signature (one tap → document + signing link) ── */
await page.getByRole("button", { name: /Send for client signature/ }).click();
await page.fill("#so-name", "Pat Kessler");
await page.fill("#so-phone", "+1 555 010 2030");
await page.getByRole("button", { name: /Create signing link/ }).click();
await page.getByTestId("signature-link").waitFor({ timeout: 30000 });
await page.waitForTimeout(300);
await page.screenshot({ path: shot("03-co-signing-link.png") });
const signUrl = await page.getByRole("textbox", { name: "Signing link" }).inputValue();
if (!/\/sign\/[A-Za-z0-9_-]{40,}$/.test(signUrl)) fail(`unexpected signing url ${signUrl}`);
await page.getByRole("button", { name: "Done" }).click();

/* ── Client signs on the public page ── */
const client = await browser.newContext({ ...phone, baseURL: BASE });
const cp = await client.newPage();
watch(cp, "client");
await cp.goto(signUrl);
await cp.getByTestId("sign-intro").waitFor();
const body = await cp.locator("body").innerText();
if (!body.includes("Replace corroded shutoff valve")) fail("CO document missing the added work");
await cp.locator('a[href="#sign"]').click();
await cp.locator('input[name="consent"]').check();
const pad = cp.getByTestId("signature-pad");
await pad.scrollIntoViewIfNeeded();
const box = await pad.boundingBox();
await cp.mouse.move(box.x + 20, box.y + box.height * 0.6);
await cp.mouse.down();
for (let i = 1; i <= 40; i++) {
  const t = i / 40;
  await cp.mouse.move(box.x + 20 + t * (box.width - 40), box.y + box.height * 0.55 + Math.sin(t * Math.PI * 3) * box.height * 0.25, { steps: 2 });
}
await cp.mouse.up();
await cp.getByRole("button", { name: /^Sign change order/i }).click();
await cp.getByTestId("signed-confirmation").waitFor({ timeout: 30000 });

/* ── Contractor: CO approved + locked, contract revised ── */
await page.goto(coUrl);
await page.getByText(/Approved — Client e-signature/).waitFor({ timeout: 10000 });
await page.getByText("Price locked at").scrollIntoViewIfNeeded();
await page.evaluate(() => window.scrollBy(0, -140));
await page.waitForTimeout(300);
await page.screenshot({ path: shot("04-signed-co.png") });
if (await page.getByRole("button", { name: /Change contract item/ }).count()) fail("approved CO still editable");

await page.goto(`/app/projects/${pid}/change-orders`);
if ((await revised()) !== "$505.44") fail(`revised total ${await revised()} (expected $505.44 = 482.76 + 22.68)`);
await page.waitForTimeout(300);
await page.screenshot({ path: shot("01-contract-summary.png"), fullPage: true });
await page.getByText("Change order log").scrollIntoViewIfNeeded();
await page.waitForTimeout(200);
await page.screenshot({ path: shot("05-co-log.png") });

const csv = await page.request.get(`/api/export/project/${pid}/change-orders`);
const text = await csv.text();
if (csv.status() !== 200 || !text.includes("CO-001") || !text.includes("Client e-signature") || !text.includes("505.44")) fail(`CSV export: ${csv.status()} ${text.slice(0, 200)}`);

await page.goto(`/app/projects/${pid}`);
await page.getByText("Contract", { exact: true }).waitFor();
await page.screenshot({ path: shot("06-project-entry.png") });

await pool.end();
console.log(errors.join("\n") || "no console errors");
await browser.close();
console.log("CHANGE ORDERS E2E OK — screenshots in", OUT);
