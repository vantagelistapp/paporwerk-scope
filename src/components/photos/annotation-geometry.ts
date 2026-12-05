/**
 * Isomorphic annotation helpers shared by the browser editor and the server renderer, so the
 * flattened JPEG matches what the user drew. No DOM, no server-only imports.
 *
 * Units: coordinates are normalized 0..1 (see src/lib/contracts/annotation.ts).
 * `width` (stroke) and `size` (text) are expressed in "reference pixels" on a 1000px long
 * edge and scaled to the actual image, so annotations look identical at any resolution.
 */
import { z } from "zod";
import { ANNOTATION_COLORS, type AnnotationShape } from "@/lib/contracts/annotation";

export const REFERENCE_EDGE = 1000;
export const STROKE_WIDTHS = [3, 6, 10] as const;
export const TEXT_SIZES = [24, 36, 52] as const;
export const MAX_SHAPES = 200;
export const MAX_TEXT_LENGTH = 120;

const unit = z.number().finite().min(-0.05).max(1.05);
const color = z.string().refine((c) => (ANNOTATION_COLORS as readonly string[]).includes(c.toUpperCase()), "Unsupported colour").transform((c) => c.toUpperCase());
const strokeWidth = z.number().finite().min(1).max(40);

export const AnnotationShapeSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("arrow"), x1: unit, y1: unit, x2: unit, y2: unit, color, width: strokeWidth }).strict(),
  z.object({ type: z.literal("circle"), cx: unit, cy: unit, rx: z.number().finite().min(0.002).max(1), ry: z.number().finite().min(0.002).max(1), color, width: strokeWidth }).strict(),
  z.object({ type: z.literal("rect"), x: unit, y: unit, w: z.number().finite().min(0.002).max(1.1), h: z.number().finite().min(0.002).max(1.1), color, width: strokeWidth }).strict(),
  z
    .object({ type: z.literal("text"), x: unit, y: unit, text: z.string().trim().min(1, "Label text is empty").max(MAX_TEXT_LENGTH), color, size: z.number().finite().min(8).max(160) })
    .strict(),
]);
export const AnnotationShapesSchema = z.array(AnnotationShapeSchema).max(MAX_SHAPES, `At most ${MAX_SHAPES} shapes`);

/** Throws ZodError on invalid input; returns shapes normalized (uppercase colours, trimmed text). */
export function parseAnnotationShapes(input: unknown): AnnotationShape[] {
  return AnnotationShapesSchema.parse(input) as AnnotationShape[];
}

export function escapeXml(s: string): string {
  return s.replace(/[<>&"']/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;" })[c]!);
}

/** Contrasting halo colour for legibility on any background. */
export function haloFor(color: string): string {
  return color.toUpperCase() === "#FFFFFF" || color.toUpperCase() === "#F5A524" ? "#111111" : "#FFFFFF";
}

export function scaleFor(width: number, height: number): number {
  return Math.max(width, height) / REFERENCE_EDGE;
}

export function arrowHead(x1: number, y1: number, x2: number, y2: number, strokePx: number): [number, number][] {
  const ang = Math.atan2(y2 - y1, x2 - x1);
  const len = Math.max(14, strokePx * 4.2);
  const spread = Math.PI / 7;
  return [
    [x2, y2],
    [x2 - len * Math.cos(ang - spread), y2 - len * Math.sin(ang - spread)],
    [x2 - len * Math.cos(ang + spread), y2 - len * Math.sin(ang + spread)],
  ];
}

const r = (n: number) => Math.round(n * 10) / 10;

/** SVG markup for one shape at pixel size width×height. */
export function shapeToSvg(s: AnnotationShape, width: number, height: number): string {
  const k = scaleFor(width, height);
  if (s.type === "text") {
    const fs = Math.max(10, s.size * k);
    return `<text x="${r(s.x * width)}" y="${r(s.y * height)}" font-family="Helvetica, Arial, 'DejaVu Sans', sans-serif" font-weight="700" font-size="${r(fs)}" fill="${s.color}" stroke="${haloFor(s.color)}" stroke-width="${r(fs * 0.14)}" paint-order="stroke" stroke-linejoin="round" dominant-baseline="middle">${escapeXml(s.text)}</text>`;
  }
  const sw = Math.max(1, s.width * k);
  const halo = haloFor(s.color);
  const common = (stroke: string, w: number) => `fill="none" stroke="${stroke}" stroke-width="${r(w)}" stroke-linecap="round" stroke-linejoin="round"`;
  let body: (stroke: string, w: number, fill: string) => string;
  if (s.type === "arrow") {
    const [x1, y1, x2, y2] = [s.x1 * width, s.y1 * height, s.x2 * width, s.y2 * height];
    const head = arrowHead(x1, y1, x2, y2, sw);
    const pts = head.map(([x, y]) => `${r(x)},${r(y)}`).join(" ");
    body = (stroke, w, fill) => `<line x1="${r(x1)}" y1="${r(y1)}" x2="${r(x2)}" y2="${r(y2)}" ${common(stroke, w)}/><polygon points="${pts}" fill="${fill}" stroke="${stroke}" stroke-width="${r(w - sw + 1)}" stroke-linejoin="round"/>`;
  } else if (s.type === "circle") {
    body = (stroke, w) => `<ellipse cx="${r(s.cx * width)}" cy="${r(s.cy * height)}" rx="${r(s.rx * width)}" ry="${r(s.ry * height)}" ${common(stroke, w)}/>`;
  } else {
    body = (stroke, w) => `<rect x="${r(s.x * width)}" y="${r(s.y * height)}" width="${r(s.w * width)}" height="${r(s.h * height)}" rx="${r(sw)}" ${common(stroke, w)}/>`;
  }
  // Halo underneath, colour on top.
  return `<g opacity="0.55">${body(halo, sw + Math.max(2, sw * 0.6), halo)}</g>${body(s.color, sw, s.color)}`;
}

export function shapesToSvg(shapes: AnnotationShape[], width: number, height: number): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${shapes.map((s) => shapeToSvg(s, width, height)).join("")}</svg>`;
}
