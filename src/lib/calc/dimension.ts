import { dec, type Dec } from "./decimal";
import type { DimensionUnit, DimensionValue, InchFraction } from "@/lib/contracts/annotation";

/**
 * Dimension-line values for photo markup. Isomorphic (browser pad + server). Values are what the
 * person typed, kept as decimal strings; formatting and conversion use decimal.js, never floats.
 */

export const DIMENSION_UNIT_LABELS: Record<DimensionUnit, string> = { ft: "ft", in: "in", m: "m", cm: "cm", mm: "mm" };

const FRACTION_VALUE: Record<InchFraction, string> = { "1/8": "0.125", "1/4": "0.25", "3/8": "0.375", "1/2": "0.5", "5/8": "0.625", "3/4": "0.75", "7/8": "0.875" };

/** Strip leading zeros ("007" → "7") and trailing decimal zeros ("3.50" → "3.5"). */
function tidy(s: string): string {
  const t = s.trim();
  if (!t) return "";
  try {
    return dec(t).toString();
  } catch {
    return t;
  }
}

/** True when the value is a complete, positive length. */
export function isCompleteDimension(v: DimensionValue): boolean {
  try {
    return dimensionTotal(v).greaterThan(0);
  } catch {
    return false;
  }
}

/** Total length in the value's own unit: feet for ft-in, else the typed unit. */
export function dimensionTotal(v: DimensionValue): Dec {
  if (v.mode === "decimal") return dec(v.value.trim() || "0");
  const ft = dec(v.ft.trim() || "0");
  const inches = dec(v.in.trim() || "0").plus(v.frac ? FRACTION_VALUE[v.frac] : "0");
  return ft.plus(inches.dividedBy(12));
}

/** Display label, e.g. 12' 4", 12' 4 1/2", 7", 3.5 m, 48 in. */
export function formatDimension(v: DimensionValue): string {
  if (v.mode === "decimal") return `${tidy(v.value)} ${DIMENSION_UNIT_LABELS[v.unit]}`;
  const ft = tidy(v.ft);
  const inch = tidy(v.in);
  const whole = inch && inch !== "0" ? inch : "";
  const inchPart = whole && v.frac ? `${whole} ${v.frac}"` : whole ? `${whole}"` : v.frac ? `${v.frac}"` : "";
  if (ft && ft !== "0") return inchPart ? `${ft}' ${inchPart}` : `${ft}'`;
  return inchPart || `0"`;
}

/**
 * Measurement record for a typed dimension: ft-in → linear feet (exact decimal, 4 dp), decimal
 * feet → lf, other units stored as typed (in, m, cm, mm). `rawText` keeps the label verbatim.
 */
export function dimensionToMeasurement(v: DimensionValue): { value: string; unit: string; rawText: string } {
  const total = dimensionTotal(v);
  if (!total.greaterThan(0)) throw new Error("Enter a length greater than zero");
  const value = total.toDecimalPlaces(4).toString();
  const unit = v.mode === "ftin" || v.unit === "ft" ? "lf" : v.unit;
  return { value, unit, rawText: formatDimension(v) };
}
