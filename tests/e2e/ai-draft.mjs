/**
 * E2E: "Draft scope" with AI OFF (default config) against a running PRODUCTION server.
 *   npm run build && APP_SECRET=… APP_URL=http://localhost:3100 PORT=3100 npm start &
 *   BASE=http://localhost:3100 node tests/e2e/ai-draft.mjs
 * Flow: register → project → two typed notes → Scope → "Draft scope" (built-in engine) →
 * progress → suggestions → accept → items confirmed; then More → AI drafting toggle and the usage meter.
 * Never calls a paid API (no keys; AI_DRAFTING_ENABLED unset).
 * Screenshots → $OUT (default /mnt/project-files/paporwerk-scope/features/ai-drafting/).
 */
import { chromium, devices } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import pg from "pg";

const BASE = process.env.BASE ?? "http://localhost:3100";
const OUT = process.env.OUT ?? "/mnt/project-files/paporwerk-scope/features/ai-drafting/";
const DB = process.env.DATABASE_URL ?? "postgres://scope:scope@localhost:5432/scope_dev";
fs.mkdirSync(OUT, { recursive: true });
const shot = (name) => path.join(OUT, name);
const fail = (msg) => {
  console.error("FAIL:", msg);
  process.exit(1);
};

const chrome = process.env.CHROME_PATH ?? (fs.existsSync("/usr/bin/google-chrome") ? "/usr/bin/google-chrome" : null);
const browser = await chromium.launch(chrome ? { executablePath: chrome } : {});
const phone = { ...devices["iPhone 13"], viewport: { width: 390, height: 844 } };
const ctx = await browser.newContext({ ...phone, baseURL: BASE });
const page = await ctx.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
page.on("console", (m) => m.type() === "error" && errors.push(`console: ${m.text()}`));

/* ── register + project ── */
await page.goto("/register");
await page.fill("#name", "Riley Mason");
await page.fill("#companyName", "Mason Property Care");
await page.fill("#email", `aidraft-${Date.now()}@example.test`);
await page.fill("#password", "correct-horse-battery");
await page.check('input[name="accept"]');
await page.click('button[type="submit"]');
await page.waitForURL(/\/app/);
await page.goto("/app/projects/new");
await page.fill("#np-name", "Alder St unit 2 turnover");
await page.click('button[type="submit"]');
await page.waitForURL(/\/app\/projects\/[0-9a-f-]{36}/, { timeout: 20000 });
const pid = /\/projects\/([0-9a-f-]{36})/.exec(page.url())[1];

/* ── typed notes on the Capture tab ── */
const notes = [
  "Kitchen: replace the faucet. Patch about 12 sq ft of drywall behind the sink.",
  "Hall bath: re-caulk the tub and replace the vanity light. Install 2 smoke detectors in the hallway.",
];
for (const n of notes) {
  await page.goto(`/app/projects/${pid}/capture`);
  await page.getByRole("button", { name: "Type a note" }).click();
  await page.fill('textarea[aria-label="Note"]', n);
  await page.getByRole("button", { name: "Save note" }).click();
  await page.waitForFunction(() => !document.querySelector('textarea[aria-label="Note"]'), null, { timeout: 15000 });
}

/* ── Scope: draft button (AI off) ── */
await page.goto(`/app/projects/${pid}/scope`);
const notice = page.getByTestId("draft-engine-notice");
await notice.waitFor();
if (!(await notice.innerText()).includes("Using built-in drafting (AI off)")) fail(`engine notice: ${await notice.innerText()}`);
await page.getByTestId("draft-preview").waitFor({ timeout: 10000 });
const preview = await page.getByTestId("draft-preview").innerText();
if (!/2 typed notes/.test(preview) || !/Free/.test(preview)) fail(`preview: ${preview}`);
await page.screenshot({ path: shot("01-draft-button.png") });

/* ── run + progress ── */
await page.getByTestId("draft-scope-button").click();
try {
  await page.getByTestId("draft-progress").waitFor({ timeout: 3000 });
  await page.screenshot({ path: shot("02-drafting-progress.png") });
} catch {
  console.warn("progress state finished before screenshot");
}
await page.getByTestId("draft-done").waitFor({ timeout: 30000 });
/* Saving typed notes already ran the built-in engine per capture, so the first draft finds nothing new
   and must say so instead of silently showing zero suggestions. */
const firstDone = await page.getByTestId("draft-done").innerText();
if (!/already in your scope/.test(firstDone)) fail(`first draft should report existing items: ${firstDone}`);
await page.screenshot({ path: shot("02b-already-in-scope.png") });
{
  const p0 = new pg.Pool({ connectionString: DB });
  await p0.query("delete from scope_items where project_id = $1 and draft_run_id is null", [pid]);
  await p0.end();
}
await page.reload();
await page.getByTestId("draft-preview").waitFor({ timeout: 10000 });
await page.getByTestId("draft-scope-button").click();
await page.getByTestId("draft-suggestions").waitFor({ timeout: 30000 });
const count = await page.getByTestId("draft-suggestion").count();
if (count < 4) fail(`expected ≥4 suggestions, got ${count}`);
await page.screenshot({ path: shot("03-suggestions-review.png"), fullPage: true });

/* ── nothing is approved until the user accepts ── */
const pool = new pg.Pool({ connectionString: DB });
const confirmedBefore = (await pool.query("select count(*)::int n from scope_items where project_id = $1 and user_confirmed_at is not null", [pid])).rows[0].n;
if (confirmedBefore !== 0) fail("items were auto-approved");

/* ── accept: high-confidence in one tap if offered, then the rest one by one ── */
const acceptHigh = page.getByTestId("accept-high");
if (await acceptHigh.count()) {
  await acceptHigh.click();
  await page.waitForFunction((n) => document.querySelectorAll('[data-testid="draft-suggestion"]').length < n, count, { timeout: 15000 });
}
for (let guard = 0; guard < 20 && (await page.getByTestId("draft-suggestion").count()) > 0; guard++) {
  const before = await page.getByTestId("draft-suggestion").count();
  await page.getByTestId("draft-suggestion").first().getByRole("button", { name: /^Accept / }).click();
  await page.waitForFunction((n) => document.querySelectorAll('[data-testid="draft-suggestion"]').length < n, before, { timeout: 15000 });
}
const { rows } = await pool.query("select count(*)::int n, count(user_confirmed_at)::int c from scope_items where project_id = $1 and draft_run_id is not null", [pid]);
if (rows[0].n < 4 || rows[0].c !== rows[0].n) fail(`confirmed ${rows[0].c}/${rows[0].n}`);
await page.reload();
const listText = await page.locator("main").innerText();
if (!/faucet/i.test(listText)) fail("accepted items not in the scope list");
await page.screenshot({ path: shot("04-accepted-scope.png"), fullPage: true });

/* ── Settings toggle (owner, on a paid plan so the cap field is live) ── */
await pool.query("update organizations set plan = 'pro' where id = (select org_id from projects where id = $1)", [pid]);
await page.goto("/app/more/ai");
await page.getByTestId("ai-toggle").waitFor();
await page.getByTestId("ai-install-off").waitFor();
await page.getByTestId("ai-toggle").getByText("On", { exact: true }).click();
await page.getByRole("button", { name: "Save AI settings" }).click();
await page.getByRole("status").getByText("Saved", { exact: true }).waitFor({ timeout: 10000 });
const on = (await pool.query("select ai_drafting_enabled from organizations o join projects p on p.org_id = o.id where p.id = $1", [pid])).rows[0].ai_drafting_enabled;
if (!on) fail("toggle not saved");
await page.screenshot({ path: shot("05-settings-toggle.png"), fullPage: true });

/* ── still built-in: global switch is off ── */
await page.goto(`/app/projects/${pid}/scope`);
if (!(await page.getByTestId("draft-engine-notice").innerText()).includes("Using built-in drafting (AI off)")) fail("org toggle bypassed the global switch");

/* ── usage meter on Plan & usage ── */
await page.goto("/app/more/plan");
const meter = page.getByTestId("ai-usage-meter");
await meter.waitFor();
if (!/0 with AI/.test(await meter.innerText())) fail(`usage meter: ${await meter.innerText()}`);
await meter.evaluate((el) => el.scrollIntoView({ block: "center" }));
await page.screenshot({ path: shot("06-usage-meter.png") });

const paid = (await pool.query("select count(*)::int n from ai_usage u join projects p on p.org_id = u.org_id where p.id = $1 and u.provider not like 'rules%'", [pid])).rows[0].n;
if (paid !== 0) fail("paid provider was called");
await pool.end();
await browser.close();
const real = errors.filter((e) => !/favicon|Failed to load resource: the server responded with a status of 404/.test(e));
if (real.length) fail(real.join("\n"));
console.log(`AI DRAFT E2E OK — ${count} suggestions accepted; screenshots in ${OUT}`);
