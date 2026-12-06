/**
 * Generates the logo assets, PWA / home-screen icons and favicon from John's logo file
 * (docs/brand-logo-source.png, the teal folded-paper "P").
 *   tsx scripts/gen-icons.ts
 * Outputs: public/brand/p-mark*.png, public/icons/*.png, public/favicon-32.png, src/app/favicon.ico.
 */
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";

const ROOT = process.cwd();
const SRC = path.join(ROOT, "docs/brand-logo-source.png");
const clear = { r: 0, g: 0, b: 0, alpha: 0 };

/** Deep Slate → Gunmetal tile, per the brand board. */
const tile = (size: number, radius: number) =>
  Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}"><defs><radialGradient id="g" cx="0.3" cy="0.2" r="1"><stop offset="0" stop-color="#1E2D36"/><stop offset="1" stop-color="#0B141A"/></radialGradient></defs><rect width="${size}" height="${size}" rx="${radius}" fill="url(#g)"/></svg>`,
  );

async function main() {
  const mark = await sharp(SRC).trim({ threshold: 5 }).toBuffer();
  await mkdir(path.join(ROOT, "public/brand"), { recursive: true });
  await mkdir(path.join(ROOT, "public/icons"), { recursive: true });
  for (const s of [512, 128]) {
    const out = path.join(ROOT, `public/brand/p-mark${s === 512 ? "" : "-" + s}.png`);
    await sharp(mark).resize(s, s, { fit: "contain", background: clear }).png({ compressionLevel: 9 }).toFile(out);
  }

  const icon = async (size: number, rounded: boolean, padPct: number) => {
    const pad = Math.round(size * padPct);
    const inner = await sharp(mark).resize(size - 2 * pad, size - 2 * pad, { fit: "contain", background: clear }).png().toBuffer();
    return sharp(tile(size, rounded ? Math.round(size * 0.22) : 0)).composite([{ input: inner, top: pad, left: pad }]).png({ compressionLevel: 9 }).toBuffer();
  };
  const targets: [string, number, boolean, number][] = [
    ["public/icons/icon-192.png", 192, true, 0.16],
    ["public/icons/icon-512.png", 512, true, 0.16],
    ["public/icons/maskable-512.png", 512, false, 0.24], // keeps the mark inside the 80% safe zone
    ["public/icons/apple-touch-icon.png", 180, false, 0.16],
    ["public/favicon-32.png", 32, true, 0.08],
  ];
  for (const [file, size, rounded, pad] of targets) {
    const png = await icon(size, rounded, pad);
    await writeFile(path.join(ROOT, file), png);
    console.log(`wrote ${file} (${size}px, ${png.length} bytes)`);
  }
  // favicon.ico with embedded 32px + 16px PNGs.
  const pngs = [await icon(16, true, 0.04), await icon(32, true, 0.08)];
  const header = Buffer.alloc(6 + 16 * pngs.length);
  header.writeUInt16LE(0, 0); header.writeUInt16LE(1, 2); header.writeUInt16LE(pngs.length, 4);
  let offset = header.length;
  pngs.forEach((p, i) => {
    const sz = i === 0 ? 16 : 32; const o = 6 + i * 16;
    header.writeUInt8(sz, o); header.writeUInt8(sz, o + 1); header.writeUInt16LE(1, o + 4); header.writeUInt16LE(32, o + 6);
    header.writeUInt32LE(p.length, o + 8); header.writeUInt32LE(offset, o + 12); offset += p.length;
  });
  await writeFile(path.join(ROOT, "src/app/favicon.ico"), Buffer.concat([header, ...pngs]));
  console.log("wrote src/app/favicon.ico");
}
main().catch((e) => { console.error(e); process.exit(1); });
