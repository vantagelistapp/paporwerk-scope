/**
 * E2E: client e-signature against a running PRODUCTION server.
 *   npm run build && APP_SECRET=… APP_URL=http://localhost:3100 PORT=3100 npm start &
 *   BASE=http://localhost:3100 node tests/e2e/esign.mjs
 * Needs DATABASE_URL (default: dev DB) to upgrade the throwaway org to Pro and seed one scope item.
 * Screenshots → $OUT (default /mnt/project-files/paporwerk-scope/features/e-signature/).
 */
import { chromium, devices } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import pg from "pg";

const BASE = process.env.BASE ?? "http://localhost:3100";
const OUT = process.env.OUT ?? "/mnt/project-files/paporwerk-scope/features/e-signature/";
const DB = process.env.DATABASE_URL ?? "postgres://scope:scope@localhost:5432/scope_dev";
fs.mkdirSync(OUT, { recursive: true });
const shot = (name) => path.join(OUT, name);
const fail = (msg) => {
  console.error("FAIL:", msg);
  process.exit(1);
};

const browser = await chromium.launch(process.env.CHROME_PATH || fs.existsSync("/usr/bin/google-chrome") ? { executablePath: process.env.CHROME_PATH ?? "/usr/bin/google-chrome" } : {});
const phone = { ...devices["iPhone 13"], viewport: { width: 390, height: 844 } };
const errors = [];
const watch = (p, tag) => {
  p.on("pageerror", (e) => errors.push(`${tag} pageerror: ${e.message}`));
  p.on("console", (m) => m.type() === "error" && errors.push(`${tag} console: ${m.text()}`));
};

/* ── Contractor: register, project, seed one scope item, upgrade to Pro ── */
const contractor = await browser.newContext({ ...phone, baseURL: BASE, acceptDownloads: true });
const page = await contractor.newPage();
watch(page, "contractor");
const email = `esign-${Date.now()}@example.test`;
await page.goto("/register");
await page.fill("#name", "Dana Field");
await page.fill("#companyName", "Northline Renovation");
await page.fill("#email", email);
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
const { rows } = await pool.query("select org_id from projects where id = $1", [pid]);
const orgId = rows[0].org_id;
await pool.query("update organizations set plan = 'pro' where id = $1", [orgId]);
await pool.query(
  `insert into scope_items (org_id, project_id, trade, category, proposed_action, quantity, unit, quantity_status, trace)
   values ($1, $2, 'drywall', 'repair', 'Repair water-stained ceiling drywall near sink, prime and paint to match', '24', 'sf', 'confirmed', '[{"kind":"user_instruction"}]'::jsonb),
          ($1, $2, 'electrical', 'replace', 'Replace 3 countertop outlets with GFCI receptacles', '3', 'ea', 'confirmed', '[{"kind":"user_instruction"}]'::jsonb)`,
  [orgId, pid],
);
await pool.end();

/* ── Generate + approve a Scope of Work ── */
await page.goto(`/app/projects/${pid}/documents`);
await page.getByText("Scope of Work", { exact: true }).first().click();
await page.getByRole("button", { name: /Generate draft/ }).click();
await page.waitForURL(/\/app\/documents\/[0-9a-f-]{36}/, { timeout: 30000 });
const docUrl = page.url().split("?")[0];
await page.getByRole("button", { name: /Approve revision/ }).click();
const anyway = page.getByRole("button", { name: /Approve anyway/ });
if (await anyway.isVisible({ timeout: 3000 }).catch(() => false)) await anyway.click();
await page.waitForTimeout(2500);
await page.goto(docUrl);

/* ── Request signature ── */
await page.getByTestId("request-signature").click();
await page.fill("#sig-name", "Pat Kessler");
await page.fill("#sig-phone", "+1 555 010 2030");
await page.fill("#sig-msg", "Hi Pat, here is the scope we walked through on Tuesday. Please sign when ready.");
await page.waitForTimeout(400);
await page.screenshot({ path: shot("01-request-sheet.png") });
await page.getByRole("button", { name: /Create signing link/ }).click();
await page.getByTestId("signature-link").waitFor({ timeout: 15000 });
await page.waitForTimeout(400);
await page.screenshot({ path: shot("01b-link-ready.png") });
const signUrl = await page.getByRole("textbox", { name: "Signing link" }).inputValue();
if (!/\/sign\/[A-Za-z0-9_-]{40,}$/.test(signUrl)) fail(`unexpected signing url ${signUrl}`);
console.log("SIGN URL", signUrl.replace(/[A-Za-z0-9_-]{40,}$/, "<token>"));
await page.getByRole("button", { name: "Done" }).click();

/* ── Client: fresh context, 390x844 ── */
const client = await browser.newContext({ ...phone, baseURL: BASE, acceptDownloads: true });
const cp = await client.newPage();
watch(cp, "client");
await cp.goto(signUrl);
await cp.getByTestId("sign-intro").waitFor();
await cp.waitForTimeout(800);
await cp.screenshot({ path: shot("02-client-review.png") });

await cp.locator('a[href="#sign"]').click();
await cp.locator("#sign-title").scrollIntoViewIfNeeded();
await cp.evaluate(() => window.scrollBy(0, document.querySelector("#sign-title").getBoundingClientRect().top - 90));
await cp.waitForTimeout(300);
await cp.screenshot({ path: shot("03a-consent-step.png") });
await cp.locator('input[name="consent"]').check();
const nameVal = await cp.locator("#typed-name").inputValue();
if (nameVal !== "Pat Kessler") fail(`typed name not prefilled: ${nameVal}`);
const pad = cp.getByTestId("signature-pad");
await pad.scrollIntoViewIfNeeded();
const box = await pad.boundingBox();
const pts = [];
for (let i = 0; i <= 40; i++) {
  const t = i / 40;
  pts.push([box.x + 20 + t * (box.width - 40), box.y + box.height * 0.55 + Math.sin(t * Math.PI * 3) * box.height * 0.25]);
}
await cp.mouse.move(pts[0][0], pts[0][1]);
await cp.mouse.down();
for (const [x, y] of pts.slice(1)) await cp.mouse.move(x, y, { steps: 2 });
await cp.mouse.up();
// second stroke (underline)
await cp.mouse.move(box.x + 40, box.y + box.height * 0.8);
await cp.mouse.down();
await cp.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.78, { steps: 12 });
await cp.mouse.up();
const signBtn = cp.getByRole("button", { name: /^Sign scope of work/i });
await signBtn.waitFor();
if (await signBtn.isDisabled()) fail("Sign button still disabled after drawing");
await cp.locator("#sign-title").scrollIntoViewIfNeeded();
await cp.evaluate(() => window.scrollBy(0, document.querySelector("#draw-h").getBoundingClientRect().top - 240));
await cp.waitForTimeout(300);
await cp.screenshot({ path: shot("03-signing-step.png") });
await signBtn.click();
await cp.getByTestId("signed-confirmation").waitFor({ timeout: 30000 });
await cp.evaluate(() => window.scrollTo(0, 0));
await cp.waitForTimeout(500);
await cp.screenshot({ path: shot("04-signed-confirmation.png") });
const clientPdfHref = await cp.getByRole("link", { name: /Download signed copy/ }).getAttribute("href");
const clientPdf = await cp.request.get(clientPdfHref);
if (clientPdf.status() !== 200 || (await clientPdf.body()).subarray(0, 5).toString() !== "%PDF-") fail("client signed-copy download failed");
// one-time: reopening shows the signed state, no signing form
await cp.reload();
if (await cp.locator("#sign").count()) fail("signing form still shown after signing");

/* ── Contractor sees Signed + downloads the signed PDF ── */
await page.goto(docUrl);
const list = page.getByTestId("signature-requests");
await list.getByText("Signed", { exact: true }).waitFor({ timeout: 10000 });
await list.scrollIntoViewIfNeeded();
await page.evaluate(() => window.scrollBy(0, -120));
await page.waitForTimeout(300);
await page.screenshot({ path: shot("05-contractor-status.png") });
const href = await page.getByTestId("signed-pdf-download").getAttribute("href");
const res = await page.request.get(href);
const pdf = await res.body();
if (res.status() !== 200 || pdf.subarray(0, 5).toString() !== "%PDF-") fail(`signed pdf download ${res.status()}`);
fs.writeFileSync("/tmp/esign-signed.pdf", pdf);
const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
const task = pdfjs.getDocument({ data: new Uint8Array(pdf), standardFontDataUrl: path.resolve("node_modules/pdfjs-dist/standard_fonts") + "/" });
const doc = await task.promise;
const texts = [];
for (let i = 1; i <= doc.numPages; i++) texts.push((await (await doc.getPage(i)).getTextContent()).items.map((x) => x.str ?? "").join(" "));
await task.destroy();
const certText = texts.slice(1).join(" ");
if (!texts[0].includes("Scope of Work")) fail("page 1 is not the scope of work");
if (!certText.includes("Signature certificate")) fail("certificate page missing");
if (!certText.includes("Pat Kessler")) fail("signer missing from certificate");
console.log(`SIGNED PDF ${pdf.length} bytes, ${doc.numPages} pages, certificate OK`);

await page.goto(`/app/projects/${pid}/documents`);
await page.getByTestId("project-signatures").waitFor();
await page.waitForTimeout(300);
await page.screenshot({ path: shot("06-project-signatures.png") });

console.log(errors.join("\n") || "no console errors");
await browser.close();
console.log("E-SIGN E2E OK — screenshots in", OUT);
