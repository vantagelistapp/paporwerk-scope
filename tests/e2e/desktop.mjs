import { chromium } from "@playwright/test";
const pid = process.argv[2];
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH ?? "/usr/bin/google-chrome" });
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, baseURL: "http://localhost:3100", storageState: "/tmp/state.json", colorScheme: "dark" });
const page = await ctx.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
for (const [n, u] of [["d-home", "/app"], ["d-scope", `/app/projects/${pid}/scope`], ["d-pricing", `/app/projects/${pid}/pricing`], ["d-photos", `/app/projects/${pid}/photos`], ["d-site", "/"]]) {
  await page.goto(u); await page.waitForTimeout(800);
  await page.screenshot({ path: `/tmp/shots/${n}.png` });
}
console.log(errors.join("\n") || "no errors");
await browser.close();
