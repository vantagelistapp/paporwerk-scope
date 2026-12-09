/**
 * E2E: team roles + project sharing + invitations against a PRODUCTION server.
 *   npm run build && APP_SECRET=… APP_URL=http://localhost:3100 PORT=3100 npm start &
 *   BASE=http://localhost:3100 node tests/e2e/team.mjs
 * Flow: owner registers → Business plan via scripts/set-plan.ts → two projects with priced scope →
 * invites a Field tech (copyable link) → field tech accepts in a fresh browser context (creates the
 * account) → owner assigns the tech to one project ("Assign crew") → field tech sees only that
 * project, gets "not found" for the other, captures a typed note, and never sees prices (pages,
 * RSC payloads, pricing/change-order/document routes, exports).
 * Needs DATABASE_URL (default: dev DB) to seed priced scope items.
 * Screenshots → $OUT (default /mnt/project-files/paporwerk-scope/features/team-roles/).
 */
import { chromium, devices } from "@playwright/test";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import pg from "pg";

const BASE = process.env.BASE ?? "http://localhost:3100";
const OUT = process.env.OUT ?? "/mnt/project-files/paporwerk-scope/features/team-roles/";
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
const watch = (p, tag) => {
  p.on("pageerror", (e) => errors.push(`${tag} pageerror: ${e.message}`));
  p.on("console", (m) => m.type() === "error" && !/404|Failed to load resource/.test(m.text()) && errors.push(`${tag} console: ${m.text()}`));
};

/* ── Owner: register, Business plan, two projects with priced scope ── */
const ownerCtx = await browser.newContext({ ...phone, baseURL: BASE });
const page = await ownerCtx.newPage();
watch(page, "owner");
const stamp = Date.now();
await page.goto("/register");
await page.fill("#name", "Dana Field");
await page.fill("#companyName", "Northline Renovation");
await page.fill("#email", `owner-${stamp}@example.test`);
await page.fill("#password", "correct-horse-battery");
await page.check('input[name="accept"]');
await page.click('button[type="submit"]');
await page.waitForURL(/\/app/);

async function newProject(name) {
  await page.goto("/app/projects/new");
  await page.fill("#np-name", name);
  await page.click('button[type="submit"]');
  await page.waitForURL(/\/app\/projects\/[0-9a-f-]{36}/, { timeout: 20000 });
  return /\/projects\/([0-9a-f-]{36})/.exec(page.url())[1];
}
const pidA = await newProject("Kessler kitchen refresh");
const pidB = await newProject("Harbor St roof (office only)");

const pool = new pg.Pool({ connectionString: DB });
const orgId = (await pool.query("select org_id from projects where id = $1", [pidA])).rows[0].org_id;
execFileSync("npx", ["tsx", "scripts/set-plan.ts", orgId, "business"], { stdio: "inherit", env: { ...process.env, DATABASE_URL: DB } });
const ins = `insert into scope_items (org_id, project_id, trade, category, proposed_action, quantity, unit, quantity_status, trace, pricing_enabled, material_unit_cost, labor_unit_cost, sort_order)
             values ($1, $2, $3, $4, $5, $6, $7, 'confirmed', '[{"kind":"user_instruction"}]'::jsonb, true, $8, $9, $10)`;
await pool.query("insert into estimates (org_id, project_id, tax_rate_pct) values ($1, $2, '8'), ($1, $3, '8')", [orgId, pidA, pidB]);
await pool.query(ins, [orgId, pidA, "drywall", "repair", "Repair water-stained ceiling drywall near sink", "24", "sf", "2.57", "3.13", 0]);
await pool.query(ins, [orgId, pidA, "electrical", "replace", "Replace 3 countertop outlets with GFCI receptacles", "3", "ea", null, "47.77", 1]);
await pool.query(ins, [orgId, pidB, "roofing", "replace", "Tear off and re-roof garage", "4", "sq", "377.77", "211.11", 0]);
await pool.query(
  "insert into change_orders (org_id, project_id, number, title, status, approved_total) values ($1, $2, 1, 'Upgrade to quartz', 'approved', '4321.99')",
  [orgId, pidA],
);
ok("owner set up on Business with two projects");

/* ── Owner invites a field tech ── */
await page.goto("/app/more/team");
await page.getByRole("button", { name: /Invite a teammate/ }).click();
const techEmail = `tech-${stamp}@example.test`;
await page.fill("#inv-email", techEmail);
await page.getByRole("radio", { name: /^Field tech/ }).check();
await page.getByRole("button", { name: /Create invite link/ }).click();
const linkInput = page.getByLabel("Invite link");
await linkInput.waitFor();
const inviteUrl = await linkInput.inputValue();
if (!/\/invite\/[A-Za-z0-9_-]{20,}$/.test(inviteUrl)) fail(`bad invite url ${inviteUrl}`);
await page.waitForTimeout(400);
await page.screenshot({ path: shot("02-invite-sheet.png") });
await page.getByRole("button", { name: "Done" }).click();
ok("invite link created");

/* ── Field tech accepts in a fresh context ── */
const techCtx = await browser.newContext({ ...phone, baseURL: BASE });
const tech = await techCtx.newPage();
watch(tech, "tech");
await tech.goto(new URL(inviteUrl).pathname);
await tech.getByRole("heading", { name: /Join Northline Renovation/ }).waitFor();
if (!/Field tech/.test(await tech.textContent("body"))) fail("accept page should name the Field tech role");
await tech.screenshot({ path: shot("03-accept-invite.png"), fullPage: true });
await tech.fill("#name", "Fran Ortiz");
await tech.fill("#password", "field-tech-password-1");
await tech.check('input[name="accept"]');
await tech.getByRole("button", { name: /Create account & join/ }).click();
await tech.waitForURL(/\/app(\?|$)/, { timeout: 20000 });
ok("field tech joined");

// single use: the link no longer works
const reuse = await techCtx.newPage();
await reuse.goto(new URL(inviteUrl).pathname);
if (!/already used/.test(await reuse.textContent("body"))) fail("invite link should be single-use");
await reuse.close();

/* ── Before assignment: the tech sees no projects ── */
await tech.goto("/app/projects");
if (/Kessler|Harbor/.test(await tech.textContent("main"))) fail("unassigned tech must not see projects");

/* ── Owner: team screen + assign crew on project A ── */
await page.goto("/app/more/team");
await page.getByText("Fran Ortiz").waitFor();
await page.screenshot({ path: shot("01-team-screen.png"), fullPage: true });
await page.goto(`/app/projects/${pidA}`);
await page.getByRole("button", { name: /Assign crew/ }).click();
await page.getByRole("button", { name: /Fran Ortiz/ }).click();
await page.waitForTimeout(300);
await page.screenshot({ path: shot("04-assign-crew.png") });
await page.getByRole("button", { name: "Save crew" }).click();
await page.getByText("Fran Ortiz", { exact: true }).first().waitFor();
await page.waitForTimeout(800);
await page.screenshot({ path: shot("05-project-with-crew.png") });
ok("crew assigned");

/* ── Field tech: only the assigned project, no prices anywhere ── */
await tech.goto("/app/projects");
const list = await tech.textContent("main");
if (!/Kessler kitchen refresh/.test(list)) fail("assigned project missing for tech");
if (/Harbor St roof/.test(list)) fail("unassigned project visible to tech");
await tech.goto(`/app/projects?q=Harbor`);
if (/Harbor St roof/.test(await tech.textContent("main"))) fail("search leaks unassigned project");
const resB = await tech.goto(`/app/projects/${pidB}`);
if (resB.status() !== 404) fail(`unassigned project should 404, got ${resB.status()}`);

const MONEY = /\$\s?\d[\d,]*\.\d\d(?!\d)|4,?321|2\.57|3\.13|47\.77|377\.77|211\.11|materialUnitCost":"\d|laborUnitCost":"\d/;
for (const p of [`/app/projects/${pidA}`, `/app/projects/${pidA}/scope`, `/app/projects/${pidA}/capture/measure`, `/app/projects/${pidA}/punch`, "/app", "/app/activity"]) {
  const r = await tech.goto(p);
  if (r.status() !== 200) fail(`${p} → ${r.status()}`);
  const html = await tech.content();
  const flight = await (await techCtx.request.get(p, { headers: { RSC: "1" } })).text();
  const hit = MONEY.exec(html) ?? MONEY.exec(flight);
  if (hit) {
    const src = MONEY.exec(html) ? html : flight;
    fail(`money visible to field tech on ${p}: …${src.slice(Math.max(0, hit.index - 120), hit.index + 60)}…`);
  }
}
for (const p of [`/app/projects/${pidA}/pricing`, `/app/projects/${pidA}/change-orders`, `/app/projects/${pidA}/documents`, "/app/documents", "/app/customers", "/app/more/templates"]) {
  const r = await tech.goto(p);
  if (r.status() !== 404) fail(`${p} should 404 for field tech, got ${r.status()}`);
}
for (const p of [`/api/export/project/${pidA}/change-orders`, `/api/export/project/${pidA}/photos`, "/api/export/org"]) {
  const r = await techCtx.request.get(p);
  if (r.status() !== 403) fail(`${p} should be 403 for field tech, got ${r.status()}`);
}
const boot = await (await techCtx.request.get("/api/offline/bootstrap")).json();
if (boot.projects.length !== 1 || boot.projects[0].id !== pidA || !boot.identity.canCapture) fail(`offline bootstrap wrong: ${JSON.stringify(boot.projects)}`);
ok("field tech sees only the assigned project and no prices");

/* ── Field tech captures a note on the assigned project ── */
await tech.goto(`/app/projects/${pidA}/capture`);
await tech.getByRole("button", { name: /Type a note/ }).click();
await tech.getByLabel("Note").fill("Kitchen: two cabinet doors are delaminating, about 6 feet of toe kick is water damaged");
const saved = tech.waitForResponse((r) => r.url().includes("/api/capture/text") && r.request().method() === "POST", { timeout: 20000 });
await tech.getByRole("button", { name: /Save note/ }).click();
const noteRes = await saved;
if (noteRes.status() !== 201) fail(`note capture → ${noteRes.status()} ${await noteRes.text()}`);
const notes = (await pool.query("select id from transcripts where project_id = $1 and original_text like '%delaminating%'", [pidA])).rows;
if (!notes.length) fail("field tech note was not saved");
// the same capture API refuses the unassigned project
const denied = await tech.evaluate(async (pid) => (await fetch("/api/capture/text", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ projectId: pid, text: "sneaky" }) })).status, pidB);
if (denied !== 404) fail(`capture on unassigned project should 404, got ${denied}`);
ok("field tech captured a note");

await tech.goto(`/app/projects/${pidA}`);
await tech.waitForTimeout(500);
await tech.screenshot({ path: shot("06-field-tech-project.png") });
await tech.goto(`/app/projects/${pidA}/scope`);
await tech.waitForTimeout(500);
await tech.screenshot({ path: shot("07-field-tech-scope.png") });
await tech.goto("/app");
await tech.waitForTimeout(500);
await tech.screenshot({ path: shot("08-field-tech-home.png") });

/* ── Owner still sees everything, including money ── */
await page.goto(`/app/projects/${pidA}/pricing`);
if (!/\$\s?\d[\d,]*\.\d\d/.test(await page.textContent("main"))) fail("owner should see prices on the pricing tab");
ok("owner still sees prices");

await pool.end();
await browser.close();
if (errors.length) {
  console.error(errors.join("\n"));
  fail("browser errors");
}
console.log("TEAM E2E OK — screenshots in", OUT);
