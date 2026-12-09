// Offline capture E2E against a running production server (service worker is prod-only).
//   npm run build && PORT=3100 npm start &   then:   node tests/e2e/offline.mjs
// Env: BASE (default http://localhost:3100), CHROME_PATH, DATABASE_URL (dev DB, for duplicate checks),
//      SHOTS (screenshot dir, default /mnt/project-files/paporwerk-scope/features/offline-capture/).
import { chromium } from "playwright";
import pg from "pg";
import sharp from "sharp";
import fs from "node:fs";

const BASE = process.env.BASE ?? "http://localhost:3100";
const SHOTS = process.env.SHOTS ?? "/mnt/project-files/paporwerk-scope/features/offline-capture/";
fs.mkdirSync(SHOTS, { recursive: true });
const db = new pg.Client({ connectionString: process.env.DATABASE_URL ?? "postgres://scope:scope@localhost:5432/scope_dev" });
await db.connect();
// Local test DB only: the sign-up limiter (5/hour/IP) would block repeated runs.
await db.query("delete from rate_limits where key like 'register:%'");

const assert = (cond, msg) => {
  if (!cond) throw new Error("ASSERTION FAILED: " + msg);
  console.log("✓", msg);
};

const launch = process.env.CHROME_PATH || fs.existsSync("/usr/bin/google-chrome") ? { executablePath: process.env.CHROME_PATH ?? "/usr/bin/google-chrome" } : {};
const browser = await chromium.launch(launch);
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, baseURL: BASE });
const page = await ctx.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push("pageerror: " + e.message));
const logs = [];
page.on("console", (m) => logs.push(`${m.type()}: ${m.text()}`));
process.on("uncaughtException", async (e) => {
  console.error(e.message);
  console.error(errors.concat(logs.slice(-15)).join("\n"));
  await page.screenshot({ path: "/tmp/offline-e2e-failure.png" }).catch(() => undefined);
  console.error(
    await page
      .evaluate(
        () =>
          new Promise((res) => {
            const r = indexedDB.open("paporwerk-scope-device");
            r.onsuccess = () => {
              const tx = r.result.transaction("kv");
              const k = tx.objectStore("kv").getAllKeys();
              const v = tx.objectStore("kv").getAll();
              tx.oncomplete = () => res(JSON.stringify({ keys: k.result, values: v.result }).slice(0, 800));
            };
            r.onerror = () => res("no db");
          }),
      )
      .catch((e) => String(e)),
  );
  process.exit(1);
});

// 1. Register a throwaway user and create a project.
const email = `offline-${Date.now()}@example.test`;
await page.goto("/register");
await page.fill("#name", "Riley Field");
await page.fill("#companyName", "Offline Test Co");
await page.fill("#email", email);
await page.fill("#password", "correct-horse-battery");
await page.check('input[name="accept"]');
await page.click('button[type="submit"]');
await page.waitForURL(/\/app/);
await page.goto("/app/projects/new");
await page.fill("#np-name", "Basement Waterproofing").catch(() => undefined);
await page.click("#np-type");
await page.click('label:has(input[value="walkthrough"])');
await page.click("#np-location");
await page.click('label:has(input[name="ui-locationChoice"][value="new"])');
await page.fill("#np-addr", "12 Cellar Lane");
await page.fill("#np-city", "Springfield");
await page.click("#np-location-done");
await page.click('button[type="submit"]');
await page.waitForURL(/\/projects\/[0-9a-f-]{36}\/capture/, { timeout: 20000 });
const projectId = page.url().match(/projects\/([0-9a-f-]{36})/)[1];
const projectName = (await db.query("select name from projects where id=$1", [projectId])).rows[0].name;
console.log("project", projectId, projectName);

// 2. Let the service worker install + take control, and the device data (identity + recent projects) land in IndexedDB.
await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
await page.reload();
await page.waitForFunction(() => !!navigator.serviceWorker.controller, null, { timeout: 15000 });
await page.waitForFunction(
  (pid) =>
    new Promise((res) => {
      const r = indexedDB.open("paporwerk-scope-device");
      r.onsuccess = () => {
        try {
          const g = r.result.transaction("kv").objectStore("kv").get("projects");
          g.onsuccess = () => res(Array.isArray(g.result) && g.result.some((p) => p.id === pid));
          g.onerror = () => res(false);
        } catch {
          res(false);
        }
      };
      r.onerror = () => res(false);
    }),
  projectId,
  { timeout: 15000, polling: 500 },
);
const cached = await page.evaluate(async () => !!(await caches.match("/offline/capture")));
assert(cached, "service worker precached the offline capture shell");

// 3. Lose signal, navigate to the capture screen → offline shell with the project preselected.
await ctx.setOffline(true);
await page.goto(`/app/projects/${projectId}/capture`);
await page.waitForURL(/\/offline\/capture/, { timeout: 15000 });
await page.getByTestId("offline-project-name").waitFor({ timeout: 15000 });
assert((await page.getByTestId("offline-project-name").textContent()).trim() === projectName, "offline shell opened with the project preselected");
assert(await page.getByText("Offline", { exact: true }).isVisible(), "shell shows offline state");
await page.screenshot({ path: `${SHOTS}01-offline-shell.png` });

// 3a. Typed note
await page.getByRole("button", { name: "Type a note" }).click();
await page.getByLabel("Note").fill("Basement north wall: efflorescence about 14 ft, re-seal and paint with masonry waterproofer");
await page.getByRole("button", { name: "Save note" }).click();
await page.getByText(/Note saved on this device/).waitFor();

// 3b. Measurement (Area L × W)
await page.getByRole("button", { name: "Measure" }).click();
const sheet = page.locator("dialog[open]");
await sheet.locator('input[placeholder="12\'6\\""]').nth(0).fill("14'");
await sheet.locator('input[placeholder="12\'6\\""]').nth(1).fill("10'6\"");
await sheet.getByRole("button", { name: "Save measurement only" }).click();
await page.getByText(/Measurement saved on this device/).waitFor();
await sheet.getByRole("button", { name: "Close" }).first().click();

// 3c. Photo (small generated JPEG)
const jpeg = await sharp({ create: { width: 64, height: 48, channels: 3, background: { r: 90, g: 120, b: 140 } } }).jpeg().toBuffer();
await page.getByTestId("offline-photo-input").setInputFiles({ name: "wall.jpg", mimeType: "image/jpeg", buffer: jpeg });
await page.getByText(/Photo saved on this device/).waitFor();

// 4. Pending state
await page.getByText("3 items waiting to sync · offline").waitFor({ timeout: 10000 });
assert(true, "pending count shows 3 items waiting to sync");
assert((await page.locator('[data-queue-status="pending"]').count()) === 3, "3 per-item rows waiting to sync");
await page.evaluate(() => window.scrollTo(0, 0));
await page.screenshot({ path: `${SHOTS}02-pending.png`, fullPage: true });
// Keep a raw copy of the queued items (incl. blobs) for the forced replay later.
await page.evaluate(
  () =>
    new Promise((res) => {
      const r = indexedDB.open("paporwerk-scope-offline");
      r.onsuccess = () => {
        const g = r.result.transaction("uploads").objectStore("uploads").getAll();
        g.onsuccess = () => {
          window.__saved = g.result;
          res(true);
        };
      };
    }),
);
const before = await counts();
assert(before.transcripts === 0 && before.measurements === 0 && before.photos === 0, "nothing reached the server while offline");

// 5. Back online → auto sync
await ctx.setOffline(false);
await page.getByText("All synced").waitFor({ timeout: 30000 });
assert((await page.locator('[data-queue-status="synced"]').count()) === 3, "all 3 items show Synced");
await page.waitForTimeout(5500); // let the "saved" notice fade
await page.evaluate(() => window.scrollTo(0, 0));
await page.screenshot({ path: `${SHOTS}03-synced.png`, fullPage: true });
const after = await counts();
assert(after.transcripts === 1 && after.measurements === 1 && after.photos === 1, `synced exactly once (${JSON.stringify(after)})`);

// 6. Forced replay: put the same items (same clientIds) back in the queue and flush again.
await page.evaluate(
  () =>
    new Promise((res) => {
      const r = indexedDB.open("paporwerk-scope-offline");
      r.onsuccess = () => {
        const tx = r.result.transaction("uploads", "readwrite");
        for (const it of window.__saved) tx.objectStore("uploads").put({ ...it, status: "pending" }, it.id);
        tx.oncomplete = () => {
          window.dispatchEvent(new Event("online"));
          res(true);
        };
      };
    }),
);
await page.waitForFunction(
  () =>
    new Promise((res) => {
      const r = indexedDB.open("paporwerk-scope-offline");
      r.onsuccess = () => {
        const g = r.result.transaction("uploads").objectStore("uploads").count();
        g.onsuccess = () => res(g.result === 0);
      };
    }),
  null,
  { timeout: 20000, polling: 500 },
);
const replayed = await counts();
assert(replayed.transcripts === 1 && replayed.measurements === 1 && replayed.photos === 1, "forced replay created no duplicates");

// 7. They appear on the project.
await page.goto(`/app/projects/${projectId}/capture`);
await page.getByText(/efflorescence about 14 ft/).first().waitFor({ timeout: 15000 });
assert(true, "typed note appears in the project's capture feed");
await page.goto(`/app/projects/${projectId}/capture/measure`);
await page.getByText(/147/).first().waitFor({ timeout: 15000 });
assert(true, "measurement (147 sq ft) appears on the measure screen");
await page.screenshot({ path: `${SHOTS}04-measure-screen-synced.png`, fullPage: true });
await page.goto(`/app/projects/${projectId}/photos`);
await page.waitForLoadState("networkidle");
assert((await page.locator('img[src*="/api/media/"]').count()) >= 1, "photo appears on the project's photos tab");

await page.goto("/app");
await page.getByText("Uploads & Sync").waitFor();
await page.getByText("Uploads & Sync").scrollIntoViewIfNeeded();
await page.screenshot({ path: `${SHOTS}06-home-sync-row.png` });

// 8. Logout warns about unsynced captures instead of silently destroying them.
await page.goto("/app/more/account");
await page.waitForLoadState("networkidle");
await ctx.setOffline(true);
await page.evaluate(
  (pid) =>
    new Promise((res) => {
      const d = indexedDB.open("paporwerk-scope-device");
      d.onsuccess = () => {
        const g = d.result.transaction("kv").objectStore("kv").get("identity");
        g.onsuccess = () => {
          const me = g.result;
          const q = indexedDB.open("paporwerk-scope-offline");
          q.onsuccess = () => {
            const id = crypto.randomUUID();
            const tx = q.result.transaction("uploads", "readwrite");
            tx.objectStore("uploads").put(
              {
                id, kind: "note", endpoint: "/api/capture/text", createdAt: Date.now(), owner: { userId: me.userId, orgId: me.orgId },
                fields: { projectId: pid, clientId: id, text: "Sump pump discharge line disconnected", queueUserId: me.userId, queueOrgId: me.orgId },
                attempts: 0, lastError: null, status: "pending", lastAttemptAt: null,
              },
              id,
            );
            tx.oncomplete = () => res(true);
          };
        };
      };
    }),
  projectId,
);
await page.getByRole("button", { name: "Log out" }).click();
await page.getByText("1 capture hasn’t synced yet").waitFor({ timeout: 10000 });
assert(true, "logout warns when unsynced captures exist");
await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
await page.waitForTimeout(300);
await page.screenshot({ path: `${SHOTS}05-logout-warning.png` });
await page.getByRole("button", { name: "Cancel" }).click();
await ctx.setOffline(false);
await page.evaluate(() => window.dispatchEvent(new Event("online")));
await page.waitForTimeout(3000);
assert((await counts()).transcripts === 2, "the kept capture synced after cancelling logout");

console.log(errors.length ? errors.join("\n") : "no page errors");
await browser.close();
await db.end();
console.log("OFFLINE E2E OK");

async function counts() {
  const q = async (t) => Number((await db.query(`select count(*)::int as n from ${t} where project_id=$1`, [projectId])).rows[0].n);
  return { transcripts: await q("transcripts"), measurements: await q("measurements"), photos: await q("photos") };
}
