/**
 * E2E: native app wrapper + push notifications — PRODUCTION server WITHOUT push credentials.
 *   npm run build && APP_SECRET=… APP_URL=http://localhost:3100 PORT=3100 npm start &
 *   BASE=http://localhost:3100 node tests/e2e/native-app.mjs
 * Flow: owner registers → More → Notification settings: honest "push isn't switched on yet" on this
 * browser, admin "Push setup" panel lists what's missing → preferences toggles persist → a field
 * tech only sees their categories → a device is registered through the API (as the app does) and
 * shows under "Devices getting push" → "Send test notification" lands in the inbox (bell count) →
 * removing the device → push API is session-only, app-link files are off → the web app inside the
 * native shell (app user agent) hides the install hint → screenshots of the generated app icon,
 * Android adaptive icon, notification icon, splash screens and the bundled offline page.
 * Needs DATABASE_URL (default: dev DB). Screenshots → $OUT (default /mnt/project-files/paporwerk-scope/features/native-app/).
 */
import { chromium, devices } from "@playwright/test";
import { createECDH, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import pg from "pg";
import bcrypt from "bcryptjs";

const BASE = process.env.BASE ?? "http://localhost:3100";
const OUT = process.env.OUT ?? "/mnt/project-files/paporwerk-scope/features/native-app/";
const DB = process.env.DATABASE_URL ?? "postgres://scope:scope@localhost:5432/scope_dev";
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "../..");
fs.mkdirSync(OUT, { recursive: true });
const shot = (name) => path.join(OUT, name);
const fail = (msg) => {
  console.error("FAIL:", msg);
  process.exit(1);
};
const ok = (msg) => console.log("ok -", msg);

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH ?? "/opt/pw-browsers/chromium-1243/chrome-linux64/chrome" });
const phone = { ...devices["iPhone 13"], viewport: { width: 390, height: 844 } };
const errors = [];
const watch = (p, tag) => {
  p.on("pageerror", (e) => errors.push(`${tag} pageerror: ${e.message}`));
  p.on("console", (m) => m.type() === "error" && !/Failed to load resource/.test(m.text()) && errors.push(`${tag} console: ${m.text()}`));
};

/* ── Owner registers ── */
const ownerCtx = await browser.newContext({ ...phone, baseURL: BASE });
const page = await ownerCtx.newPage();
watch(page, "owner");
const stamp = Date.now();
await page.goto("/register");
await page.fill("#name", "Riley Owner");
await page.fill("#companyName", "Harbor Restoration");
await page.fill("#email", `native-${stamp}@example.test`);
await page.fill("#password", "correct-horse-battery");
await page.check('input[name="accept"]');
await page.click('button[type="submit"]');
await page.waitForURL(/\/app/);
const pool = new pg.Pool({ connectionString: DB });
const me = (await pool.query("select u.id as user_id, m.org_id from users u join memberships m on m.user_id = u.id where u.email = $1", [`native-${stamp}@example.test`])).rows[0];

/* ── More → Notification settings ── */
await page.goto("/app/more");
await page.getByRole("link", { name: /Notification settings/ }).click();
await page.waitForURL(/\/app\/more\/notifications/);
const dev = page.getByTestId("push-device");
await page.waitForFunction(() => document.querySelector('[data-testid="push-device"]')?.getAttribute("data-state") !== "loading");
const state = await dev.getAttribute("data-state");
if (state !== "not_configured") fail(`expected "not_configured" without VAPID keys, got ${state}`);
if (!(await page.getByTestId("push-state-title").innerText()).includes("isn't switched on yet")) fail("honest not-configured copy missing");
if (await page.getByRole("button", { name: /Enable push on this device/ }).count()) fail("enable button must not show when the server can't send");
const setup = await page.getByTestId("push-setup-panel").innerText();
if (!/Not switched on/.test(setup) || !/PUSH_ENABLED is not true/.test(setup)) fail(`admin push setup panel should explain what's missing: ${setup}`);
await page.screenshot({ path: shot("01-notification-settings.png"), fullPage: true });
ok("push status is honest without credentials; admin sees what's missing");

/* ── Preferences persist ── */
const payPush = page.getByTestId("pref-payments").getByRole("switch", { name: "Payments: push" });
if ((await payPush.getAttribute("aria-checked")) !== "true") fail("payments push should default on");
await payPush.click();
await page.waitForTimeout(600);
await page.reload();
if ((await page.getByTestId("pref-payments").getByRole("switch", { name: "Payments: push" }).getAttribute("aria-checked")) !== "false") fail("payments push toggle didn't persist");
const saved = await pool.query("select prefs from notification_preferences where org_id = $1 and user_id = $2", [me.org_id, me.user_id]);
if (saved.rows[0]?.prefs?.payments?.push !== false) fail("preferences not stored");
await page.getByTestId("notification-prefs").scrollIntoViewIfNeeded();
await page.screenshot({ path: shot("02-preferences-toggled.png") });
ok("category × channel toggles persist");

/* ── Register a device via the API (what the app / browser does) ── */
const e = createECDH("prime256v1");
e.generateKeys();
const sub = { platform: "web", token: `https://fcm.googleapis.com/fcm/send/e2e-${randomUUID()}`, keys: { p256dh: e.getPublicKey().toString("base64url"), auth: Buffer.from("e2e-auth-secret!").toString("base64url") }, label: "Chrome on Mac" };
const reg = await page.evaluate(async (body) => {
  const r = await fetch("/api/push/devices", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return { status: r.status, json: await r.json() };
}, sub);
if (reg.status !== 200 || !reg.json.ok) fail(`device registration failed: ${JSON.stringify(reg)}`);
const again = await page.evaluate(async (body) => (await fetch("/api/push/devices", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })).json(), sub);
if (again.id !== reg.json.id) fail("re-registering the same token must be idempotent");
const bad = await page.evaluate(async () => (await fetch("/api/push/devices", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ platform: "web", token: "https://evil.example/x", keys: { p256dh: "x", auth: "y" } }) })).status);
if (bad !== 400) fail(`bad subscription should be 400, got ${bad}`);
const iosTok = randomUUID().replace(/-/g, "") + randomUUID().replace(/-/g, "");
await page.evaluate(async (token) => fetch("/api/push/devices", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ platform: "ios", token, appVersion: "1.0 (1)", label: "iPhone app" }) }), iosTok);
const lookup = await page.evaluate(async (token) => (await fetch("/api/push/devices/lookup", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ platform: "web", token }) })).json(), sub.token);
if (!lookup.active) fail("lookup should report the registered device active");
await page.reload();
const devList = await page.getByTestId("push-devices").innerText();
if (!devList.includes("Chrome on Mac") || !devList.includes("iPhone app")) fail(`device list: ${devList}`);
if (devList.includes(sub.token) || devList.includes(iosTok)) fail("device tokens must never be shown");
ok("devices registered through the API (idempotent, validated) and listed without tokens");

/* ── Test notification → inbox ── */
await page.getByTestId("send-test").click();
await page.getByTestId("push-message").waitFor();
const msg = await page.getByTestId("push-message").innerText();
if (!/Test sent to your inbox/.test(msg)) fail(`test message: ${msg}`);
await page.screenshot({ path: shot("03-devices-and-test-sent.png"), fullPage: true });
await page.goto("/app");
await page.locator('[data-testid="unread-count"]:visible').first().waitFor({ timeout: 10000 });
await page.goto("/app/notifications");
const first = page.getByTestId("notification").first();
if (!(await first.innerText()).includes("Test notification")) fail("test notification not in the inbox");
if ((await first.getAttribute("data-unread")) !== "1") fail("test notification should be unread");
await page.screenshot({ path: shot("04-inbox-test-notification.png"), fullPage: true });
await page.getByTestId("notification-settings").click();
await page.waitForURL(/\/app\/more\/notifications/);
ok("test notification lands in the inbox; inbox gear opens settings");

/* ── Remove a device ── */
await page.getByRole("button", { name: "Remove iPhone app" }).click();
await page.waitForFunction(() => !document.querySelector('[data-testid="push-devices"]')?.textContent?.includes("iPhone app"));
const left = await pool.query("select platform, disabled_reason from push_devices where org_id = $1 and user_id = $2 order by platform", [me.org_id, me.user_id]);
if (JSON.stringify(left.rows) !== JSON.stringify([{ platform: "ios", disabled_reason: "user" }, { platform: "web", disabled_reason: null }])) fail(`device rows: ${JSON.stringify(left.rows)}`);
ok("removing a device disables it");

/* ── Field tech: only their categories, no admin panel ── */
const techEmail = `tech-${stamp}@example.test`;
const u = await pool.query("insert into users (email, name, password_hash) values ($1, 'Tess Tech', $2) returning id", [techEmail, await bcrypt.hash("field-tech-password-1", 10)]);
await pool.query("insert into memberships (org_id, user_id, role) values ($1, $2, 'field_tech')", [me.org_id, u.rows[0].id]);
const techCtx = await browser.newContext({ ...phone, baseURL: BASE });
const tech = await techCtx.newPage();
watch(tech, "tech");
await tech.goto("/login");
await tech.fill("#email", techEmail);
await tech.fill("#password", "field-tech-password-1");
await tech.click('button[type="submit"]');
await tech.waitForURL(/\/app/);
await tech.goto("/app/more/notifications");
const cats = await tech.getByTestId("notification-prefs").locator("li").evaluateAll((ls) => ls.map((l) => l.getAttribute("data-testid")));
if (JSON.stringify(cats) !== JSON.stringify(["pref-schedule", "pref-team"])) fail(`field tech categories: ${cats}`);
if (await tech.getByTestId("push-setup-panel").count()) fail("field tech must not see the admin push setup panel");
const otherOrg = await tech.evaluate(async (id) => (await fetch("/api/push/devices", { method: "DELETE", headers: { "content-type": "application/json" }, body: JSON.stringify({ id }) })).json(), reg.json.id);
if (otherOrg.disabled !== 0) fail("a teammate must not be able to switch off someone else's device");
await tech.screenshot({ path: shot("05-field-tech-preferences.png"), fullPage: true });
ok("field tech sees schedule + team only; can't touch the owner's device");

/* ── API is session-only; app-link files are off until configured ── */
const anon = await fetch(`${BASE}/api/push/status`);
if (anon.status !== 401) fail(`anonymous push status should be 401, got ${anon.status}`);
const csrf = await fetch(`${BASE}/api/push/test`, { method: "POST", headers: { origin: "https://evil.example" } });
if (csrf.status !== 403) fail(`cross-origin POST should be 403, got ${csrf.status}`);
for (const p of ["/.well-known/assetlinks.json", "/.well-known/apple-app-site-association"]) {
  const r = await fetch(`${BASE}${p}`);
  if (r.status !== 404) fail(`${p} should be 404 until configured, got ${r.status}`);
}
ok("push API needs a session (and same origin); app-link files are off");

/* ── Inside the native shell (app user agent) ── */
const appCtx = await browser.newContext({ ...phone, userAgent: `${phone.userAgent} PaporwerkScopeApp/1`, baseURL: BASE, storageState: await ownerCtx.storageState() });
const app = await appCtx.newPage();
watch(app, "app");
await app.goto("/app/more");
await app.waitForFunction(() => document.documentElement.classList.contains("native-shell"));
if (await app.getByText("Add Scope to your home screen").count()) fail("install hint must be hidden inside the app");
await app.screenshot({ path: shot("06-in-app-more.png"), fullPage: true });
await app.goto("/app/more/notifications");
await app.waitForFunction(() => document.querySelector('[data-testid="push-device"]')?.getAttribute("data-state") !== "loading");
// Capacitor isn't injected in a plain browser, so the UA fallback picks the platform from the UA.
if ((await app.getByTestId("push-device").getAttribute("data-platform")) !== "ios") fail("native platform should be detected as ios from the app user agent");
if ((await app.getByTestId("push-device").getAttribute("data-state")) !== "not_configured") fail("iOS push without APNs keys must say not configured");
await app.screenshot({ path: shot("07-in-app-notification-settings.png"), fullPage: true });
ok("native shell detected: install hint hidden, iOS push honestly not configured");

/* ── Generated native assets + bundled offline page ── */
const toData = (rel) => `data:image/png;base64,${fs.readFileSync(path.join(ROOT, rel)).toString("base64")}`;
const res = "android/app/src/main/res";
const gallery = await browser.newPage({ viewport: { width: 1100, height: 820 } });
await gallery.setContent(`<!doctype html><html><body style="margin:0;padding:32px;background:#f2f4f5;font:14px -apple-system,Segoe UI,Roboto,sans-serif;color:#1e2d36">
  <h2 style="margin:0 0 20px">Paporwerk Scope — generated app icons</h2>
  <div style="display:flex;gap:40px;align-items:flex-end;flex-wrap:wrap">
    <figure style="margin:0;text-align:center"><img src="${toData("ios/App/App/Assets.xcassets/AppIcon.appiconset/AppIcon-512@2x.png")}" style="width:180px;height:180px;border-radius:40px;box-shadow:0 8px 24px #0003"><figcaption>iOS (1024, rounded by iOS)</figcaption></figure>
    <figure style="margin:0;text-align:center"><div style="width:180px;height:180px;border-radius:50%;overflow:hidden;position:relative;box-shadow:0 8px 24px #0003"><img src="${toData(`${res}/mipmap-xxxhdpi/ic_launcher_background.png`)}" style="position:absolute;inset:-25%;width:150%;height:150%"><img src="${toData(`${res}/mipmap-xxxhdpi/ic_launcher_foreground.png`)}" style="position:absolute;inset:-25%;width:150%;height:150%"></div><figcaption>Android adaptive (circle mask)</figcaption></figure>
    <figure style="margin:0;text-align:center"><img src="${toData(`${res}/mipmap-xxxhdpi/ic_launcher_round.png`)}" style="width:120px;height:120px"><figcaption>Android legacy round</figcaption></figure>
    <figure style="margin:0;text-align:center"><div style="width:120px;height:120px;background:#1e2d36;border-radius:16px;display:flex;align-items:center;justify-content:center"><img src="${toData(`${res}/drawable-xxxhdpi/ic_stat_scope.png`)}" style="width:72px;height:72px"></div><figcaption>Notification icon</figcaption></figure>
    <figure style="margin:0;text-align:center"><div style="width:120px;height:120px;background:#555;border-radius:16px;display:flex;align-items:center;justify-content:center"><img src="${toData("public/icons/badge-96.png")}" style="width:72px;height:72px"></div><figcaption>Web Push badge</figcaption></figure>
  </div>
  <h2 style="margin:36px 0 16px">Store listing</h2>
  <img src="${toData("native/assets/play-feature-graphic-1024x500.png")}" style="width:614px;border-radius:12px;box-shadow:0 8px 24px #0002">
</body></html>`);
await gallery.screenshot({ path: shot("08-app-icons.png"), fullPage: true });
await gallery.setViewportSize({ width: 1100, height: 760 });
await gallery.setContent(`<!doctype html><html><body style="margin:0;padding:32px;background:#f2f4f5;font:14px -apple-system,Segoe UI,Roboto,sans-serif;color:#1e2d36">
  <h2 style="margin:0 0 20px">Splash screens</h2>
  <div style="display:flex;gap:32px;align-items:flex-start">
    <figure style="margin:0;text-align:center"><img src="${toData(`${res}/drawable-port-xhdpi/splash.png`)}" style="width:270px;border-radius:24px;box-shadow:0 8px 24px #0003"><figcaption>Android portrait</figcaption></figure>
    <figure style="margin:0;text-align:center"><img src="${toData("native/assets/splash-2732.png")}" style="width:270px;height:585px;object-fit:cover;border-radius:24px;box-shadow:0 8px 24px #0003"><figcaption>iPhone (2732² centre crop)</figcaption></figure>
    <figure style="margin:0;text-align:center"><img src="${toData(`${res}/drawable-land-xhdpi/splash.png`)}" style="width:400px;border-radius:18px;box-shadow:0 8px 24px #0003"><figcaption>Android landscape</figcaption></figure>
  </div>
</body></html>`);
await gallery.screenshot({ path: shot("09-splash-screens.png"), fullPage: true });
const offline = await browser.newPage({ ...phone });
const html = fs.readFileSync(path.join(ROOT, "native/shell/offline.html"), "utf8").replaceAll("__SERVER_URL__", BASE).replace('src="p-mark-128.png"', `src="${toData("native/shell/p-mark-128.png")}"`);
await offline.setContent(html);
if (!(await offline.getByText("Can't reach Scope right now").count())) fail("offline page copy missing");
if ((await offline.locator("#capture").getAttribute("href")) !== `${BASE}/offline/capture`) fail("offline page should link to the offline capture screen");
await offline.screenshot({ path: shot("10-native-offline-page.png") });
ok("app icon, splash and offline fallback screenshots");

await pool.end();
await browser.close();
if (errors.length) fail(`console/page errors:\n${errors.join("\n")}`);
console.log(`E2E native-app OK — screenshots in ${OUT}`);
