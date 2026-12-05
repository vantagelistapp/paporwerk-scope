import { NextRequest } from "next/server";
import { storage, verifyMediaSignature } from "@/server/storage";

const TYPES: Record<string, string> = {
  jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", heic: "image/heic",
  webm: "audio/webm", ogg: "audio/ogg", m4a: "audio/mp4", mp4: "audio/mp4", mp3: "audio/mpeg", wav: "audio/wav",
  pdf: "application/pdf", csv: "text/csv", zip: "application/zip", json: "application/json",
};

export async function GET(req: NextRequest, { params }: { params: Promise<{ key: string[] }> }) {
  const { key: parts } = await params;
  const key = parts.map(decodeURIComponent).join("/");
  const u = req.nextUrl;
  if (!key.startsWith("org/") || key.includes("..") || !verifyMediaSignature(key, u.searchParams.get("exp"), u.searchParams.get("sig")))
    return new Response("Not found", { status: 404 });
  let body: Buffer;
  try {
    body = await storage().get(key);
  } catch {
    return new Response("Not found", { status: 404 });
  }
  const ext = key.split(".").pop()?.toLowerCase() ?? "";
  const dl = u.searchParams.get("dl");
  const type = TYPES[ext] ?? "application/octet-stream";
  // HTTP Range support (Safari requires it for <audio>/<video> playback).
  const range = req.headers.get("range");
  const m = range?.match(/^bytes=(\d*)-(\d*)$/);
  if (m && (m[1] || m[2])) {
    const size = body.length;
    let start = m[1] ? Number(m[1]) : size - Number(m[2]);
    let end = m[1] && m[2] ? Number(m[2]) : size - 1;
    start = Math.max(0, start);
    end = Math.min(end, size - 1);
    if (start > end) return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${size}` } });
    return new Response(new Uint8Array(body.subarray(start, end + 1)), {
      status: 206,
      headers: { "Content-Type": type, "Content-Range": `bytes ${start}-${end}/${size}`, "Accept-Ranges": "bytes", "Content-Length": String(end - start + 1), "Cache-Control": "private, max-age=3000", "X-Content-Type-Options": "nosniff" },
    });
  }
  return new Response(new Uint8Array(body), {
    headers: {
      "Content-Type": type,
      "Accept-Ranges": "bytes",
      "Cache-Control": "private, max-age=3000",
      "X-Content-Type-Options": "nosniff",
      ...(dl ? { "Content-Disposition": `attachment; filename="${dl.replace(/[^A-Za-z0-9._ -]/g, "_")}"` } : {}),
    },
  });
}
