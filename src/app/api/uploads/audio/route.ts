import { NextResponse, type NextRequest } from "next/server";
import { ZodError } from "zod";
import { apiRoute, readFormDataLimited } from "@/server/auth/api";
import { asCapture, type OrgContext } from "@/server/context";
import { env } from "@/server/env";
import { invalid } from "@/server/errors";
import { ingestAudioCapture } from "@/server/services/recordings";
import { assertQueueOwner } from "@/server/services/offline";

export const runtime = "nodejs";
export const maxDuration = 120;

const FIELDS = ["projectId", "walkthroughId", "areaId", "clientId", "durationMs", "mode", "recordedAt", "browserTranscript", "language"] as const;

/** Validation problems are client errors (400), never retried by the offline queue. */
function zodToResponse(e: unknown) {
  if (e instanceof ZodError) return NextResponse.json({ error: e.issues[0]?.message ?? "Invalid input", code: "invalid" }, { status: 400 });
  throw e;
}

/**
 * Audio capture upload (multipart). Idempotent per clientId — the offline queue may replay it.
 * Response: { recordingId, transcriptId, extraction?, needsText?, transcriptionError?, processingError?, duplicate? }
 */
export const POST = apiRoute(async (req, ctx) => {
  try {
    return await handle(req, ctx);
  } catch (e) {
    return zodToResponse(e);
  }
});

async function handle(req: NextRequest, ctx: OrgContext): Promise<Response> {
  ctx = asCapture(ctx); // field techs may capture (assigned projects only, enforced by tenancy)
  // Allow a little multipart/field overhead above the file limit; enforced while streaming.
  const fd = await readFormDataLimited(req, env().MAX_UPLOAD_MB * 1024 * 1024 + 256 * 1024, `Recording is larger than ${env().MAX_UPLOAD_MB} MB.`);
  assertQueueOwner(ctx, fd);
  const file = fd.get("file");
  if (!file || typeof file === "string") throw invalid("No audio file was attached.");
  if (file.size > env().MAX_UPLOAD_MB * 1024 * 1024) throw invalid(`Recording is larger than ${env().MAX_UPLOAD_MB} MB.`);
  const fields: Record<string, string> = {};
  for (const k of FIELDS) {
    const v = fd.get(k);
    if (typeof v === "string" && v !== "") fields[k] = v;
  }
  const data = Buffer.from(await file.arrayBuffer());
  const out = await ingestAudioCapture(ctx, fields, data);
  return NextResponse.json(out, { status: out.duplicate ? 200 : 201 });
}
