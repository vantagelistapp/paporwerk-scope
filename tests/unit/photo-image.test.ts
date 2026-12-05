import { describe, it, expect } from "vitest";
import sharp from "sharp";
import exifReader from "exif-reader";
import { processImage, dHash, hamming, exifTakenAt, NEAR_DUPLICATE_MAX_DISTANCE, HEIC_UNSUPPORTED_MESSAGE } from "@/server/media/image";

/** A deterministic "scene": gradient + some blocks, so dHash has structure. */
async function scene(width = 640, height = 480, seed = 0) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
    <defs><linearGradient id="g" x1="0" x2="1"><stop offset="0" stop-color="#202020"/><stop offset="1" stop-color="#e0e0e0"/></linearGradient></defs>
    <rect width="100%" height="100%" fill="url(#g)"/>
    <rect x="${width * 0.1 + seed}" y="${height * 0.2}" width="${width * 0.25}" height="${height * 0.3}" fill="#c03030"/>
    <circle cx="${width * 0.7}" cy="${height * 0.6}" r="${height * 0.18}" fill="#3050c0"/>
  </svg>`;
  return sharp(Buffer.from(svg)).jpeg({ quality: 92 }).toBuffer();
}

describe("processImage", () => {
  it("auto-orients from EXIF orientation 6 and reports oriented dimensions", async () => {
    // 200x100: left half red, right half blue. Orientation 6 = rotate 90° CW to display.
    const raw = await sharp({ create: { width: 200, height: 100, channels: 3, background: "#0000ff" } })
      .composite([{ input: await sharp({ create: { width: 100, height: 100, channels: 3, background: "#ff0000" } }).png().toBuffer(), left: 0, top: 0 }])
      .jpeg()
      .withMetadata({ orientation: 6 })
      .toBuffer();
    expect((await sharp(raw).metadata()).orientation).toBe(6);
    const out = await processImage(raw);
    expect(out.width).toBe(100);
    expect(out.height).toBe(200);
    expect(out.display.width).toBe(100);
    expect(out.display.height).toBe(200);
    // After a 90° CW rotation the (red) left half is on top.
    const { data } = await sharp(out.display.buffer).raw().toBuffer({ resolveWithObject: true });
    const px = (x: number, y: number) => [data[(y * 100 + x) * 3], data[(y * 100 + x) * 3 + 1], data[(y * 100 + x) * 3 + 2]];
    expect(px(50, 20)[0]).toBeGreaterThan(200);
    expect(px(50, 20)[2]).toBeLessThan(60);
    expect(px(50, 180)[2]).toBeGreaterThan(200);
    // Display rendition no longer carries an orientation tag.
    expect((await sharp(out.display.buffer).metadata()).orientation ?? 1).toBe(1);
  });

  it("downsizes display/thumbnail, keeps sha256 of untouched original, strips metadata incl. GPS", async () => {
    const big = await sharp({ create: { width: 3000, height: 2000, channels: 3, background: "#777" } })
      .jpeg()
      .withExif({ IFD0: { Make: "TestCam" }, IFD2: { DateTimeOriginal: "2024:03:05 14:30:00", OffsetTimeOriginal: "-05:00" }, IFD3: { GPSLatitudeRef: "N", GPSLatitude: "40/1 30/1 0/1" } })
      .toBuffer();
    expect(exifReader((await sharp(big).metadata()).exif!).GPSInfo).toBeDefined();
    const out = await processImage(big);
    expect(out.mime).toBe("image/jpeg");
    expect(out.ext).toBe("jpg");
    expect([out.width, out.height]).toEqual([3000, 2000]);
    expect([out.display.width, out.display.height]).toEqual([2048, 1365]);
    expect(Math.max(out.thumb.width, out.thumb.height)).toBe(480);
    expect(out.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(out.sizeBytes).toBe(big.length);
    expect(out.takenAt?.toISOString()).toBe("2024-03-05T19:30:00.000Z");
    for (const r of [out.display, out.thumb]) {
      const m = await sharp(r.buffer).metadata();
      expect(m.exif).toBeUndefined();
      expect(m.format).toBe("jpeg");
    }
  });

  it("accepts PNG and WebP, rejects non-images and spoofed types", async () => {
    const png = await sharp({ create: { width: 40, height: 30, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).png().toBuffer();
    expect((await processImage(png)).mime).toBe("image/png");
    const webp = await sharp({ create: { width: 40, height: 30, channels: 3, background: "#123456" } }).webp().toBuffer();
    expect((await processImage(webp)).mime).toBe("image/webp");
    await expect(processImage(Buffer.from("%PDF-1.7 not an image at all"))).rejects.toThrow(/unsupported/i);
    await expect(processImage(Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(64, 7)]))).rejects.toThrow(/could not/i);
  });

  it("gives a clear message for HEIC that cannot be decoded", async () => {
    const fakeHeic = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from("ftypheic"), Buffer.alloc(200, 0)]);
    await expect(processImage(fakeHeic)).rejects.toThrow(HEIC_UNSUPPORTED_MESSAGE);
  });

  it("returns null takenAt when EXIF is absent or garbage", () => {
    expect(exifTakenAt(undefined)).toBeNull();
    expect(exifTakenAt(Buffer.from("garbage-garbage"))).toBeNull();
  });
});

describe("dHash / near-duplicate detection", () => {
  it("is stable across re-encoding, resizing and orientation tags", async () => {
    const a = await scene();
    const h = await dHash(a);
    expect(h).toMatch(/^[0-9a-f]{16}$/);
    expect(await dHash(a)).toBe(h);
    const reencoded = await sharp(a).jpeg({ quality: 55 }).toBuffer();
    const resized = await sharp(a).resize(320).jpeg({ quality: 80 }).toBuffer();
    expect(hamming(h, await dHash(reencoded))).toBeLessThanOrEqual(NEAR_DUPLICATE_MAX_DISTANCE);
    expect(hamming(h, await dHash(resized))).toBeLessThanOrEqual(NEAR_DUPLICATE_MAX_DISTANCE);
    // Same pixels stored rotated with an orientation tag that un-rotates them → same hash after auto-orient.
    const rotatedStored = await sharp(a).rotate(-90).jpeg({ quality: 92 }).withMetadata({ orientation: 6 }).toBuffer();
    expect(hamming(h, await dHash(rotatedStored))).toBeLessThanOrEqual(NEAR_DUPLICATE_MAX_DISTANCE);
  });

  it("separates genuinely different photos", async () => {
    const a = await dHash(await scene());
    const flipped = await dHash(await sharp(await scene()).flop().toBuffer());
    const noise = await dHash(
      await sharp(Buffer.from(Array.from({ length: 64 * 64 * 3 }, (_, i) => (i * 7919) % 251)), { raw: { width: 64, height: 64, channels: 3 } }).png().toBuffer(),
    );
    expect(hamming(a, flipped)).toBeGreaterThan(NEAR_DUPLICATE_MAX_DISTANCE);
    expect(hamming(a, noise)).toBeGreaterThan(NEAR_DUPLICATE_MAX_DISTANCE);
  });

  it("hamming counts differing bits and rejects malformed input", () => {
    expect(hamming("0000000000000000", "0000000000000000")).toBe(0);
    expect(hamming("0000000000000000", "ffffffffffffffff")).toBe(64);
    expect(hamming("000000000000000f", "0000000000000001")).toBe(3);
    expect(hamming("abc", "abcd")).toBe(Infinity);
    expect(hamming("zz", "00")).toBe(Infinity);
  });
});
