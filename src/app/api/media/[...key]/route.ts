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
  return new Response(new Uint8Array(body), {
    headers: {
      "Content-Type": TYPES[ext] ?? "application/octet-stream",
      "Cache-Control": "private, max-age=3000",
      "X-Content-Type-Options": "nosniff",
      ...(dl ? { "Content-Disposition": `attachment; filename="${dl.replace(/[^A-Za-z0-9._ -]/g, "_")}"` } : {}),
    },
  });
}
