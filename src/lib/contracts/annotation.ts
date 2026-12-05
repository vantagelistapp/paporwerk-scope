/** Photo annotation shapes. Coordinates are normalized 0..1 relative to the display image. */
export type AnnotationShape =
  | { type: "arrow"; x1: number; y1: number; x2: number; y2: number; color: string; width: number }
  | { type: "circle"; cx: number; cy: number; rx: number; ry: number; color: string; width: number }
  | { type: "rect"; x: number; y: number; w: number; h: number; color: string; width: number }
  | { type: "text"; x: number; y: number; text: string; color: string; size: number };
export const ANNOTATION_COLORS = ["#E5484D", "#F5A524", "#FFFFFF", "#111111", "#3E8EF7", "#30A46C"] as const;
