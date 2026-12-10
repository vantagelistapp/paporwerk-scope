/**
 * Isomorphic photo-markup helpers shared by the browser editor and the server renderer, so the
 * flattened JPEG matches what the user drew. No DOM, no server-only imports.
 *
 * Units: coordinates are normalized 0..1 (see src/lib/contracts/annotation.ts).
 * `width` (stroke) and `size` (text / pin) are expressed in "reference pixels" on a 1000px long
 * edge and scaled to the actual image, so markup looks identical at any resolution.
 *
 * Text (labels, dimension pills, pin numbers) is set in Geist Bold: the browser has it through
 * next/font, the server through the bundled TTF (src/server/media/annotate.ts configures
 * fontconfig). Label pills are sized from Geist Bold's advance widths (GEIST_BOLD_ADVANCE), so
 * pill geometry is identical on both sides.
 */
import { z } from "zod";
import {
  ANNOTATION_COLORS, DIMENSION_UNITS, INCH_FRACTIONS,
  type AnnotationShape, type DimensionValue, type MarkupLegend, type MarkupPoint,
} from "@/lib/contracts/annotation";

export const REFERENCE_EDGE = 1000;
export const STROKE_WIDTHS = [3, 6, 10] as const;
export const TEXT_SIZES = [24, 36, 52] as const;
export const HIGHLIGHT_WIDTHS = [18, 30, 46] as const;
/** Pin diameter in reference px. */
export const PIN_SIZES = [34, 46, 62] as const;
export const MAX_SHAPES = 200;
export const MAX_TEXT_LENGTH = 120;
export const MAX_DIMENSION_LABEL = 32;
export const MAX_PIN_NOTE = 200;
export const MAX_PINS = 99;
/** Points per pen / highlight stroke after simplification. */
export const MAX_PATH_POINTS = 300;
/** Points across all strokes of one photo (keeps the saved JSON well under the 1 MB action limit). */
export const MAX_TOTAL_POINTS = 6000;

export const FONT_FAMILY = "Geist, 'DejaVu Sans', Arial, Helvetica, sans-serif";

/* ───────────────────────── Validation ───────────────────────── */

const unit = z.number().finite().min(-0.05).max(1.05);
const color = z.string().refine((c) => (ANNOTATION_COLORS as readonly string[]).includes(c.toUpperCase()), "Unsupported colour").transform((c) => c.toUpperCase());
const strokeWidth = z.number().finite().min(1).max(60);
const point = z.tuple([unit, unit]);
const points = z.array(point).min(2, "A stroke needs at least two points").max(MAX_PATH_POINTS, `At most ${MAX_PATH_POINTS} points per stroke`);

export const DimensionValueSchema = z.discriminatedUnion("mode", [
  z
    .object({
      mode: z.literal("ftin"),
      ft: z.string().trim().regex(/^\d{0,5}$/, "Feet must be a whole number"),
      in: z.string().trim().regex(/^(\d{1,2}(\.\d{1,3})?)?$/, "Inches must be a number"),
      frac: z.enum(INCH_FRACTIONS).nullable().optional(),
    })
    .strict()
    .refine((v) => Number(v.in || "0") < 12, "Inches must be less than 12")
    .refine((v) => Number(v.ft || "0") > 0 || Number(v.in || "0") > 0 || !!v.frac, "Enter a length"),
  z
    .object({ mode: z.literal("decimal"), value: z.string().trim().regex(/^\d{1,6}(\.\d{1,4})?$/, "Enter a number"), unit: z.enum(DIMENSION_UNITS) })
    .strict()
    .refine((v) => Number(v.value) > 0, "Enter a length greater than zero"),
]);

export const AnnotationShapeSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("arrow"), x1: unit, y1: unit, x2: unit, y2: unit, color, width: strokeWidth }).strict(),
  z.object({ type: z.literal("circle"), cx: unit, cy: unit, rx: z.number().finite().min(0.002).max(1), ry: z.number().finite().min(0.002).max(1), color, width: strokeWidth }).strict(),
  z.object({ type: z.literal("rect"), x: unit, y: unit, w: z.number().finite().min(0.002).max(1.1), h: z.number().finite().min(0.002).max(1.1), color, width: strokeWidth }).strict(),
  z
    .object({ type: z.literal("text"), x: unit, y: unit, text: z.string().trim().min(1, "Label text is empty").max(MAX_TEXT_LENGTH), color, size: z.number().finite().min(8).max(160) })
    .strict(),
  z
    .object({
      type: z.literal("dimension"),
      x1: unit,
      y1: unit,
      x2: unit,
      y2: unit,
      color,
      width: strokeWidth,
      label: z.string().trim().min(1, "Dimension label is empty").max(MAX_DIMENSION_LABEL, `Dimension labels are at most ${MAX_DIMENSION_LABEL} characters`),
      value: DimensionValueSchema.nullable().optional(),
      measurementId: z.string().uuid().nullable().optional(),
    })
    .strict(),
  z.object({ type: z.literal("pen"), points, color, width: strokeWidth }).strict(),
  z.object({ type: z.literal("highlight"), points, color, width: strokeWidth }).strict(),
  z
    .object({
      type: z.literal("pin"),
      x: unit,
      y: unit,
      color,
      size: z.number().finite().min(8).max(160),
      note: z.string().trim().max(MAX_PIN_NOTE, `Pin notes are at most ${MAX_PIN_NOTE} characters`).nullable().optional(),
    })
    .strict(),
]);

export const AnnotationShapesSchema = z
  .array(AnnotationShapeSchema)
  .max(MAX_SHAPES, `At most ${MAX_SHAPES} shapes`)
  .superRefine((shapes, ctx) => {
    let pts = 0;
    let pins = 0;
    for (const s of shapes) {
      if (s.type === "pen" || s.type === "highlight") pts += s.points.length;
      if (s.type === "pin") pins++;
    }
    if (pts > MAX_TOTAL_POINTS) ctx.addIssue({ code: "custom", message: "Too much freehand drawing on one photo — undo a few strokes." });
    if (pins > MAX_PINS) ctx.addIssue({ code: "custom", message: `At most ${MAX_PINS} pins per photo` });
  });

/** Throws ZodError on invalid input; returns shapes normalized (uppercase colours, trimmed text). */
export function parseAnnotationShapes(input: unknown): AnnotationShape[] {
  return AnnotationShapesSchema.parse(input) as AnnotationShape[];
}

/** Lenient read of stored shapes (never throws): invalid input → []. */
export function readStoredShapes(input: unknown): AnnotationShape[] {
  const r = AnnotationShapesSchema.safeParse(input);
  return r.success ? (r.data as AnnotationShape[]) : [];
}

/* ───────────────────────── Text metrics ───────────────────────── */

/** Geist Bold advance widths (per 1000 em) for U+0020..U+007E, from node_modules/geist Geist-Bold.ttf. */
const GEIST_BOLD_ADVANCE = [
  228, 257, 390, 589, 670, 825, 706, 203, 323, 323, 422, 570, 236, 417, 236, 522, 693, 449, 653, 650, 656, 671, 627, 544, 664, 631, 311, 311, 550, 552, 550, 591, 962, 730, 703, 734,
  716, 622, 604, 738, 721, 300, 627, 689, 589, 915, 750, 776, 672, 769, 697, 681, 599, 703, 730, 1015, 688, 631, 594, 390, 501, 390, 461, 561, 278, 594, 634, 598, 634, 605, 447, 634, 611,
  281, 331, 647, 313, 900, 611, 618, 634, 634, 425, 570, 445, 607, 609, 849, 650, 586, 583, 408, 294, 408, 523,
];
/** Approximate rendered width of `s` in Geist Bold at font size `fs`. */
export function textWidth(s: string, fs: number): number {
  let w = 0;
  for (const ch of s) {
    const c = ch.codePointAt(0)!;
    w += c >= 32 && c <= 126 ? GEIST_BOLD_ADVANCE[c - 32] : 640;
  }
  return (w / 1000) * fs;
}
/** Baseline offset that vertically centres digits/caps on y (Geist cap height ≈ 0.71 em). */
const capMid = (fs: number) => fs * 0.355;

/* ───────────────────────── Colours / scale ───────────────────────── */

export function escapeXml(s: string): string {
  return s.replace(/[<>&"']/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;" })[c]!);
}

const LIGHT = new Set(["#FFFFFF", "#F5A524", "#FFE14D"]);
/** Contrasting halo colour for legibility on any background. */
export function haloFor(color: string): string {
  return LIGHT.has(color.toUpperCase()) ? "#111111" : "#FFFFFF";
}
/** Text colour on a filled pill / pin of `color`. */
export const inkOn = haloFor;

export function scaleFor(width: number, height: number): number {
  return Math.max(width, height) / REFERENCE_EDGE;
}

export function arrowHead(x1: number, y1: number, x2: number, y2: number, strokePx: number, len = Math.max(14, strokePx * 4.2), spread = Math.PI / 7): [number, number][] {
  const ang = Math.atan2(y2 - y1, x2 - x1);
  return [
    [x2, y2],
    [x2 - len * Math.cos(ang - spread), y2 - len * Math.sin(ang - spread)],
    [x2 - len * Math.cos(ang + spread), y2 - len * Math.sin(ang + spread)],
  ];
}

const r = (n: number) => Math.round(n * 10) / 10;
const r4 = (n: number) => Math.round(n * 10000) / 10000;

/* ───────────────────────── Freehand ───────────────────────── */

type P = [number, number];

function segDist(p: P, a: P, b: P): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const l2 = dx * dx + dy * dy;
  if (!l2) return Math.hypot(p[0] - a[0], p[1] - a[1]);
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2));
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

/** Ramer–Douglas–Peucker simplification (iterative; keeps both endpoints). */
export function simplifyPoints(pts: P[], tolerance: number): P[] {
  if (pts.length <= 2) return pts.slice();
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack: [number, number][] = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    let max = -1;
    let idx = -1;
    for (let i = a + 1; i < b; i++) {
      const d = segDist(pts[i], pts[a], pts[b]);
      if (d > max) {
        max = d;
        idx = i;
      }
    }
    if (idx > 0 && max > tolerance) {
      keep[idx] = 1;
      stack.push([a, idx], [idx, b]);
    }
  }
  return pts.filter((_, i) => keep[i]);
}

/** Moving-average smoothing (window 3), endpoints fixed. */
export function smoothPoints(pts: P[], passes = 2): P[] {
  let cur = pts;
  for (let k = 0; k < passes && cur.length > 2; k++) {
    cur = cur.map((p, i) => (i === 0 || i === cur.length - 1 ? p : [(cur[i - 1][0] + p[0] * 2 + cur[i + 1][0]) / 4, (cur[i - 1][1] + p[1] * 2 + cur[i + 1][1]) / 4]));
  }
  return cur;
}

/**
 * Turn raw normalized pointer samples into a stored stroke: drop jitter, smooth, simplify (in
 * image pixels, so tolerance is aspect-correct) and cap at `maxPoints`. Returns normalized points
 * rounded to 4 dp, at least two.
 */
export function finalizeStroke(raw: MarkupPoint[], width: number, height: number, maxPoints = MAX_PATH_POINTS): MarkupPoint[] {
  const k = scaleFor(width, height);
  const px: P[] = [];
  for (const [x, y] of raw) {
    const p: P = [x * width, y * height];
    const last = px[px.length - 1];
    if (!last || Math.hypot(p[0] - last[0], p[1] - last[1]) >= 0.75 * k) px.push(p);
  }
  if (px.length === 1) px.push([px[0][0] + 0.5, px[0][1]]);
  if (!px.length) return [];
  const smooth = smoothPoints(px);
  let tol = 0.9 * k;
  let out = simplifyPoints(smooth, tol);
  while (out.length > maxPoints) {
    tol *= 1.6;
    out = simplifyPoints(smooth, tol);
  }
  return out.map(([x, y]) => [r4(Math.min(1.05, Math.max(-0.05, x / width))), r4(Math.min(1.05, Math.max(-0.05, y / height)))]);
}

/** Smooth SVG path through points (quadratic curves via segment midpoints). */
export function smoothPathD(pts: P[]): string {
  if (!pts.length) return "";
  if (pts.length < 3) return `M${r(pts[0][0])} ${r(pts[0][1])}` + pts.slice(1).map((p) => ` L${r(p[0])} ${r(p[1])}`).join("");
  let d = `M${r(pts[0][0])} ${r(pts[0][1])}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const mx = (pts[i][0] + pts[i + 1][0]) / 2;
    const my = (pts[i][1] + pts[i + 1][1]) / 2;
    d += ` Q${r(pts[i][0])} ${r(pts[i][1])} ${r(mx)} ${r(my)}`;
  }
  const last = pts[pts.length - 1];
  return `${d} L${r(last[0])} ${r(last[1])}`;
}

/* ───────────────────────── Dimension layout ───────────────────────── */

export interface DimensionLayout {
  /** Label pill centre and rotation (degrees, always within (-90, 90] so text is never upside down). */
  cx: number;
  cy: number;
  angle: number;
  fs: number;
  pillW: number;
  pillH: number;
  /** Half-length of the end ticks. */
  tick: number;
  /** True when the pill sits on the line; false when the line is too short and it sits beside it. */
  onLine: boolean;
}

export const dimensionFontSize = (strokeRef: number, k: number) => Math.max(11, (22 + strokeRef * 1.6) * k);

/** Where the label of a dimension line goes, in image pixels. */
export function dimensionLayout(x1: number, y1: number, x2: number, y2: number, strokeRef: number, label: string, width: number, height: number): DimensionLayout {
  const k = scaleFor(width, height);
  const sw = Math.max(1, strokeRef * k);
  const fs = dimensionFontSize(strokeRef, k);
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len = Math.hypot(dx, dy);
  let angle = len ? (Math.atan2(dy, dx) * 180) / Math.PI : 0;
  if (angle > 90) angle -= 180;
  if (angle <= -90) angle += 180;
  const pillH = fs * 1.5;
  const pillW = textWidth(label, fs) + fs * 1.0;
  const tick = Math.max(7 * k, sw * 3);
  const onLine = len >= pillW + tick * 4;
  let cx = (x1 + x2) / 2;
  let cy = (y1 + y2) / 2;
  if (!onLine) {
    // Beside the line, on the side facing up (or left for a vertical line).
    let nx = len ? -dy / len : 0;
    let ny = len ? dx / len : -1;
    if (ny > 0 || (Math.abs(ny) < 1e-6 && nx > 0)) {
      nx = -nx;
      ny = -ny;
    }
    const off = pillH / 2 + tick + sw;
    cx += nx * off;
    cy += ny * off;
  }
  // Keep the (rotated) pill inside the image.
  const rad = (angle * Math.PI) / 180;
  const bw = Math.abs(Math.cos(rad)) * pillW + Math.abs(Math.sin(rad)) * pillH;
  const bh = Math.abs(Math.sin(rad)) * pillW + Math.abs(Math.cos(rad)) * pillH;
  if (width > bw) cx = Math.min(width - bw / 2, Math.max(bw / 2, cx));
  if (height > bh) cy = Math.min(height - bh / 2, Math.max(bh / 2, cy));
  return { cx, cy, angle, fs, pillW, pillH, tick, onLine };
}

/* ───────────────────────── Pins / legend ───────────────────────── */

/** 1-based number of each pin, by shape index (pins are numbered in the order they were placed). */
export function pinNumbers(shapes: AnnotationShape[]): Map<number, number> {
  const out = new Map<number, number>();
  let n = 0;
  shapes.forEach((s, i) => {
    if (s.type === "pin") out.set(i, ++n);
  });
  return out;
}

/** Pin notes and dimension labels for the legend printed under a marked-up photo. */
export function markupLegend(shapes: AnnotationShape[]): MarkupLegend {
  const nums = pinNumbers(shapes);
  const pins: MarkupLegend["pins"] = [];
  const dimensions: string[] = [];
  shapes.forEach((s, i) => {
    if (s.type === "pin" && s.note?.trim()) pins.push({ n: nums.get(i)!, note: s.note.trim() });
    if (s.type === "dimension") dimensions.push(s.label);
  });
  return { pins, dimensions };
}

/** One-line legend text, e.g. "1 Crack at sill · 2 Stain — Dimensions: 12' 4", 3.5 m". */
export function legendLines(l: MarkupLegend | null | undefined): string[] {
  if (!l) return [];
  const out: string[] = [];
  for (const p of l.pins) out.push(`${p.n}. ${p.note}`);
  if (l.dimensions.length) out.push(`Dimensions: ${l.dimensions.join(", ")}`);
  return out;
}

/* ───────────────────────── SVG ───────────────────────── */

/** SVG markup for one shape at pixel size width×height. `pinNo` numbers a pin. */
export function shapeToSvg(s: AnnotationShape, width: number, height: number, pinNo = 1): string {
  const k = scaleFor(width, height);
  if (s.type === "text") {
    const fs = Math.max(10, s.size * k);
    return `<text x="${r(s.x * width)}" y="${r(s.y * height)}" font-family="${FONT_FAMILY}" font-weight="700" font-size="${r(fs)}" fill="${s.color}" stroke="${haloFor(s.color)}" stroke-width="${r(fs * 0.14)}" paint-order="stroke" stroke-linejoin="round" dominant-baseline="middle">${escapeXml(s.text)}</text>`;
  }
  if (s.type === "pin") {
    const R = Math.max(7, (s.size * k) / 2);
    const cx = r(s.x * width);
    const cy = r(s.y * height);
    const label = String(pinNo);
    const fs = R * (label.length > 1 ? 0.95 : 1.15);
    const ring = R * 0.16;
    return (
      `<circle cx="${cx}" cy="${cy}" r="${r(R + ring)}" fill="#000000" fill-opacity="0.28"/>` +
      `<circle cx="${cx}" cy="${cy}" r="${r(R)}" fill="${s.color}" stroke="${haloFor(s.color)}" stroke-width="${r(ring)}"/>` +
      `<text x="${cx}" y="${r(s.y * height + capMid(fs))}" text-anchor="middle" font-family="${FONT_FAMILY}" font-weight="700" font-size="${r(fs)}" fill="${inkOn(s.color)}">${label}</text>`
    );
  }
  if (s.type === "highlight") {
    const pts = s.points.map(([x, y]) => [x * width, y * height] as P);
    return `<path d="${smoothPathD(pts)}" fill="none" stroke="${s.color}" stroke-opacity="0.4" stroke-width="${r(Math.max(2, s.width * k))}" stroke-linecap="round" stroke-linejoin="round"/>`;
  }
  const sw = Math.max(1, s.width * k);
  const halo = haloFor(s.color);
  const common = (stroke: string, w: number) => `fill="none" stroke="${stroke}" stroke-width="${r(w)}" stroke-linecap="round" stroke-linejoin="round"`;
  let body: (stroke: string, w: number, fill: string) => string;
  let extra = "";
  if (s.type === "arrow") {
    const [x1, y1, x2, y2] = [s.x1 * width, s.y1 * height, s.x2 * width, s.y2 * height];
    const head = arrowHead(x1, y1, x2, y2, sw);
    const pts = head.map(([x, y]) => `${r(x)},${r(y)}`).join(" ");
    body = (stroke, w, fill) => `<line x1="${r(x1)}" y1="${r(y1)}" x2="${r(x2)}" y2="${r(y2)}" ${common(stroke, w)}/><polygon points="${pts}" fill="${fill}" stroke="${stroke}" stroke-width="${r(w - sw + 1)}" stroke-linejoin="round"/>`;
  } else if (s.type === "circle") {
    body = (stroke, w) => `<ellipse cx="${r(s.cx * width)}" cy="${r(s.cy * height)}" rx="${r(s.rx * width)}" ry="${r(s.ry * height)}" ${common(stroke, w)}/>`;
  } else if (s.type === "rect") {
    body = (stroke, w) => `<rect x="${r(s.x * width)}" y="${r(s.y * height)}" width="${r(s.w * width)}" height="${r(s.h * height)}" rx="${r(sw)}" ${common(stroke, w)}/>`;
  } else if (s.type === "pen") {
    const d = smoothPathD(s.points.map(([x, y]) => [x * width, y * height] as P));
    body = (stroke, w) => `<path d="${d}" ${common(stroke, w)}/>`;
  } else {
    // dimension
    const [x1, y1, x2, y2] = [s.x1 * width, s.y1 * height, s.x2 * width, s.y2 * height];
    const L = dimensionLayout(x1, y1, x2, y2, s.width, s.label, width, height);
    const len = Math.hypot(x2 - x1, y2 - y1) || 1;
    const nx = (-(y2 - y1) / len) * L.tick;
    const ny = ((x2 - x1) / len) * L.tick;
    const headLen = Math.max(9 * k, sw * 3.4);
    const h1 = arrowHead(x2, y2, x1, y1, sw, headLen, Math.PI / 8).map(([x, y]) => `${r(x)},${r(y)}`).join(" ");
    const h2 = arrowHead(x1, y1, x2, y2, sw, headLen, Math.PI / 8).map(([x, y]) => `${r(x)},${r(y)}`).join(" ");
    body = (stroke, w, fill) =>
      `<line x1="${r(x1)}" y1="${r(y1)}" x2="${r(x2)}" y2="${r(y2)}" ${common(stroke, w)}/>` +
      `<line x1="${r(x1 - nx)}" y1="${r(y1 - ny)}" x2="${r(x1 + nx)}" y2="${r(y1 + ny)}" ${common(stroke, w)}/>` +
      `<line x1="${r(x2 - nx)}" y1="${r(y2 - ny)}" x2="${r(x2 + nx)}" y2="${r(y2 + ny)}" ${common(stroke, w)}/>` +
      `<polygon points="${h1}" fill="${fill}" stroke="${stroke}" stroke-width="${r(w - sw + 1)}" stroke-linejoin="round"/>` +
      `<polygon points="${h2}" fill="${fill}" stroke="${stroke}" stroke-width="${r(w - sw + 1)}" stroke-linejoin="round"/>`;
    extra =
      `<g transform="rotate(${r(L.angle)} ${r(L.cx)} ${r(L.cy)})">` +
      `<rect x="${r(L.cx - L.pillW / 2)}" y="${r(L.cy - L.pillH / 2)}" width="${r(L.pillW)}" height="${r(L.pillH)}" rx="${r(L.pillH / 2)}" fill="${s.color}" stroke="${halo}" stroke-width="${r(Math.max(1.5, L.fs * 0.09))}"/>` +
      `<text x="${r(L.cx)}" y="${r(L.cy + capMid(L.fs))}" text-anchor="middle" font-family="${FONT_FAMILY}" font-weight="700" font-size="${r(L.fs)}" fill="${inkOn(s.color)}">${escapeXml(s.label)}</text>` +
      `</g>`;
  }
  // Halo underneath, colour on top.
  return `<g opacity="0.55">${body(halo, sw + Math.max(2, sw * 0.6), halo)}</g>${body(s.color, sw, s.color)}${extra}`;
}

export function shapesToSvgBody(shapes: AnnotationShape[], width: number, height: number): string {
  const nums = pinNumbers(shapes);
  return shapes.map((s, i) => shapeToSvg(s, width, height, nums.get(i) ?? 1)).join("");
}

export function shapesToSvg(shapes: AnnotationShape[], width: number, height: number): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${shapesToSvgBody(shapes, width, height)}</svg>`;
}

/* ───────────────────────── Editing helpers (pure) ───────────────────────── */

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Bounding box of a shape in image pixels. */
export function shapeBounds(s: AnnotationShape, width: number, height: number): Box {
  const k = scaleFor(width, height);
  const fromPts = (pts: P[], pad: number): Box => {
    const xs = pts.map((p) => p[0]);
    const ys = pts.map((p) => p[1]);
    const x = Math.min(...xs) - pad;
    const y = Math.min(...ys) - pad;
    return { x, y, w: Math.max(...xs) + pad - x, h: Math.max(...ys) + pad - y };
  };
  switch (s.type) {
    case "arrow":
      return fromPts([[s.x1 * width, s.y1 * height], [s.x2 * width, s.y2 * height]], s.width * k * 2);
    case "dimension": {
      const L = dimensionLayout(s.x1 * width, s.y1 * height, s.x2 * width, s.y2 * height, s.width, s.label, width, height);
      return fromPts([[s.x1 * width, s.y1 * height], [s.x2 * width, s.y2 * height], [L.cx - L.pillW / 2, L.cy - L.pillH / 2], [L.cx + L.pillW / 2, L.cy + L.pillH / 2]], L.tick);
    }
    case "circle":
      return { x: (s.cx - s.rx) * width, y: (s.cy - s.ry) * height, w: s.rx * 2 * width, h: s.ry * 2 * height };
    case "rect":
      return { x: s.x * width, y: s.y * height, w: s.w * width, h: s.h * height };
    case "text": {
      const fs = Math.max(10, s.size * k);
      return { x: s.x * width, y: s.y * height - fs * 0.6, w: textWidth(s.text, fs), h: fs * 1.2 };
    }
    case "pin": {
      const R = Math.max(7, (s.size * k) / 2) * 1.16;
      return { x: s.x * width - R, y: s.y * height - R, w: R * 2, h: R * 2 };
    }
    default:
      return fromPts(s.points.map(([x, y]) => [x * width, y * height] as P), (s.width * k) / 2);
  }
}

/** True when image-pixel point `p` touches shape `s` (within `tol` px). */
export function hitTest(s: AnnotationShape, p: P, width: number, height: number, tol: number): boolean {
  const k = scaleFor(width, height);
  const inBox = (b: Box, pad = 0) => p[0] >= b.x - pad && p[0] <= b.x + b.w + pad && p[1] >= b.y - pad && p[1] <= b.y + b.h + pad;
  switch (s.type) {
    case "arrow":
      return segDist(p, [s.x1 * width, s.y1 * height], [s.x2 * width, s.y2 * height]) <= tol + s.width * k;
    case "dimension": {
      const a: P = [s.x1 * width, s.y1 * height];
      const b: P = [s.x2 * width, s.y2 * height];
      if (segDist(p, a, b) <= tol + s.width * k) return true;
      const L = dimensionLayout(a[0], a[1], b[0], b[1], s.width, s.label, width, height);
      return Math.hypot(p[0] - L.cx, p[1] - L.cy) <= L.pillW / 2 + tol / 2;
    }
    case "circle": {
      const rx = s.rx * width;
      const ry = s.ry * height;
      const dx = p[0] - s.cx * width;
      const dy = p[1] - s.cy * height;
      const d = Math.sqrt((dx * dx) / (rx * rx) + (dy * dy) / (ry * ry));
      return Math.abs(d - 1) * Math.min(rx, ry) <= tol + s.width * k || (d < 1 && Math.min(rx, ry) < tol * 3);
    }
    case "rect": {
      const b = shapeBounds(s, width, height);
      const pad = tol + s.width * k;
      if (!inBox(b, pad)) return false;
      const inner = b.w > pad * 2 && b.h > pad * 2 && p[0] > b.x + pad && p[0] < b.x + b.w - pad && p[1] > b.y + pad && p[1] < b.y + b.h - pad;
      return !inner;
    }
    case "text":
    case "pin":
      return inBox(shapeBounds(s, width, height), tol / 2);
    default: {
      const pts = s.points.map(([x, y]) => [x * width, y * height] as P);
      const reach = tol + (s.width * k) / 2;
      for (let i = 1; i < pts.length; i++) if (segDist(p, pts[i - 1], pts[i]) <= reach) return true;
      return false;
    }
  }
}

/** Index of the topmost shape under `p`, or -1. */
export function hitShape(shapes: AnnotationShape[], p: P, width: number, height: number, tol: number): number {
  for (let i = shapes.length - 1; i >= 0; i--) if (hitTest(shapes[i], p, width, height, tol)) return i;
  return -1;
}

/** Normalized control-point extent of a shape. */
function extent(s: AnnotationShape): { minX: number; maxX: number; minY: number; maxY: number } {
  const xs: number[] = [];
  const ys: number[] = [];
  switch (s.type) {
    case "arrow":
    case "dimension":
      xs.push(s.x1, s.x2);
      ys.push(s.y1, s.y2);
      break;
    case "circle":
      xs.push(s.cx - s.rx, s.cx + s.rx);
      ys.push(s.cy - s.ry, s.cy + s.ry);
      break;
    case "rect":
      xs.push(s.x, s.x + s.w);
      ys.push(s.y, s.y + s.h);
      break;
    case "text":
    case "pin":
      xs.push(s.x);
      ys.push(s.y);
      break;
    default:
      for (const [x, y] of s.points) {
        xs.push(x);
        ys.push(y);
      }
  }
  return { minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys), maxY: Math.max(...ys) };
}

/** Move a shape by a normalized delta, clamped so it stays on the photo. */
export function moveShape(s: AnnotationShape, dx: number, dy: number): AnnotationShape {
  const e = extent(s);
  const cx = Math.min(1 - Math.min(e.maxX, 1), Math.max(-Math.max(e.minX, 0), dx));
  const cy = Math.min(1 - Math.min(e.maxY, 1), Math.max(-Math.max(e.minY, 0), dy));
  const X = (v: number) => r4(v + cx);
  const Y = (v: number) => r4(v + cy);
  switch (s.type) {
    case "arrow":
    case "dimension":
      return { ...s, x1: X(s.x1), y1: Y(s.y1), x2: X(s.x2), y2: Y(s.y2) };
    case "circle":
      return { ...s, cx: X(s.cx), cy: Y(s.cy) };
    case "rect":
    case "text":
    case "pin":
      return { ...s, x: X(s.x), y: Y(s.y) };
    default:
      return { ...s, points: s.points.map(([x, y]) => [X(x), Y(y)] as MarkupPoint) };
  }
}

export type HandleId = "p1" | "p2" | "nw" | "ne" | "sw" | "se";

/** Drag handles (normalized positions) for resizable shapes. */
export function shapeHandles(s: AnnotationShape): { id: HandleId; x: number; y: number }[] {
  if (s.type === "arrow" || s.type === "dimension") return [{ id: "p1", x: s.x1, y: s.y1 }, { id: "p2", x: s.x2, y: s.y2 }];
  let b: { x: number; y: number; w: number; h: number } | null = null;
  if (s.type === "rect") b = { x: s.x, y: s.y, w: s.w, h: s.h };
  if (s.type === "circle") b = { x: s.cx - s.rx, y: s.cy - s.ry, w: s.rx * 2, h: s.ry * 2 };
  if (!b) return [];
  return [
    { id: "nw", x: b.x, y: b.y },
    { id: "ne", x: b.x + b.w, y: b.y },
    { id: "sw", x: b.x, y: b.y + b.h },
    { id: "se", x: b.x + b.w, y: b.y + b.h },
  ];
}

const clamp01 = (n: number) => Math.min(1, Math.max(0, n));

/** Shape after dragging handle `id` to normalized point `p`. */
export function dragHandle(s: AnnotationShape, id: HandleId, p: { x: number; y: number }): AnnotationShape {
  const x = r4(clamp01(p.x));
  const y = r4(clamp01(p.y));
  if (s.type === "arrow" || s.type === "dimension") return id === "p1" ? { ...s, x1: x, y1: y } : { ...s, x2: x, y2: y };
  if (s.type !== "rect" && s.type !== "circle") return s;
  const b = s.type === "rect" ? { x: s.x, y: s.y, w: s.w, h: s.h } : { x: s.cx - s.rx, y: s.cy - s.ry, w: s.rx * 2, h: s.ry * 2 };
  const fx = id === "nw" || id === "sw" ? b.x + b.w : b.x; // fixed opposite corner
  const fy = id === "nw" || id === "ne" ? b.y + b.h : b.y;
  const nx = Math.min(fx, x);
  const ny = Math.min(fy, y);
  const w = Math.max(0.004, Math.abs(x - fx));
  const h = Math.max(0.004, Math.abs(y - fy));
  if (s.type === "rect") return { ...s, x: r4(nx), y: r4(ny), w: r4(w), h: r4(h) };
  return { ...s, cx: r4(nx + w / 2), cy: r4(ny + h / 2), rx: r4(w / 2), ry: r4(h / 2) };
}

/** The weight scale a shape type uses (stroke width, text size, marker width or pin size). */
export function weightScale(type: AnnotationShape["type"]): readonly number[] {
  if (type === "text") return TEXT_SIZES;
  if (type === "highlight") return HIGHLIGHT_WIDTHS;
  if (type === "pin") return PIN_SIZES;
  return STROKE_WIDTHS;
}
/** Index (0..2) of the nearest weight step of a shape. */
export function weightIndexOf(s: AnnotationShape): number {
  const v = s.type === "text" || s.type === "pin" ? s.size : s.width;
  const scale = weightScale(s.type);
  let best = 0;
  scale.forEach((w, i) => {
    if (Math.abs(w - v) < Math.abs(scale[best] - v)) best = i;
  });
  return best;
}
/** Shape with weight step `i` applied. */
export function withWeight(s: AnnotationShape, i: number): AnnotationShape {
  const v = weightScale(s.type)[Math.max(0, Math.min(2, i))];
  return s.type === "text" || s.type === "pin" ? { ...s, size: v } : { ...s, width: v };
}

/** Dimension label typed on the pad (exported for the editor; validation lives in the schema). */
export type { DimensionValue };
