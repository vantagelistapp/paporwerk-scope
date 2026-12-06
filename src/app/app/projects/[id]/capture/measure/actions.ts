"use server";
import { revalidatePath } from "next/cache";
import { requireCtx } from "@/server/auth/session";
import { toResult, type ActionResult } from "@/server/action";
import { applyMeasurementToItem, createMeasurement, deleteMeasurement, type MeasurementInputT } from "@/server/services/measurements";
import { toClientItem, toClientMeasurement, type ClientItem, type ClientMeasurement } from "@/components/pricing/types";

const paths = (projectId: string) => {
  revalidatePath(`/app/projects/${projectId}/capture/measure`);
  revalidatePath(`/app/projects/${projectId}/pricing`);
  revalidatePath(`/app/projects/${projectId}/scope`, "layout");
};
type ApplyTo = { itemId: string; opts: { wastePct?: string; roundUpTo?: string } } | null;

/** Record a measurement from the capture flow (tagged with the current area), optionally applying it to a scope item. */
export async function createCaptureMeasurementAction(
  projectId: string,
  input: MeasurementInputT,
  areaId: string | null,
  applyTo: ApplyTo,
): Promise<ActionResult<{ measurement: ClientMeasurement; item: ClientItem | null }>> {
  return toResult(async () => {
    const ctx = await requireCtx();
    const m = await createMeasurement(ctx, projectId, { ...input, areaId: applyTo ? null : areaId, scopeItemId: applyTo?.itemId ?? null });
    const item = applyTo ? await applyMeasurementToItem(ctx, m.id, applyTo.itemId, applyTo.opts) : null;
    paths(projectId);
    return { measurement: toClientMeasurement({ ...m, scopeItemId: item ? item.id : m.scopeItemId }), item: item ? toClientItem(item) : null };
  });
}

export async function applyCaptureMeasurementAction(projectId: string, measurementId: string, itemId: string, opts: { wastePct?: string; roundUpTo?: string }): Promise<ActionResult<ClientItem>> {
  return toResult(async () => {
    const ctx = await requireCtx();
    const item = await applyMeasurementToItem(ctx, measurementId, itemId, opts);
    paths(projectId);
    return toClientItem(item);
  });
}

export async function deleteCaptureMeasurementAction(projectId: string, measurementId: string): Promise<ActionResult<null>> {
  return toResult(async () => {
    const ctx = await requireCtx();
    await deleteMeasurement(ctx, measurementId);
    paths(projectId);
    return null;
  });
}
