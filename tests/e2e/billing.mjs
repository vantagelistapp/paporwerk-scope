/**
 * E2E: Plan & usage / billing against a running PRODUCTION server. Never calls Stripe.
 *   npm run build && APP_SECRET=… APP_URL=http://localhost:3100 PORT=3100 npm start &
 *   BASE=http://localhost:3100 node tests/e2e/billing.mjs            # billing OFF (the live default)
 *   # server started with fake TEST env (BILLING_ENABLED=true STRIPE_SECRET_KEY=sk_test_fake …):
 *   BASE=http://localhost:3101 MODE=enabled node tests/e2e/billing.mjs
 * MODE=enabled only renders states (seeded via DATABASE_URL); it never clicks through to Stripe.
 * Screenshots → $OUT (default /mnt/project-files/paporwerk-scope/features/billing/).
 */
import { chromium, devices } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import pg from "pg";

const BASE = process.env.BASE ?? "http://localhost:3100";
const MODE = process.env.MODE ?? "off";
const OUT = process.env.OUT ?? "/mnt/project-files/paporwerk-scope/features/billing/";
const DB = process.env.DATABASE_URL ?? "postgres://scope:scope@localhost:5432/scope_dev";
fs.mkdirSync(OUT, { recursive: true });
const shot = (name) => path.join(OUT, name);
const fail = (msg) => {
  console.error("FAIL:", msg);
  process.exit(1);
};

const browser = await chromium.launch(process.env.CHROME_PATH || fs.existsSync("/usr/bin/google-chrome") ? { executablePath: process.env.CHROME_PATH ?? "/usr/bin/google-chrome" } : {});
const phone = { ...devices["iPhone 13"], viewport: { width: 390, height: 844 } };
const ctx = await browser.newContext({ ...phone, baseURL: BASE });
const page = await ctx.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
page.on("console", (m) => m.type() === "error" && errors.push(`console: ${m.text()}`));

const email = `billing-${MODE}-${Date.now()}@example.test`;
await page.goto("/register");
await page.fill("#name", "Dana Field");
await page.fill("#companyName", "Northline Renovation");
await page.fill("#email", email);
await page.fill("#password", "correct-horse-battery");
await page.check('input[name="accept"]');
await page.click('button[type="submit"]');
await page.waitForURL(/\/app/);

const pool = new pg.Pool({ connectionString: DB });
const { rows } = await pool.query("select m.org_id from memberships m join users u on u.id = m.user_id where u.email = $1", [email]);
const orgId = rows[0].org_id;
const setOrg = (sql, params = []) => pool.query(`update organizations set ${sql} where id = $1`, [orgId, ...params]);
const plan = async (file, full = true) => {
  await page.goto("/app/more/plan");
  await page.waitForSelector('[data-testid="current-plan"]');
  await page.screenshot({ path: shot(file), fullPage: full });
};

if (MODE === "off") {
  await plan("01-plan-billing-off.png");
  const body = await page.textContent("body");
  if (!/Billing isn.t switched on yet/.test(body)) fail("billing-off notice missing");
  if (!/Free/.test(await page.textContent('[data-testid="current-plan"]'))) fail("current plan should be Free");
  if (await page.locator('[data-testid^="checkout-"]').count()) fail("checkout buttons shown while billing is off");
  if (await page.locator('[data-testid="manage-billing"]').count()) fail("manage billing shown while billing is off");
  if (/Test mode/.test(body)) fail("test-mode badge shown while billing is off");

  // Operator comp (scripts/set-plan.ts equivalent) shows honestly as complimentary
  await setOrg("plan = 'pro', plan_source = 'operator'");
  await plan("02-plan-billing-off-comped.png", false);
  const b2 = await page.textContent("body");
  if (!/Complimentary/.test(b2) || !/\(complimentary\)/.test(b2)) fail("comped plan not labelled");
  if (await page.locator('[data-testid^="checkout-"]').count()) fail("checkout shown while billing is off (comped)");

  // Public pricing page stays consistent with plans.ts and says it's not billed yet
  await page.goto("/pricing");
  const pb = await page.textContent("body");
  for (const s of ["$29", "$59", "$99", "not yet billed"]) if (!pb.includes(s)) fail(`pricing page missing "${s}"`);
  await page.screenshot({ path: shot("03-pricing-billing-off.png") });

  // Webhook endpoint is closed while billing is off
  const r = await page.request.post("/api/billing/webhook", { data: "{}", headers: { "stripe-signature": "t=1,v1=00" } });
  if (r.status() !== 503) fail(`webhook should be 503 while billing is off, got ${r.status()}`);
} else {
  await plan("10-plan-enabled-free.png");
  const body = await page.textContent("body");
  if (!/Test mode/.test(body)) fail("test-mode badge missing");
  for (const p of ["solo", "pro", "business"]) if (!(await page.locator(`[data-testid="checkout-${p}"]`).count())) fail(`checkout-${p} missing`);

  const periodEnd = new Date(Date.now() + 30 * 864e5);
  const sub = "plan = 'pro', plan_source = 'subscription', subscription_plan = 'pro', stripe_customer_id = 'cus_e2e_' || substr(id::text, 1, 8), stripe_subscription_id = 'sub_e2e', subscription_interval = 'month', current_period_end = $2";
  await setOrg(`${sub}, subscription_status = 'active', cancel_at_period_end = false, past_due_since = null`, [periodEnd]);
  await plan("11-plan-enabled-active.png", false);
  if (!/Renews on/.test(await page.textContent('[data-testid="renewal"]'))) fail("renewal date missing");
  if (!(await page.locator('[data-testid="manage-billing"]').count())) fail("manage billing missing");
  if (await page.locator('[data-testid^="checkout-"]').count()) fail("checkout shown with a live subscription");

  await setOrg(`${sub}, subscription_status = 'active', cancel_at_period_end = true, past_due_since = null`, [periodEnd]);
  await plan("12-plan-enabled-cancel-at-period-end.png", false);
  if (!/Cancels on/.test(await page.textContent('[data-testid="renewal"]'))) fail("cancel-at-period-end text missing");

  await setOrg(`${sub}, subscription_status = 'past_due', cancel_at_period_end = false, past_due_since = now() - interval '2 days'`, [periodEnd]);
  await plan("13-plan-enabled-past-due.png", false);
  if (!(await page.locator('[data-testid="past-due"]').count())) fail("past-due banner missing");

  // Grace over: the session itself enforces Free (lazy downgrade) — data untouched.
  await setOrg(`${sub}, subscription_status = 'past_due', cancel_at_period_end = false, past_due_since = now() - interval '9 days'`, [periodEnd]);
  await plan("14-plan-enabled-grace-expired.png", false);
  if (!/Free/.test(await page.textContent('[data-testid="current-plan"]'))) fail("grace-expired org should show Free");
  const after = await pool.query("select plan from organizations where id = $1", [orgId]);
  if (after.rows[0].plan !== "free") fail("lazy grace downgrade did not persist");

  await page.goto("/app/more/plan?checkout=success");
  await page.waitForSelector('[data-testid="checkout-success"]');
  await page.screenshot({ path: shot("15-plan-checkout-return.png") });

  // Viewer: sees status, no buttons
  await pool.query("update memberships set role = 'viewer' where org_id = $1", [orgId]);
  await setOrg("plan = 'free', plan_source = null, subscription_status = null, stripe_subscription_id = null, past_due_since = null");
  await plan("16-plan-enabled-viewer.png", false);
  if (await page.locator('[data-testid^="checkout-"]').count()) fail("viewer sees checkout");
  if (!/Only owners and admins/.test(await page.textContent("body"))) fail("viewer explanation missing");

  await page.goto("/pricing");
  const pb = await page.textContent("body");
  if (pb.includes("not yet billed")) fail("pricing page still says not billed while billing is on");
  await page.screenshot({ path: shot("17-pricing-billing-on.png") });
}

await pool.end();
await browser.close();
const relevant = errors.filter((e) => !/favicon|Failed to load resource: the server responded with a status of 404/.test(e));
if (relevant.length) fail(relevant.join("\n"));
console.log(`BILLING E2E (${MODE}) OK — screenshots in ${OUT}`);
