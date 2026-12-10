import "server-only";
import path from "node:path";
import PDFDocument from "pdfkit";
import { formatMoney, qtyStr } from "@/lib/calc/decimal";
import { fmtIsoDate } from "@/lib/invoicing/terms";
import { INVOICE_STATUS_META, type InvoiceDocument } from "@/lib/invoicing/document";
import { geistDir, winAnsi } from "./render";
import { LOGO, MARK, type PdfImages } from "./images";

/**
 * Branded invoice PDF (pdfkit, US Letter). Same building blocks and look as the document renderer
 * (src/server/pdf/render.ts): brand bar, logo / company header, Geist fonts, footer with page X of Y.
 */

const W = 612;
const H = 792;
const ML = 54;
const MR = 54;
const CW = W - ML - MR;
const TOP = 78;
const BOTTOM = 66;
const C = { text: "#17191C", muted: "#5C6168", subtle: "#8A8F96", rule: "#DCD8CF", soft: "#F4F2EE", danger: "#B42318", success: "#1E7A46", warnSoft: "#FDF1D8" };

export async function renderInvoicePdf(inv: InvoiceDocument, images: PdfImages, opts: { fonts?: "auto" | "builtin"; payUrl?: string | null } = {}): Promise<Buffer> {
  const doc = new PDFDocument({
    size: "LETTER",
    margins: { top: TOP, bottom: BOTTOM, left: ML, right: MR },
    bufferPages: true,
    info: { Title: `Invoice ${inv.number}`, Author: inv.org.name, Subject: "Invoice", Creator: "PAPORWERK Scope", Producer: "PAPORWERK Scope" },
  });
  const chunks: Buffer[] = [];
  doc.on("data", (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
  });
  const dir = opts.fonts === "builtin" ? null : geistDir();
  const F = dir ? { r: "GeistR", m: "GeistM", s: "GeistS", b: "GeistB" } : { r: "Helvetica", m: "Helvetica", s: "Helvetica-Bold", b: "Helvetica-Bold" };
  if (dir) {
    doc.registerFont("GeistR", path.join(dir, "Geist-Regular.ttf"));
    doc.registerFont("GeistM", path.join(dir, "Geist-Medium.ttf"));
    doc.registerFont("GeistS", path.join(dir, "Geist-SemiBold.ttf"));
    doc.registerFont("GeistB", path.join(dir, "Geist-Bold.ttf"));
  }
  type FK = keyof typeof F;
  const t = (x: string | null | undefined) => (x ? (dir ? x : winAnsi(x)) : "");
  const NUM = dir ? ({ features: ["tnum"] } as object) : {};
  const brand = /^#[0-9a-fA-F]{6}$/.test(inv.org.brandColor) ? inv.org.brandColor : "#1F3A5F";
  const font = (k: FK, size: number, color = C.text) => doc.font(F[k]).fontSize(size).fillColor(color);
  const money = (v: string) => formatMoney(v, inv.currency);
  const limit = () => doc.page.height - doc.page.margins.bottom;
  const ensure = (h: number) => {
    if (doc.y + h > limit()) doc.addPage();
  };
  doc.on("pageAdded", () => {
    doc.save();
    doc.rect(0, 0, W, 3).fill(brand);
    font("s", 8).text(t(inv.org.name), ML, 34, { width: CW / 2, lineBreak: false, ellipsis: true });
    font("r", 8, C.muted).text(t(`Invoice ${inv.number}`), ML + CW / 2, 34, { width: CW / 2, align: "right", lineBreak: false });
    doc.moveTo(ML, 52).lineTo(W - MR, 52).lineWidth(0.5).strokeColor(C.rule).stroke();
    doc.restore();
    doc.x = ML;
    doc.y = TOP;
  });

  /* ── header ── */
  doc.rect(0, 0, W, 6).fill(brand);
  let hy = 34;
  const logo = inv.org.branded ? images.get(LOGO) : undefined;
  if (logo) {
    const scale = Math.min(170 / logo.width, 46 / logo.height);
    doc.image(logo.buf, ML, hy, { width: logo.width * scale, height: logo.height * scale });
  } else {
    const mark = images.get(MARK);
    const nx = mark ? ML + 38 : ML;
    if (mark) doc.image(mark.buf, ML, hy - 2, { width: 30, height: 30 });
    font("b", 16, inv.org.branded ? brand : C.text).text(t(inv.org.name), nx, hy + 4, { width: CW - 230 - (nx - ML) });
  }
  const contact = [
    inv.org.legalName && inv.org.legalName !== inv.org.name ? inv.org.legalName : null,
    ...inv.org.addressLines,
    [inv.org.phone, inv.org.email].filter(Boolean).join(" · "),
    inv.org.website,
    inv.org.licenseText,
  ].filter((x): x is string => !!x);
  font("r", 8, C.muted).text(t(contact.join("\n")), W - MR - 220, hy, { width: 220, align: "right", lineGap: 1 });
  hy = Math.max(doc.y, hy + 50) + 12;
  doc.moveTo(ML, hy).lineTo(W - MR, hy).lineWidth(0.5).strokeColor(C.rule).stroke();
  hy += 16;

  font("s", 8.5, brand).text("INVOICE", ML, hy, { characterSpacing: 1.2 });
  font("b", 22).text(t(inv.number), ML, doc.y + 2);
  if (inv.title) font("r", 11, C.muted).text(t(inv.title), ML, doc.y + 1);
  const st = INVOICE_STATUS_META[inv.status];
  const stColor = inv.status === "paid" ? C.success : inv.status === "overdue" || inv.status === "void" ? C.danger : C.muted;
  // Amount due box (right)
  const boxW = 200;
  const boxX = W - MR - boxW;
  doc.roundedRect(boxX, hy, boxW, 64, 6).fill(C.soft);
  font("s", 7.5, C.muted).text(inv.status === "paid" ? "PAID IN FULL" : inv.status === "void" ? "VOID" : "AMOUNT DUE", boxX + 12, hy + 10, { width: boxW - 24, characterSpacing: 0.4 });
  font("b", 18, inv.status === "void" ? C.subtle : C.text).text(t(money(inv.status === "paid" ? inv.total : inv.balanceDue)), boxX + 12, hy + 22, { width: boxW - 24, ...NUM });
  font("m", 8, stColor).text(t(inv.status === "void" ? "This invoice is void" : `${st.label} · due ${fmtIsoDate(inv.dueDate)}`), boxX + 12, hy + 46, { width: boxW - 24, lineBreak: false });
  doc.y = Math.max(doc.y, hy + 64) + 14;

  /* ── meta row ── */
  const meta = [
    { label: "Invoice date", value: fmtIsoDate(inv.issueDate) },
    { label: "Terms", value: inv.termsLabel },
    { label: "Due date", value: fmtIsoDate(inv.dueDate) },
    { label: "Project", value: `${inv.project.name} (${inv.project.referenceNumber})` },
  ];
  {
    const y = doc.y;
    const colW = CW / 4;
    let h = 0;
    meta.forEach((m, i) => {
      font("s", 7.5, C.muted).text(m.label.toUpperCase(), ML + i * colW, y, { width: colW - 10, characterSpacing: 0.4, lineBreak: false });
      font("r", 10).text(t(m.value), ML + i * colW, y + 11, { width: colW - 10 });
      h = Math.max(h, doc.y - y);
    });
    doc.y = y + h + 12;
  }

  /* ── parties ── */
  {
    const parties = [
      { label: "Bill to", lines: inv.billTo ? [inv.billTo.name, inv.billTo.company ?? "", ...inv.billTo.addressLines, inv.billTo.email ?? "", inv.billTo.phone ?? ""].filter(Boolean) : ["—"] },
      { label: "Property / project", lines: [...inv.project.siteLines, inv.project.name].filter(Boolean) },
    ];
    const colW = CW / 2;
    const y = doc.y;
    const hs = parties.map((p) => {
      font("r", 9.5);
      return 12 + doc.heightOfString(t(p.lines.join("\n")), { width: colW - 20, lineGap: 1 });
    });
    const h = Math.max(...hs) + 16;
    doc.rect(ML, y, CW, h).fill(C.soft);
    parties.forEach((p, i) => {
      const x = ML + i * colW + 10;
      font("s", 7.5, C.muted).text(p.label.toUpperCase(), x, y + 8, { characterSpacing: 0.4, width: colW - 20 });
      font("r", 9.5).text(t(p.lines.join("\n")), x, y + 20, { width: colW - 20, lineGap: 1 });
    });
    doc.y = y + h + 16;
  }

  /* ── lines table ── */
  const cols = [
    { h: "Description", w: CW - 60 - 80 - 86 },
    { h: "Qty", w: 60, right: true },
    { h: "Rate", w: 80, right: true },
    { h: "Amount", w: 86, right: true },
  ];
  const header = () => {
    const y = doc.y;
    doc.rect(ML, y, CW, 18).fill(C.soft);
    let x = ML;
    for (const c of cols) {
      font("s", 7.5, C.muted).text(c.h.toUpperCase(), x + 6, y + 5.5, { width: c.w - 12, align: c.right ? "right" : "left", characterSpacing: 0.4, lineBreak: false });
      x += c.w;
    }
    doc.y = y + 18;
  };
  ensure(60);
  header();
  for (const l of inv.lines) {
    font("s", 10);
    const dh = doc.heightOfString(t(l.description), { width: cols[0].w - 12 });
    font("r", 8.5);
    const xh = l.detail ? doc.heightOfString(t(l.detail), { width: cols[0].w - 12 }) + 2 : 0;
    const taxLine = l.taxAmount !== "0.00" ? 11 : 0;
    const h = Math.max(dh + xh, 12) + 12 + taxLine;
    if (doc.y + h > limit()) {
      doc.addPage();
      header();
    }
    const y = doc.y;
    font("s", 10).text(t(l.description), ML + 6, y + 6, { width: cols[0].w - 12 });
    if (l.detail) font("r", 8.5, C.muted).text(t(l.detail), ML + 6, doc.y + 2, { width: cols[0].w - 12 });
    const neg = l.amount.startsWith("-");
    const qty = l.kind === "custom" ? `${qtyStr(l.quantity)}${l.unit ? ` ${l.unit}` : ""}` : "";
    font("r", 9.5).text(t(qty), ML + cols[0].w + 6, y + 6, { width: cols[1].w - 12, align: "right", ...NUM });
    font("r", 9.5).text(l.kind === "custom" ? t(money(l.unitPrice)) : "", ML + cols[0].w + cols[1].w + 6, y + 6, { width: cols[2].w - 12, align: "right", ...NUM });
    font("m", 10, neg ? C.muted : C.text).text(t(money(l.amount)), ML + CW - cols[3].w + 6, y + 6, { width: cols[3].w - 12, align: "right", ...NUM });
    if (taxLine) font("r", 7.5, C.subtle).text(t(`tax ${money(l.taxAmount)}`), ML + CW - cols[3].w + 6, y + 19, { width: cols[3].w - 12, align: "right", ...NUM });
    doc.y = y + h;
    doc.moveTo(ML, doc.y).lineTo(W - MR, doc.y).lineWidth(0.5).strokeColor(C.rule).stroke();
  }
  doc.y += 10;

  /* ── totals ── */
  const rows: [string, string, "n" | "strong" | "muted"][] = [["Subtotal", money(inv.subtotal), "n"]];
  if (inv.tax !== "0.00") rows.push(["Tax", money(inv.tax), "n"]);
  rows.push(["Total", money(inv.total), "strong"]);
  if (inv.amountPaid !== "0.00") rows.push(["Paid", `−${money(inv.amountPaid)}`, "muted"]);
  if (inv.status !== "void") rows.push(["Balance due", money(inv.balanceDue), "strong"]);
  ensure(rows.length * 20 + 10);
  const tw = 240;
  for (const [label, value, kind] of rows) {
    const y = doc.y;
    if (kind === "strong") {
      doc.moveTo(W - MR - tw, y).lineTo(W - MR, y).lineWidth(1).strokeColor(C.text).stroke();
      doc.y = y + 4;
    }
    const yy = doc.y;
    font(kind === "strong" ? "b" : "r", kind === "strong" ? 11.5 : 10, kind === "n" ? C.muted : kind === "muted" ? C.success : C.text).text(t(label), W - MR - tw, yy, { width: tw - 110, lineBreak: false });
    font(kind === "strong" ? "b" : "m", kind === "strong" ? 11.5 : 10, kind === "muted" ? C.success : C.text).text(t(value), W - MR - 110, yy, { width: 104, align: "right", lineBreak: false, ...NUM });
    doc.y = yy + (kind === "strong" ? 19 : 16);
  }
  doc.y += 10;

  const section = (title: string, keep = 40) => {
    ensure(24 + keep);
    const y = doc.y;
    doc.rect(ML, y + 2, 3, 12).fill(brand);
    font("s", 12).text(t(title), ML + 10, y, { width: CW - 10 });
    doc.y = Math.max(doc.y, y + 16) + 6;
  };

  if (inv.payments.length) {
    section("Payments received", 20 * inv.payments.length);
    for (const p of inv.payments) {
      ensure(16);
      const y = doc.y;
      font("r", 9.5).text(t(`${fmtIsoDate(p.receivedOn)} · ${p.method}${p.reference ? ` · ${p.reference}` : ""}`), ML, y, { width: CW - 110 });
      font("m", 9.5).text(t(money(p.amount)), W - MR - 110, y, { width: 104, align: "right", ...NUM });
      doc.y = Math.max(doc.y, y + 14) + 2;
    }
    doc.y += 6;
  }

  if (inv.status !== "void" && inv.status !== "paid") {
    const lines: string[] = [];
    if (inv.payOnline.kind === "stripe" && opts.payUrl) lines.push(`Pay online: ${opts.payUrl}`);
    else if (inv.payOnline.kind === "link") lines.push(`Pay online: ${inv.payOnline.url}`);
    lines.push(`Please include invoice number ${inv.number} with your payment.`);
    section("How to pay", 30);
    font("r", 10).text(t(lines.join("\n")), ML, doc.y, { width: CW, lineGap: 2.5 });
    doc.y += 8;
  }
  if (inv.notes) {
    section("Notes", 30);
    font("r", 10).text(t(inv.notes), ML, doc.y, { width: CW, lineGap: 2.5 });
    doc.y += 8;
  }
  if (inv.status === "void") {
    ensure(36);
    const y = doc.y;
    const msg = `VOID${inv.voidReason ? ` — ${inv.voidReason}` : ""}. No payment is due on this invoice.`;
    font("r", 9.5);
    const h = doc.heightOfString(t(msg), { width: CW - 20 }) + 14;
    doc.rect(ML, y, CW, h).fill(C.warnSoft);
    font("r", 9.5).text(t(msg), ML + 10, y + 7, { width: CW - 20 });
    doc.y = y + h + 8;
  }

  /* ── footers ── */
  const range = doc.bufferedPageRange();
  const footerLeft = inv.org.branded && inv.org.footer ? inv.org.footer : inv.org.name;
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    const saved = doc.page.margins.bottom;
    doc.page.margins.bottom = 0;
    const fy = H - 48;
    doc.moveTo(ML, fy).lineTo(W - MR, fy).lineWidth(0.5).strokeColor(C.rule).stroke();
    font("r", 7.5, C.muted).text(t(footerLeft), ML, fy + 7, { width: CW - 190, lineBreak: false, ellipsis: true });
    font("m", 7.5).text(t(`Invoice ${inv.number} · Page ${i - range.start + 1} of ${range.count}`), W - MR - 190, fy + 7, { width: 190, align: "right", lineBreak: false, ...NUM });
    if (inv.org.poweredBy ?? !inv.org.branded) font("r", 6.5, C.subtle).text("Prepared with PAPORWERK Scope", W - MR - 200, fy + 19, { width: 200, align: "right", lineBreak: false });
    if (inv.status === "draft" || inv.status === "void") {
      const label = inv.status === "draft" ? "DRAFT" : "VOID";
      doc.save();
      font("b", 96);
      const wdt = doc.widthOfString(label);
      doc.rotate(-Math.atan(H / W) * (180 / Math.PI), { origin: [W / 2, H / 2] });
      doc.fillOpacity(0.06).fillColor(C.danger).text(label, W / 2 - wdt / 2, H / 2 - 48, { lineBreak: false });
      doc.restore();
      doc.fillOpacity(1);
    }
    doc.page.margins.bottom = saved;
  }
  doc.end();
  return done;
}
