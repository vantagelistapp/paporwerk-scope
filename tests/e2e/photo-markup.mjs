/**
 * E2E: photo markup — PRODUCTION server.
 *   npm run build && APP_SECRET=… APP_URL=http://localhost:3100 PORT=3100 npm start &
 *   BASE=http://localhost:3100 node tests/e2e/photo-markup.mjs
 * Flow (iPhone 13): owner registers → project → capture: take a photo → "Mark up" straight from
 * the capture notice → draw arrow, circle, dimension (numeric pad 12' 4 1/2"), freehand pen and a
 * numbered pin with a note → undo / redo → two-finger pinch zoom (one finger draws) → select the
 * dimension → "Save as measurement" → save → photo shows the flattened copy + legend (flattened
 * JPEG saved next to the screenshots) → measurement appears on the measure screen, traced to the
 * photo → photo package document + PDF list the pin note and dimension → desktop keyboard
 * shortcuts (Delete, Ctrl+Z, Esc) and wheel zoom.
 * Needs DATABASE_URL (default: dev DB). Screenshots → $OUT (default /mnt/project-files/paporwerk-scope/features/photo-markup/).
 */
import { chromium, devices } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import pg from "pg";

const BASE = process.env.BASE ?? "http://localhost:3100";
const OUT = process.env.OUT ?? "/mnt/project-files/paporwerk-scope/features/photo-markup/";
const DB = process.env.DATABASE_URL ?? "postgres://scope:scope@localhost:5432/scope_dev";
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
  p.on("console", (m) => m.type() === "error" && errors.push(`${tag} console: ${m.text()}`));
};
const pool = new pg.Pool({ connectionString: DB });

/* ── Owner, project ── */
const ctx = await browser.newContext({ ...phone, baseURL: BASE });
const page = await ctx.newPage();
watch(page, "phone");
const stamp = Date.now();
await page.goto("/register");
await page.fill("#name", "Mara Field");
await page.fill("#companyName", "Ridgeline Restoration");
await page.fill("#email", `markup-${stamp}@example.test`);
await page.fill("#password", "correct-horse-battery");
await page.check('input[name="accept"]');
await page.click('button[type="submit"]');
await page.waitForURL(/\/app/);
await page.goto("/app/projects/new");
await page.fill("#np-name", "Alder St water damage");
await page.click('button[type="submit"]');
await page.waitForURL(/\/app\/projects\/[0-9a-f-]{36}/, { timeout: 20000 });
const pid = /\/projects\/([0-9a-f-]{36})/.exec(page.url())[1];
ok("owner + project");

/* ── Capture: take a photo, then "Mark up" straight away ── */
await page.goto(`/app/projects/${pid}/capture`);
await page.locator('input[type="file"][capture="environment"]').first().setInputFiles("public/photos/drywall-room.jpg");
const markupLink = page.getByTestId("capture-markup");
await markupLink.waitFor({ timeout: 30000 });
await page.screenshot({ path: shot("01-capture-mark-up-offer.png") });
await markupLink.click();
await page.waitForURL(/\/photos\/[0-9a-f-]{36}\/annotate/, { timeout: 20000 });
const photoId = /\/photos\/([0-9a-f-]{36})\/annotate/.exec(page.url())[1];
const canvas = page.getByTestId("markup-canvas");
await canvas.waitFor();
await page.waitForFunction(() => {
  const img = document.querySelector('[data-testid="markup-canvas"] img');
  return img && img.complete && img.naturalWidth > 0;
});
await page.screenshot({ path: shot("02-editor-empty.png") });
ok("capture offers Mark up; editor opens");

const box = await canvas.boundingBox();
const at = (fx, fy) => [box.x + box.width * fx, box.y + box.height * fy];
const drag = async (a, b, steps = 8) => {
  await page.mouse.move(...at(...a));
  await page.mouse.down();
  await page.mouse.move(...at(...b), { steps });
  await page.mouse.up();
};
const tool = (name) => page.getByRole("radio", { name, exact: true }).click();
const marks = async (n) => {
  await page.getByText(new RegExp(`^${n} marks?`)).waitFor({ timeout: 5000 }).catch(async () => fail(`expected ${n} marks, page says "${await page.locator('[aria-live="polite"]').first().innerText()}"`));
};

await tool("Arrow");
await drag([0.12, 0.15], [0.32, 0.38]);
await marks(1);
await tool("Circle");
await drag([0.4, 0.25], [0.62, 0.48]);
await marks(2);

await tool("Dimension");
await drag([0.08, 0.62], [0.62, 0.62]);
const pad = page.getByTestId("dimension-pad");
await pad.waitFor();
await pad.getByRole("button", { name: "1", exact: true }).click();
await pad.getByRole("button", { name: "2", exact: true }).click();
await pad.getByRole("button", { name: "Inches" }).click();
await pad.getByRole("button", { name: "4", exact: true }).click();
await pad.getByRole("radio", { name: "1/2" }).click();
const apply = page.getByTestId("dimension-apply");
if ((await apply.innerText()).trim() !== `Label line 12' 4 1/2"`) fail(`pad preview: ${await apply.innerText()}`);
await page.screenshot({ path: shot("03-dimension-pad.png") });
await apply.click();
await marks(3);
ok(`dimension labelled 12' 4 1/2" via the numeric pad`);

await tool("Pen");
await page.mouse.move(...at(0.66, 0.78));
await page.mouse.down();
for (let i = 1; i <= 40; i++) await page.mouse.move(...at(0.66 + i * 0.006, 0.78 + 0.06 * Math.sin(i / 4)));
await page.mouse.up();
await marks(4);

await tool("Pin");
await page.mouse.click(...at(0.78, 0.3));
const note = page.getByLabel("Pin note");
await note.waitFor();
await note.fill("Hairline crack above the header");
await page.getByTestId("pin-note-save").click();
await marks(5);
ok("arrow, circle, dimension, freehand and pin drawn");

await page.getByRole("button", { name: "Undo (Ctrl+Z)" }).click();
await marks(4);
await page.getByRole("button", { name: "Redo (Ctrl+Y)" }).click();
await marks(5);
ok("undo / redo");

/* Two-finger pinch zoom with touch pointers; the first finger's stroke is dropped. */
const before = await page.getByText(/^\d+ marks?/).first().innerText();
await page.evaluate(async ({ x, y, width: w, height: h }) => {
  const el = document.querySelector('[data-testid="markup-canvas"]');
  const fire = (type, id, px, py) => el.dispatchEvent(new PointerEvent(type, { pointerId: id, pointerType: "touch", isPrimary: id === 11, clientX: px, clientY: py, bubbles: true, cancelable: true, button: 0, buttons: type === "pointerup" ? 0 : 1 }));
  const cx = x + w / 2;
  const cy = y + h / 2;
  fire("pointerdown", 11, cx - 20, cy);
  fire("pointerdown", 12, cx + 20, cy);
  for (let i = 1; i <= 10; i++) {
    fire("pointermove", 11, cx - 20 - i * 9, cy);
    fire("pointermove", 12, cx + 20 + i * 9, cy);
    await new Promise((r) => requestAnimationFrame(r));
  }
  fire("pointerup", 11, cx - 110, cy);
  fire("pointerup", 12, cx + 110, cy);
}, box);
const zoomBadge = page.getByText(/^\d{3}%$/);
await zoomBadge.waitFor({ timeout: 5000 }).catch(() => fail("pinch did not zoom"));
const zoomText = await zoomBadge.innerText();
if ((await page.getByText(/^\d+ marks?/).first().innerText()) !== before) fail("pinch drew a shape");
await page.screenshot({ path: shot("04-pinch-zoomed.png") });
await page.getByRole("button", { name: "Fit photo (0)" }).click();
ok(`two-finger pinch zoomed to ${zoomText} without drawing`);

/* Select the dimension → Save as measurement. */
await tool("Select");
await page.mouse.click(...at(0.3, 0.62));
const bar = page.getByTestId("selection-bar");
await bar.waitFor();
if (!(await bar.innerText()).includes("Dimension")) fail(`selected ${await bar.innerText()}`);
await page.getByTestId("save-as-measurement").click();
await page.getByLabel("Measurement name").fill("Window wall width");
await page.screenshot({ path: shot("05-save-as-measurement.png") });
await page.getByTestId("save-measurement-submit").click();
await page.getByTestId("dimension-linked").waitFor({ timeout: 15000 });
const mrow = (await pool.query("select * from measurements where project_id = $1", [pid])).rows;
if (mrow.length !== 1) fail(`expected 1 measurement, got ${mrow.length}`);
if (mrow[0].photo_id !== photoId || mrow[0].unit !== "lf" || mrow[0].value !== "12.3750" || mrow[0].raw_text !== `12' 4 1/2"` || mrow[0].source !== "photo") fail(`measurement row ${JSON.stringify(mrow[0])}`);
await page.screenshot({ path: shot("06-editor-marked-up.png") });
ok("dimension saved as a project measurement traced to the photo (12.375 lf, typed 12' 4 1/2\")");

/* Autosaved draft survives a reload. */
await page.reload();
await page.getByText(/Restored your unsaved markup/).waitFor({ timeout: 10000 });
await marks(5);
ok("local draft restored after reload");

/* Save → flattened copy on the photo. */
await page.getByTestId("markup-save").click();
await page.waitForURL(new RegExp(`/photos/${photoId}$`), { timeout: 30000 });
await page.getByText("Marked-up copy").waitFor();
const legend = page.getByTestId("photo-markup-legend");
await legend.waitFor();
const legendText = await legend.innerText();
if (!legendText.includes("Hairline crack above the header") || !legendText.includes(`12' 4 1/2"`)) fail(`legend: ${legendText}`);
await page.waitForFunction(() => [...document.images].some((i) => i.src.includes("annotated") && i.complete && i.naturalWidth > 0));
await page.screenshot({ path: shot("07-photo-marked-up-copy.png"), fullPage: true });
const flatSrc = await page.locator("figure img").first().getAttribute("src");
const flat = await page.request.get(flatSrc);
const flatBuf = await flat.body();
if (flat.status() !== 200 || flatBuf[0] !== 0xff || flatBuf[1] !== 0xd8) fail("flattened copy is not a JPEG");
fs.writeFileSync(shot("08-flattened-copy.jpg"), flatBuf);
const ann = (await pool.query("select shapes from annotations where photo_id = $1", [photoId])).rows[0];
const types = ann.shapes.map((s) => s.type).sort();
if (JSON.stringify(types) !== JSON.stringify(["arrow", "circle", "dimension", "pen", "pin"])) fail(`saved types ${types}`);
const savedDim = ann.shapes.find((s) => s.type === "dimension");
if (savedDim.measurementId !== mrow[0].id || savedDim.label !== `12' 4 1/2"`) fail(`saved dimension ${JSON.stringify(savedDim)}`);
const pen = ann.shapes.find((s) => s.type === "pen");
if (pen.points.length < 2 || pen.points.length > 40) fail(`pen points ${pen.points.length}`);
await page.getByRole("radio", { name: "Original" }).click();
await page.getByText("Original photo").waitFor();
await page.getByRole("radio", { name: "Markup" }).click();
ok(`saved; flattened JPEG ${flatBuf.length} bytes; show original / markup toggle; pen stored as ${pen.points.length} points`);

/* Measurement screen shows the trace back to the photo. */
await page.goto(`/app/projects/${pid}/capture/measure`);
const trace = page.getByTestId("measurement-photo-link");
await trace.waitFor();
await page.screenshot({ path: shot("09-measurement-from-photo.png"), fullPage: true });
ok("measurement listed with a link to its photo");

/* Gallery: markup button on the tile. */
await page.goto(`/app/projects/${pid}/photos`);
await page.getByTestId("gallery-markup").first().waitFor();
await page.screenshot({ path: shot("10-gallery.png") });

/* Photo package document + PDF. */
await page.goto(`/app/projects/${pid}/documents`);
await page.getByText("Photo Documentation", { exact: false }).first().click();
await page.getByRole("button", { name: /Generate draft/ }).click();
await page.waitForURL(/\/app\/documents\/[0-9a-f-]{36}/, { timeout: 30000 });
const docId = /\/documents\/([0-9a-f-]{36})/.exec(page.url())[1];
await page.waitForTimeout(2500);
await page.screenshot({ path: shot("11-document-pdf-preview.png") });
// HTML rendition (print / share use the same view).
await page.goto(`/app/documents/${docId}/print`);
const docLegend = page.getByTestId("doc-markup-legend").first();
await docLegend.waitFor({ timeout: 15000 });
const docText = await docLegend.innerText();
if (!docText.includes("1. Hairline crack above the header") || !docText.includes(`Dimensions: 12' 4 1/2"`)) fail(`document legend: ${docText}`);
await docLegend.scrollIntoViewIfNeeded();
await page.waitForTimeout(800);
await page.screenshot({ path: shot("12-document-photo-legend.png") });
const revId = (await pool.query("select id from document_revisions where document_id = $1 order by revision desc limit 1", [docId])).rows[0].id;
const pdfRes = await page.request.get(`/api/documents/${revId}/pdf`);
const pdfBuf = await pdfRes.body();
if (pdfBuf.subarray(0, 4).toString() !== "%PDF") fail("no PDF");
const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
const pdfDoc = await pdfjs.getDocument({ data: new Uint8Array(pdfBuf), standardFontDataUrl: path.resolve("node_modules/pdfjs-dist/standard_fonts") + "/", useSystemFonts: false }).promise;
let pdfText = "";
for (let i = 1; i <= pdfDoc.numPages; i++) pdfText += (await (await pdfDoc.getPage(i)).getTextContent()).items.map((it) => it.str ?? "").join(" ") + " ";
if (!pdfText.includes("1. Hairline crack above the header") || !pdfText.includes(`Dimensions: 12' 4 1/2"`) || !pdfText.includes("ANNOTATED")) fail(`PDF text lacks legend: ${pdfText.slice(0, 600)}`);
fs.writeFileSync(shot("13-photo-package.pdf"), pdfBuf);
ok("photo package (HTML + PDF) shows the marked-up copy with the pin legend and dimension");

/* Desktop: keyboard shortcuts + wheel zoom. */
const desk = await browser.newContext({ viewport: { width: 1440, height: 960 }, baseURL: BASE, storageState: await ctx.storageState() });
const dp = await desk.newPage();
watch(dp, "desktop");
await dp.goto(`/app/projects/${pid}/photos/${photoId}/annotate`);
const dc = dp.getByTestId("markup-canvas");
await dc.waitFor();
await dp.waitForFunction(() => document.querySelector('[data-testid="markup-canvas"] img')?.complete);
const db2 = await dc.boundingBox();
const dat = (fx, fy) => [db2.x + db2.width * fx, db2.y + db2.height * fy];
await dp.keyboard.press("v");
await dp.mouse.click(...dat(0.78, 0.3)); // the pin
await dp.getByTestId("selection-bar").waitFor();
await dp.keyboard.press("Delete");
await dp.getByText(/^4 marks/).waitFor();
await dp.keyboard.press("Control+z");
await dp.getByText(/^5 marks/).waitFor();
await dp.keyboard.press("Escape");
await dp.keyboard.press("h");
await dp.mouse.move(...dat(0.1, 0.9));
await dp.mouse.down();
await dp.mouse.move(...dat(0.5, 0.9), { steps: 12 });
await dp.mouse.up();
await dp.getByText(/^6 marks/).waitFor();
await dp.mouse.move(...dat(0.5, 0.5));
await dp.mouse.wheel(0, -400);
await dp.getByText(/^\d{3}%$/).waitFor();
await dp.keyboard.press("0");
await dp.screenshot({ path: shot("14-desktop-editor.png") });
ok("desktop: Delete, Ctrl+Z, Esc, highlight tool (H), wheel zoom");

await pool.end();
await browser.close();
if (errors.length) fail(`browser errors:\n${errors.join("\n")}`);
console.log("PHOTO MARKUP E2E OK — screenshots in", OUT);
