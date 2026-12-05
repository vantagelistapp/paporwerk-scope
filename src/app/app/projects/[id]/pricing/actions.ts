"use server";
import { revalidatePath } from "next/cache";
import { requireCtx } from "@/server/auth/session";
import { toResult, type ActionResult } from "@/server/action";
import { setPricingEnabledBulk, updateEstimate, updateScopeItemPricing, type EstimateInputT, type ScopeItemPricingInputT } from "@/server/services/estimates";
import { applyMeasurementToItem, createMeasurement, deleteMeasurement, type MeasurementInputT } from "@/server/services/measurements";
import { toClientItem, toClientMeasurement, type ClientItem, type ClientMeasurement, type ItemPatch } from "@/components/pricing/types";

const paths = (projectId: string) => {
  revalidatePath(`/app/projects/${projectId}/pricing`);
  revalidatePath(`/app/projects/${projectId}/scope`);
};

export async function updateEstimateAction(projectId: string, input: EstimateInputT): Promise<ActionResult<null>> {
  return toResult(async () => {
    const ctx = await requireCtx();
    await updateEstimate(ctx, projectId, input);
    revalidatePath(`/app/projects/${projectId}/pricing`);
    return null;
  });
}

export async function updateItemPricingAction(projectId: string, itemId: string, patch: ItemPatch): Promise<ActionResult<ClientItem>> {
  return toResult(async () => {
    const ctx = await requireCtx();
    const row = await updateScopeItemPricing(ctx, itemId, patch as ScopeItemPricingInputT);
    paths(projectId);
    return toClientItem(row);
  });
}

export async function bulkPricingAction(projectId: string, itemIds: string[], enabled: boolean): Promise<ActionResult<number>> {
  return toResult(async () => {
    const ctx = await requireCtx();
    const n = await setPricingEnabledBulk(ctx, projectId, itemIds, enabled);
    paths(projectId);
    return n;
  });
}

export async function createMeasurementAction(
  projectId: string,
  input: MeasurementInputT,
  applyTo: { itemId: string; opts: { wastePct?: string; roundUpTo?: string } } | null,
): Promise<ActionResult<{ measurement: ClientMeasurement; item: ClientItem | null }>> {
  return toResult(async () => {
    const ctx = await requireCtx();
    const m = await createMeasurement(ctx, projectId, { ...input, scopeItemId: applyTo?.itemId ?? null });
    const item = applyTo ? await applyMeasurementToItem(ctx, m.id, applyTo.itemId, applyTo.opts) : null;
    paths(projectId);
    return { measurement: toClientMeasurement({ ...m, scopeItemId: item ? item.id : m.scopeItemId }), item: item ? toClientItem(item) : null };
  });
}

export async function applyMeasurementAction(projectId: string, measurementId: string, itemId: string, opts: { wastePct?: string; roundUpTo?: string }): Promise<ActionResult<ClientItem>> {
  return toResult(async () => {
    const ctx = await requireCtx();
    const item = await applyMeasurementToItem(ctx, measurementId, itemId, opts);
    paths(projectId);
    return toClientItem(item);
  });
}

export async function deleteMeasurementAction(projectId: string, measurementId: string): Promise<ActionResult<null>> {
  return toResult(async () => {
    const ctx = await requireCtx();
    await deleteMeasurement(ctx, measurementId);
    paths(projectId);
    return null;
  });
}
