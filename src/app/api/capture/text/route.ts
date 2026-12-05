import { NextResponse, type NextRequest } from "next/server";
import { ZodError } from "zod";
import { apiRoute } from "@/server/auth/api";
import type { OrgContext } from "@/server/context";
import { invalid } from "@/server/errors";
import { captureTypedNote } from "@/server/services/transcripts";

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
  let body: Record<string, unknown>;
  const type = req.headers.get("content-type") ?? "";
  try {
    if (type.includes("application/json")) body = (await req.json()) as Record<string, unknown>;
    else body = Object.fromEntries([...(await req.formData()).entries()].filter(([, v]) => typeof v === "string"));
  } catch {
    throw invalid("Invalid request body.");
  }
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
