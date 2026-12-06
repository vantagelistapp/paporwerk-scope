#!/usr/bin/env node
/**
 * Copies the pdf.js worker + standard font data into public/pdfjs/<version>/ so the in-app
 * report preview can load them same-origin (CSP: worker-src 'self'). The version folder makes
 * the URLs immutable; the client builds the path from `pdfjs.version`, so a version bump without
 * re-running this script falls back to the HTML preview (and tests/unit/pdfjs-assets.test.ts fails).
 *
 * Usage: node scripts/copy-pdfjs-assets.mjs   (run after installing/upgrading pdfjs-dist)
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const pkgDir = path.join(root, "node_modules", "pdfjs-dist");
const { version } = JSON.parse(fs.readFileSync(path.join(pkgDir, "package.json"), "utf8"));
const outBase = path.join(root, "public", "pdfjs");
const out = path.join(outBase, version);

// Remove other versions.
if (fs.existsSync(outBase)) for (const d of fs.readdirSync(outBase)) if (d !== version) fs.rmSync(path.join(outBase, d), { recursive: true, force: true });
fs.mkdirSync(path.join(out, "standard_fonts"), { recursive: true });
fs.copyFileSync(path.join(pkgDir, "legacy", "build", "pdf.worker.min.mjs"), path.join(out, "pdf.worker.min.mjs"));
for (const f of fs.readdirSync(path.join(pkgDir, "standard_fonts"))) fs.copyFileSync(path.join(pkgDir, "standard_fonts", f), path.join(out, "standard_fonts", f));
console.log(`pdf.js ${version} assets copied to public/pdfjs/${version}/`);
