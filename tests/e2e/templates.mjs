/**
 * E2E: trade template library against a PRODUCTION server.
 *   npm run build && APP_URL=http://localhost:3100 PORT=3100 npm start &
 *   BASE=http://localhost:3100 node tests/e2e/templates.mjs
 * Flow: owner registers → Pro plan → new project "Start from template" (Roofing → Roof replacement,
 * pick items, room) → scope has the items → "Save as template" from the Scope tab → edit it
 * (rename, reorder, add an item, default unit price) → apply it to another project from the
 * Scope tab → items carry the default price. Library, detail, new-project, editor and apply
 * sheet screenshots at 390×844.
 * Needs DATABASE_URL (default: dev DB) for the plan switch and assertions.
 * Screenshots → $OUT (default /mnt/project-files/paporwerk-scope/features/templates/).
 */
import { chromium, devices } from "@playwright/test";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import pg from "pg";

const BASE = process.env.BASE ?? "http://localhost:3100";
const OUT = process.env.OUT ?? "/mnt/project-files/paporwerk-scope/features/templates/";
const DB = process.env.DATABASE_URL ?? "postgres://scope:scope@localhost:5432/scope_dev";
fs.mkdirSync(OUT, { recursive: true });
const shot = (name) => path.join(OUT, name);
const fail = (msg) => {
  console.error("FAIL:", msg);
  process.exit(1);
};
const ok = (msg) => console.log("ok -", msg);

const browser = await chromium.launch(process.env.CHROME_PATH || fs.existsSync("/usr/bin/google-chrome") ? { executablePath: process.env.CHROME_PATH ?? "/usr/bin/google-chrome" } : {});
const phone = { ...devices["iPhone 13"], viewport: { width: 390, height: 844 } };
const errors = [];
const ctx = await browser.newContext({ ...phone, baseURL: BASE });
const page = await ctx.newPage();
page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
page.on("console", (m) => m.type() === "error" && !/404|Failed to load resource/.test(m.text()) && errors.push(`console: ${m.text()}`));
const pool = new pg.Pool({ connectionString: DB });

/* ── Register, Pro plan ── */
const stamp = Date.now();
// Local dev DB only: repeated runs from localhost would otherwise hit the 5-sign-ups/hour limit.
await pool.query("delete from rate_limits where key like 'register:%'");
await page.goto("/register");
await page.fill("#name", "Riley Shingle");
await page.fill("#companyName", "Summit Roofing & Remodel");
await page.fill("#email", `tpl-${stamp}@example.test`);
await page.fill("#password", "correct-horse-battery");
await page.check('input[name="accept"]');
await page.click('button[type="submit"]');
await page.waitForURL(/\/app/);
const orgId = (await pool.query("select m.org_id from memberships m join users u on u.id = m.user_id where u.email = $1", [`tpl-${stamp}@example.test`])).rows[0].org_id;
execFileSync("npx", ["tsx", "scripts/set-plan.ts", orgId, "pro"], { stdio: "inherit", env: { ...process.env, DATABASE_URL: DB } });
ok("owner on Pro");

/* ── Library by trade ── */
await page.goto("/app/more/templates");
await page.getByRole("tab", { name: /^Roofing/ }).waitFor();
await page.screenshot({ path: shot("01-library-by-trade.png") });
await page.getByRole("tab", { name: /^Water, mold & fire/ }).click();
if (!(await page.getByText("Mold remediation scope").isVisible())) fail("restoration chip should list the mold template");
await page.screenshot({ path: shot("02-library-restoration-chip.png") });
await page.getByRole("tab", { name: /^All/ }).click();
await page.getByLabel("Search templates").fill("gutter");
if (!(await page.getByText("Gutters & downspouts").isVisible())) fail("search should find gutters");
ok("library: trade chips + search");

/* ── Detail page ── */
await page.getByLabel("Search templates").fill("");
await page.getByRole("link", { name: /Roof replacement/ }).first().click();
await page.waitForURL(/\/app\/more\/templates\/[0-9a-f-]{36}$/);
await page.getByRole("link", { name: /Start a new project/ }).waitFor();
await page.screenshot({ path: shot("03-template-detail.png"), fullPage: false });
ok("template detail");

/* ── New project from template (Roofing → Roof replacement) ── */
await page.goto("/app/projects/new");
await page.fill("#np-name", "Hillcrest reroof");
await page.click("#np-template");
await page.getByRole("tab", { name: /^Roofing/ }).click();
await page.getByRole("button", { name: /Roof replacement/ }).click();
await page.getByRole("button", { name: /^None$/ }).click();
for (const t of ["Tear off and dispose of existing roofing", "Install synthetic underlayment", "Install architectural shingles", "Install drip edge", "Magnetic nail sweep and debris cleanup"]) {
  await page.getByRole("checkbox", { name: new RegExp(`^${t}`) }).check();
}
await page.getByRole("button", { name: "Show details" }).first().click().catch(() => {});
await page.screenshot({ path: shot("04-new-project-pick-items.png") });
await page.getByRole("button", { name: /^Use 5 items$/ }).click();
await page.getByLabel("Room or area for template items (optional)").fill("Main roof");
await page.locator("#np-template").scrollIntoViewIfNeeded();
await page.evaluate(() => window.scrollBy(0, 220));
await page.screenshot({ path: shot("05-new-project-from-template.png") });
await page.getByRole("button", { name: /Create with 5 items/ }).click();
await page.waitForURL(/\/app\/projects\/[0-9a-f-]{36}\/scope/, { timeout: 20000 });
const pidA = /\/projects\/([0-9a-f-]{36})/.exec(page.url())[1];
const a = await pool.query("select s.proposed_action, s.origin, a.name as area from scope_items s left join areas a on a.id = s.area_id where s.project_id = $1 order by s.sort_order", [pidA]);
if (a.rows.length !== 5) fail(`expected 5 scope items, got ${a.rows.length}`);
if (!a.rows.every((r) => r.origin === "template" && r.area === "Main roof")) fail("items should be template-origin in Main roof");
await page.getByText("Install architectural shingles").first().waitFor();
ok("new project started from Roofing template with 5 items");

/* ── Save as template from the Scope tab ── */
await page.getByRole("button", { name: "Save as template" }).first().click();
await page.fill("#st-name", "Summit standard reroof");
await page.screenshot({ path: shot("06-save-as-template.png") });
await page.getByRole("button", { name: /^Save template \(5 items\)$/ }).click();
await page.getByRole("link", { name: "Edit it" }).click();
await page.waitForURL(/\/app\/more\/templates\/[0-9a-f-]{36}\/edit/);
const tplId = /templates\/([0-9a-f-]{36})/.exec(page.url())[1];
ok("saved scope as template");

/* ── Edit: rename, reorder, add item, default price ── */
await page.fill("#te-name", "Summit reroof — architectural");
await page.getByRole("button", { name: "Move item 3 up" }).click();
await page.getByRole("button", { name: /^Add item$/ }).click();
await page.getByLabel("Item 6 work").fill("Replace ridge cap shingles");
await page.getByLabel("Item 6 trade").selectOption("roofing");
await page.getByLabel("Item 6 category").selectOption("replace");
await page.getByLabel("Item 6 unit").selectOption("lf");
await page.getByRole("button", { name: /Details & default pricing/ }).first().click();
await page.locator('input[id$="-mat"]').first().fill("142.50");
await page.locator('input[id$="-lab"]').first().fill("95");
await page.screenshot({ path: shot("07-template-editor.png") });
await page.screenshot({ path: shot("07b-template-editor-full.png"), fullPage: true });
await page.getByRole("button", { name: /^Save template$/ }).click();
await page.waitForURL(new RegExp(`/app/more/templates/${tplId}$`));
const t = (await pool.query("select name, items from templates where id = $1", [tplId])).rows[0];
if (t.name !== "Summit reroof — architectural") fail("rename not saved");
if (t.items.length !== 6) fail(`expected 6 template items, got ${t.items.length}`);
if (t.items[5].proposedAction !== "Replace ridge cap shingles") fail("new item missing");
if (!t.items.some((i) => i.materialUnitCost === "142.50")) fail("default price not saved");
await page.screenshot({ path: shot("08-own-template-detail.png") });
ok("edited template (rename, reorder, add, default price)");

/* ── Apply to another project from the Scope tab ── */
await page.goto("/app/projects/new");
await page.fill("#np-name", "Garage roof");
await page.click('button[type="submit"]');
await page.waitForURL(/\/app\/projects\/[0-9a-f-]{36}/, { timeout: 20000 });
const pidB = /\/projects\/([0-9a-f-]{36})/.exec(page.url())[1];
await page.goto(`/app/projects/${pidB}/scope`);
await page.getByRole("button", { name: /Apply template/ }).click();
await page.getByRole("tab", { name: /^Recent/ }).waitFor();
await page.screenshot({ path: shot("09-apply-sheet-library.png") });
await page.getByRole("tab", { name: /^Yours/ }).click();
await page.getByRole("button", { name: /Summit reroof — architectural/ }).click();
await page.getByRole("button", { name: "Show details" }).first().click().catch(() => {});
await page.screenshot({ path: shot("10-apply-sheet-items.png") });
await page.getByRole("button", { name: /^Add 6 items$/ }).click();
await page.getByText(/Added 6 items from the template/).waitFor();
const b = await pool.query("select pricing_enabled, material_unit_cost from scope_items where project_id = $1 and material_unit_cost is not null", [pidB]);
if (b.rows.length !== 1 || !b.rows[0].pricing_enabled || Number(b.rows[0].material_unit_cost) !== 142.5) fail("default price should be applied to one item");
await page.screenshot({ path: shot("11-applied.png") });
ok("applied own template to another project (default price copied)");

/* ── Usage ── */
const u = await pool.query("select use_count from template_usage where org_id = $1 and template_id = $2", [orgId, tplId]);
if (u.rows[0]?.use_count !== 1) fail("usage not recorded");
await page.goto("/app/more/templates");
await page.getByRole("tab", { name: /^Recent/ }).click();
if (!(await page.getByText(/used 1×/).first().isVisible())) fail("recent list should show use count");
ok("recently used + use counts");

await pool.end();
await browser.close();
if (errors.length) fail(`browser errors:\n${errors.join("\n")}`);
console.log("TEMPLATES E2E OK — screenshots in", OUT);
