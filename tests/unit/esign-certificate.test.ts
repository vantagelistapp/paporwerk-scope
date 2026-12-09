import { describe, it, expect } from "vitest";
import { createHash } from "node:crypto";
import sharp from "sharp";
import PDFDocument from "pdfkit";
import { appendPdfPages, pdfPageCount } from "@/server/pdf/append";
import { buildSignedPdf, formatSignedTime, renderCertificatePdf, type CertificateData } from "@/server/pdf/certificate";
import { decodeSignatureDataUrl, inspectSignaturePng, validateSignaturePng } from "@/server/esign/signature-png";
import { SIGNATURE_PNG_MAX_BYTES, esignConsentText, ESIGN_CONSENT_VERSION, signatureDisplayState } from "@/lib/contracts/esign";
import { pdfPagesText } from "../helpers/pdf-text";

const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");

async function simplePdf(pages: string[]): Promise<Buffer> {
  const doc = new PDFDocument({ size: "LETTER" });
  const chunks: Buffer[] = [];
  doc.on("data", (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((r) => doc.on("end", () => r(Buffer.concat(chunks))));
  pages.forEach((p, i) => {
    if (i) doc.addPage();
    doc.text(p);
  });
  doc.end();
  return done;
}

/** A transparent canvas with a dark scribble, like the signing pad produces. */
async function signaturePng(opts: { width?: number; height?: number; ink?: boolean } = {}) {
  const width = opts.width ?? 600;
  const height = opts.height ?? 200;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${opts.ink === false ? "" : `<path d="M20 150 C 80 20, 160 180, 240 60 S 400 160, 560 40" stroke="#0B141A" stroke-width="6" fill="none"/>`}</svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}

function certData(png: Buffer, extra: Partial<CertificateData> = {}): CertificateData {
  return {
    requestId: "8f2a7c1e-1111-4222-8333-444455556666",
    orgName: "Riverside Builders",
    documentTitle: "Scope of Work — 12 Elm St",
    documentNumber: "SOW-0001",
    revisionCode: "SOW-0001 Rev 1",
    revisionId: "1f2a7c1e-1111-4222-8333-444455556666",
    snapshotSha256: "a".repeat(64),
    originalPdfSha256: "b".repeat(64),
    originalPdfBytes: 1000,
    originalPages: 2,
    signerName: "Pat Client",
    typedName: "Pat Client",
    signerEmail: "pat@example.test",
    signedAt: new Date("2026-12-09T15:04:05Z"),
    signerTimezone: "America/New_York",
    ip: "203.0.113.7",
    userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)",
    signaturePng: png,
    signatureSha256: sha(png),
    consentVersion: ESIGN_CONSENT_VERSION,
    consentText: esignConsentText("Riverside Builders"),
    events: [
      { at: new Date("2026-12-08T10:00:00Z"), label: "Signature requested", detail: "by Sam Contractor" },
      { at: new Date("2026-12-09T15:00:00Z"), label: "Viewed", ip: "203.0.113.7" },
      { at: new Date("2026-12-09T15:04:05Z"), label: "Signed", detail: "Typed name: Pat Client", ip: "203.0.113.7" },
    ],
    ...extra,
  };
}

describe("pdf append (incremental update)", () => {
  it("keeps the original bytes as a prefix and adds pages", async () => {
    const base = await simplePdf(["Original page one", "Original page two"]);
    const extra = await simplePdf(["Appended certificate"]);
    const r = appendPdfPages(base, extra);
    expect(r.basePages).toBe(2);
    expect(r.addedPages).toBe(1);
    expect(sha(r.pdf.subarray(0, r.originalLength))).toBe(sha(base));
    expect(pdfPageCount(r.pdf)).toBe(3);
    const text = await pdfPagesText(r.pdf);
    expect(text).toHaveLength(3);
    expect(text[0]).toContain("Original page one");
    expect(text[2]).toContain("Appended certificate");
  });

  it("rejects non-PDF input", () => {
    expect(() => appendPdfPages(Buffer.from("not a pdf"), Buffer.from("nope"))).toThrow();
  });
});

describe("signature certificate builder", () => {
  it("renders signer, time with timezone, IP, hashes, consent and audit trail", async () => {
    const png = await signaturePng();
    const cert = await renderCertificatePdf(certData(png));
    const text = (await pdfPagesText(cert)).join("\n");
    expect(text).toContain("Signature certificate");
    expect(text).toContain("Pat Client");
    expect(text).toContain("203.0.113.7");
    expect(text).toContain("a".repeat(64));
    expect(text).toContain("8f2a7c1e-1111-4222-8333-444455556666");
    expect(text).toContain("America/New_York");
    expect(text).toContain("EST");
    expect(text).toContain(ESIGN_CONSENT_VERSION);
    expect(text).toContain("Signature requested");
  });

  it("builds original + certificate with the original bytes preserved", async () => {
    const png = await signaturePng();
    const original = await simplePdf(["Scope of work body"]);
    const signed = await buildSignedPdf(original, { ...certData(png), originalPdfSha256: sha(original), originalPages: 1 });
    expect(sha(signed.subarray(0, original.length))).toBe(sha(original));
    const pages = await pdfPagesText(signed);
    expect(pages[0]).toContain("Scope of work body");
    expect(pages.slice(1).join(" ")).toContain("Signature certificate");
  });

  it("formats time in the signer's zone and falls back to UTC for bad zones", () => {
    const d = new Date("2026-07-01T12:00:00Z");
    expect(formatSignedTime(d, "America/Los_Angeles")).toMatch(/PDT/);
    expect(formatSignedTime(d, "Not/AZone")).toBe("2026-07-01 12:00:00 UTC");
    expect(formatSignedTime(d, null)).toBe("2026-07-01 12:00:00 UTC");
  });
});

describe("signature PNG validation", () => {
  it("accepts a drawn signature and re-encodes it", async () => {
    const png = await signaturePng();
    const r = await validateSignaturePng(png);
    expect(r.width).toBe(600);
    expect(r.inkPixels).toBeGreaterThan(100);
    expect(r.sha256).toBe(sha(r.png));
  });

  it("rejects blank canvases", async () => {
    await expect(validateSignaturePng(await signaturePng({ ink: false }))).rejects.toThrow(/empty/);
  });

  it("rejects non-PNG bytes by magic number (mime sniff), even with a PNG data URL", async () => {
    const jpeg = await sharp({ create: { width: 300, height: 100, channels: 3, background: "#000" } }).jpeg().toBuffer();
    expect(() => inspectSignaturePng(jpeg)).toThrow(/PNG/);
    const decoded = decodeSignatureDataUrl(`data:image/png;base64,${jpeg.toString("base64")}`);
    await expect(validateSignaturePng(decoded)).rejects.toThrow(/PNG/);
    expect(() => inspectSignaturePng(Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'></svg>                 "))).toThrow();
  });

  it("enforces byte and dimension limits", async () => {
    expect(() => inspectSignaturePng(Buffer.alloc(SIGNATURE_PNG_MAX_BYTES + 1))).toThrow(/too large/);
    const huge = "A".repeat(Math.ceil((SIGNATURE_PNG_MAX_BYTES * 4) / 3) + 100);
    expect(() => decodeSignatureDataUrl(`data:image/png;base64,${huge}`)).toThrow(/too large/);
    expect(() => decodeSignatureDataUrl("data:image/svg+xml;base64,AAAA")).toThrow();
    expect(() => decodeSignatureDataUrl("data:image/png;base64,***")).toThrow(/not valid/);
    const tiny = await sharp({ create: { width: 10, height: 10, channels: 4, background: "#000" } }).png().toBuffer();
    expect(() => inspectSignaturePng(tiny)).toThrow(/size/);
    const wide = await sharp({ create: { width: 3000, height: 100, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).png().toBuffer();
    expect(() => inspectSignaturePng(wide)).toThrow(/size/);
  });
});

describe("signature display state", () => {
  it("derives contractor-facing status", () => {
    const base = { expiresAt: null, firstViewedAt: null, revisionStatus: "approved" };
    expect(signatureDisplayState({ ...base, status: "pending" })).toBe("awaiting");
    expect(signatureDisplayState({ ...base, status: "pending", firstViewedAt: new Date() })).toBe("viewed");
    expect(signatureDisplayState({ ...base, status: "pending", expiresAt: new Date(Date.now() - 1000) })).toBe("expired");
    expect(signatureDisplayState({ ...base, status: "pending", revisionStatus: "superseded" })).toBe("revision_changed");
    expect(signatureDisplayState({ ...base, status: "signed", revisionStatus: "superseded" })).toBe("signed");
    expect(signatureDisplayState({ ...base, status: "declined" })).toBe("declined");
    expect(signatureDisplayState({ ...base, status: "revoked" })).toBe("revoked");
  });
});
