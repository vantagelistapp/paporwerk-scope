import "server-only";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import type { AnnotationShape } from "@/lib/contracts/annotation";
import { shapesToSvg } from "@/components/photos/annotation-geometry";
import { geistDir } from "@/server/media/fonts";

/**
 * Make the bundled Geist TTFs visible to librsvg (sharp's SVG renderer) through fontconfig, so
 * labels, dimension pills and pin numbers render in the same font as the editor — also on slim
 * container images that ship no system fonts at all. System fonts stay available as a fallback
 * (other scripts). Runs once, before the first SVG with text is rendered. An operator-provided
 * FONTCONFIG_FILE is respected.
 */
let fontsReady = false;
export function ensureMarkupFonts(): string | null {
  if (fontsReady) return process.env.FONTCONFIG_FILE ?? null;
  fontsReady = true;
  if (process.env.FONTCONFIG_FILE) return process.env.FONTCONFIG_FILE;
  const dir = geistDir();
  if (!dir) {
    console.warn("photo markup: Geist fonts not found; labels fall back to system fonts");
    return null;
  }
  try {
    const base = path.join(os.tmpdir(), "scope-fontconfig");
    mkdirSync(path.join(base, "cache"), { recursive: true });
    const file = path.join(base, "fonts.conf");
    const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
    const conf = `<?xml version="1.0"?>
<!DOCTYPE fontconfig SYSTEM "fonts.dtd">
<fontconfig>
  <dir>${esc(dir)}</dir>
  ${existsSync("/etc/fonts/fonts.conf") ? '<include ignore_missing="yes">/etc/fonts/fonts.conf</include>' : "<dir>/usr/share/fonts</dir>"}
  <cachedir>${esc(path.join(base, "cache"))}</cachedir>
</fontconfig>
`;
    writeFileSync(file, conf);
    process.env.FONTCONFIG_FILE = file;
    return file;
  } catch (e) {
    console.warn("photo markup: could not configure fonts", e);
    return null;
  }
}

/**
 * Flatten markup onto the display rendition. The display image is already orientation-corrected
 * and metadata-free, so the output is too. Original is untouched. Uses the same SVG generator as
 * the browser editor.
 */
export async function renderAnnotatedJpeg(displayBuf: Buffer, shapes: AnnotationShape[]): Promise<{ buffer: Buffer; width: number; height: number }> {
  ensureMarkupFonts();
  const meta = await sharp(displayBuf).metadata();
  const width = meta.autoOrient?.width ?? meta.width ?? 0;
  const height = meta.autoOrient?.height ?? meta.height ?? 0;
  if (!width || !height) throw new Error("Display image has no dimensions");
  const overlay = Buffer.from(shapesToSvg(shapes, width, height));
  const { data, info } = await sharp(displayBuf)
    .rotate()
    .composite([{ input: overlay, top: 0, left: 0 }])
    .jpeg({ quality: 85, mozjpeg: true })
    .toBuffer({ resolveWithObject: true });
  return { buffer: data, width: info.width, height: info.height };
}
