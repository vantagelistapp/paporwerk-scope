/**
 * E2E: business reports — PRODUCTION server.
 *   npm run build && APP_SECRET=… APP_URL=http://localhost:3100 PORT=3100 npm start &
 *   BASE=http://localhost:3100 node tests/e2e/reports.mjs
 * Flow: register → Free plan shows the honest upgrade card → Pro → seed a realistic company through
 * the DB (crew, ~30 projects, estimates & scopes of work in every state incl. a declined-then-accepted
 * revision, change orders with credits, invoices + payments across 14 months, schedule visits, field
 * captures) → reports on iPhone (this month, last 12 months, chart tooltip, "How this is calculated",
 * crew filter, custom range, empty period) → CSV exports (checked) → desktop dark + light → Home + More
 * entry points.
 * Needs DATABASE_URL (default: dev DB). Screenshots → $OUT (default /mnt/project-files/paporwerk-scope/features/reports/).
 */
import { chromium, devices } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import pg from "pg";

const BASE = process.env.BASE ?? "http://localhost:3100";
const OUT = process.env.OUT ?? "/mnt/project-files/paporwerk-scope/features/reports/";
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
const noOverflow = async (p, where) => {
  const w = await p.evaluate(() => [document.documentElement.scrollWidth, window.innerWidth]);
  if (w[0] > w[1] + 1) fail(`${where}: page scrolls sideways (${w[0]} > ${w[1]})`);
};

/* ── Owner registers ── */
const ctxPhone = await browser.newContext({ ...phone, baseURL: BASE, acceptDownloads: true });
const page = await ctxPhone.newPage();
watch(page, "phone");
const email = `rep-${Date.now()}@example.test`;
await page.goto("/register");
await page.fill("#name", "Maria Lindqvist");
await page.fill("#companyName", "Lindqvist Builders");
await page.fill("#email", email);
await page.fill("#password", "correct-horse-battery");
await page.check('input[name="accept"]');
await page.click('button[type="submit"]');
await page.waitForURL(/\/app/);

const pool = new pg.Pool({ connectionString: DB });
const { org_id: orgId, user_id: ownerId } = (await pool.query("select m.org_id, m.user_id from memberships m join users u on u.id = m.user_id where u.email = $1", [email])).rows[0];
await pool.query("update organizations set plan = 'free', time_zone = 'America/Chicago' where id = $1", [orgId]);

/* ── Free plan: honest upgrade card ── */
await page.goto("/app/reports");
await page.getByTestId("reports-upgrade").waitFor();
await page.screenshot({ path: shot("01-free-plan-upgrade.png") });
await pool.query("update organizations set plan = 'pro' where id = $1", [orgId]);

/* ── Seed a realistic company (deterministic pseudo-random) ── */
let seed = 42;
const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const pick = (xs) => xs[Math.floor(rnd() * xs.length)];
const DAY = 864e5;
const now = Date.now();
const ago = (days, hour = 15) => {
  const d = new Date(now - days * DAY);
  d.setUTCHours(hour, Math.floor(rnd() * 60), 0, 0);
  return d.getTime() > now ? new Date(now - 3600e3) : d;
};
const iso = (d) => d.toISOString().slice(0, 10);
const crew = [];
for (const [name, role] of [["Jonah Reyes", "field_tech"], ["Priya Natarajan", "field_tech"], ["Sam Okafor", "member"], ["Lena Brandt", "admin"]]) {
  const u = (await pool.query("insert into users (email, name, password_hash) values ($1, $2, 'x') returning id", [`${randomUUID().slice(0, 8)}-${email}`, name])).rows[0];
  await pool.query("insert into memberships (org_id, user_id, role) values ($1, $2, $3)", [orgId, u.id, role]);
  crew.push({ id: u.id, name, role });
}
const people = [ownerId, ...crew.map((c) => c.id)];
const techs = crew.filter((c) => c.role === "field_tech").map((c) => c.id);
const NAMES = ["Kessler kitchen", "Oak St bath remodel", "Harbor View deck", "Maple Ave roof", "Lindell basement", "Pine Ct siding", "Rivera porch", "Unit 4B turnover", "Granger addition", "Elm St windows",
  "Westside office paint", "Carter garage", "Hilltop fence", "Brookside flooring", "Summit HVAC swap", "Ortiz laundry room", "Lakeview gutters", "Park Pl water damage", "Morales attic", "Birch Ln tile",
  "Ridge Rd drywall", "Cedar cabin", "Willow St stairs", "Main St storefront", "Foster patio", "Ashby kitchen island", "Glen Ave doors", "Quincy condo refresh", "Dover mudroom", "Fairway clubhouse"];
const MODES = ["quick_scope", "walkthrough", "project_documentation", "condition_report"];
let docN = 0, invN = 0;
const projectsSeeded = [];
for (let i = 0; i < NAMES.length; i++) {
  const age = Math.floor(rnd() * 420) + 3; // first contact up to ~14 months ago
  const p = (await pool.query("insert into projects (org_id, name, mode, reference_number, created_by, created_at) values ($1, $2, $3, $4, $5, $6) returning id", [orgId, NAMES[i], pick(MODES), `P-R${i + 1}`, ownerId, ago(age + 5)])).rows[0];
  projectsSeeded.push({ id: p.id, age });
  const preparer = pick([ownerId, crew[2].id, crew[3].id]);
  const total = (2000 + Math.floor(rnd() * 380) * 100 + Math.floor(rnd() * 100) / 100).toFixed(2);
  const kind = rnd() < 0.25 ? "scope_of_work" : "estimate";
  const approvedAt = ago(age, 14);
  const sentAt = ago(age, 16);
  const outcome = age < 12 ? pick(["pending", "pending", "accepted", "declined"]) : pick(["accepted", "accepted", "accepted", "declined", "expired", "revised"]);
  const doc = (await pool.query(
    "insert into documents (org_id, project_id, kind, number, title, sent_at, created_by, created_at) values ($1, $2, $3, $4, $5, $6, $7, $8) returning id",
    [orgId, p.id, kind, `${kind === "estimate" ? "EST" : "SOW"}-${String(++docN).padStart(4, "0")}`, NAMES[i], kind === "estimate" ? sentAt : null, preparer, approvedAt],
  )).rows[0];
  const snap = (t) => JSON.stringify({ sections: [{ id: "pricing", title: "Pricing", blocks: [{ type: "pricing", pricing: { total: t, validDays: 30, currency: "USD" } }] }] });
  let rev = 1;
  let oldRev = null;
  if (outcome === "revised") {
    oldRev = (await pool.query("insert into document_revisions (org_id, document_id, revision, revision_code, snapshot, snapshot_sha256, status, approved_at) values ($1,$2,1,'Rev 1',$3,'x','superseded',$4) returning id", [orgId, doc.id, snap((Number(total) * 1.15).toFixed(2)), approvedAt])).rows[0].id;
    rev = 2;
  }
  const r = (await pool.query(
    "insert into document_revisions (org_id, document_id, revision, revision_code, snapshot, snapshot_sha256, status, approved_at, client_signed_at) values ($1,$2,$3,$4,$5,'x','approved',$6,$7) returning id",
    [orgId, doc.id, rev, `Rev ${rev}`, snap(total), approvedAt, kind === "scope_of_work" && (outcome === "accepted" || outcome === "revised") ? ago(age - 2) : null],
  )).rows[0];
  if (kind === "scope_of_work") {
    await pool.query("insert into share_links (org_id, revision_id, token_hash, created_by, created_at) values ($1,$2,$3,$4,$5)", [orgId, r.id, randomUUID(), preparer, sentAt]);
    if (outcome === "declined") await pool.query("insert into signature_requests (org_id, project_id, document_id, revision_id, token_hash, signer_name, status, snapshot_sha256, created_at, declined_at) values ($1,$2,$3,$4,$5,'Client','declined','x',$6,$7)", [orgId, p.id, doc.id, r.id, randomUUID(), sentAt, ago(age - 3)]);
  } else if (outcome === "accepted" || outcome === "declined") {
    await pool.query("update documents set client_response = $1, client_response_at = $2, client_response_method = 'email', client_response_revision_id = $3 where id = $4", [outcome, ago(Math.max(0, age - 4)), r.id, doc.id]);
  } else if (outcome === "revised") {
    await pool.query("update documents set client_response = 'declined', client_response_at = $1, client_response_method = 'phone', client_response_revision_id = $2 where id = $3", [ago(age - 1), oldRev, doc.id]);
    await pool.query("update documents set client_response = 'accepted', client_response_at = $1, client_response_revision_id = $2 where id = $3", [ago(Math.max(0, age - 6)), r.id, doc.id]);
  }
  const won = outcome === "accepted" || outcome === "revised";
  if (!won) continue;
  if (kind === "scope_of_work") await pool.query("insert into contract_baselines (org_id, project_id, items, settings, total, status, source) values ($1,$2,'[]','{}',$3,'active','signed')", [orgId, p.id, total]);
  // change orders: adds, a credit, pending, declined
  const nCo = Math.floor(rnd() * 3);
  for (let c = 1; c <= nCo; c++) {
    const credit = rnd() < 0.25;
    const amount = ((credit ? -1 : 1) * (150 + Math.floor(rnd() * 3000))).toFixed(2);
    const status = pick(["approved", "approved", "approved", "issued", "declined"]);
    const when = ago(Math.max(1, age - 10 - c * 5));
    await pool.query(
      "insert into change_orders (org_id, project_id, number, title, status, approved_total, approved_at, sent_at, declined_at, created_by, created_at) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$8)",
      [orgId, p.id, c, credit ? "Credit: owner-supplied fixtures" : pick(["Rot found behind tub", "Add recessed lights", "Upgrade to quartz", "Extra outlet circuit", "Code: GFCI + AFCI"]), status,
        status === "approved" ? amount : null, status === "approved" ? when : null, when, status === "declined" ? when : null, preparer],
    );
  }
  // invoices: deposit + progress/final with payments
  const parts = age > 60 ? [0.3, 0.4, 0.3] : age > 20 ? [0.3, 0.4] : [0.3];
  let k = 0;
  for (const share of parts) {
    const issue = new Date(now - Math.max(0, age - 3 - k * 25) * DAY);
    const due = new Date(issue.getTime() + 15 * DAY);
    const amt = (Number(total) * share).toFixed(2);
    const paidAll = rnd() < 0.7 && due.getTime() < now + 10 * DAY;
    const partial = !paidAll && rnd() < 0.3;
    const paid = paidAll ? amt : partial ? (Number(amt) / 2).toFixed(2) : "0.00";
    const status = paidAll ? "paid" : partial ? "partially_paid" : "sent";
    const inv = (await pool.query(
      "insert into invoices (org_id, project_id, number, status, billing_type, title, issue_date, due_date, subtotal, total, amount_paid, balance_due, sent_at, created_by) values ($1,$2,$3,$4,'progress',$5,$6,$7,$8,$8,$9,$10,$11,$12) returning id",
      [orgId, p.id, `INV-${String(++invN).padStart(4, "0")}`, status, k === 0 ? "Deposit" : "Progress", iso(issue), iso(due), amt, paid, (Number(amt) - Number(paid)).toFixed(2), issue, ownerId],
    )).rows[0];
    if (Number(paid) > 0) {
      const rec = new Date(Math.min(now - DAY / 2, issue.getTime() + Math.floor(rnd() * 20) * DAY));
      await pool.query("insert into invoice_payments (org_id, invoice_id, project_id, amount, method, received_on, created_by) values ($1,$2,$3,$4,$5,$6,$7)", [orgId, inv.id, p.id, paid, pick(["check", "ach", "card"]), iso(rec), ownerId]);
    }
    k++;
  }
}
// Schedule visits + field captures over the last ~14 months, heavier recently
let events = 0, capturesN = 0;
for (let d = 420; d >= 0; d--) {
  if (rnd() < (d < 60 ? 0.85 : 0.45)) {
    const p = pick(projectsSeeded).id;
    const tech = pick(techs);
    const allDay = rnd() < 0.2;
    const start = ago(d, 14);
    const end = new Date(start.getTime() + (allDay ? DAY : (1 + Math.floor(rnd() * 6)) * 3600e3 / 2));
    const status = d === 0 ? "scheduled" : rnd() < 0.85 ? "completed" : rnd() < 0.5 ? "cancelled" : "scheduled";
    const ev = (await pool.query("insert into schedule_events (org_id, project_id, type, title, starts_at, ends_at, all_day, status, created_by) values ($1,$2,'site_visit','Site visit',$3,$4,$5,$6,$7) returning id", [orgId, p, start, end, allDay, status, ownerId])).rows[0];
    await pool.query("insert into schedule_event_assignees (org_id, event_id, user_id) values ($1,$2,$3)", [orgId, ev.id, tech]);
    events++;
    const n = Math.floor(rnd() * 9);
    for (let c = 0; c < n; c++) {
      const who = rnd() < 0.8 ? tech : pick(people);
      const at = new Date(start.getTime() + c * 600e3);
      const kind = pick(["photo", "photo", "photo", "voice", "note", "measure"]);
      if (kind === "photo") await pool.query("insert into photos (org_id, project_id, original_key, display_key, thumb_key, mime_type, size_bytes, sha256, captured_at, created_by) values ($1,$2,'x','x','x','image/jpeg',1,'x',$3,$4)", [orgId, p, at, who]);
      if (kind === "voice") await pool.query("insert into recordings (org_id, project_id, storage_key, mime_type, size_bytes, sha256, recorded_at, created_by) values ($1,$2,'x','audio/webm',1,'x',$3,$4)", [orgId, p, at, who]);
      if (kind === "note") await pool.query("insert into transcripts (org_id, project_id, provider, original_text, created_at, created_by) values ($1,$2,'manual','Note',$3,$4)", [orgId, p, at, who]);
      if (kind === "measure") await pool.query("insert into measurements (org_id, project_id, label, value, unit, created_at, created_by) values ($1,$2,'Wall',10,'lf',$3,$4)", [orgId, p, at, who]);
      capturesN++;
    }
    if (rnd() < 0.3) await pool.query("insert into audit_events (org_id, user_id, project_id, action, entity_type, entity_id, metadata, created_at) values ($1,$2,$3,'punch_item.done','punch_item',$4,'{\"from\":\"open\"}',$5)", [orgId, tech, p, randomUUID(), start]);
  }
}
console.log(`seeded ${NAMES.length} projects, ${docN} proposals, ${invN} invoices, ${events} visits, ${capturesN} captures`);

/* ── Phone: this month ── */
await page.goto("/app/reports");
await page.getByTestId("report-kpis").waitFor();
for (const id of ["kpi-win-rate", "kpi-avg-job", "kpi-co-net", "kpi-collected", "kpi-captures", "report-sales", "report-money", "report-crew"]) await page.getByTestId(id).waitFor();
await noOverflow(page, "this month");
await page.screenshot({ path: shot("02-phone-this-month-top.png") });
await page.screenshot({ path: shot("03-phone-this-month-full.png"), fullPage: true });

/* ── Range: last 12 months ── */
await page.getByRole("button", { name: "Last 12 months" }).click();
await page.waitForURL(/preset=last_12_months/);
await page.getByTestId("chart-sales").waitFor();
await page.waitForFunction(() => !document.querySelector("[aria-busy=true]"));
const rangeText = await page.getByTestId("report-range").textContent();
if (!/compared with/.test(rangeText)) fail(`range caption: ${rangeText}`);
const sent12 = await page.getByTestId("report-sales").locator("dd").first().textContent();
if (Number(sent12) < 10) fail(`expected many proposals in 12 months, got ${sent12}`);
await noOverflow(page, "12 months");
await page.screenshot({ path: shot("04-phone-12-months-full.png"), fullPage: true });

/* chart tooltip on tap */
const moneyChart = page.getByTestId("chart-money");
await moneyChart.scrollIntoViewIfNeeded();
const cols = moneyChart.locator('rect[role="button"]');
if ((await cols.count()) !== 12) fail(`money chart should have 12 monthly columns, has ${await cols.count()}`);
await cols.nth(10).focus();
await moneyChart.getByRole("status").waitFor();
await page.evaluate(() => window.scrollBy(0, -60));
await moneyChart.screenshot({ path: shot("05-phone-chart-tooltip.png") });

/* how it's calculated + table view */
const sales = page.getByTestId("report-sales");
await sales.getByText("How this is calculated").click();
await sales.getByText("Show as table").click();
await sales.screenshot({ path: shot("06-phone-sales-explained.png") });

/* CSV exports */
for (const section of ["sales", "money", "change-orders", "crew"]) {
  const card = page.getByTestId(section === "change-orders" ? "report-change-orders" : `report-${section}`);
  const [dl] = await Promise.all([page.waitForEvent("download"), card.getByRole("link", { name: /as CSV/ }).click()]);
  const file = await dl.path();
  const text = fs.readFileSync(file, "utf8");
  const lines = text.trim().split(/\r\n/);
  if (!text.startsWith("﻿")) fail(`${section} CSV has no BOM`);
  if (lines.length < 2) fail(`${section} CSV has no rows`);
  if (!dl.suggestedFilename().includes(section === "money" ? "invoices" : section === "crew" ? "crew-activity" : section)) fail(`bad filename ${dl.suggestedFilename()}`);
  fs.copyFileSync(file, shot(`csv-${section}.csv`));
}

/* crew member filter */
await page.getByLabel("Crew member").selectOption({ label: "Jonah Reyes" });
await page.waitForURL(/member=/);
await page.waitForFunction(() => !document.querySelector("[aria-busy=true]"));
const crewCard = page.getByTestId("report-crew");
await crewCard.getByText("Jonah Reyes").first().waitFor();
if ((await crewCard.getByText("Priya Natarajan").count()) !== 0) fail("crew filter didn't narrow the list");
await crewCard.scrollIntoViewIfNeeded();
await crewCard.screenshot({ path: shot("07-phone-crew-one-member.png") });

/* custom range with nothing in it → explanatory empty states */
await page.getByLabel("Crew member").selectOption({ label: "Everyone" });
await page.waitForURL((u) => !u.search.includes("member="));
await page.getByRole("button", { name: "Custom" }).click();
await page.fill('input[name="from"]', "2020-01-01");
await page.fill('input[name="to"]', "2020-01-31");
await page.getByRole("button", { name: "Apply" }).click();
await page.waitForURL(/preset=custom/);
await page.getByText("No proposals sent in this period").waitFor();
await page.getByText("No field activity in this period").waitFor();
await page.screenshot({ path: shot("08-phone-empty-period.png"), fullPage: true });

/* entry points */
await page.goto("/app/more");
await page.getByRole("link", { name: /Business reports/ }).waitFor();
await page.screenshot({ path: shot("09-phone-more-entry.png") });
await page.goto("/app");
await page.getByRole("link", { name: /Business reports/ }).waitFor();

/* ── Desktop, dark (default) and light ── */
const desk = await browser.newContext({ viewport: { width: 1440, height: 1000 }, baseURL: BASE });
await desk.addCookies((await ctxPhone.cookies()).map((c) => ({ ...c })));
const d = await desk.newPage();
watch(d, "desktop");
await d.goto("/app/reports?preset=ytd");
await d.getByTestId("chart-money").waitFor();
await d.screenshot({ path: shot("10-desktop-ytd-dark.png"), fullPage: true });
await d.evaluate(() => localStorage.setItem("scope-theme", "light"));
await d.goto("/app/reports?preset=this_quarter");
await d.getByTestId("chart-sales").waitFor();
await d.screenshot({ path: shot("11-desktop-quarter-light.png"), fullPage: true });
await d.getByRole("link", { name: "Business reports" }).first().waitFor(); // sidebar

/* phone light, 12 months */
await page.evaluate(() => localStorage.setItem("scope-theme", "light"));
await page.goto("/app/reports?preset=last_12_months");
await page.getByTestId("chart-money").waitFor();
await page.screenshot({ path: shot("12-phone-12-months-light.png"), fullPage: true });

await pool.end();
await browser.close();
if (errors.length) fail(errors.join("\n"));
console.log(`reports e2e OK — screenshots in ${OUT}`);
