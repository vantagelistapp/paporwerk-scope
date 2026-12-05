import { D, dec, type Dec, type DecInput } from "./decimal";
import { FORMULAS, withWaste, type FormulaId } from "./measure";

/**
 * Pure helpers for turning a recorded measurement into a scope item quantity.
 * The measurement itself is never changed; waste / round-up are applied on top and
 * described in the item's quantity note so the derivation is always visible.
 */
export function isFormulaId(id: string | null | undefined): id is FormulaId {
  return !!id && Object.prototype.hasOwnProperty.call(FORMULAS, id);
}

/** Human label for a formula input key, e.g. openings_sf → "Openings (SF)". */
export function inputLabel(key: string): string {
  const m: Record<string, string> = {
    length: "Length", width: "Width", height: "Height", depth: "Depth",
    openings_sf: "Openings (SF)", openings_lf: "Door widths (LF)", thickness_in: "Thickness (in)", area_sf: "Area (SF)",
  };
  return m[key] ?? key.replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase());
}

export function applyWasteAndRounding(value: DecInput, opts: { wastePct?: DecInput; roundUpTo?: DecInput } = {}): Dec {
  const waste = opts.wastePct === null || opts.wastePct === undefined || opts.wastePct === "" ? 0 : opts.wastePct;
  const round = opts.roundUpTo === null || opts.roundUpTo === undefined || opts.roundUpTo === "" || dec(opts.roundUpTo).isZero() ? undefined : opts.roundUpTo;
  return withWaste(value, waste, round).toDecimalPlaces(4, D.ROUND_HALF_UP);
}

export interface MeasurementNoteInput {
  label?: string | null;
  formula?: string | null;
  inputs?: Record<string, string> | null;
  value: DecInput;
  unit: string;
  wastePct?: DecInput;
  roundUpTo?: DecInput;
  result: DecInput;
  status?: string | null;
}

const fmt = (v: DecInput) => dec(v).toDecimalPlaces(4, D.ROUND_HALF_UP).toString();

/**
 * "Measured: Area (L × W) — Length 12'6", Width 10 → 125 SF; + 10% waste → 137.5;
 *  rounded up to 32 → 160 SF."
 */
export function describeMeasurementApplication(m: MeasurementNoteInput): string {
  const u = m.unit.toUpperCase();
  const parts: string[] = [];
  const head = isFormulaId(m.formula) ? FORMULAS[m.formula].label : m.label || "Measured value";
  const ins = m.inputs ? Object.entries(m.inputs).filter(([, v]) => v !== "" && v !== null && v !== undefined) : [];
  const insText = ins.length ? ` — ${ins.map(([k, v]) => `${inputLabel(k)} ${v}`).join(", ")}` : "";
  parts.push(`Measured${m.status === "approximate" ? " (approximate)" : ""}: ${head}${insText} → ${fmt(m.value)} ${u}`);
  const hasWaste = m.wastePct !== null && m.wastePct !== undefined && m.wastePct !== "" && !dec(m.wastePct).isZero();
  const hasRound = m.roundUpTo !== null && m.roundUpTo !== undefined && m.roundUpTo !== "" && !dec(m.roundUpTo).isZero();
  if (hasWaste) parts.push(`+ ${fmt(m.wastePct)}% waste → ${fmt(dec(m.value).times(dec(m.wastePct).dividedBy(100).plus(1)))} ${u}`);
  if (hasRound) parts.push(`rounded up to multiples of ${fmt(m.roundUpTo)} → ${fmt(m.result)} ${u}`);
  return parts.join("; ") + ".";
}
