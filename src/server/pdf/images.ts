import "server-only";
import { readFile } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { storage } from "@/server/storage";
import type { DocumentSnapshot } from "@/lib/contracts/document";

export interface PdfImage {
  buf: Buffer;
  width: number;
  height: number;
}
export type PdfImages = Map<string, PdfImage>;

/** Key of the logo entry in the images map. */
export const LOGO = "__logo__";
/** Key of the PAPORWERK Scope "P" mark, used in the header when the org has no logo of its own. */
export const MARK = "__mark__";

let markCache: Promise<PdfImage | null> | null = null;
function scopeMark(): Promise<PdfImage | null> {
  markCache ??= readFile(path.join(process.cwd(), "public", "brand", "p-mark-128.png"))
    .then((buf) => ({ buf, width: 128, height: 128 }))
    .catch(() => null);
  return markCache;
}

/**
 * Loads every image a snapshot references from private storage and normalizes it for
 * pdfkit (which only embeds JPEG/PNG): WebP/HEIC/etc. → JPEG, downscaled for file size.
 * Missing or unreadable images are skipped; the renderer draws a labelled placeholder.
 */
export async function prepareImages(s: DocumentSnapshot, opts: { concurrency?: number } = {}): Promise<PdfImages> {
  const out: PdfImages = new Map();
  const large = new Set<string>();
  for (const sec of s.sections)
    for (const b of sec.blocks) {
      if ((b.type === "photos" && b.size === "large") || b.type === "beforeAfter") {
        const ids = b.type === "photos" ? b.photoIds : b.pairs.flatMap((p) => [p.beforeId, p.afterId]);
        for (const id of ids) large.add(id);
      }
    }
  const jobs = s.photos.map((p) => async () => {
    try {
      const raw = await storage().get(p.key);
      const maxPx = large.has(p.id) ? 1400 : 900;
      const { data, info } = await sharp(raw, { failOn: "none" })
        .rotate()
        .resize({ width: maxPx, height: maxPx, fit: "inside", withoutEnlargement: true })
        .flatten({ background: "#ffffff" })
        .jpeg({ quality: 78, mozjpeg: true })
        .toBuffer({ resolveWithObject: true });
      out.set(p.key, { buf: data, width: info.width, height: info.height });
    } catch {
      /* placeholder */
    }
  });
  if (s.org.branded && s.org.logoKey) {
    const key = s.org.logoKey;
    jobs.push(async () => {
      try {
        const raw = await storage().get(key);
        const { data, info } = await sharp(raw, { failOn: "none" }).resize({ height: 160, width: 640, fit: "inside", withoutEnlargement: true }).png().toBuffer({ resolveWithObject: true });
        out.set(LOGO, { buf: data, width: info.width, height: info.height });
      } catch {
        /* fall back to company name */
      }
    });
  }
  const limit = Math.max(1, opts.concurrency ?? 4);
  const mark = await scopeMark();
  if (mark) out.set(MARK, mark);
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, jobs.length) }, async () => {
      while (i < jobs.length) await jobs[i++]();
    }),
  );
  return out;
}

/** Logo (branded) + PAPORWERK mark only — for documents without photos (invoices). */
export async function prepareBrandImages(org: Pick<DocumentSnapshot["org"], "branded" | "logoKey">): Promise<PdfImages> {
  return prepareImages({ sections: [], photos: [], org } as unknown as DocumentSnapshot);
}
