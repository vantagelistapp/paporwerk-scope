import "server-only";
import { existsSync } from "node:fs";
import path from "node:path";
import PDFDocument from "pdfkit";
import { pricingValidityNote, type DocumentSnapshot, type SnapshotBlock, type SnapshotPhoto, type SnapshotPricing, type SnapshotScopeGroup } from "@/lib/contracts/document";
import {
  PRIORITY_LABELS,
  PUNCH_STATUS_LABELS,
  SEVERITY_LABELS,
  fmtDate,
  itemQuantityText,
  money,
  photoMetaLine,
  photoNumbers,
  photoRefText,
  quantityText,
  scopeItemDetails,
  scopeItemMetaLine,
} from "@/components/documents/format";
import { LOGO, MARK, type PdfImages } from "./images";

/**
 * Server-side PDF renderer for a frozen DocumentSnapshot (pdfkit, US Letter).
 * Layout rules: branded header on page 1, running header on later pages, no orphaned
 * section/table headers, repeated table headers after page breaks, footer on every page
 * (company · revision · page X of Y · integrity hash), DRAFT watermark when not approved.
 */

export interface RenderPdfOptions {
  status: "draft" | "approved" | "superseded";
  snapshotSha256: string;
  images: PdfImages;
  /** "builtin" forces Helvetica (used when Geist TTFs are not deployed). Default: Geist when available. */
  fonts?: "auto" | "builtin";
}

type FontKey = "r" | "m" | "s" | "b";
interface Run {
  text: string;
  font?: FontKey;
  size?: number;
  color?: string;
  label?: string; // bold inline prefix, e.g. "Materials: "
  gapBefore?: number;
  tag?: string; // small inline badge drawn before text (e.g. ANNOTATED)
}
type Cell = string | Run[];
interface Col {
  header: string;
  width: number;
  align?: "left" | "right";
}

const W = 612;
const H = 792;
const ML = 54;
const MR = 54;
const CW = W - ML - MR;
const TOP = 78;
const BOTTOM = 66;

const C = {
  text: "#17191C",
  muted: "#5C6168",
  subtle: "#8A8F96",
  rule: "#DCD8CF",
  soft: "#F4F2EE",
  warn: "#9A6200",
  warnSoft: "#FDF1D8",
  danger: "#B42318",
  accent: "#D9822B",
};

const FONT_DIR_CANDIDATES = [
  path.join(process.cwd(), "node_modules", "geist", "dist", "fonts", "geist-sans"),
  path.join(__dirname, "..", "..", "..", "node_modules", "geist", "dist", "fonts", "geist-sans"),
];
export function geistDir(): string | null {
  for (const d of FONT_DIR_CANDIDATES) if (existsSync(path.join(d, "Geist-Regular.ttf"))) return d;
  return null;
}

/** WinAnsi-safe text for the built-in Helvetica fallback. */
export function winAnsi(s: string): string {
  return s
    .replace(/≈/g, "~")
    .replace(/[‐-―]/g, (c) => (c === "—" || c === "–" ? c : "-"))
    .replace(/[^\x09\x0A\x0D\x20-\x7E\xA0-\xFF–—‘’‚“”„†‡•…‰‹›€™]/g, "?");
}

export async function renderDocumentPdf(s: DocumentSnapshot, o: RenderPdfOptions): Promise<Buffer> {
  const doc = new PDFDocument({
    size: "LETTER",
    margins: { top: TOP, bottom: BOTTOM, left: ML, right: MR },
    bufferPages: true,
    autoFirstPage: true,
    info: {
      Title: `${s.title} (${s.revisionCode})`,
      Author: s.org.name,
      Subject: s.kindLabel,
      Creator: "PAPORWERK Scope",
      Producer: "PAPORWERK Scope",
      CreationDate: new Date(s.generatedAt),
      Keywords: `snapshot-sha256:${o.snapshotSha256}`,
    },
  });
  const chunks: Buffer[] = [];
  doc.on("data", (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
  });

  const dir = o.fonts === "builtin" ? null : geistDir();
  const F: Record<FontKey, string> = dir
    ? { r: "GeistR", m: "GeistM", s: "GeistS", b: "GeistB" }
    : { r: "Helvetica", m: "Helvetica", s: "Helvetica-Bold", b: "Helvetica-Bold" };
  if (dir) {
    doc.registerFont("GeistR", path.join(dir, "Geist-Regular.ttf"));
    doc.registerFont("GeistM", path.join(dir, "Geist-Medium.ttf"));
    doc.registerFont("GeistS", path.join(dir, "Geist-SemiBold.ttf"));
    doc.registerFont("GeistB", path.join(dir, "Geist-Bold.ttf"));
  }
  const t = (x: string | null | undefined) => (x ? (dir ? x : winAnsi(x)) : "");
  const NUM = dir ? ({ features: ["tnum"] } as object) : {};
  const brand = /^#[0-9a-fA-F]{6}$/.test(s.org.brandColor) ? s.org.brandColor : "#1F3A5F";
  const nums = photoNumbers(s);
  const photoById = new Map(s.photos.map((p) => [p.id, p]));

  const font = (k: FontKey, size: number, color = C.text) => doc.font(F[k]).fontSize(size).fillColor(color);
  const limit = () => doc.page.height - doc.page.margins.bottom;
  const ensure = (h: number) => {
    if (doc.y + h > limit()) doc.addPage();
  };
  const usable = H - TOP - BOTTOM;

  // Running header on every page after the first.
  doc.on("pageAdded", () => {
    doc.save();
    doc.rect(0, 0, W, 3).fill(brand);
    font("s", 8, C.text).text(t(s.org.name), ML, 34, { width: CW / 2, lineBreak: false, ellipsis: true });
    font("r", 8, C.muted).text(t(`${s.title} · ${s.revisionCode}`), ML + CW / 2, 34, { width: CW / 2, align: "right", lineBreak: false, ellipsis: true });
    doc.moveTo(ML, 52).lineTo(W - MR, 52).lineWidth(0.5).strokeColor(C.rule).stroke();
    doc.restore();
    doc.x = ML;
    doc.y = TOP;
  });

  /* ───────────── primitives ───────────── */

  const runHeight = (r: Run, width: number) => {
    font(r.label ? "s" : (r.font ?? "r"), r.size ?? 9.5);
    return doc.heightOfString(t((r.label ?? "") + r.text) || " ", { width, lineGap: 1.5 }) + (r.tag ? 12 : 0);
  };
  const cellHeight = (c: Cell, width: number, size = 9.5) => {
    if (typeof c === "string") {
      font("r", size);
      return doc.heightOfString(t(c) || " ", { width, lineGap: 1.5 });
    }
    return c.reduce((h, r, i) => h + runHeight(r, width) + (i ? (r.gapBefore ?? 2) : 0), 0);
  };
  const drawRun = (r: Run, x: number, y: number, width: number, align: "left" | "right" = "left") => {
    let yy = y;
    if (r.tag) {
      font("s", 6.5, "#FFFFFF");
      const tw = doc.widthOfString(r.tag) + 8;
      doc.roundedRect(x, yy, tw, 10, 2).fill(C.accent);
      font("s", 6.5, "#FFFFFF").text(r.tag, x + 4, yy + 2, { lineBreak: false });
      yy += 12;
    }
    const size = r.size ?? 9.5;
    const color = r.color ?? C.text;
    if (r.label) {
      font("s", size, color).text(t(r.label), x, yy, { width, continued: true, lineGap: 1.5, align });
      font(r.font ?? "r", size, color).text(t(r.text), { width, lineGap: 1.5, align });
    } else {
      font(r.font ?? "r", size, color).text(t(r.text), x, yy, { width, lineGap: 1.5, align, ...(align === "right" ? NUM : {}) });
    }
  };
  const drawCell = (c: Cell, x: number, y: number, width: number, align: "left" | "right", size = 9.5) => {
    if (typeof c === "string") {
      font("r", size).text(t(c), x, y, { width, lineGap: 1.5, align, ...(align === "right" ? NUM : {}) });
      return;
    }
    let yy = y;
    c.forEach((r, i) => {
      if (i) yy += r.gapBefore ?? 2;
      drawRun(r, x, yy, width, align);
      yy += runHeight(r, width);
    });
  };

  const PAD_X = 6;
  const PAD_Y = 5;
  function table(cols: Col[], rows: Cell[][], opts: { band?: string; minRowsWithHeader?: number } = {}) {
    const headerH = 18;
    const drawHeader = () => {
      const y = doc.y;
      doc.rect(ML, y, CW, headerH).fill(C.soft);
      let x = ML;
      for (const c of cols) {
        font("s", 7.5, C.muted).text(c.header.toUpperCase(), x + PAD_X, y + 5.5, { width: c.width - PAD_X * 2, align: c.align ?? "left", characterSpacing: 0.4, lineBreak: false });
        x += c.width;
      }
      doc.y = y + headerH;
    };
    const heights = rows.map((r) => Math.min(usable - headerH - 30, Math.max(...r.map((c, i) => cellHeight(c, cols[i].width - PAD_X * 2))) + PAD_Y * 2));
    const bandH = opts.band ? 22 : 0;
    ensure(bandH + headerH + (heights[0] ?? 0));
    if (opts.band) {
      const y = doc.y;
      font("s", 10.5, brand).text(t(opts.band), ML, y + 4, { width: CW, lineBreak: false, ellipsis: true });
      doc.y = y + bandH;
    }
    drawHeader();
    rows.forEach((r, ri) => {
      const h = heights[ri];
      if (doc.y + h > limit()) {
        doc.addPage();
        if (opts.band) {
          font("s", 9, C.muted).text(t(`${opts.band} (continued)`), ML, doc.y, { width: CW, lineBreak: false });
          doc.y += 16;
        }
        drawHeader();
      }
      const y = doc.y;
      let x = ML;
      doc.save();
      doc.rect(ML, y, CW, h).clip();
      r.forEach((c, i) => {
        drawCell(c, x + PAD_X, y + PAD_Y, cols[i].width - PAD_X * 2, cols[i].align ?? "left");
        x += cols[i].width;
      });
      doc.restore();
      doc.moveTo(ML, y + h).lineTo(W - MR, y + h).lineWidth(0.5).strokeColor(C.rule).stroke();
      doc.y = y + h;
    });
    doc.y += 10;
  }

  const sectionTitle = (title: string, keepWith = 60) => {
    ensure(28 + keepWith);
    doc.y += 6;
    const y = doc.y;
    doc.rect(ML, y + 2, 3, 13).fill(brand);
    font("s", 13, C.text).text(t(title), ML + 10, y, { width: CW - 10 });
    doc.y = Math.max(doc.y, y + 18) + 6;
  };
  const subTitle = (title: string, keepWith = 40) => {
    ensure(18 + keepWith);
    font("s", 10.5, brand).text(t(title), ML, doc.y, { width: CW });
    doc.y += 4;
  };
  const paragraph = (text: string, tone: "normal" | "muted" | "notice" = "normal") => {
    if (tone === "notice") {
      font("r", 9.5);
      const h = doc.heightOfString(t(text), { width: CW - 20, lineGap: 2 }) + 14;
      ensure(Math.min(h, usable));
      const y = doc.y;
      doc.rect(ML, y, CW, h).fill(C.warnSoft);
      font("r", 9.5, C.text).text(t(text), ML + 10, y + 7, { width: CW - 20, lineGap: 2 });
      doc.y = y + h + 8;
      return;
    }
    font("r", 10);
    ensure(Math.min(doc.heightOfString(t(text).split("\n")[0] || " ", { width: CW }) * 2 + 4, 40));
    font("r", 10, tone === "muted" ? C.muted : C.text).text(t(text), ML, doc.y, { width: CW, lineGap: 2.5 });
    doc.y += 8;
  };
  const bullets = (items: string[], title?: string | null) => {
    if (title) subTitle(title, 24);
    for (const it of items) {
      font("r", 9.5);
      const h = doc.heightOfString(t(it), { width: CW - 14, lineGap: 1.5 });
      ensure(h + 3);
      const y = doc.y;
      doc.circle(ML + 4, y + 5, 1.6).fill(C.muted);
      font("r", 9.5, C.text).text(t(it), ML + 14, y, { width: CW - 14, lineGap: 1.5 });
      doc.y = Math.max(doc.y, y + h) + 3;
    }
    doc.y += 6;
  };
  const keyValues = (items: { label: string; value: string }[], cols = 2) => {
    const colW = CW / cols;
    for (let i = 0; i < items.length; i += cols) {
      const row = items.slice(i, i + cols);
      const hs = row.map((kv) => {
        font("r", 10);
        return 12 + doc.heightOfString(t(kv.value) || "—", { width: colW - 12 });
      });
      const h = Math.max(...hs) + 6;
      ensure(h);
      const y = doc.y;
      row.forEach((kv, j) => {
        const x = ML + j * colW;
        font("s", 7.5, C.muted).text(t(kv.label).toUpperCase(), x, y, { width: colW - 12, characterSpacing: 0.4, lineBreak: false, ellipsis: true });
        font("r", 10, C.text).text(t(kv.value) || "—", x, y + 11, { width: colW - 12 });
      });
      doc.y = y + h;
    }
    doc.y += 6;
  };

  /* ───────────── images ───────────── */

  const drawImage = (p: SnapshotPhoto | undefined, x: number, y: number, w: number, h: number) => {
    doc.save();
    doc.rect(x, y, w, h).fill(C.soft);
    const img = p ? o.images.get(p.key) : undefined;
    if (img) {
      doc.image(img.buf, x, y, { fit: [w, h], align: "center", valign: "center" });
    } else {
      font("r", 8, C.subtle).text("Image unavailable", x, y + h / 2 - 4, { width: w, align: "center", lineBreak: false });
    }
    doc.rect(x, y, w, h).lineWidth(0.5).strokeColor(C.rule).stroke();
    if (p?.annotated) {
      font("s", 6.5);
      const tw = doc.widthOfString("ANNOTATED") + 8;
      doc.roundedRect(x + 5, y + 5, tw, 11, 2).fill(C.accent);
      font("s", 6.5, "#FFFFFF").text("ANNOTATED", x + 9, y + 7.5, { lineBreak: false });
    }
    doc.restore();
  };
  const captionRuns = (p: SnapshotPhoto | undefined): Run[] => {
    if (!p) return [{ text: "Photo not available", size: 8, color: C.subtle }];
    const runs: Run[] = [{ text: photoMetaLine(p, nums.get(p.id)), font: "m", size: 7.5, color: C.muted }];
    if (p.caption) runs.push({ text: p.caption, size: 8.5, gapBefore: 2 });
    if (p.confirmedDescription) runs.push({ label: "AI-assisted description (confirmed): ", text: p.confirmedDescription, size: 7.5, color: C.muted, gapBefore: 2 });
    return runs;
  };
  const photoGrid = (ids: string[], size: "small" | "large", title: string | null) => {
    const cols = size === "large" ? 2 : 3;
    const gap = 12;
    const cw = (CW - gap * (cols - 1)) / cols;
    const ih = cw * (size === "large" ? 0.7 : 0.75);
    const rows: string[][] = [];
    for (let i = 0; i < ids.length; i += cols) rows.push(ids.slice(i, i + cols));
    const rowH = (r: string[]) => ih + 6 + Math.max(...r.map((id) => cellHeight(captionRuns(photoById.get(id)), cw))) + 12;
    if (title) subTitle(title, rows.length ? rowH(rows[0]) : 20);
    for (const r of rows) {
      const h = rowH(r);
      ensure(h);
      const y = doc.y;
      r.forEach((id, i) => {
        const x = ML + i * (cw + gap);
        const p = photoById.get(id);
        drawImage(p, x, y, cw, ih);
        drawCell(captionRuns(p), x, y + ih + 5, cw, "left");
      });
      doc.y = y + h;
    }
    doc.y += 4;
  };
  const beforeAfter = (pairs: { beforeId: string; afterId: string; areaName: string | null }[]) => {
    const gap = 12;
    const cw = (CW - gap) / 2;
    const ih = cw * 0.72;
    for (const pr of pairs) {
      const b = photoById.get(pr.beforeId);
      const a = photoById.get(pr.afterId);
      const capH = Math.max(cellHeight(captionRuns(b), cw), cellHeight(captionRuns(a), cw));
      const h = 16 + ih + 6 + capH + 16;
      ensure(h + (pr.areaName ? 18 : 0));
      if (pr.areaName) subTitle(pr.areaName, h);
      const y = doc.y;
      [b, a].forEach((p, i) => {
        const x = ML + i * (cw + gap);
        font("s", 7.5, i ? C.text : C.muted).text(i ? "AFTER" : "BEFORE", x, y, { characterSpacing: 0.8, lineBreak: false });
        drawImage(p, x, y + 13, cw, ih);
        drawCell(captionRuns(p), x, y + 13 + ih + 5, cw, "left");
      });
      doc.y = y + h;
    }
  };

  /* ───────────── blocks ───────────── */

  const scopeTable = (groups: SnapshotScopeGroup[], showPricing: boolean, showTrace: boolean, showQuantities = true) => {
    const qtyW = showQuantities ? (showPricing ? 92 : 100) : 0;
    const cols: Col[] = [{ header: "Ref", width: 34 }, { header: "Work", width: CW - 34 - qtyW - (showPricing ? 78 : 0) }];
    if (showQuantities) cols.push({ header: "Quantity", width: qtyW, align: "right" });
    if (showPricing) cols.push({ header: "Amount", width: 78, align: "right" });
    const currency = findPricing()?.currency ?? "USD";
    for (const g of groups) {
      const rows: Cell[][] = g.items.map((i) => {
        const work: Run[] = [{ text: i.proposedAction, font: "s", size: 10 }];
        const meta = scopeItemMetaLine(i, s.options.organizeBy);
        if (meta) work.push({ text: meta, size: 8, color: C.muted, gapBefore: 1 });
        for (const d of scopeItemDetails(i, showTrace, nums))
          work.push({ label: `${d.label}: `, text: d.value, size: 8.5, color: d.tone === "warning" ? C.warn : d.tone === "muted" ? C.muted : C.text, gapBefore: 2.5 });
        const qty = itemQuantityText(i);
        const row: Cell[] = [i.ref, work];
        if (showQuantities) row.push(qty ? [{ text: qty, size: 9.5, color: i.quantityMarker && i.quantityMarker !== "≈" ? C.warn : C.text }] : "");
        if (showPricing) row.push(i.lineTotal ? money(i.lineTotal, currency) : "—");
        return row;
      });
      table(cols, rows, { band: `${g.label} (${g.items.length})` });
    }
  };
  const findPricing = (): SnapshotPricing | null => {
    for (const sec of s.sections) for (const b of sec.blocks) if (b.type === "pricing") return b.pricing;
    return null;
  };
  const scopeShowsAmounts = s.sections.some((sec) => sec.blocks.some((b) => b.type === "scope" && b.showPricing));
  const pricingBlock = (p: SnapshotPricing) => {
    // When the scope table already lists line amounts, show only the totals here.
    if (!scopeShowsAmounts) table(
      [{ header: "Ref", width: 34 }, { header: "Description", width: CW - 34 - 100 - 90 }, { header: "Quantity", width: 100, align: "right" }, { header: "Amount", width: 90, align: "right" }],
      p.lines.map((l) => [l.ref, [{ text: l.description, size: 9.5 }, ...(l.location ? [{ text: l.location, size: 8, color: C.muted, gapBefore: 1 }] : [])], quantityText(l.quantity, l.unitLabel, l.quantityMarker), money(l.total, p.currency)]),
    );
    const rows: [string, string, boolean][] = [["Subtotal", money(p.subtotal, p.currency), false]];
    if (p.discountLabel && p.discount !== "0.00") rows.push([p.discountLabel, `−${money(p.discount, p.currency)}`, false]);
    if (p.tax !== "0.00" || p.taxRatePct !== "0") rows.push([`Tax (${p.taxRatePct}%)`, money(p.tax, p.currency), false]);
    rows.push(["Total", money(p.total, p.currency), true]);
    const boxW = 240;
    ensure(rows.length * 18 + 10);
    for (const [label, value, strong] of rows) {
      const y = doc.y;
      if (strong) {
        doc.moveTo(W - MR - boxW, y).lineTo(W - MR, y).lineWidth(1).strokeColor(C.text).stroke();
        doc.y = y + 4;
      }
      const yy = doc.y;
      font(strong ? "b" : "r", strong ? 11.5 : 10, strong ? C.text : C.muted).text(t(label), W - MR - boxW, yy, { width: boxW - 100, lineBreak: false });
      font(strong ? "b" : "m", strong ? 11.5 : 10, C.text).text(t(value), W - MR - 100, yy, { width: 100 - PAD_X, align: "right", lineBreak: false, ...NUM });
      doc.y = yy + (strong ? 18 : 16);
    }
    doc.y += 6;
    const notes = [...p.assumptions];
    const validity = pricingValidityNote(s.kind, p.validDays);
    if (validity) notes.push(validity);
    if (p.notes) notes.push(p.notes);
    bullets(notes, "Calculation notes");
  };

  const block = (b: SnapshotBlock) => {
    switch (b.type) {
      case "heading":
        subTitle(b.text);
        break;
      case "paragraph":
        paragraph(b.text, b.tone);
        break;
      case "keyValues":
        keyValues(b.items, b.items.length > 4 ? 3 : 2);
        break;
      case "list":
        bullets(b.items, b.title);
        break;
      case "scope":
        scopeTable(b.groups, b.showPricing, b.showTrace, b.showQuantities !== false);
        break;
      case "observations":
        for (const g of b.groups)
          table(
            [{ header: "#", width: 28 }, { header: "Observation", width: CW - 28 - 104 - 66 }, { header: "Type", width: 104 }, { header: "Photos", width: 66 }],
            g.items.map((ob, i) => [
              String(i + 1),
              [{ text: ob.text, size: 9.5 }, { text: [ob.trade, fmtDate(ob.recordedAt), ob.source === "voice" ? "voice note (verbatim)" : null].filter(Boolean).join(" · "), size: 7.5, color: C.muted, gapBefore: 1.5 }],
              [{ text: ob.kindLabel, size: 9 }, ...(ob.severity ? [{ text: SEVERITY_LABELS[ob.severity] ?? ob.severity, size: 8, color: ob.severity === "major" ? C.danger : C.muted, gapBefore: 1 }] : [])],
              [{ text: photoRefText(ob.photoIds, nums).replace(/^Photos? /, ""), size: 8.5, color: C.muted }],
            ]),
            { band: g.label },
          );
        break;
      case "punch":
        table(
          [{ header: "#", width: 28 }, { header: "Item", width: CW - 28 - 118 - 74 }, { header: "Assignee / due", width: 118 }, { header: "Status", width: 74 }],
          b.items.map((p) => [
            p.ref,
            [
              { text: p.title, font: "s", size: 9.5 },
              ...(p.description ? [{ text: p.description, size: 8.5, gapBefore: 1.5 }] : []),
              { text: [p.areaName, p.trade, p.priority !== "normal" ? `${PRIORITY_LABELS[p.priority] ?? p.priority} priority` : null, photoRefText(p.photoIds, nums)].filter(Boolean).join(" · "), size: 7.5, color: C.muted, gapBefore: 1.5 },
            ],
            [{ text: p.assignee ?? "Unassigned", size: 9 }, { text: p.dueDate ? `Due ${fmtDate(p.dueDate)}` : "", size: 8, color: C.muted, gapBefore: 1 }],
            [{ text: PUNCH_STATUS_LABELS[p.status] ?? p.status, font: "m", size: 9 }, { text: p.completedAt ? fmtDate(p.completedAt) : "", size: 8, color: C.muted, gapBefore: 1 }],
          ]),
        );
        break;
      case "changeOrder":
        keyValues([
          { label: "Change order", value: `#${b.number} — ${b.title}` },
          { label: "Reason", value: b.reasonLabel ?? "Not stated" },
          { label: "Schedule impact", value: b.scheduleImpactDays === null ? "Not stated" : b.scheduleImpactDays === 0 ? "None stated" : `${b.scheduleImpactDays > 0 ? "+" : ""}${b.scheduleImpactDays} day${Math.abs(b.scheduleImpactDays) === 1 ? "" : "s"}` },
          { label: "Status at issue", value: b.status.charAt(0).toUpperCase() + b.status.slice(1) },
        ]);
        if (b.reasonDetail) paragraph(b.reasonDetail);
        if (b.description) paragraph(b.description);
        break;
      case "photos":
        photoGrid(b.photoIds, b.size, b.title);
        break;
      case "beforeAfter":
        beforeAfter(b.pairs);
        break;
      case "pricing":
        pricingBlock(b.pricing);
        break;
    }
  };

  /* ───────────── page 1: header & title block ───────────── */

  doc.rect(0, 0, W, 6).fill(brand);
  let hy = 34;
  const logo = s.org.branded ? o.images.get(LOGO) : undefined;
  if (logo) {
    const scale = Math.min(170 / logo.width, 46 / logo.height);
    doc.image(logo.buf, ML, hy, { width: logo.width * scale, height: logo.height * scale });
  } else {
    const mark = o.images.get(MARK);
    const nx = mark ? ML + 38 : ML;
    if (mark) doc.image(mark.buf, ML, hy - 2, { width: 30, height: 30 });
    font("b", 16, s.org.branded ? brand : C.text).text(t(s.org.name), nx, hy + 4, { width: CW - 230 - (nx - ML) });
  }
  const contact = [
    s.org.legalName && s.org.legalName !== s.org.name ? s.org.legalName : null,
    ...s.org.addressLines,
    [s.org.phone, s.org.email].filter(Boolean).join(" · "),
    s.org.website,
    s.org.licenseText,
  ].filter((x): x is string => !!x);
  font("r", 8, C.muted).text(t(contact.join("\n")), W - MR - 220, hy, { width: 220, align: "right", lineGap: 1 });
  hy = Math.max(doc.y, hy + 50) + 12;
  doc.moveTo(ML, hy).lineTo(W - MR, hy).lineWidth(0.5).strokeColor(C.rule).stroke();
  hy += 16;
  font("s", 8.5, brand).text(t(s.kindLabel.toUpperCase()), ML, hy, { characterSpacing: 1.2, width: CW });
  font("b", 20, C.text).text(t(s.title), ML, doc.y + 3, { width: CW, lineGap: 1 });
  doc.y += 10;
  keyValues(
    [
      { label: "Document no.", value: s.number },
      { label: "Revision", value: s.revisionCode },
      { label: "Date", value: fmtDate(s.generatedAt) },
      { label: "Status", value: o.status === "approved" ? "Approved" : o.status === "superseded" ? "Superseded" : "Draft — not approved" },
    ],
    4,
  );
  const partyCol = (label: string, lines: string[]) => ({ label, lines: lines.filter(Boolean) });
  const parties = [
    partyCol("Prepared for", s.customer ? [s.customer.name, s.customer.company ?? "", ...s.customer.addressLines, s.customer.email ?? "", s.customer.phone ?? ""] : ["—"]),
    partyCol("Property / project", [...(s.property ? [...(s.property.addressLines.some((l) => l.trim().toLowerCase() === s.property!.name.trim().toLowerCase()) ? [] : [s.property.name]), ...s.property.addressLines] : []), `${s.project.name} (${s.project.referenceNumber})`]),
    partyCol("Prepared by", [s.org.name, s.preparedBy ?? ""]),
  ];
  {
    const colW = CW / 3;
    const y = doc.y;
    const heights = parties.map((p) => {
      font("r", 9.5);
      return 12 + doc.heightOfString(t(p.lines.join("\n")), { width: colW - 14, lineGap: 1 });
    });
    const h = Math.max(...heights) + 14;
    doc.rect(ML, y, CW, h).fill(C.soft);
    parties.forEach((p, i) => {
      const x = ML + i * colW + 10;
      font("s", 7.5, C.muted).text(p.label.toUpperCase(), x, y + 8, { characterSpacing: 0.4, width: colW - 14 });
      font("r", 9.5, C.text).text(t(p.lines.join("\n")), x, y + 20, { width: colW - 14, lineGap: 1 });
    });
    doc.y = y + h + 12;
  }
  if (o.status === "draft") paragraph("DRAFT — not approved for delivery. Content may change before approval.", "notice");
  if (o.status === "superseded") paragraph("SUPERSEDED — a newer approved revision of this document exists.", "notice");

  /* ───────────── body ───────────── */

  for (const sec of s.sections) {
    const first = sec.blocks[0];
    const keep = first?.type === "photos" ? 150 : first?.type === "scope" || first?.type === "observations" ? 80 : 50;
    sectionTitle(sec.title, keep);
    for (const b of sec.blocks) block(b);
  }

  if (s.generalExclusions.length) {
    sectionTitle("General exclusions", 30);
    bullets(s.generalExclusions);
  }
  if (s.generalAssumptions.length) {
    sectionTitle("General assumptions", 30);
    bullets(s.generalAssumptions);
  }
  sectionTitle("Limitations", 60);
  bullets(s.limitations);
  paragraph(s.disclaimer, "notice");
  if (s.photos.length) paragraph(s.evidenceNote, "muted");

  // Acknowledgment block (kept together).
  {
    font("r", 9.5);
    const stH = doc.heightOfString(t(s.acknowledgmentStatement), { width: CW - 24, lineGap: 2 });
    const h = 34 + stH + 92;
    ensure(h + 10);
    doc.y += 6;
    const y = doc.y;
    doc.roundedRect(ML, y, CW, h, 6).lineWidth(0.75).strokeColor(C.rule).stroke();
    font("s", 11, C.text).text("Acknowledgment of review", ML + 12, y + 12, { width: CW - 24 });
    font("r", 9.5, C.text).text(t(s.acknowledgmentStatement), ML + 12, y + 30, { width: CW - 24, lineGap: 2 });
    const ly = y + 30 + stH + 38;
    const lw = (CW - 24 - 20) / 2;
    for (const [i, label] of ["Name", "Date"].entries()) {
      const x = ML + 12 + i * (lw + 20);
      doc.moveTo(x, ly).lineTo(x + lw, ly).lineWidth(0.75).strokeColor(C.muted).stroke();
      font("r", 7.5, C.muted).text(label, x, ly + 4, { lineBreak: false });
    }
    font("r", 7.5, C.muted).text(
      t("This is an acknowledgment of review, not a certified signature. It does not by itself create a contract or accept any price."),
      ML + 12,
      ly + 22,
      { width: CW - 24 },
    );
    doc.y = y + h + 6;
  }

  /* ───────────── footers & watermark (every page) ───────────── */

  const range = doc.bufferedPageRange();
  const total = range.count;
  const hash12 = o.snapshotSha256.slice(0, 12);
  const footerLeft = s.org.branded && s.org.footer ? s.org.footer : s.org.name;
  for (let i = range.start; i < range.start + total; i++) {
    doc.switchToPage(i);
    const saved = doc.page.margins.bottom;
    doc.page.margins.bottom = 0;
    const fy = H - 48;
    doc.moveTo(ML, fy).lineTo(W - MR, fy).lineWidth(0.5).strokeColor(C.rule).stroke();
    font("r", 7.5, C.muted).text(t(footerLeft), ML, fy + 7, { width: CW - 190, lineBreak: false, ellipsis: true });
    font("m", 7.5, C.text).text(t(`${s.revisionCode} · Page ${i - range.start + 1} of ${total}`), W - MR - 190, fy + 7, { width: 190, align: "right", lineBreak: false, ...NUM });
    font("r", 6.5, C.subtle).text(`Integrity ${hash12}`, ML, fy + 19, { width: 200, lineBreak: false, ...NUM });
    if (s.org.poweredBy ?? !s.org.branded) font("r", 6.5, C.subtle).text("Prepared with PAPORWERK Scope", W - MR - 200, fy + 19, { width: 200, align: "right", lineBreak: false });
    if (o.status !== "approved") {
      const label = o.status === "draft" ? "DRAFT — not approved for delivery" : "SUPERSEDED";
      doc.save();
      font("b", 10);
      const diag = Math.sqrt(W * W + H * H) * 0.72;
      const size = Math.min(64, (10 * diag) / doc.widthOfString(t(label)));
      font("b", size);
      const tw = doc.widthOfString(t(label));
      doc.rotate(-Math.atan(H / W) * (180 / Math.PI), { origin: [W / 2, H / 2] });
      doc.fillOpacity(0.07).fillColor(C.danger).text(t(label), W / 2 - tw / 2, H / 2 - size / 2, { lineBreak: false });
      doc.restore();
      doc.fillOpacity(1);
    }
    doc.page.margins.bottom = saved;
  }
  doc.end();
  return done;
}

