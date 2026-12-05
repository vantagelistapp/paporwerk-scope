import { D, dec, type Dec, type DecInput } from "./decimal";

/**
 * Deterministic measurement helpers. User-entered inputs are preserved verbatim in
 * `measurements.inputs`; these functions only derive values from them.
 */

/** Parse a length expression to decimal FEET. Accepts: 12, 12.5, 12', 12 ft, 12'6", 12 ft 6 in, 150", 150 in, 3 m, 30 cm. */
export function parseLengthToFeet(input: string): Dec | null {
  const s = input.trim().toLowerCase().replace(/\s+/g, " ");
  if (!s) return null;
  let m = s.match(/^(\d+(?:\.\d+)?)\s*(?:'|ft|feet|foot)\s*(?:(\d+(?:\.\d+)?)\s*(?:"|in|inch|inches))?$/);
  if (m) return dec(m[1]).plus(m[2] ? dec(m[2]).dividedBy(12) : 0);
  m = s.match(/^(\d+(?:\.\d+)?)\s*(?:"|in|inch|inches)$/);
  if (m) return dec(m[1]).dividedBy(12);
  m = s.match(/^(\d+(?:\.\d+)?)\s*(?:m|meter|meters|metre|metres)$/);
  if (m) return dec(m[1]).times("3.280839895013123");
  m = s.match(/^(\d+(?:\.\d+)?)\s*(?:cm)$/);
  if (m) return dec(m[1]).times("0.03280839895013123");
  m = s.match(/^(\d+(?:\.\d+)?)$/);
  if (m) return dec(m[1]);
  return null;
}

export const area = {
  rectangle: (l: DecInput, w: DecInput) => dec(l).times(dec(w)),
  triangle: (b: DecInput, h: DecInput) => dec(b).times(dec(h)).dividedBy(2),
  circle: (r: DecInput) => dec(r).pow(2).times(D.acos(-1)),
  /** Wall area for a room: perimeter × height − openings. */
  walls: (l: DecInput, w: DecInput, h: DecInput, openingsSf: DecInput = 0) =>
    D.max(dec(l).plus(dec(w)).times(2).times(dec(h)).minus(dec(openingsSf)), 0),
};
export const linear = {
  perimeter: (l: DecInput, w: DecInput) => dec(l).plus(dec(w)).times(2),
  /** Baseboard: perimeter minus door openings widths. */
  perimeterLessOpenings: (l: DecInput, w: DecInput, openingsLf: DecInput = 0) =>
    D.max(dec(l).plus(dec(w)).times(2).minus(dec(openingsLf)), 0),
};
export const volume = {
  box: (l: DecInput, w: DecInput, d: DecInput) => dec(l).times(dec(w)).times(dec(d)),
  /** Slab: length ft × width ft × thickness inches → cubic feet */
  slabCf: (l: DecInput, w: DecInput, thicknessIn: DecInput) => dec(l).times(dec(w)).times(dec(thicknessIn).dividedBy(12)),
};
export const convert = {
  cfToCy: (cf: DecInput) => dec(cf).dividedBy(27),
  cyToCf: (cy: DecInput) => dec(cy).times(27),
  sfToSquares: (sf: DecInput) => dec(sf).dividedBy(100),
  inToFt: (i: DecInput) => dec(i).dividedBy(12),
};
/** Apply waste allowance and optionally round up to whole purchase units. */
export function withWaste(q: DecInput, wastePct: DecInput, roundUpTo?: DecInput): Dec {
  const v = dec(q).times(dec(wastePct).dividedBy(100).plus(1));
  if (!roundUpTo) return v;
  const step = dec(roundUpTo);
  return v.dividedBy(step).ceil().times(step);
}

/** Named formulas available in the measurement UI. Inputs are feet unless noted. */
export const FORMULAS = {
  rect_area: { label: "Area (L × W)", unit: "sf", inputs: ["length", "width"], fn: (i: Record<string, Dec>) => area.rectangle(i.length, i.width) },
  wall_area: { label: "Wall area (perimeter × height − openings)", unit: "sf", inputs: ["length", "width", "height", "openings_sf"], fn: (i: Record<string, Dec>) => area.walls(i.length, i.width, i.height, i.openings_sf ?? 0) },
  perimeter: { label: "Perimeter", unit: "lf", inputs: ["length", "width"], fn: (i: Record<string, Dec>) => linear.perimeter(i.length, i.width) },
  baseboard: { label: "Baseboard (perimeter − door widths)", unit: "lf", inputs: ["length", "width", "openings_lf"], fn: (i: Record<string, Dec>) => linear.perimeterLessOpenings(i.length, i.width, i.openings_lf ?? 0) },
  slab_cy: { label: "Concrete slab (L × W × thickness in) → CY", unit: "cy", inputs: ["length", "width", "thickness_in"], fn: (i: Record<string, Dec>) => convert.cfToCy(volume.slabCf(i.length, i.width, i.thickness_in)) },
  box_cf: { label: "Volume (L × W × D)", unit: "cf", inputs: ["length", "width", "depth"], fn: (i: Record<string, Dec>) => volume.box(i.length, i.width, i.depth) },
  roof_squares: { label: "Roof squares (area ÷ 100)", unit: "sq", inputs: ["area_sf"], fn: (i: Record<string, Dec>) => convert.sfToSquares(i.area_sf) },
} as const;
export type FormulaId = keyof typeof FORMULAS;

export function evaluateFormula(id: FormulaId, raw: Record<string, string>): { value: Dec; unit: string } {
  const f = FORMULAS[id];
  const parsed: Record<string, Dec> = {};
  for (const k of f.inputs) {
    const r = raw[k];
    if (r === undefined || r === "") {
      if (k.startsWith("openings")) continue;
      throw new Error(`Missing input: ${k}`);
    }
    const v = k.endsWith("_in") || k.endsWith("_sf") || k.endsWith("_lf") ? dec(r) : parseLengthToFeet(r);
    if (!v || v.isNegative()) throw new Error(`Invalid value for ${k}: ${r}`);
    parsed[k] = v;
  }
  return { value: f.fn(parsed).toDecimalPlaces(4, D.ROUND_HALF_UP), unit: f.unit };
}
