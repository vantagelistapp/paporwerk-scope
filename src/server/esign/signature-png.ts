import "server-only";
import sharp from "sharp";
import { createHash } from "node:crypto";
import { SIGNATURE_PNG_MAX_BYTES, SIGNATURE_PNG_MAX_DIM, SIGNATURE_PNG_MIN_DIM } from "@/lib/contracts/esign";
import { invalid } from "@/server/errors";

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const DATA_URL_PREFIX = "data:image/png;base64,";
/** Minimum number of "ink" pixels for a drawing to count as a signature (rejects blank canvases / single taps). */
export const MIN_INK_PIXELS = 60;

/** Decodes a `data:image/png;base64,…` URL with a hard byte cap BEFORE decoding. */
export function decodeSignatureDataUrl(dataUrl: unknown): Buffer {
  if (typeof dataUrl !== "string" || !dataUrl.startsWith(DATA_URL_PREFIX)) throw invalid("Draw your signature before signing.");
  const b64 = dataUrl.slice(DATA_URL_PREFIX.length);
  // base64 inflates by 4/3; reject before allocating.
  if (b64.length > Math.ceil((SIGNATURE_PNG_MAX_BYTES * 4) / 3) + 4) throw invalid("The signature image is too large.");
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) throw invalid("The signature image is not valid.");
  return Buffer.from(b64, "base64");
}

/** Synchronous structural checks: size, PNG magic bytes, IHDR dimensions. Returns width/height. */
export function inspectSignaturePng(buf: Buffer): { width: number; height: number } {
  if (buf.length > SIGNATURE_PNG_MAX_BYTES) throw invalid("The signature image is too large.");
  if (buf.length < 33) throw invalid("The signature image is not valid.");
  if (!buf.subarray(0, 8).equals(PNG_MAGIC)) throw invalid("The signature must be a PNG image.");
  if (buf.toString("ascii", 12, 16) !== "IHDR") throw invalid("The signature image is not valid.");
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  if (width < SIGNATURE_PNG_MIN_DIM || height < SIGNATURE_PNG_MIN_DIM / 2 || width > SIGNATURE_PNG_MAX_DIM || height > SIGNATURE_PNG_MAX_DIM)
    throw invalid("The signature image has an unexpected size.");
  return { width, height };
}

/**
 * Full validation of a drawn signature: structure, decodability, and that it actually contains
 * ink. The image is re-encoded (drops any trailing/ancillary data) and the stored bytes are hashed.
 */
export async function validateSignaturePng(buf: Buffer): Promise<{ png: Buffer; width: number; height: number; sha256: string; inkPixels: number }> {
  const { width, height } = inspectSignaturePng(buf);
  let raw: { data: Buffer };
  try {
    raw = await sharp(buf, { limitInputPixels: SIGNATURE_PNG_MAX_DIM * SIGNATURE_PNG_MAX_DIM }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  } catch {
    throw invalid("The signature image could not be read.");
  }
  let ink = 0;
  const d = raw.data;
  for (let i = 0; i < d.length; i += 4) {
    const a = d[i + 3];
    if (a < 48) continue;
    const lum = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
    // Opaque backgrounds are usually white; transparent canvases have no alpha. Either way ink = visible, non-white.
    if (lum < 200) ink++;
  }
  if (ink < MIN_INK_PIXELS) throw invalid("Your signature looks empty. Please draw your signature in the box.");
  const png = await sharp(buf).png({ compressionLevel: 9 }).toBuffer();
  return { png, width, height, sha256: createHash("sha256").update(png).digest("hex"), inkPixels: ink };
}
