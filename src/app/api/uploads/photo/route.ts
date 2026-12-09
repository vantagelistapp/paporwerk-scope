import { NextResponse } from "next/server";
import { asCapture } from "@/server/context";
import { apiRoute, readFormDataLimited } from "@/server/auth/api";
import { AppError, invalid } from "@/server/errors";
import { env } from "@/server/env";
import { photoUrls, uploadPhoto } from "@/server/services/photos";
import { assertQueueOwner } from "@/server/services/offline";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_FILES = 10; // client sends one photo per request; cap batch uploads from other clients

type FileResult =
  | { index: number; clientId: string | null; ok: true; created: boolean; photo: { id: string; thumbUrl: string; width: number | null; height: number | null }; duplicate: "exact" | "near" | null; duplicateOfId: string | null }
  | { index: number; clientId: string | null; ok: false; error: string };

/**
 * POST multipart/form-data:
 *   file (1..10), projectId, areaId?, walkthroughId?, observationId?, phase?, clientId?
 * With several files, file i uses clientId `${clientId}-${i}` (idempotent per file).
 * Responds 200 with per-file results; 4xx only when the whole request is invalid.
 */
export const POST = apiRoute(async (req, ctx) => {
  ctx = asCapture(ctx); // field techs may capture (assigned projects only, enforced by tenancy)
  // Cap enforced while streaming (also covers chunked bodies without Content-Length).
  const form = await readFormDataLimited(req, (env().MAX_UPLOAD_MB * MAX_FILES + 1) * 1024 * 1024, "Upload is too large");
  const str = (k: string) => {
    const v = form.get(k);
    return typeof v === "string" ? v : null;
  };
  assertQueueOwner(ctx, form);
  const files = form.getAll("file").filter((f): f is File => typeof f === "object" && f !== null && "arrayBuffer" in f);
  if (!files.length) throw invalid("No photo attached");
  if (files.length > MAX_FILES) throw invalid(`At most ${MAX_FILES} photos per upload`);
  const baseClientId = str("clientId");
  const common = {
    projectId: str("projectId") ?? "",
    areaId: str("areaId"),
    walkthroughId: str("walkthroughId"),
    observationId: str("observationId"),
    phase: str("phase") as "before" | "during" | "after" | "general" | null,
    caption: str("caption"),
  };

  const results: FileResult[] = [];
  for (let i = 0; i < files.length; i++) {
    const clientId = baseClientId ? (files.length > 1 ? `${baseClientId}-${i}` : baseClientId) : null;
    try {
      const buffer = Buffer.from(await files[i].arrayBuffer());
      const r = await uploadPhoto(ctx, { ...common, clientId }, { buffer, filename: files[i].name });
      results.push({
        index: i,
        clientId,
        ok: true,
        created: r.created,
        photo: { id: r.photo.id, thumbUrl: photoUrls(r.photo).thumb, width: r.photo.width, height: r.photo.height },
        duplicate: r.duplicate,
        duplicateOfId: r.duplicateOfId,
      });
    } catch (e) {
      // Request-level problems (auth, project not found) fail the whole request.
      if (e instanceof AppError && (e.code === "forbidden" || e.code === "not_found" || e.code === "unauthenticated")) throw e;
      if (e instanceof AppError) results.push({ index: i, clientId, ok: false, error: e.message });
      else if (e && typeof e === "object" && "issues" in e) results.push({ index: i, clientId, ok: false, error: "Invalid upload fields" });
      else {
        console.error("photo upload failed", e);
        results.push({ index: i, clientId, ok: false, error: "Could not process this photo" });
      }
    }
  }
  const first = results[0];
  if (files.length === 1 && first && !first.ok) return NextResponse.json({ error: first.error, results }, { status: 400 });
  return NextResponse.json({ results });
});
