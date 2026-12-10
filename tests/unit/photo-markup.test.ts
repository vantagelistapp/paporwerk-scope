import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import sharp from "sharp";
import {
  MAX_DIMENSION_LABEL, MAX_PATH_POINTS, MAX_PIN_NOTE, MAX_PINS, MAX_TOTAL_POINTS, PIN_SIZES,
  dimensionLayout, dragHandle, finalizeStroke, hitShape, legendLines, markupLegend, moveShape, parseAnnotationShapes, pinNumbers, readStoredShapes,
  shapeHandles, shapesToSvg, simplifyPoints, textWidth, weightIndexOf, withWeight,
} from "@/components/photos/annotation-geometry";
import { dimensionToMeasurement, formatDimension } from "@/lib/calc/dimension";
import { ensureMarkupFonts, renderAnnotatedJpeg } from "@/server/media/annotate";
import type { AnnotationShape, MarkupPoint } from "@/lib/contracts/annotation";

/** Shapes exactly as saved by the v1 editor (before photo markup). They must stay valid. */
const V1_SAVED = [
  { type: "arrow", x1: 0.1, y1: 0.1, x2: 0.5, y2: 0.5, color: "#E5484D", width: 6 },
  { type: "circle", cx: 0.5, cy: 0.5, rx: 0.1, ry: 0.2, color: "#F5A524", width: 3 },
  { type: "rect", x: 0.2, y: 0.2, w: 0.3, h: 0.1, color: "#3E8EF7", width: 10 },
  { type: "text", x: 0.3, y: 0.8, text: "Crack", color: "#FFFFFF", size: 36 },
];
const DIM = { type: "dimension", x1: 0.1, y1: 0.5, x2: 0.9, y2: 0.5, color: "#E5484D", width: 6, label: `12' 4"`, value: { mode: "ftin", ft: "12", in: "4" } };
const PEN = { type: "pen", points: [[0.1, 0.1], [0.2, 0.15], [0.3, 0.1]], color: "#3E8EF7", width: 6 };
const HL = { type: "highlight", points: [[0.1, 0.9], [0.6, 0.9]], color: "#FFE14D", width: 30 };
const PIN = { type: "pin", x: 0.5, y: 0.3, color: "#E5484D", size: 46, note: "Water stain" };

describe("markup shape schema", () => {
  it("keeps v1 saved shapes valid and unchanged", () => {
    expect(parseAnnotationShapes(V1_SAVED)).toEqual(V1_SAVED);
    expect(readStoredShapes(V1_SAVED)).toEqual(V1_SAVED);
  });
  it("accepts the new shape types", () => {
    const s = parseAnnotationShapes([...V1_SAVED, DIM, PEN, HL, PIN, { type: "pin", x: 0.2, y: 0.2, color: "#ffffff", size: 34 }]);
    expect(s.map((x) => x.type)).toEqual(["arrow", "circle", "rect", "text", "dimension", "pen", "highlight", "pin", "pin"]);
    expect(s[8]).toMatchObject({ color: "#FFFFFF" });
  });
  it("accepts decimal dimensions and measurement links", () => {
    const s = parseAnnotationShapes([{ ...DIM, label: "3.5 m", value: { mode: "decimal", value: "3.5", unit: "m" }, measurementId: "8d3e4c6a-1f6b-4e7a-9f0e-2b1c3d4e5f60" }]);
    expect(s[0]).toMatchObject({ measurementId: "8d3e4c6a-1f6b-4e7a-9f0e-2b1c3d4e5f60" });
  });
  it.each([
    ["dimension without label", [{ ...DIM, label: " " }]],
    ["dimension label too long", [{ ...DIM, label: "x".repeat(MAX_DIMENSION_LABEL + 1) }]],
    ["dimension with zero length value", [{ ...DIM, value: { mode: "ftin", ft: "0", in: "" } }]],
    ["dimension with 12 inches", [{ ...DIM, value: { mode: "ftin", ft: "1", in: "12" } }]],
    ["dimension with float-ish junk", [{ ...DIM, value: { mode: "decimal", value: "1e3", unit: "m" } }]],
    ["dimension with an unknown unit", [{ ...DIM, value: { mode: "decimal", value: "3", unit: "yd" } }]],
    ["dimension with a bad measurement id", [{ ...DIM, measurementId: "nope" }]],
    ["pen with one point", [{ ...PEN, points: [[0.1, 0.1]] }]],
    ["pen with too many points", [{ ...PEN, points: Array.from({ length: MAX_PATH_POINTS + 1 }, (_, i) => [i / 1000, 0.5]) }]],
    ["pen point out of range", [{ ...PEN, points: [[0.1, 0.1], [3, 0.1]] }]],
    ["pen point not a pair", [{ ...PEN, points: [[0.1, 0.1, 0.2], [0.3, 0.1]] }]],
    ["too many points overall", Array.from({ length: Math.ceil(MAX_TOTAL_POINTS / MAX_PATH_POINTS) + 1 }, () => ({ ...PEN, points: Array.from({ length: MAX_PATH_POINTS }, (_, i) => [i / 1000, 0.5]) }))],
    ["pin note too long", [{ ...PIN, note: "x".repeat(MAX_PIN_NOTE + 1) }]],
    ["too many pins", Array.from({ length: MAX_PINS + 1 }, () => PIN)],
    ["highlight in an off-palette colour", [{ ...HL, color: "#00FF00" }]],
    ["extra keys on new shapes", [{ ...PIN, onclick: "x" }]],
  ])("rejects %s", (_n, input) => {
    expect(() => parseAnnotationShapes(input)).toThrow();
  });
  it("reads broken stored data as no markup", () => {
    expect(readStoredShapes([{ type: "polygon" }])).toEqual([]);
    expect(readStoredShapes(null)).toEqual([]);
  });
});

describe("dimension values", () => {
  it.each([
    [{ mode: "ftin", ft: "12", in: "4" }, `12' 4"`],
    [{ mode: "ftin", ft: "12", in: "4", frac: "1/2" }, `12' 4 1/2"`],
    [{ mode: "ftin", ft: "12", in: "" }, `12'`],
    [{ mode: "ftin", ft: "", in: "7" }, `7"`],
    [{ mode: "ftin", ft: "0", in: "", frac: "3/8" }, `3/8"`],
    [{ mode: "decimal", value: "3.50", unit: "m" }, "3.5 m"],
    [{ mode: "decimal", value: "48", unit: "in" }, "48 in"],
  ] as const)("formats %j as %s", (v, label) => {
    expect(formatDimension(v)).toBe(label);
  });
  it("converts to measurement values with exact decimals (no floats)", () => {
    expect(dimensionToMeasurement({ mode: "ftin", ft: "12", in: "4", frac: "1/2" })).toEqual({ value: "12.375", unit: "lf", rawText: `12' 4 1/2"` });
    expect(dimensionToMeasurement({ mode: "ftin", ft: "0", in: "4" })).toMatchObject({ value: "0.3333", unit: "lf" });
    expect(dimensionToMeasurement({ mode: "decimal", value: "0.1", unit: "ft" })).toMatchObject({ value: "0.1", unit: "lf" });
    expect(dimensionToMeasurement({ mode: "decimal", value: "3.5", unit: "m" })).toEqual({ value: "3.5", unit: "m", rawText: "3.5 m" });
    expect(() => dimensionToMeasurement({ mode: "decimal", value: "0", unit: "m" })).toThrow();
  });
});

describe("dimension label placement", () => {
  const W = 1600;
  const H = 1200;
  it("centres the label on a long line, along the line", () => {
    const L = dimensionLayout(100, 600, 1500, 600, 6, `12' 4"`, W, H);
    expect(L.onLine).toBe(true);
    expect([L.cx, L.cy]).toEqual([800, 600]);
    expect(L.angle).toBe(0);
    expect(L.pillW).toBeGreaterThan(textWidth(`12' 4"`, L.fs));
  });
  it("never puts text upside down", () => {
    for (const [x1, y1, x2, y2] of [[1500, 600, 100, 600], [800, 1100, 800, 100], [100, 100, 1500, 1100], [1500, 1100, 100, 100], [1500, 100, 100, 1100]]) {
      const L = dimensionLayout(x1, y1, x2, y2, 6, "3.5 m", W, H);
      expect(L.angle).toBeGreaterThan(-90);
      expect(L.angle).toBeLessThanOrEqual(90);
    }
    expect(dimensionLayout(1500, 600, 100, 600, 6, "x", W, H).angle).toBe(0);
  });
  it("moves the label beside a line too short to hold it", () => {
    const L = dimensionLayout(790, 600, 810, 600, 6, `120' 11 7/8"`, W, H);
    expect(L.onLine).toBe(false);
    expect(L.cy).toBeLessThan(600); // above a horizontal line
    expect(L.cx).toBeCloseTo(800);
  });
  it("keeps the label inside the image near an edge", () => {
    const L = dimensionLayout(0, 2, 30, 2, 10, "1234.5 mm", W, H);
    expect(L.cy - L.pillH / 2).toBeGreaterThanOrEqual(0);
    expect(L.cx - L.pillW / 2).toBeGreaterThanOrEqual(0);
  });
});

describe("freehand simplification", () => {
  it("collapses a straight line to its endpoints", () => {
    const pts = Array.from({ length: 50 }, (_, i) => [i * 10, i * 5] as [number, number]);
    expect(simplifyPoints(pts, 0.5)).toEqual([pts[0], pts[49]]);
  });
  it("keeps corners", () => {
    const pts: [number, number][] = [[0, 0], [50, 0], [100, 0], [100, 50], [100, 100]];
    expect(simplifyPoints(pts, 1)).toEqual([[0, 0], [100, 0], [100, 100]]);
  });
  it("smooths, simplifies, normalizes and caps a noisy stroke", () => {
    const raw: MarkupPoint[] = [];
    for (let i = 0; i <= 3000; i++) raw.push([i / 3000, 0.5 + 0.3 * Math.sin(i / 40) + ((i * 7919) % 13) / 20000]);
    const out = finalizeStroke(raw, 2000, 1500);
    expect(out.length).toBeGreaterThanOrEqual(2);
    expect(out.length).toBeLessThanOrEqual(MAX_PATH_POINTS);
    expect(out[0]).toEqual([0, raw[0][1]].map((n) => Math.round(n * 10000) / 10000));
    expect(out.at(-1)![0]).toBe(1);
    for (const [x, y] of out) {
      expect(x).toBe(Math.round(x * 10000) / 10000);
      expect(y).toBeGreaterThanOrEqual(0);
      expect(y).toBeLessThanOrEqual(1);
    }
    const capped = finalizeStroke(raw, 2000, 1500, 20);
    expect(capped.length).toBeLessThanOrEqual(20);
    expect(() => parseAnnotationShapes([{ ...PEN, points: out }])).not.toThrow();
  });
  it("turns a tap into a valid two-point stroke", () => {
    expect(finalizeStroke([[0.5, 0.5]], 1000, 800)).toHaveLength(2);
  });
});

describe("SVG output", () => {
  const shapes = parseAnnotationShapes([...V1_SAVED, { ...DIM, label: `<b>12' & 4"` }, PEN, HL, PIN, { ...PIN, x: 0.7, note: null }]);
  const svg = shapesToSvg(shapes, 1600, 1200);
  it("escapes text and draws pills, ticks and pin numbers", () => {
    expect(svg).toContain("&lt;b&gt;12&apos; &amp; 4&quot;");
    expect(svg).not.toContain("<b>");
    expect(svg).toMatch(/<g transform="rotate\(0 800 600\)"><rect [^>]*rx=/);
    expect(svg).toMatch(/text-anchor="middle"[^>]*>1<\/text>/);
    expect(svg).toMatch(/text-anchor="middle"[^>]*>2<\/text>/);
    expect(svg).toContain('stroke-opacity="0.4"');
    expect(svg).toContain("font-family=\"Geist, 'DejaVu Sans'");
  });
  it("numbers pins by order and builds the legend", () => {
    expect([...pinNumbers(shapes).values()]).toEqual([1, 2]);
    const legend = markupLegend(shapes);
    expect(legend).toEqual({ pins: [{ n: 1, note: "Water stain" }], dimensions: [`<b>12' & 4"`] });
    expect(legendLines(legend)).toEqual(["1. Water stain", `Dimensions: <b>12' & 4"`]);
    expect(legendLines(null)).toEqual([]);
  });
  it("is deterministic (client and server produce the same markup)", () => {
    expect(shapesToSvg(shapes, 1600, 1200)).toBe(svg);
  });
});

describe("editing helpers", () => {
  const W = 1000;
  const H = 800;
  const shapes = parseAnnotationShapes([V1_SAVED[2], DIM, PIN]) as AnnotationShape[];
  it("hit-tests the topmost shape", () => {
    expect(hitShape(shapes, [500, 240], W, H, 10)).toBe(2); // pin
    expect(hitShape(shapes, [300, 400], W, H, 10)).toBe(1); // on the dimension line
    expect(hitShape(shapes, [200, 200], W, H, 10)).toBe(0); // box corner
    expect(hitShape(shapes, [350, 200], W, H, 10)).toBe(-1); // inside the box, away from its outline
  });
  it("moves shapes but keeps them on the photo", () => {
    const moved = moveShape(shapes[2], 0.1, 0.1);
    expect(moved).toMatchObject({ x: 0.6, y: 0.4 });
    const clamped = moveShape(shapes[1], 0.5, 0);
    expect(clamped).toMatchObject({ x1: 0.2, x2: 1 });
  });
  it("drags endpoints and corners", () => {
    expect(shapeHandles(shapes[1]).map((h) => h.id)).toEqual(["p1", "p2"]);
    expect(dragHandle(shapes[1], "p2", { x: 0.7, y: 0.6 })).toMatchObject({ x1: 0.1, y1: 0.5, x2: 0.7, y2: 0.6 });
    expect(dragHandle(shapes[0], "se", { x: 0.6, y: 0.5 })).toMatchObject({ x: 0.2, y: 0.2, w: 0.4, h: 0.3 });
    expect(dragHandle(shapes[0], "nw", { x: 0.6, y: 0.5 })).toMatchObject({ x: 0.5, y: 0.3 });
    expect(shapeHandles(shapes[2])).toEqual([]);
  });
  it("changes weight per shape type", () => {
    expect(weightIndexOf(shapes[2])).toBe(1);
    expect(withWeight(shapes[2], 2)).toMatchObject({ size: PIN_SIZES[2] });
    expect(withWeight(shapes[1], 0)).toMatchObject({ width: 3 });
  });
});

describe("server render", () => {
  it("bundles Geist for librsvg", () => {
    const conf = ensureMarkupFonts();
    expect(conf).toBeTruthy();
    expect(readFileSync(conf!, "utf8")).toMatch(/geist-sans<\/dir>/);
  });
  it("renders a JPEG of the display size with pins, labels and dimension text", async () => {
    const display = await sharp({ create: { width: 800, height: 600, channels: 3, background: "#6b7a8a" } }).jpeg().toBuffer();
    const shapes = parseAnnotationShapes([DIM, PIN, PEN, HL, V1_SAVED[3]]);
    const out = await renderAnnotatedJpeg(display, shapes);
    expect([out.width, out.height]).toEqual([800, 600]);
    expect((await sharp(out.buffer).metadata()).format).toBe("jpeg");
    const { data } = await sharp(out.buffer).raw().toBuffer({ resolveWithObject: true });
    const px = (x: number, y: number) => {
      const i = (y * 800 + x) * 3;
      return [data[i], data[i + 1], data[i + 2]];
    };
    // Dimension pill centre (400, 300) is red with white glyphs: the pill row has both.
    const row = Array.from({ length: 60 }, (_, i) => px(370 + i, 300));
    expect(row.some(([r, g, b]) => r > 180 && g < 120 && b < 120)).toBe(true);
    expect(row.some(([r, g, b]) => r > 200 && g > 200 && b > 200)).toBe(true);
    // Pin at (400, 180): red disc with a white "1" (text rendered, i.e. fonts work).
    const pin = Array.from({ length: 16 }, (_, i) => px(392 + i, 180));
    expect(pin.some(([r, g, b]) => r > 200 && g > 200 && b > 200)).toBe(true);
    expect(pin.some(([r, g, b]) => r > 180 && g < 120 && b < 120)).toBe(true);
  });
});
