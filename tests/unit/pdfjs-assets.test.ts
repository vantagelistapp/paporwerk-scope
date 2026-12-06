import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

/** The report preview loads /pdfjs/<pdfjs.version>/…; run scripts/copy-pdfjs-assets.mjs after upgrading pdfjs-dist. */
describe("pdf.js static assets", () => {
  it("public/pdfjs matches the installed pdfjs-dist version", () => {
    const root = path.resolve(__dirname, "../..");
    const { version } = JSON.parse(fs.readFileSync(path.join(root, "node_modules/pdfjs-dist/package.json"), "utf8"));
    const dir = path.join(root, "public/pdfjs", version);
    expect(fs.existsSync(path.join(dir, "pdf.worker.min.mjs"))).toBe(true);
    expect(fs.readdirSync(path.join(dir, "standard_fonts")).length).toBeGreaterThan(5);
    const worker = fs.readFileSync(path.join(dir, "pdf.worker.min.mjs"), "utf8");
    expect(worker).toContain(version);
  });
});
