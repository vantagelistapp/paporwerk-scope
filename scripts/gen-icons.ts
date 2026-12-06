/**
 * Generates PWA / home-screen PNG icons from the LogoMark design (src/components/brand/logo.tsx).
 *   tsx scripts/gen-icons.ts
 * Outputs into public/icons/. Re-run after changing the mark or brand color.
 */
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";

const BG = "#090d10";
const P = `<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#7af0fb"/><stop offset=".55" stop-color="#22d3e6"/><stop offset="1" stop-color="#0a8fa3"/></linearGradient></defs><g transform="translate(6.4 6) scale(.68)"><path fill="url(#g)" fill-rule="evenodd" d="M13.2 3h14.3c6.4 0 10.3 4.1 9.2 10-1.1 6-6.3 9.9-12.8 9.9h-6.3L15.2 37H5.4L13.2 3zm7 8.2-1.9 8.6h4.6c2.6 0 4.6-1.6 5.1-4.1.5-2.5-.9-4.5-3.6-4.5h-4.2z"/></g>`;

/** rounded: app-icon look for "any" purpose; full-bleed: for maskable + Apple (the OS applies its own mask). */
const svg = (rounded: boolean) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40"><rect width="40" height="40" rx="${rounded ? 9 : 0}" fill="${BG}"/>${P}</svg>`;

const OUT = path.resolve(process.cwd(), "public");
const targets: { file: string; size: number; rounded: boolean }[] = [
  { file: "icons/icon-192.png", size: 192, rounded: true },
  { file: "icons/icon-512.png", size: 512, rounded: true },
  // Glyph spans 9..23 of 32 → corners ~31% from center, inside the 40% maskable safe zone.
  { file: "icons/maskable-512.png", size: 512, rounded: false },
  { file: "icons/apple-touch-icon.png", size: 180, rounded: false },
];

async function main() {
  await mkdir(path.join(OUT, "icons"), { recursive: true });
  await writeFile(path.join(OUT, "icon.svg"), svg(true) + "\n");
  for (const t of targets) {
    const png = await sharp(Buffer.from(svg(t.rounded)), { density: Math.ceil((t.size / 40) * 72) })
      .resize(t.size, t.size)
      .png({ compressionLevel: 9 })
      .toBuffer();
    await writeFile(path.join(OUT, t.file), png);
    console.log(`wrote public/${t.file} (${t.size}×${t.size}, ${png.length} bytes)`);
  }
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
