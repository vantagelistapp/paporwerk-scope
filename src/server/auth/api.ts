import "server-only";
import { NextResponse, type NextRequest } from "next/server";
import { getSession } from "./session";
import type { OrgContext } from "@/server/context";
import { AppError, invalid } from "@/server/errors";
import { env } from "@/server/env";

/** Same-origin check for cookie-authenticated mutating API routes (CSRF defence). */
export function sameOrigin(req: NextRequest): boolean {
  const origin = req.headers.get("origin");
  if (!origin) return req.headers.get("sec-fetch-site") === "same-origin";
  const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host");
  try {
    const o = new URL(origin);
    return o.host === host || o.origin === new URL(env().APP_URL).origin;
  } catch {
    return false;
  }
}

const STATUS: Record<AppError["code"], number> = { not_found: 404, forbidden: 403, invalid: 400, limit: 429, conflict: 409, unauthenticated: 401 };

/**
 * Wrap an API route handler: authenticates, checks origin on non-GET, maps errors to JSON.
 *   export const POST = apiRoute(async (req, ctx) => NextResponse.json(...))
 */
export function apiRoute<P = unknown>(handler: (req: NextRequest, ctx: OrgContext, params: P) => Promise<Response>) {
  return async (req: NextRequest, segment: { params: Promise<P> }) => {
    try {
      if (req.method !== "GET" && req.method !== "HEAD" && !sameOrigin(req)) return NextResponse.json({ error: "Bad origin" }, { status: 403 });
      const s = await getSession();
      if (!s) return NextResponse.json({ error: "Not signed in" }, { status: 401 });
      return await handler(req, s.ctx, await segment.params);
    } catch (e) {
      // A subclass may carry a more specific `apiCode` (e.g. "queue_owner") under the same status.
      if (e instanceof AppError) return NextResponse.json({ error: e.message, code: (e as AppError & { apiCode?: string }).apiCode ?? e.code }, { status: STATUS[e.code] });
      console.error(e);
      return NextResponse.json({ error: "Server error" }, { status: 500 });
    }
  };
}

/**
 * Reads a request body while enforcing a hard byte cap DURING the read. `req.formData()` /
 * `req.json()` buffer the whole body, and a Content-Length pre-check is useless against
 * chunked requests (no Content-Length), so a client could otherwise stream gigabytes into
 * memory. Throws `invalid(tooLargeMessage)` as soon as the cap is exceeded.
 */
export async function readBodyLimited(req: Request, maxBytes: number, tooLargeMessage = "Upload is too large"): Promise<Buffer> {
  const declared = Number(req.headers.get("content-length") ?? 0);
  if (declared && declared > maxBytes) throw invalid(tooLargeMessage);
  if (!req.body) return Buffer.alloc(0);
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw invalid(tooLargeMessage);
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

/** multipart/urlencoded body parsed with the same streaming byte cap as `readBodyLimited`. */
export async function readFormDataLimited(req: Request, maxBytes: number, tooLargeMessage = "Upload is too large"): Promise<FormData> {
  const buf = await readBodyLimited(req, maxBytes, tooLargeMessage);
  try {
    return await new Response(new Uint8Array(buf), { headers: { "content-type": req.headers.get("content-type") ?? "" } }).formData();
  } catch {
    throw invalid("Expected multipart/form-data");
  }
}

/** Detect file type from magic bytes. Returns a canonical mime or null. */
export function sniffMime(buf: Buffer): string | null {
  const h = (n: number) => buf.subarray(0, n);
  if (buf.length < 12) return null;
  if (h(3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return "image/jpeg";
  if (h(8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WEBP") return "image/webp";
  if (buf.toString("ascii", 4, 8) === "ftyp") {
    const brand = buf.toString("ascii", 8, 12);
    if (/^(heic|heix|hevc|heim|heis|mif1|msf1)$/.test(brand)) return "image/heic";
    if (/^(M4A |M4B |mp42|isom|iso2|mp41|dash)$/.test(brand)) return "audio/mp4";
    return "audio/mp4";
  }
  if (h(4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]))) return "audio/webm";
  if (buf.toString("ascii", 0, 4) === "OggS") return "audio/ogg";
  if (buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WAVE") return "audio/wav";
  if (buf.toString("ascii", 0, 3) === "ID3" || (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0)) return "audio/mpeg";
  if (buf.toString("ascii", 0, 5) === "%PDF-") return "application/pdf";
  return null;
}
