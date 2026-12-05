import "server-only";
import { createHash } from "node:crypto";
import sharp, { type Metadata, type Sharp } from "sharp";
import exifReader from "exif-reader";
import { sniffMime } from "@/server/auth/api";
import { invalid } from "@/server/errors";

/**
 * Photo processing pipeline. The ORIGINAL bytes are never modified — callers store `buf`
 * as-is. Derived renditions are orientation-corrected and have ALL metadata stripped
 * (EXIF GPS location must never leak into shared documents or customer links).
 */

export const DISPLAY_MAX_EDGE = 2048;
export const THUMB_MAX_EDGE = 480;
export const DISPLAY_QUALITY = 82;
export const NEAR_DUPLICATE_MAX_DISTANCE = 6;

export const HEIC_UNSUPPORTED_MESSAGE = "HEIC not supported — set camera to 'Most Compatible' or upload JPEG";

export type SupportedImageMime = "image/jpeg" | "image/png" | "image/webp" | "image/heic";
const EXT: Record<SupportedImageMime, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/heic": "heic" };

export interface Rendition {
  buffer: Buffer;
  width: number;
  height: number;
  mime: "image/jpeg";
}

export interface ProcessedImage {
  mime: SupportedImageMime;
  /** File extension for storing the original. */
  ext: string;
  /** Orientation-corrected pixel dimensions of the original. */
  width: number;
  height: number;
  sizeBytes: number;
  sha256: string;
  /** 64-bit difference hash, 16 lowercase hex chars. */
  dhash: string;
  /** EXIF DateTimeOriginal (adjusted by OffsetTimeOriginal when present), else null. */
  takenAt: Date | null;
  display: Rendition;
  thumb: Rendition;
}

export function heicDecodeSupported(): boolean {
  try {
    return Boolean(sharp.format.heif?.input?.buffer);
  } catch {
    return false;
  }
}

export function sha256Hex(buf: Buffer): string {
  return createHash("sha256").update(buf).digest("hex");
}

/** Validate magic bytes; returns the canonical image mime or throws a user-facing error. */
export function detectImageMime(buf: Buffer): SupportedImageMime {
  const m = sniffMime(buf);
  if (m === "image/jpeg" || m === "image/png" || m === "image/webp") return m;
  if (m === "image/heic") {
    if (!heicDecodeSupported()) throw invalid(HEIC_UNSUPPORTED_MESSAGE);
    return m;
  }
  throw invalid("Unsupported file type. Upload a JPEG, PNG or WebP photo.");
}

/** 64-bit dHash: 9x8 greyscale, each bit = left pixel brighter than right neighbour. */
export async function dHash(input: Buffer | Sharp): Promise<string> {
  const pipeline = Buffer.isBuffer(input) ? sharp(input).rotate() : input;
  const { data } = await pipeline.greyscale().resize(9, 8, { fit: "fill", kernel: "lanczos3" }).raw().toBuffer({ resolveWithObject: true });
  let hex = "";
  let nibble = 0;
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) {
      nibble = (nibble << 1) | (data[y * 9 + x] > data[y * 9 + x + 1] ? 1 : 0);
      if (x % 4 === 3) {
        hex += nibble.toString(16);
        nibble = 0;
      }
    }
  }
  return hex;
}

const POP4 = [0, 1, 1, 2, 1, 2, 2, 3, 1, 2, 2, 3, 2, 3, 3, 4];
/** Hamming distance between two equal-length hex hashes. Returns Infinity for malformed input. */
export function hamming(a: string, b: string): number {
  if (!a || !b || a.length !== b.length || !/^[0-9a-f]+$/i.test(a) || !/^[0-9a-f]+$/i.test(b)) return Number.POSITIVE_INFINITY;
  let d = 0;
  for (let i = 0; i < a.length; i++) d += POP4[parseInt(a[i], 16) ^ parseInt(b[i], 16)];
  return d;
}

/** EXIF DateTimeOriginal → Date. exif-reader parses the naive timestamp as UTC; apply the offset if recorded. */
export function exifTakenAt(exifBuf: Buffer | undefined): Date | null {
  if (!exifBuf || exifBuf.length < 8) return null;
  try {
    const ex = exifReader(exifBuf);
    const raw = ex.Photo?.DateTimeOriginal ?? ex.Photo?.DateTimeDigitized ?? ex.Image?.DateTime;
    if (!(raw instanceof Date) || Number.isNaN(raw.getTime())) return null;
    const off = ex.Photo?.OffsetTimeOriginal;
    let t = raw.getTime();
    const m = typeof off === "string" ? /^([+-])(\d{2}):?(\d{2})$/.exec(off.trim()) : null;
    if (m) t -= (m[1] === "-" ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3])) * 60_000;
    const d = new Date(t);
    // Reject absurd camera clocks.
    if (d.getUTCFullYear() < 1990 || d.getTime() > Date.now() + 2 * 864e5) return null;
    return d;
  } catch {
    return null;
  }
}

async function rendition(buf: Buffer, maxEdge: number, quality: number): Promise<Rendition> {
  const { data, info } = await sharp(buf, { failOn: "none" })
    .rotate() // auto-orient from EXIF, then the orientation tag is dropped with the rest of the metadata
    .resize(maxEdge, maxEdge, { fit: "inside", withoutEnlargement: true })
    .flatten({ background: "#ffffff" }) // PNG/WebP transparency → white for JPEG
    .jpeg({ quality, mozjpeg: true })
    .toBuffer({ resolveWithObject: true });
  return { buffer: data, width: info.width, height: info.height, mime: "image/jpeg" };
}

/**
 * Validate + derive everything we store for a photo. Throws AppError("invalid") with a
 * user-facing message for unsupported or corrupt files.
 */
export async function processImage(buf: Buffer): Promise<ProcessedImage> {
  const mime = detectImageMime(buf);
  let meta: Metadata;
  try {
    meta = await sharp(buf, { failOn: "none" }).metadata();
  } catch {
    if (mime === "image/heic") throw invalid(HEIC_UNSUPPORTED_MESSAGE);
    throw invalid("This image could not be read. It may be damaged — try exporting it as JPEG.");
  }
  try {
    const [display, thumb, hash] = await Promise.all([rendition(buf, DISPLAY_MAX_EDGE, DISPLAY_QUALITY), rendition(buf, THUMB_MAX_EDGE, 76), dHash(sharp(buf, { failOn: "none" }).rotate())]);
    const swap = (meta.orientation ?? 1) >= 5;
    const width = meta.autoOrient?.width ?? (swap ? meta.height : meta.width) ?? display.width;
    const height = meta.autoOrient?.height ?? (swap ? meta.width : meta.height) ?? display.height;
    return {
      mime,
      ext: EXT[mime],
      width,
      height,
      sizeBytes: buf.length,
      sha256: sha256Hex(buf),
      dhash: hash,
      takenAt: exifTakenAt(meta.exif),
      display,
      thumb,
    };
  } catch (e) {
    if (mime === "image/heic") throw invalid(HEIC_UNSUPPORTED_MESSAGE);
    if (e instanceof Error && /pixel limit/i.test(e.message)) throw invalid("Image is too large to process (pixel dimensions exceed the limit).");
    throw invalid("This image could not be processed. It may be damaged — try exporting it as JPEG.");
  }
}
