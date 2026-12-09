"use server";
import { revalidatePath } from "next/cache";
import { requireCtx } from "@/server/auth/session";
import { toResult, type ActionResult } from "@/server/action";
import { applyMeasurementToItem, deleteMeasurement } from "@/server/services/measurements";
import { toClientItem, type ClientItem } from "@/components/pricing/types";

const paths = (projectId: string) => {
  revalidatePath(`/app/projects/${projectId}/capture/measure`);
  revalidatePath(`/app/projects/${projectId}/pricing`);
  revalidatePath(`/app/projects/${projectId}/scope`, "layout");
};
// New measurements are recorded through the offline queue: POST /api/capture/measurement.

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
