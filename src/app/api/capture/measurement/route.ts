import { NextResponse, type NextRequest } from "next/server";
import { revalidatePath } from "next/cache";
import { ZodError } from "zod";
import { apiRoute, readFormDataLimited } from "@/server/auth/api";
import { asCapture, type OrgContext } from "@/server/context";
import { invalid } from "@/server/errors";
import { captureQueuedMeasurement } from "@/server/services/measurements";
import { assertQueueOwner } from "@/server/services/offline";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_BODY = 64 * 1024;

/** Validation problems are client errors (400), never retried by the offline queue. */
function zodToResponse(e: unknown) {
  if (e instanceof ZodError) return NextResponse.json({ error: e.issues[0]?.message ?? "Invalid measurement", code: "invalid" }, { status: 400 });
  throw e;
}

/**
 * Measurement capture from the offline queue (multipart form):
 *   projectId, clientId, areaId?, measurement (JSON: MeasurementInput), applyTo? (JSON: {itemId, wastePct?, roundUpTo?}),
 *   queueUserId?, queueOrgId? (who saved it on the device; mismatches are rejected with 403)
 * Idempotent per clientId: 201 on create, 200 { duplicate: true } on replay.
 */
export const POST = apiRoute(async (req, ctx) => {
  try {
    return await handle(req, ctx);
  } catch (e) {
    return zodToResponse(e);
  }
});

function json(raw: string | null, what: string): unknown {
  if (raw === null || raw === "") return undefined;
  try {
    return JSON.parse(raw);
  } catch {
    throw invalid(`Invalid ${what}.`);
  }
}

async function handle(req: NextRequest, ctx: OrgContext): Promise<Response> {
  ctx = asCapture(ctx); // field techs may capture (assigned projects only, enforced by tenancy)
  const fd = await readFormDataLimited(req, MAX_BODY, "Measurement is too large.");
  assertQueueOwner(ctx, fd);
  const str = (k: string) => {
    const v = fd.get(k);
    return typeof v === "string" ? v : null;
  };
  const out = await captureQueuedMeasurement(ctx, {
    projectId: str("projectId") ?? "",
    clientId: str("clientId") ?? "",
    areaId: str("areaId"),
    measurement: json(str("measurement"), "measurement") as never,
    applyTo: (json(str("applyTo"), "scope item") ?? null) as never,
  });
  const m = out.measurement;
  if (!out.duplicate) {
    revalidatePath(`/app/projects/${m.projectId}/capture/measure`);
    revalidatePath(`/app/projects/${m.projectId}/pricing`);
    revalidatePath(`/app/projects/${m.projectId}/scope`, "layout");
  }
  return NextResponse.json(
    {
      duplicate: out.duplicate,
      measurement: { id: m.id, projectId: m.projectId, label: m.label, value: m.value, unit: m.unit, areaId: m.areaId, scopeItemId: m.scopeItemId },
      item: out.item ? { id: out.item.id, proposedAction: out.item.proposedAction } : null,
      // Field techs can't apply to scope items: the measurement was saved unapplied instead.
      applySkipped: !!out.applySkipped,
    },
    { status: out.duplicate ? 200 : 201 },
  );
}
