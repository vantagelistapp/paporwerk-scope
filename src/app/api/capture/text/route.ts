import { NextResponse, type NextRequest } from "next/server";
import { ZodError } from "zod";
import { apiRoute, readBodyLimited, readFormDataLimited } from "@/server/auth/api";

/** Typed notes are capped well below this; it only bounds what we buffer. */
const MAX_BODY = 1024 * 1024;
import { asCapture, type OrgContext } from "@/server/context";
import { invalid } from "@/server/errors";
import { captureTypedNote } from "@/server/services/transcripts";
import { assertQueueOwner } from "@/server/services/offline";

export const runtime = "nodejs";

/** Validation problems are client errors (400), never retried by the offline queue. */
function zodToResponse(e: unknown) {
  if (e instanceof ZodError) return NextResponse.json({ error: e.issues[0]?.message ?? "Invalid input", code: "invalid" }, { status: 400 });
  throw e;
}

/**
 * Typed note capture (multipart form or JSON): fields projectId, walkthroughId, areaId, text, clientId.
 * Creates a manual transcript and runs scope processing. Idempotent per clientId (offline queue replay).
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
  let body: Record<string, unknown>;
  const type = req.headers.get("content-type") ?? "";
  if (type.includes("application/json")) {
    const raw = await readBodyLimited(req, MAX_BODY, "Note is too long.");
    try {
      body = JSON.parse(raw.toString("utf8")) as Record<string, unknown>;
    } catch {
      throw invalid("Invalid request body.");
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) throw invalid("Invalid request body.");
  } else {
    const fd = await readFormDataLimited(req, MAX_BODY, "Note is too long.");
    body = Object.fromEntries([...fd.entries()].filter(([, v]) => typeof v === "string"));
  }
  assertQueueOwner(ctx, body);
  const pick = (k: string) => (typeof body[k] === "string" ? (body[k] as string) : null);
  const out = await captureTypedNote(ctx, {
    projectId: pick("projectId") ?? "",
    walkthroughId: pick("walkthroughId"),
    areaId: pick("areaId"),
    text: pick("text") ?? "",
    clientId: pick("clientId"),
  });
  return NextResponse.json(out, { status: out.duplicate ? 200 : 201 });
}
