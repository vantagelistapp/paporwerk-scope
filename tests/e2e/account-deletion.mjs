/**
 * E2E: App Store / Play readiness — PRODUCTION server.
 *   npm run build && APP_SECRET=… APP_URL=http://localhost:3100 PORT=3100 npm start &
 *   BASE=http://localhost:3100 node tests/e2e/account-deletion.mjs
 * Flow (iPhone 13):
 *  1. Owner registers (Free plan) and creates a project; a stored photo is seeded for the company.
 *  2. Inside a simulated iOS app (app user agent): Plan & usage shows the current plan with a neutral
 *     note and NO prices, checkout, "Manage billing" or "Compare plans"; the Business reports upgrade
 *     card is neutral (no "See plans"); /pricing and /about bounce back into the app. The same pages
 *     in a normal browser still show prices and "See plans".
 *  3. The owner is also the only owner of a second company with a member → More → Account → Delete
 *     account shows "Deleted with your account" + "Action needed"; "Make owner" hands that company over.
 *  4. Password + DELETE → public /account-deletion confirmation; the user, the solo company, its rows and
 *     its stored files are gone, the second company and its new owner remain, the old session is dead.
 * Needs DATABASE_URL (default: dev DB) and the server's storage dir (default ./.data/storage).
 * Screenshots → $OUT (default /mnt/project-files/paporwerk-scope/features/store-readiness/).
 */
import { chromium, devices } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import pg from "pg";
import bcrypt from "bcryptjs";

const BASE = process.env.BASE ?? "http://localhost:3100";
const OUT = process.env.OUT ?? "/mnt/project-files/paporwerk-scope/features/store-readiness/";
const DB = process.env.DATABASE_URL ?? "postgres://scope:scope@localhost:5432/scope_dev";
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "../..");
const STORAGE = path.resolve(ROOT, process.env.STORAGE_LOCAL_DIR ?? ".data/storage");
fs.mkdirSync(OUT, { recursive: true });
const shot = (name) => path.join(OUT, name);
const fail = (msg) => {
  console.error("FAIL:", msg);
  process.exit(1);
};
const ok = (msg) => console.log("ok -", msg);

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH ?? "/opt/pw-browsers/chromium-1243/chrome-linux64/chrome" });
const phone = { ...devices["iPhone 13"], viewport: { width: 390, height: 844 } };
const APP_UA = `${phone.userAgent} PaporwerkScopeApp/1`;
const errors = [];
const watch = (p, tag) => {
  p.on("pageerror", (e) => errors.push(`${tag} pageerror: ${e.message}`));
  p.on("console", (m) => m.type() === "error" && !/Failed to load resource/.test(m.text()) && errors.push(`${tag} console: ${m.text()}`));
};
const pool = new pg.Pool({ connectionString: DB });
const q = async (sql, args = []) => (await pool.query(sql, args)).rows;

/* ── 1. Owner registers, creates a project; a stored photo is seeded ── */
const stamp = Date.now();
const email = `delete-${stamp}@example.test`;
const PW = "correct-horse-battery";
const web = await browser.newContext({ ...phone, baseURL: BASE });
const page = await web.newPage();
watch(page, "web");
await page.goto("/register");
await page.fill("#name", "Mara Quill");
await page.fill("#companyName", "Quill Restoration");
await page.fill("#email", email);
await page.fill("#password", PW);
await page.check('input[name="accept"]');
await page.click('button[type="submit"]');
await page.waitForURL(/\/app/);
await page.goto("/app/projects/new");
await page.fill("#np-name", "Alder St water damage");
await page.click('button[type="submit"]');
await page.waitForURL(/\/app\/projects\/[0-9a-f-]{36}/, { timeout: 20000 });
const pid = /\/projects\/([0-9a-f-]{36})/.exec(page.url())[1];
const [{ org_id: soloOrg, user_id: userId }] = await q("select p.org_id, m.user_id from projects p join memberships m on m.org_id = p.org_id where p.id = $1", [pid]);
const photoKey = `org/${soloOrg}/photos/${randomUUID()}-original.jpg`;
fs.mkdirSync(path.dirname(path.join(STORAGE, photoKey)), { recursive: true });
fs.writeFileSync(path.join(STORAGE, photoKey), "jpeg-bytes");
await q("insert into photos (org_id, project_id, original_key, display_key, thumb_key, mime_type, size_bytes, sha256) values ($1,$2,$3,$3,$3,'image/jpeg',10,'x')", [soloOrg, pid, photoKey]);

// Second company: Mara is its only owner, Theo is a member.
const [{ id: bigOrg }] = await q("insert into organizations (name, plan) values ('Northwind Builders', 'business') returning id");
const [{ id: theoId }] = await q("insert into users (email, name, password_hash) values ($1, 'Theo Brandt', $2) returning id", [`theo-${stamp}@example.test`, await bcrypt.hash(PW, 10)]);
await q("insert into memberships (org_id, user_id, role) values ($1, $2, 'owner'), ($1, $3, 'member')", [bigOrg, userId, theoId]);
await q("insert into projects (org_id, name, created_by, reference_number) values ($1, 'Harbor office fit-out', $2, 'P-0001')", [bigOrg, userId]);
ok("owner registered with a project + photo, and owns a second company with a member");

/* ── 2. Simulated iOS app: no purchase UI ── */
const app = await browser.newContext({ ...phone, userAgent: APP_UA, baseURL: BASE, storageState: await web.storageState() });
const ios = await app.newPage();
watch(ios, "ios");
await ios.goto("/app/more/plan");
await ios.getByTestId("store-plan-note").waitFor();
const planText = await ios.locator("main").innerText();
// (The AI spend meter's usage figure is not a price; plan prices look like "$29/mo" or "/month".)
if (/\$\d+(\.\d\d)?\s?(\/\s?mo|\/month|per month)|Listed at/i.test(planText)) fail(`plan page in the iOS app shows a plan price: ${planText.match(/.{0,30}\$\d+.{0,30}/)?.[0]}`);
for (const bad of [/Compare plans/i, /Manage billing/i, /Upgrade/i, /contact support/i, /checkout/i]) if (bad.test(planText)) fail(`plan page in the iOS app shows ${bad}`);
if (await ios.getByTestId("upgrade-chooser").count()) fail("checkout chooser rendered in the app");
const html = await ios.content();
if (/\$\d+\/mo/.test(html)) fail("plan page HTML in the app still contains prices");
if (!(await ios.getByTestId("current-plan").isVisible())) fail("current plan not shown in the app");
await ios.getByTestId("plan-included").waitFor();
if (!(await ios.evaluate(() => document.documentElement.classList.contains("store-restricted")))) fail("<html> not marked store-restricted in the app");
await ios.screenshot({ path: shot("01-ios-plan-page.png"), fullPage: true });
ok("iOS app: Plan & usage shows the plan and usage, no prices or purchase buttons");

await ios.goto("/app/reports");
await ios.getByTestId("reports-upgrade").waitFor();
if (await ios.getByRole("link", { name: "See plans" }).isVisible().catch(() => false)) fail("'See plans' visible on the reports upgrade card in the app");
if (!(await ios.getByTestId("store-feature-note").first().isVisible())) fail("neutral feature note not visible in the app");
if (/Pro and Business/.test(await ios.getByTestId("reports-upgrade").innerText())) fail("upgrade copy visible in the app");
await ios.screenshot({ path: shot("02-ios-reports-feature-note.png") });
await ios.goto("/app/invoices");
if (await ios.getByRole("link", { name: "See plans" }).isVisible().catch(() => false)) fail("'See plans' visible on invoices in the app");
for (const p of ["/pricing", "/about"]) {
  await ios.goto(p);
  if (!/\/app(\/|$|\?)/.test(new URL(ios.url()).pathname + "/")) fail(`${p} not redirected into the app (at ${ios.url()})`);
}
await ios.goto("/support");
for (const l of await ios.locator('footer a[href="/pricing"], nav a[href="/pricing"]').all()) if (await l.isVisible()) fail("Pricing link visible on a marketing page in the app");
ok("iOS app: feature upgrade cards are neutral, /pricing and /about bounce back, pricing links hidden");

// The web keeps its purchase UI.
await page.goto("/app/more/plan");
if (!/\$\d+\/mo/.test(await page.locator("main").innerText())) fail("web plan page lost its prices");
await page.goto("/app/reports");
await page.getByRole("link", { name: "See plans" }).waitFor();
ok("web: prices and 'See plans' still shown");

/* ── 3. Delete account screen: per-company outcome + transfer ownership ── */
await ios.goto("/app/more/account");
await ios.getByTestId("delete-account-link").scrollIntoViewIfNeeded();
await ios.screenshot({ path: shot("03-account-delete-entry.png") });
await ios.getByTestId("delete-account-link").click();
await ios.waitForURL(/\/app\/more\/account\/delete/);
await ios.getByTestId("org-impact-delete_company").waitFor();
await ios.getByTestId("org-impact-blocked").waitFor();
if (!(await ios.getByTestId("delete-account-submit").isDisabled())) fail("delete button enabled while a company is blocked");
await ios.screenshot({ path: shot("04-delete-account-overview.png") });
// "Delete the company too" needs the typed company name before the button can enable.
await ios.getByLabel("Delete Northwind Builders and all its data too").check();
await ios.fill("#del-confirm", "DELETE");
await ios.getByLabel("Type the company name").fill("Northwind");
await ios.getByTestId("blocked-hint").waitFor();
await ios.getByLabel("Type the company name").fill("northwind builders");
await ios.getByLabel("Type the company name").scrollIntoViewIfNeeded();
await ios.evaluate(() => window.scrollBy(0, -260));
await ios.screenshot({ path: shot("05-delete-company-too.png") });
await ios.getByLabel("Delete Northwind Builders and all its data too").uncheck();
await ios.fill("#del-confirm", "");
await ios.getByLabel("New owner of Northwind Builders").selectOption({ label: "Theo Brandt · Estimator" });
await ios.getByRole("button", { name: "Make owner" }).click();
await ios.getByTestId("org-impact-leave").waitFor({ timeout: 10000 });
const roles = await q("select user_id, role from memberships where org_id = $1", [bigOrg]);
if (roles.find((r) => r.user_id === theoId)?.role !== "owner" || roles.find((r) => r.user_id === userId)?.role !== "admin") fail(`ownership not transferred: ${JSON.stringify(roles)}`);
ok("blocked company resolved by making Theo the owner");
await ios.evaluate(() => window.scrollTo(0, 0));
await ios.screenshot({ path: shot("06-after-transfer.png"), fullPage: true });

/* ── 4. Confirm and delete ── */
await ios.fill("#del-pw", "wrong-password-123");
await ios.fill("#del-confirm", "DELETE");
await ios.getByTestId("delete-account-submit").click();
await ios.getByText("That password isn't right.").waitFor();
await ios.fill("#del-pw", PW);
await ios.getByTestId("delete-account-form").scrollIntoViewIfNeeded();
await ios.screenshot({ path: shot("07-confirm-form.png") });
await ios.getByTestId("delete-account-submit").click();
await ios.waitForURL(/\/account-deletion\?deleted=company/, { timeout: 20000 });
await ios.getByTestId("account-deleted").waitFor();
await ios.screenshot({ path: shot("08-deleted-confirmation.png") });
ok("account deleted, confirmation page shown");

if ((await q("select 1 from users where id = $1", [userId])).length) fail("user row still exists");
if ((await q("select 1 from organizations where id = $1", [soloOrg])).length) fail("solo company still exists");
if ((await q("select 1 from projects where org_id = $1", [soloOrg])).length) fail("solo company's projects still exist");
if ((await q("select 1 from sessions where user_id = $1", [userId])).length) fail("sessions not revoked");
if (!(await q("select 1 from organizations where id = $1", [bigOrg])).length) fail("second company was deleted");
if ((await q("select created_by from projects where org_id = $1", [bigOrg]))[0]?.created_by !== null) fail("second company's project not detached from the deleted user");
const [rec] = await q("select org_id, user_id, metadata from audit_events where action = 'account.delete' and entity_id = $1", [userId]);
if (!rec || rec.org_id !== null || JSON.stringify(rec.metadata).includes(email)) fail(`deletion audit record wrong: ${JSON.stringify(rec)}`);
let gone = false;
for (let i = 0; i < 40 && !gone; i++) {
  gone = !fs.existsSync(path.join(STORAGE, photoKey));
  if (!gone) await new Promise((r) => setTimeout(r, 250));
}
if (!gone) fail("stored photo not purged by the storage job");
ok("database rows, sessions and stored files removed; other company intact; audit record has no email");

// The old session (web context) is dead everywhere.
await page.goto("/app");
await page.waitForURL(/\/login/);
await page.fill("#email", email);
await page.fill("#password", PW);
await page.click('button[type="submit"]');
await page.getByText(/incorrect/i).waitFor();
ok("old sessions signed out; the account can't sign in any more");

/* ── Public page (Play Console URL) ── */
const pub = await (await browser.newContext({ ...phone, baseURL: BASE })).newPage();
watch(pub, "public");
await pub.goto("/account-deletion");
await pub.getByRole("heading", { name: "Delete your account" }).waitFor();
await pub.screenshot({ path: shot("09-public-account-deletion.png"), fullPage: true });
const desk = await (await browser.newContext({ viewport: { width: 1280, height: 900 }, baseURL: BASE })).newPage();
await desk.goto("/privacy#deletion");
await desk.screenshot({ path: shot("10-privacy-deletion-desktop.png") });

await pool.end();
await browser.close();
if (errors.length) fail(`console/page errors:\n${errors.join("\n")}`);
console.log("account-deletion e2e OK — screenshots in", OUT);
