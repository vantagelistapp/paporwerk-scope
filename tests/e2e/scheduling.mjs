/**
 * E2E: scheduling + notifications + calendar feed — PRODUCTION server.
 *   npm run build && APP_SECRET=… APP_URL=http://localhost:3100 PORT=3100 npm start &
 *   BASE=http://localhost:3100 node tests/e2e/scheduling.mjs
 * Flow: owner (browser in Chicago) registers → Business plan → project with a property address +
 * two field techs → project "Schedule visit" (location from the property, tech assigned, 1 h
 * reminder; first save sets the org zone from the browser) → double-booking warning → agenda +
 * week strip → Home "Today" card → event page (maps link, .ics download) → private calendar feed
 * (ICS parses) → reminder sweep at a simulated time → field tech sees the bell count, the reminder
 * in the inbox, only their own events, completes the visit → desktop week + month views.
 * Needs DATABASE_URL (default: dev DB). Screenshots → $OUT (default /mnt/project-files/paporwerk-scope/features/scheduling/).
 */
import { chromium, devices } from "@playwright/test";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import pg from "pg";
import bcrypt from "bcryptjs";

const BASE = process.env.BASE ?? "http://localhost:3100";
const OUT = process.env.OUT ?? "/mnt/project-files/paporwerk-scope/features/scheduling/";
const DB = process.env.DATABASE_URL ?? "postgres://scope:scope@localhost:5432/scope_dev";
const TZ = "America/Chicago";
fs.mkdirSync(OUT, { recursive: true });
const shot = (name) => path.join(OUT, name);
const fail = (msg) => {
  console.error("FAIL:", msg);
  process.exit(1);
};
const ok = (msg) => console.log("ok -", msg);

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH ?? "/opt/pw-browsers/chromium-1243/chrome-linux64/chrome" });
const phone = { ...devices["iPhone 13"], viewport: { width: 390, height: 844 }, timezoneId: TZ };
const errors = [];
const watch = (p, tag) => {
  p.on("pageerror", (e) => errors.push(`${tag} pageerror: ${e.message}`));
  // 404s are expected where the test opens an event the field tech may not see.
  p.on("console", (m) => m.type() === "error" && !/404|Failed to load resource/.test(m.text()) && errors.push(`${tag} console: ${m.text()}`));
};

/* Local wall clock in Chicago → pick a start later today (or tomorrow when it's very late). */
const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: TZ, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).formatToParts(new Date()).map((p) => [p.type, p.value]));
const today = `${parts.year}-${parts.month}-${parts.day}`;
const nowMin = Number(parts.hour) * 60 + Number(parts.minute);
const lateNight = nowMin >= 22 * 60 + 15;
const startMin = lateNight ? 9 * 60 : Math.min(23 * 60 + 30, Math.ceil((nowMin + 75) / 15) * 15);
const visitDay = lateNight ? new Date(Date.parse(`${today}T12:00:00Z`) + 864e5).toISOString().slice(0, 10) : today;
const hhmm = `${String(Math.floor(startMin / 60)).padStart(2, "0")}:${String(startMin % 60).padStart(2, "0")}`;

/* ── Owner: register, Business plan, project with an address, two field techs ── */
const ownerCtx = await browser.newContext({ ...phone, baseURL: BASE, acceptDownloads: true });
const page = await ownerCtx.newPage();
watch(page, "owner");
const stamp = Date.now();
await page.goto("/register");
await page.fill("#name", "Dana Field");
await page.fill("#companyName", "Northline Renovation");
await page.fill("#email", `sched-${stamp}@example.test`);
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
execFileSync("npx", ["tsx", "scripts/set-plan.ts", orgId, "business"], { stdio: "inherit", env: { ...process.env, DATABASE_URL: DB } });
const prop = await pool.query("insert into properties (org_id, name, address_line1, city, region, postal_code) values ($1, 'Kessler house', '14 Oak Lane', 'Springfield', 'IL', '62704') returning id", [orgId]);
await pool.query("update projects set property_id = $1 where id = $2", [prop.rows[0].id, pid]);
const hash = await bcrypt.hash("field-tech-password-1", 10);
async function addTech(name, email) {
  const u = await pool.query("insert into users (email, name, password_hash) values ($1, $2, $3) returning id", [email, name, hash]);
  await pool.query("insert into memberships (org_id, user_id, role) values ($1, $2, 'field_tech')", [orgId, u.rows[0].id]);
  return u.rows[0].id;
}
const techEmail = `tom-${stamp}@example.test`;
await addTech("Tom Tech", techEmail);
await addTech("Tia Tech", `tia-${stamp}@example.test`);
if ((await pool.query("select time_zone from organizations where id = $1", [orgId])).rows[0].time_zone !== null) fail("org time zone should start unset");
ok("owner on Business with a project, property address and two field techs");

/* ── Project → Schedule visit ── */
await page.goto(`/app/projects/${pid}`);
await page.getByTestId("project-schedule-strip").waitFor();
await page.screenshot({ path: shot("01-project-strip.png") });
await page.getByTestId("project-schedule-strip").click();
await page.waitForURL(/\/schedule$/);
await page.getByText("Nothing scheduled").waitFor();
await page.screenshot({ path: shot("02-project-schedule-empty.png") });
await page.getByTestId("project-schedule-visit").click();
const loc = await page.locator("#ev-location").inputValue();
if (loc !== "14 Oak Lane, Springfield, IL 62704") fail(`location not prefilled from the property: "${loc}"`);
await page.fill("#ev-date", visitDay);
await page.fill("#ev-time", hhmm);
await page.getByRole("radio", { name: "1h 30m" }).click();
await page.getByTestId("assignee-list").getByRole("button", { name: /Tom Tech/ }).click();
if ((await page.locator("#ev-reminder").inputValue()) !== "60") fail("default reminder should be 1 hour");
await page.fill("#ev-notes", "Gate code 4417. Meet Pat at the side door.");
await page.screenshot({ path: shot("03-schedule-sheet.png") });
await page.getByTestId("event-save").click();
await page.getByTestId("project-upcoming").waitFor({ timeout: 15000 });
await page.screenshot({ path: shot("04-project-upcoming.png"), fullPage: true });
const ev = (await pool.query("select * from schedule_events where project_id = $1", [pid])).rows[0];
if (!ev) fail("event not stored");
if ((await pool.query("select time_zone from organizations where id = $1", [orgId])).rows[0].time_zone !== TZ) fail("org time zone not set from the browser on first save");
const localStart = new Intl.DateTimeFormat("en-US", { timeZone: TZ, hourCycle: "h23", hour: "2-digit", minute: "2-digit" }).format(ev.starts_at);
if (localStart !== hhmm) fail(`stored start ${ev.starts_at.toISOString()} is ${localStart} in Chicago, expected ${hhmm}`);
if (ev.title !== "Site visit · Kessler kitchen refresh") fail(`title ${ev.title}`);
ok(`site visit stored for ${visitDay} ${hhmm} Chicago (${ev.starts_at.toISOString()}), org zone set from browser`);

/* ── Schedule screen: double-booking warning, agenda, week strip ── */
await page.goto(`/app/schedule${visitDay === today ? "" : `?d=${visitDay}`}`);
await page.getByTestId("agenda").waitFor();
await page.getByTestId("schedule-new").click();
await page.getByRole("radio", { name: "Inspection" }).click();
await page.fill("#ev-title", "City framing inspection");
await page.fill("#ev-date", visitDay);
await page.fill("#ev-time", hhmm);
await page.getByTestId("assignee-list").getByRole("button", { name: /Dana Field/ }).click(); // unselect me
await page.getByTestId("assignee-list").getByRole("button", { name: /Tom Tech/ }).click();
await page.getByTestId("conflict-warning").waitFor({ timeout: 10000 });
if (!(await page.getByTestId("conflict-warning").innerText()).includes("Tom Tech")) fail("conflict warning should name Tom Tech");
await page.screenshot({ path: shot("05-double-booking-warning.png") });
await page.getByTestId("assignee-list").getByRole("button", { name: /Tom Tech/ }).click();
await page.getByTestId("assignee-list").getByRole("button", { name: /Tia Tech/ }).click();
await page.getByTestId("conflict-warning").waitFor({ state: "detached", timeout: 10000 });
await page.getByTestId("event-save").click();
await page.locator('[data-testid="event-row"]', { hasText: "City framing inspection" }).waitFor({ timeout: 15000 });
const rows = await page.getByTestId("event-row").count();
if (rows < 2) fail(`agenda shows ${rows} events`);
await page.screenshot({ path: shot("06-agenda-week-strip.png"), fullPage: true });
ok("double-booking warned (not blocked), agenda + week strip");

/* ── Home "Today" card ── */
await page.goto("/app");
const todayCard = page.getByTestId("home-today");
await todayCard.waitFor();
if (visitDay === today) {
  if (!(await todayCard.innerText()).includes("Site visit · Kessler kitchen refresh")) fail("Home Today card misses the visit");
  ok("Home Today card lists the visit");
} else console.log("note - late night: visit is tomorrow, Today card checked for presence only");
await todayCard.scrollIntoViewIfNeeded();
await page.screenshot({ path: shot("07-home-today.png") });

/* ── Event page: maps link, add to calendar ── */
await page.goto(`/app/schedule/${ev.id}`);
await page.getByTestId("event-title").waitFor();
const maps = await page.getByTestId("event-location").getAttribute("href");
if (!maps?.startsWith("https://www.google.com/maps/search/?api=1&query=14%20Oak%20Lane")) fail(`maps link ${maps}`);
await page.screenshot({ path: shot("08-event-detail.png"), fullPage: true });
const [dl] = await Promise.all([page.waitForEvent("download"), page.getByTestId("event-ics").click()]);
const single = fs.readFileSync(await dl.path(), "utf8");
if (!single.startsWith("BEGIN:VCALENDAR\r\n") || !single.includes(`UID:${ev.id}@paporwerk-scope`) || !/DTSTART:\d{8}T\d{6}Z/.test(single)) fail("single-event .ics invalid");
ok("event page: maps link + .ics download");

/* ── Calendar subscription (owner, everything) ── */
await page.goto("/app/schedule/subscribe");
await page.getByRole("radio", { name: /Everything on the company schedule/ }).click();
await page.getByTestId("feed-generate").click();
const feedUrl = await page.getByTestId("feed-url").inputValue();
if (!/^http:\/\/localhost:3100\/api\/calendar\/[A-Za-z0-9_-]{30,}\.ics$/.test(feedUrl)) fail(`feed url ${feedUrl}`);
await page.screenshot({ path: shot("09-calendar-subscription.png"), fullPage: true });
const unfold = (t) => t.replace(/\r\n[ \t]/g, "");
const feedRes = await fetch(feedUrl.replace("http://localhost:3100", BASE));
if (feedRes.status !== 200 || !feedRes.headers.get("content-type")?.startsWith("text/calendar")) fail(`feed status ${feedRes.status}`);
const feed = unfold(await feedRes.text());
const vevents = feed.split("BEGIN:VEVENT").length - 1;
if (vevents !== 2) fail(`owner "all" feed should have 2 events, got ${vevents}`);
if (!feed.includes("DESCRIPTION:") || !feed.includes("Gate code 4417.") || !feed.includes("LOCATION:14 Oak Lane\\, Springfield\\, IL 62704")) fail("feed escaping / content wrong");
if (feed.split("\r\n").some((l) => l.length > 0 && !/^[A-Z-]+[;:]/.test(l) && l !== "")) fail("feed has malformed lines");
ok("private ICS feed parses (2 events, escaped text, UTC times)");

/* ── Reminder at a simulated time ── */
const due = new Date(ev.reminder_at.getTime() + 60_000).toISOString();
const sweep1 = execFileSync("npm", ["run", "-s", "reminders", "--", `--at=${due}`], { env: { ...process.env, DATABASE_URL: DB } }).toString();
const sweep2 = execFileSync("npm", ["run", "-s", "reminders", "--", `--at=${due}`], { env: { ...process.env, DATABASE_URL: DB } }).toString();
console.log("   ", sweep1.trim(), "|", sweep2.trim());
const rem = await pool.query("select count(*)::int n from notifications where entity_id = $1 and kind = 'schedule.reminder'", [ev.id]);
if (rem.rows[0].n !== 1) fail(`expected exactly 1 reminder, got ${rem.rows[0].n}`);
ok("reminder sent once (second sweep is a no-op)");

/* ── Field tech: bell, inbox, only own events, completes ── */
const techCtx = await browser.newContext({ ...phone, baseURL: BASE });
const tech = await techCtx.newPage();
watch(tech, "tech");
await tech.goto("/login");
await tech.fill("#email", techEmail);
await tech.fill("#password", "field-tech-password-1");
await tech.click('button[type="submit"]');
await tech.waitForURL(/\/app/);
await tech.getByTestId("notification-bell").getByTestId("unread-count").waitFor({ timeout: 15000 });
const unread = Number(await tech.getByTestId("notification-bell").getByTestId("unread-count").innerText());
if (unread < 2) fail(`tech should have ≥ 2 unread (assigned + reminder), got ${unread}`);
await tech.screenshot({ path: shot("10-tech-home-bell.png") });
await tech.getByTestId("notification-bell").click();
await tech.waitForURL(/\/app\/notifications$/);
const reminderItem = tech.getByTestId("notification").filter({ hasText: "Coming up: Site visit · Kessler kitchen refresh" });
await reminderItem.waitFor();
await tech.screenshot({ path: shot("11-tech-inbox.png") });
await reminderItem.click();
await tech.waitForURL(new RegExp(`/app/schedule/${ev.id}$`));
await tech.screenshot({ path: shot("12-tech-event.png"), fullPage: true });
await tech.goto(`/app/schedule${visitDay === today ? "" : `?d=${visitDay}`}`);
await tech.getByTestId("agenda").waitFor();
const techText = await tech.getByTestId("agenda").innerText();
if (!techText.includes("Site visit · Kessler kitchen refresh")) fail("tech misses own visit");
if (techText.includes("City framing inspection")) fail("tech sees an event they are not on");
if (await tech.getByTestId("schedule-new").count()) fail("field tech should not get the Schedule button");
await tech.screenshot({ path: shot("13-tech-schedule.png"), fullPage: true });
const other = (await pool.query("select id from schedule_events where org_id = $1 and title = 'City framing inspection'", [orgId])).rows[0].id;
const r404 = await tech.goto(`/app/schedule/${other}`);
if (r404?.status() !== 404) fail(`tech opening someone else's event: ${r404?.status()}`);
await tech.goto(`/app/schedule/${ev.id}`);
await tech.getByTestId("event-complete").click();
await tech.getByText("Completed", { exact: true }).waitFor({ timeout: 10000 });
if (await tech.getByTestId("event-edit").count()) fail("field tech should not see Edit");
await tech.screenshot({ path: shot("14-tech-completed.png"), fullPage: true });
await tech.goto("/app/schedule/subscribe");
if (await tech.getByRole("radio", { name: /Everything/ }).count()) fail("field tech offered the whole-company feed");
await tech.getByTestId("feed-generate").click();
const techFeed = unfold(await (await fetch((await tech.getByTestId("feed-url").inputValue()).replace("http://localhost:3100", BASE))).text());
if ((techFeed.split("BEGIN:VEVENT").length - 1) !== 1 || techFeed.includes("City framing inspection")) fail("tech feed should hold only the tech's visit");
await tech.getByTestId("feed-revoke").click();
await tech.getByTestId("feed-generate").getByText("Create my calendar link").waitFor();
ok("field tech: bell count, reminder in inbox, only own events (404 on others), completed, own-only feed");

/* ── Desktop week + month ── */
const desk = await browser.newContext({ viewport: { width: 1360, height: 900 }, baseURL: BASE, timezoneId: TZ, storageState: await ownerCtx.storageState() });
const dp = await desk.newPage();
watch(dp, "desktop");
await dp.goto(`/app/schedule${visitDay === today ? "" : `?d=${visitDay}`}`);
await dp.getByTestId("week-grid").waitFor();
if (!(await dp.getByTestId("week-grid").innerText()).includes("City framing inspection")) fail("week grid misses the inspection");
await dp.screenshot({ path: shot("15-desktop-week.png"), fullPage: true });
await dp.getByRole("tab", { name: "month" }).click();
await dp.getByTestId("month-grid").waitFor();
await dp.screenshot({ path: shot("16-desktop-month.png"), fullPage: true });
await dp.goto("/app/more/company#time-zone");
if ((await dp.locator("#c-tz").inputValue()) !== TZ) fail("company time zone select should show America/Chicago");
await dp.locator("#time-zone").scrollIntoViewIfNeeded();
await dp.screenshot({ path: shot("17-company-time-zone.png") });
ok("desktop week + month views, company time zone");

/* ── Revoked feed is dead ── */
await page.goto("/app/schedule/subscribe");
await page.getByTestId("feed-revoke").click();
await page.getByTestId("feed-generate").getByText("Create my calendar link").waitFor();
const dead = await fetch(feedUrl.replace("http://localhost:3100", BASE));
if (dead.status !== 404) fail(`revoked feed answered ${dead.status}`);
ok("revoked feed → 404");

await pool.end();
await browser.close();
if (errors.length) fail(`console/page errors:\n${errors.join("\n")}`);
console.log(`E2E scheduling OK — screenshots in ${OUT}`);
