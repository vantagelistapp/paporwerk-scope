/**
 * Generates PWA / home-screen PNG icons from the LogoMark design (src/components/brand/logo.tsx).
 *   tsx scripts/gen-icons.ts
 * Outputs into public/icons/. Re-run after changing the mark or brand color.
 */
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";

const BRAND = "#1F3A5F";
const FG = "#FFFFFF";
const GLYPH = `<path d="M9 11V9h2M21 9h2v2M23 21v2h-2M11 23H9v-2" fill="none" stroke="${FG}" stroke-width="2" stroke-linecap="round"/><path d="M12 14.5h8M12 18h5" stroke="${FG}" stroke-width="2" stroke-linecap="round"/>`;

/** rounded: app-icon look for "any" purpose; full-bleed: for maskable + Apple (the OS applies its own mask). */
const svg = (rounded: boolean) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="${rounded ? 8 : 0}" fill="${BRAND}"/>${GLYPH}</svg>`;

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
    const png = await sharp(Buffer.from(svg(t.rounded)), { density: Math.ceil((t.size / 32) * 72) })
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
