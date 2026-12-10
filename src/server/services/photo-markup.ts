import "server-only";
import { z } from "zod";
import type { OrgContext } from "@/server/context";
import { assertRole } from "@/server/context";
import { photos } from "@/server/db/schema";
import { owned } from "@/server/tenancy";
import { invalid } from "@/server/errors";
import { DimensionValueSchema } from "@/components/photos/annotation-geometry";
import { dimensionToMeasurement } from "@/lib/calc/dimension";
import type { DimensionValue } from "@/lib/contracts/annotation";
import { createMeasurement, listMeasurements, type MeasurementRow } from "./measurements";
import { qtyStr } from "@/lib/calc/decimal";

/**
 * Photo markup ↔ project measurements. A dimension line's typed value can be saved as a project
 * measurement (traced back to the photo via measurements.photo_id), and an existing measurement
 * can label a dimension line. Values always come from what the person typed — never inferred
 * from pixels.
 */

export const MarkupMeasurementInput = z.object({
  name: z.string().trim().max(160).optional(),
  value: DimensionValueSchema,
  status: z.enum(["confirmed", "approximate", "needs_verification"]).default("confirmed"),
});
export type MarkupMeasurementInputT = z.input<typeof MarkupMeasurementInput>;

/** Records a measurement from a dimension line drawn on `photoId` (same project, photo traced). */
export async function saveMarkupMeasurement(ctx: OrgContext, photoId: string, input: MarkupMeasurementInputT): Promise<MeasurementRow> {
  assertRole(ctx, "member");
  const photo = await owned(ctx, photos, photoId, "Photo");
  const d = MarkupMeasurementInput.parse(input);
  let m: ReturnType<typeof dimensionToMeasurement>;
  try {
    m = dimensionToMeasurement(d.value as DimensionValue);
  } catch (e) {
    throw invalid(e instanceof Error ? e.message : "Invalid length");
  }
  return createMeasurement(ctx, photo.projectId, {
    label: d.name || "Photo dimension",
    value: m.value,
    unit: m.unit,
    rawText: m.rawText,
    status: d.status,
    source: "photo",
    areaId: photo.areaId,
    photoId: photo.id,
  });
}

export interface MarkupMeasurementOption {
  id: string;
  name: string;
  /** Label to print on the dimension line: the typed text when known, else value + unit. */
  label: string;
  photoId: string | null;
  approximate: boolean;
}

const UNIT_SHORT: Record<string, string> = { lf: "LF", sf: "SF", cf: "CF", cy: "CY", sq: "SQ", ea: "EA" };

/** Label for a dimension line from a recorded measurement (verbatim typed text when available). */
export function measurementLineLabel(m: Pick<MeasurementRow, "rawText" | "value" | "unit" | "status">): string {
  const raw = m.rawText?.trim();
  const base = raw && raw.length <= 28 ? raw : `${qtyStr(m.value)} ${UNIT_SHORT[m.unit] ?? m.unit}`;
  return (m.status === "approximate" ? `≈ ${base}` : base).slice(0, 32);
}

/** Measurements of the project that can label a dimension line (newest first). */
export async function listMarkupMeasurements(ctx: OrgContext, projectId: string): Promise<MarkupMeasurementOption[]> {
  const rows = await listMeasurements(ctx, projectId);
  return rows
    .slice()
    .reverse()
    .slice(0, 100)
    .map((m) => ({ id: m.id, name: m.label, label: measurementLineLabel(m), photoId: m.photoId, approximate: m.status === "approximate" }));
}
