import "server-only";
import sharp from "sharp";
import type { AnnotationShape } from "@/lib/contracts/annotation";
import { shapesToSvg } from "@/components/photos/annotation-geometry";

/**
 * Flatten annotation shapes onto the display rendition. The display image is already
 * orientation-corrected and metadata-free, so the output is too. Original is untouched.
 */
export async function renderAnnotatedJpeg(displayBuf: Buffer, shapes: AnnotationShape[]): Promise<{ buffer: Buffer; width: number; height: number }> {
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
