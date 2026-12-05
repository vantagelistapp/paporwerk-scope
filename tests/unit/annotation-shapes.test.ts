import { describe, it, expect } from "vitest";
import sharp from "sharp";
import { parseAnnotationShapes, shapesToSvg, MAX_SHAPES } from "@/components/photos/annotation-geometry";
import { renderAnnotatedJpeg } from "@/server/media/annotate";

const ok = [
  { type: "arrow", x1: 0.1, y1: 0.1, x2: 0.5, y2: 0.5, color: "#E5484D", width: 6 },
  { type: "circle", cx: 0.5, cy: 0.5, rx: 0.1, ry: 0.2, color: "#f5a524", width: 3 },
  { type: "rect", x: 0.2, y: 0.2, w: 0.3, h: 0.1, color: "#3E8EF7", width: 10 },
  { type: "text", x: 0.3, y: 0.8, text: "Crack <here> & there", color: "#FFFFFF", size: 36 },
];

describe("annotation shape validation", () => {
  it("accepts valid shapes and normalizes colours", () => {
    const s = parseAnnotationShapes(ok);
    expect(s).toHaveLength(4);
    expect(s[1]).toMatchObject({ color: "#F5A524" });
  });
  it.each([
    ["unknown type", [{ type: "polygon", points: [] }]],
    ["non-palette colour", [{ ...ok[0], color: "#123456" }]],
    ["script colour injection", [{ ...ok[0], color: "red\" onload=\"x" }]],
    ["out-of-range coordinate", [{ ...ok[0], x2: 4 }]],
    ["NaN", [{ ...ok[2], w: Number.NaN }]],
    ["huge stroke", [{ ...ok[2], width: 500 }]],
    ["empty text", [{ ...ok[3], text: "   " }]],
    ["extra keys", [{ ...ok[0], onclick: "x" }]],
    ["too many", Array.from({ length: MAX_SHAPES + 1 }, () => ok[0])],
    ["not an array", { shapes: ok }],
  ])("rejects %s", (_n, input) => {
    expect(() => parseAnnotationShapes(input)).toThrow();
  });
  it("escapes text in SVG output", () => {
    const svg = shapesToSvg(parseAnnotationShapes(ok), 800, 600);
    expect(svg).toContain("Crack &lt;here&gt; &amp; there");
    expect(svg).not.toContain("<here>");
  });
  it("renders a flattened JPEG the same size as the display image", async () => {
    const display = await sharp({ create: { width: 400, height: 300, channels: 3, background: "#808080" } }).jpeg().toBuffer();
    const out = await renderAnnotatedJpeg(display, parseAnnotationShapes(ok));
    expect([out.width, out.height]).toEqual([400, 300]);
    const { data } = await sharp(out.buffer).raw().toBuffer({ resolveWithObject: true });
    // Rect outline (blue) passes through (0.2*400, 0.2*300 + ~) — check a pixel on its top edge.
    const i = (61 * 400 + 140) * 3;
    expect(data[i + 2]).toBeGreaterThan(data[i]);
  });
});
