#!/usr/bin/env node
/**
 * Generates every native icon and splash image from the brand mark (docs/brand-logo-source.png)
 * on the Scope slate palette (#0B141A → #1E2D36, accent #00C8D6). Re-run after a logo change:
 *   npm run native:assets
 * Writes: ios AppIcon (1024, no alpha) + splash (2732²), Android launcher icons (legacy, round,
 * adaptive foreground/background), splash screens (port/land), the white notification icon, the
 * Web Push badge (public/icons/badge-96.png) and store-listing sources in native/assets/.
 */
import sharp from "sharp";
import { mkdirSync, rmSync, existsSync, writeFileSync } from "node:fs";
import path from "node:path";

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const R = (p) => path.join(root, p);
const SRC = R("docs/brand-logo-source.png");
const BG0 = "#0B141A";
const BG1 = "#1E2D36";

const out = async (img, file) => {
  mkdirSync(path.dirname(R(file)), { recursive: true });
  await img.png({ compressionLevel: 9, palette: false }).toFile(R(file));
};

/** The mark, trimmed of its transparent margin. */
const mark = await sharp(SRC).trim({ threshold: 1 }).png().toBuffer();
const markMeta = await sharp(mark).metadata();

/** Slate radial-gradient square/rect background. */
function background(w, h) {
  const r = Math.max(w, h) * 0.75;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">
    <defs><radialGradient id="g" cx="${w / 2}" cy="${h * 0.42}" r="${r}" gradientUnits="userSpaceOnUse">
      <stop offset="0" stop-color="${BG1}"/><stop offset="1" stop-color="${BG0}"/></radialGradient></defs>
    <rect width="100%" height="100%" fill="url(#g)"/></svg>`;
  return sharp(Buffer.from(svg));
}

/** Mark scaled so its larger side is `frac` of `size`, centred (slightly optically lifted). */
async function markLayer(size, frac, opts = {}) {
  const target = Math.round(size * frac);
  const scale = target / Math.max(markMeta.width, markMeta.height);
  const w = Math.round(markMeta.width * scale);
  const h = Math.round(markMeta.height * scale);
  let m = sharp(mark).resize(w, h, { fit: "inside" });
  if (opts.white) {
    // Solid white silhouette from the mark's opaque pixels (drops the soft glow).
    const alpha = await sharp(mark).resize(w, h, { fit: "inside" }).ensureAlpha().extractChannel("alpha").threshold(200).toBuffer();
    m = sharp({ create: { width: w, height: h, channels: 3, background: "#ffffff" } }).joinChannel(alpha);
  }
  return { input: await m.png().toBuffer(), left: Math.round((size - w) / 2 + size * (opts.dx ?? 0.01)), top: Math.round((size - h) / 2 - size * (opts.lift ?? 0.0)) };
}

async function icon(size, frac = 0.6) {
  return sharp(await background(size, size).png().toBuffer()).composite([await markLayer(size, frac)]);
}

async function splash(w, h, frac = 0.28) {
  const s = Math.min(w, h);
  const layer = await markLayer(s, frac);
  return sharp(await background(w, h).png().toBuffer()).composite([{ ...layer, left: Math.round((w - s) / 2) + layer.left, top: Math.round((h - s) / 2) + layer.top }]);
}

const circleMask = (size) => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}"><circle cx="${size / 2}" cy="${size / 2}" r="${size / 2}" fill="#fff"/></svg>`);

/* ─────────── Sources (store listing, docs) ─────────── */
await out(await icon(1024, 0.6), "native/assets/icon-1024.png");
// iOS shows the 2732² image aspect-filled, so a phone sees only the middle third: keep the mark small.
await out(await splash(2732, 2732, 0.14), "native/assets/splash-2732.png");
await out(sharp(await (await icon(512, 0.6)).png().toBuffer()), "native/assets/play-store-icon-512.png");
// Google Play feature graphic (1024×500).
{
  const w = 1024, h = 500;
  const layer = await markLayer(h, 0.5);
  const text = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">
    <text x="470" y="232" font-family="Helvetica, Arial, sans-serif" font-size="58" font-weight="700" fill="#E6EDF0">Paporwerk Scope</text>
    <text x="472" y="290" font-family="Helvetica, Arial, sans-serif" font-size="28" fill="#8FA3AD">Walk the job. Document the work.</text>
    <text x="472" y="328" font-family="Helvetica, Arial, sans-serif" font-size="28" fill="#00C8D6">Produce the report.</text></svg>`);
  await out(sharp(await background(w, h).png().toBuffer()).composite([{ ...layer, left: 30 + layer.left, top: layer.top }, { input: text, left: 0, top: 0 }]), "native/assets/play-feature-graphic-1024x500.png");
}

/* ─────────── iOS ─────────── */
if (existsSync(R("ios/App/App"))) {
  await out((await icon(1024, 0.6)).flatten({ background: BG0 }).removeAlpha(), "ios/App/App/Assets.xcassets/AppIcon.appiconset/AppIcon-512@2x.png");
  const sp = await (await splash(2732, 2732, 0.14)).png().toBuffer();
  for (const f of ["splash-2732x2732.png", "splash-2732x2732-1.png", "splash-2732x2732-2.png"]) await out(sharp(sp), `ios/App/App/Assets.xcassets/Splash.imageset/${f}`);
}

/* ─────────── Android ─────────── */
if (existsSync(R("android/app/src/main/res"))) {
  const res = "android/app/src/main/res";
  const dens = { mdpi: 1, hdpi: 1.5, xhdpi: 2, xxhdpi: 3, xxxhdpi: 4 };
  for (const [d, k] of Object.entries(dens)) {
    const legacy = Math.round(48 * k);
    const adaptive = Math.round(108 * k);
    const ic = await (await icon(legacy, 0.62)).png().toBuffer();
    await out(sharp(ic), `${res}/mipmap-${d}/ic_launcher.png`);
    await out(sharp(ic).composite([{ input: circleMask(legacy), blend: "dest-in" }]), `${res}/mipmap-${d}/ic_launcher_round.png`);
    // Adaptive: the launcher masks to 66/108 of the canvas, so the mark fills ~40%.
    await out(sharp({ create: { width: adaptive, height: adaptive, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).composite([await markLayer(adaptive, 0.42)]), `${res}/mipmap-${d}/ic_launcher_foreground.png`);
    await out(background(adaptive, adaptive), `${res}/mipmap-${d}/ic_launcher_background.png`);
    // Status-bar notification icon: white silhouette, 24dp.
    const n = Math.round(24 * k);
    await out(sharp({ create: { width: n, height: n, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).composite([await markLayer(n, 0.86, { white: true, dx: 0 })]), `${res}/drawable-${d}/ic_stat_scope.png`);
  }
  const sizes = { mdpi: [320, 480], hdpi: [480, 800], xhdpi: [720, 1280], xxhdpi: [960, 1600], xxxhdpi: [1280, 1920] };
  for (const [d, [w, h]] of Object.entries(sizes)) {
    await out(await splash(w, h), `${res}/drawable-port-${d}/splash.png`);
    await out(await splash(h, w), `${res}/drawable-land-${d}/splash.png`);
  }
  await out(await splash(480, 320), `${res}/drawable/splash.png`);
  // Adaptive icon uses the generated PNG layers; the template's vector placeholders are removed.
  for (const f of ["drawable-v24/ic_launcher_foreground.xml", "drawable/ic_launcher_background.xml"]) rmSync(R(`${res}/${f}`), { force: true });
  const adaptiveXml = `<?xml version="1.0" encoding="utf-8"?>
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
    <background android:drawable="@mipmap/ic_launcher_background"/>
    <foreground android:drawable="@mipmap/ic_launcher_foreground"/>
    <monochrome android:drawable="@mipmap/ic_launcher_foreground"/>
</adaptive-icon>
`;
  writeFileSync(R(`${res}/mipmap-anydpi-v26/ic_launcher.xml`), adaptiveXml);
  writeFileSync(R(`${res}/mipmap-anydpi-v26/ic_launcher_round.xml`), adaptiveXml);
}

/* ─────────── Web Push badge (monochrome, Android Chrome status bar) ─────────── */
await out(sharp({ create: { width: 96, height: 96, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).composite([await markLayer(96, 0.82, { white: true, dx: 0 })]), "public/icons/badge-96.png");

console.log("Native icons and splash screens written.");
