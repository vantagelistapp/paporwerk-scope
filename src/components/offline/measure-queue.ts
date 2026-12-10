"use client";

/** Queue a measurement for POST /api/capture/measurement (works offline; idempotent per clientId). */
import { qtyStr } from "@/lib/calc/decimal";
import { FORMULAS, evaluateFormula } from "@/lib/calc/measure";
import { queueAndSend, type SendOutcome } from "@/lib/offline/queue";
import { newClientId } from "@/components/photos/upload-client";
import { unitShort } from "@/components/pricing/line-editor";
import type { ApplyOpts, MeasureInput } from "@/components/pricing/measure-sheet";

export const MEASUREMENT_ENDPOINT = "/api/capture/measurement";

/** Human preview shown for a queued measurement ("120 sq ft · Floor area"). Display only; the server recalculates. */
export function measurementPreview(input: MeasureInput): string {
  try {
    if ("formula" in input) {
      const r = evaluateFormula(input.formula, input.inputs);
      return `${qtyStr(r.value.toString())} ${unitShort(r.unit)} · ${input.label || FORMULAS[input.formula].label}`;
    }
    return `${qtyStr(input.value)} ${unitShort(input.unit.toLowerCase())} · ${input.label || "Measurement"}`;
  } catch {
    return input.label || "Measurement";
  }
}

export interface MeasurementResponse {
  duplicate: boolean;
  measurement: { id: string; value: string; unit: string; label: string };
  item: { id: string; proposedAction: string } | null;
  /** Saved without applying (the person can't edit scope items). */
  applySkipped?: boolean;
}

export async function submitMeasurement(opts: {
  projectId: string;
  input: MeasureInput;
  areaId: string | null;
  applyTo?: { itemId: string; opts: ApplyOpts } | null;
  /** Shown in the queue list for the scope item it will be applied to. */
  itemName?: string | null;
}): Promise<SendOutcome & { queuedId: string | null }> {
  const id = newClientId();
  const fields: Record<string, string> = {
    projectId: opts.projectId,
    clientId: id,
    measurement: JSON.stringify(opts.input),
    preview: measurementPreview(opts.input) + (opts.itemName ? ` → ${opts.itemName}` : ""),
  };
  if (opts.areaId) fields.areaId = opts.areaId;
  if (opts.applyTo) fields.applyTo = JSON.stringify({ itemId: opts.applyTo.itemId, wastePct: opts.applyTo.opts.wastePct || undefined, roundUpTo: opts.applyTo.opts.roundUpTo || undefined });
  return queueAndSend({ id, kind: "measurement", endpoint: MEASUREMENT_ENDPOINT, fields });
}
