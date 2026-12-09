import "server-only";
import { existsSync } from "node:fs";
import path from "node:path";
import PDFDocument from "pdfkit";
import { geistDir, winAnsi } from "./render";
import { appendPdfPages } from "./append";

/**
 * Signature certificate page(s) appended to the original branded PDF of a signed revision.
 * Pure function of its input (no DB / storage) so it can be unit-tested.
 */
export interface CertificateEvent {
  at: Date;
  label: string;
  detail?: string | null;
  ip?: string | null;
}

export interface CertificateData {
  requestId: string;
  orgName: string;
  documentTitle: string;
  documentNumber: string;
  revisionCode: string;
  revisionId: string;
  snapshotSha256: string;
  originalPdfSha256: string;
  originalPdfBytes: number;
  originalPages: number;
  signerName: string; // name the request was addressed to
  typedName: string; // name typed by the signer
  signerEmail?: string | null;
  signerPhone?: string | null;
  signedAt: Date;
  signerTimezone?: string | null;
  ip?: string | null;
  userAgent?: string | null;
  signaturePng: Buffer;
  signatureSha256: string;
  consentVersion: string;
  consentText: string;
  events: CertificateEvent[];
  /** Fixed generation time (tests); defaults to signedAt. */
  generatedAt?: Date;
}

const W = 612;
const ML = 54;
const CW = W - ML * 2;
const C = { text: "#17191C", muted: "#5C6168", subtle: "#8A8F96", rule: "#DCD8CF", soft: "#F4F2EE", ok: "#1E7A46" };

/** "Dec 9, 2026, 3:04:05 PM EST (America/New_York)" or UTC when the zone is unknown/invalid. */
export function formatSignedTime(d: Date, tz?: string | null): string {
  const utc = `${d.toISOString().replace("T", " ").replace(/\.\d{3}Z$/, "")} UTC`;
  if (!tz) return utc;
  try {
    const local = new Intl.DateTimeFormat("en-US", { timeZone: tz, dateStyle: "medium", timeStyle: "long" }).format(d);
    return `${local} (${tz}) · ${utc}`;
  } catch {
    return utc;
  }
}

export async function renderCertificatePdf(c: CertificateData): Promise<Buffer> {
  const doc = new PDFDocument({
    size: "LETTER",
    margins: { top: 54, bottom: 54, left: ML, right: ML },
    bufferPages: true,
    info: { Title: "Signature certificate", Producer: "PAPORWERK Scope", Creator: "PAPORWERK Scope", CreationDate: c.generatedAt ?? c.signedAt },
  });
  const chunks: Buffer[] = [];
  doc.on("data", (b: Buffer) => chunks.push(b));
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
  });
  const dir = geistDir();
  const monoFile = dir ? path.join(dir, "..", "geist-mono", "GeistMono-Regular.ttf") : null;
  const hasMono = !!monoFile && existsSync(monoFile);
  if (dir) {
    doc.registerFont("R", path.join(dir, "Geist-Regular.ttf"));
    doc.registerFont("S", path.join(dir, "Geist-SemiBold.ttf"));
    if (hasMono) doc.registerFont("M", monoFile!);
  }
  const R = dir ? "R" : "Helvetica";
  const S = dir ? "S" : "Helvetica-Bold";
  const MONO = hasMono ? "M" : "Courier";
  const t = (s: string | null | undefined) => (s ? (dir ? s : winAnsi(s)) : "");
  const bottom = () => doc.page.height - 54;
  const ensure = (h: number) => {
    if (doc.y + h > bottom()) doc.addPage();
  };

  // Title band
  doc.rect(0, 0, W, 4).fill(C.ok);
  doc.font(S).fontSize(18).fillColor(C.text).text("Signature certificate", ML, 54);
  doc.font(R).fontSize(10).fillColor(C.muted).text(t(`${c.orgName} · ${c.documentTitle} · ${c.revisionCode}`), { width: CW });
  doc.moveDown(0.6);
  const y0 = doc.y;
  doc.roundedRect(ML, y0, CW, 38, 4).fill("#E8F4EC");
  doc.font(S).fontSize(10.5).fillColor(C.ok).text(t(`Signed electronically by ${c.typedName}`), ML + 10, y0 + 7, { width: CW - 20, lineBreak: false, ellipsis: true });
  doc.font(R).fontSize(9).fillColor(C.text).text(t(formatSignedTime(c.signedAt, c.signerTimezone)), ML + 10, y0 + 22, { width: CW - 20, lineBreak: false, ellipsis: true });
  doc.y = y0 + 50;

  const row = (label: string, value: string, mono = false) => {
    doc.font(mono ? MONO : R).fontSize(mono ? 8.5 : 9.5);
    const h = Math.max(14, doc.heightOfString(t(value) || " ", { width: CW - 150 })) + 4;
    ensure(h);
    const y = doc.y;
    doc.font(S).fontSize(8.5).fillColor(C.muted).text(label.toUpperCase(), ML, y + 1, { width: 140, characterSpacing: 0.3 });
    doc.font(mono ? MONO : R).fontSize(mono ? 8.5 : 9.5).fillColor(C.text).text(t(value) || "—", ML + 150, y, { width: CW - 150 });
    doc.y = Math.max(doc.y, y + h);
  };
  const section = (title: string) => {
    ensure(40);
    doc.y += 8;
    doc.font(S).fontSize(11.5).fillColor(C.text).text(title, ML, doc.y);
    doc.moveTo(ML, doc.y + 3).lineTo(W - ML, doc.y + 3).lineWidth(0.5).strokeColor(C.rule).stroke();
    doc.y += 9;
  };

  section("Signer");
  row("Typed full name", c.typedName);
  if (c.typedName.trim().toLowerCase() !== c.signerName.trim().toLowerCase()) row("Requested signer", c.signerName);
  if (c.signerEmail) row("Email (as entered by sender)", c.signerEmail);
  if (c.signerPhone) row("Phone (as entered by sender)", c.signerPhone);
  row("Signed at", formatSignedTime(c.signedAt, c.signerTimezone));
  row("IP address", c.ip ?? "Not available");
  row("Browser", (c.userAgent ?? "Not available").slice(0, 300));

  // Signature image
  ensure(120);
  doc.y += 4;
  const sy = doc.y;
  doc.font(S).fontSize(8.5).fillColor(C.muted).text("SIGNATURE", ML, sy + 1, { width: 140, characterSpacing: 0.3 });
  doc.roundedRect(ML + 150, sy, 260, 96, 4).lineWidth(0.75).strokeColor(C.rule).stroke();
  try {
    doc.image(c.signaturePng, ML + 158, sy + 6, { fit: [244, 76], align: "center", valign: "center" });
  } catch {
    doc.font(R).fontSize(9).fillColor(C.muted).text("Signature image unavailable", ML + 160, sy + 40);
  }
  doc.moveTo(ML + 162, sy + 84).lineTo(ML + 398, sy + 84).lineWidth(0.5).strokeColor(C.subtle).stroke();
  doc.y = sy + 102;
  row("Signature image SHA-256", c.signatureSha256, true);

  section("Document");
  row("Document", `${c.documentTitle} (${c.documentNumber})`);
  row("Revision", `${c.revisionCode} · id ${c.revisionId}`);
  row("Content SHA-256", c.snapshotSha256, true);
  row("Original PDF SHA-256", c.originalPdfSha256, true);
  row(
    "Integrity",
    `Pages 1–${c.originalPages} of this file are the original approved PDF: its first ${c.originalPdfBytes.toLocaleString("en-US")} bytes are byte-for-byte identical to the file with the SHA-256 above. This certificate was appended after signing.`,
  );
  row("Signature request", c.requestId, true);

  doc.font(R).fontSize(8.5);
  const ch = doc.heightOfString(t(c.consentText), { width: CW - 20, lineGap: 1.5 }) + 16;
  ensure(Math.min(ch, 400) + 60);
  section("Electronic signature consent");
  row("Disclosure version", c.consentVersion, true);
  const cy = doc.y;
  if (cy + ch <= bottom()) doc.rect(ML, cy, CW, ch).fill(C.soft);
  doc.font(R).fontSize(8.5).fillColor(C.text).text(t(c.consentText), ML + 10, cy + 8, { width: CW - 20, lineGap: 1.5 });
  doc.y += 10;

  section("Audit trail");
  for (const e of c.events) {
    const when = `${e.at.toISOString().replace("T", " ").replace(/\.\d{3}Z$/, "")} UTC`;
    const detail = [e.detail, e.ip ? `IP ${e.ip}` : null].filter(Boolean).join(" · ");
    doc.font(R).fontSize(8.5);
    const h = Math.max(13, doc.heightOfString(t(detail) || " ", { width: CW - 290 })) + 4;
    ensure(h);
    const y = doc.y;
    doc.font(MONO).fontSize(8).fillColor(C.muted).text(when, ML, y + 0.5, { width: 140 });
    doc.font(S).fontSize(8.5).fillColor(C.text).text(t(e.label), ML + 145, y, { width: 140 });
    doc.font(R).fontSize(8.5).fillColor(C.muted).text(t(detail), ML + 290, y, { width: CW - 290 });
    doc.y = y + h;
  }

  // Footer on every certificate page
  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    const fy = doc.page.height - 40;
    doc.page.margins.bottom = 0;
    doc.font(R).fontSize(7.5).fillColor(C.subtle).text(t(`Signature certificate · ${c.revisionCode} · request ${c.requestId.slice(0, 8)} · generated by PAPORWERK Scope`), ML, fy, { width: CW, lineBreak: false, ellipsis: true });
  }
  doc.end();
  return done;
}

/** Original PDF bytes + certificate pages, appended as an incremental update (original bytes preserved). */
export async function buildSignedPdf(original: Buffer, data: Omit<CertificateData, "originalPdfBytes" | "originalPages"> & { originalPages: number }): Promise<Buffer> {
  const cert = await renderCertificatePdf({ ...data, originalPdfBytes: original.length });
  return appendPdfPages(original, cert).pdf;
}
