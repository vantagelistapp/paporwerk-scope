/**
 * Photo markup shapes. Coordinates are normalized 0..1 relative to the display image.
 *
 * Backward compatible: arrow / circle / rect / text are unchanged since v1 (saved rows stay valid);
 * dimension / pen / highlight / pin were added with the photo-markup feature (Dec 2026).
 */
export type MarkupPoint = [number, number];

/** Length units a dimension line can be typed in. */
export const DIMENSION_UNITS = ["ft", "in", "m", "cm", "mm"] as const;
export type DimensionUnit = (typeof DIMENSION_UNITS)[number];
/** Inch fractions offered on the feet + inches pad. */
export const INCH_FRACTIONS = ["1/8", "1/4", "3/8", "1/2", "5/8", "3/4", "7/8"] as const;
export type InchFraction = (typeof INCH_FRACTIONS)[number];

/**
 * The value a person typed on the dimension pad, kept verbatim as decimal strings (never floats).
 * `ftin`: feet + inches (+ optional fraction), e.g. 12' 4 1/2". `decimal`: a number + unit, e.g. 3.5 m.
 */
export type DimensionValue =
  | { mode: "ftin"; ft: string; in: string; frac?: InchFraction | null }
  | { mode: "decimal"; value: string; unit: DimensionUnit };

export type AnnotationShape =
  | { type: "arrow"; x1: number; y1: number; x2: number; y2: number; color: string; width: number }
  | { type: "circle"; cx: number; cy: number; rx: number; ry: number; color: string; width: number }
  | { type: "rect"; x: number; y: number; w: number; h: number; color: string; width: number }
  | { type: "text"; x: number; y: number; text: string; color: string; size: number }
  /** Dimension line with end ticks and a label pill. `measurementId` links a project measurement. */
  | { type: "dimension"; x1: number; y1: number; x2: number; y2: number; color: string; width: number; label: string; value?: DimensionValue | null; measurementId?: string | null }
  /** Freehand pen stroke: smoothed, simplified points. */
  | { type: "pen"; points: MarkupPoint[]; color: string; width: number }
  /** Semi-transparent marker stroke. */
  | { type: "highlight"; points: MarkupPoint[]; color: string; width: number }
  /** Numbered callout pin. Its number is its 1-based position among the pins (see pinNumbers()). */
  | { type: "pin"; x: number; y: number; color: string; size: number; note?: string | null };

export type AnnotationShapeType = AnnotationShape["type"];

export const ANNOTATION_COLORS = ["#E5484D", "#F5A524", "#FFE14D", "#FFFFFF", "#111111", "#3E8EF7", "#30A46C"] as const;

/** Pin notes and dimension labels shown under a marked-up photo in documents. */
export interface MarkupLegend {
  pins: { n: number; note: string }[];
  dimensions: string[];
}
