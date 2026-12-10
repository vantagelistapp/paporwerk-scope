import "server-only";
import { legendLines } from "@/components/photos/annotation-geometry";
/**
 * Editable Word (.docx) rendering of a frozen DocumentSnapshot. Mirrors the PDF/HTML
 * structure and wording (title block, parties, sections, scope table, exclusions,
 * limitations, disclaimer, acknowledgment block) so every output of a revision says the
 * same thing. Pure function of (snapshot, status, hash, images) — no DB access here.
 */
import {
  AlignmentType,
  BorderStyle,
  Document,
  Footer,
  Header,
  ImageRun,
  Packer,
  PageNumber,
  Paragraph,
  ShadingType,
  Table,
  TableCell,
  TableLayoutType,
  TableRow,
  TextRun,
  VerticalAlign,
  WidthType,
} from "docx";
import { pricingValidityNote, type DocumentSnapshot, type SnapshotBlock, type SnapshotPhoto, type SnapshotPricing, type SnapshotScopeGroup } from "@/lib/contracts/document";
import {
  CATEGORY_LABELS,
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
} from "@/components/documents/format";
import { LOGO, MARK, type PdfImages } from "@/server/pdf/images";

export interface DocxRenderOptions {
  status: "draft" | "approved" | "superseded";
  snapshotSha256: string;
  /** Prepared JPEG/PNG buffers keyed by photo storage key (+ LOGO); see prepareImages(). */
  images: PdfImages;
}

/* Letter page, 0.75" margins → 7" content = 10080 twips ≈ 672 px at 96 dpi. */
const CONTENT_TWIPS = 10080;
const CONTENT_PX = 672;
const MUTED = "5B6770";
const WARN = "A66700";
const DANGER = "B3261E";
const LINE = "D5DDE3";
const BAND = "EEF2F5";

/** Strip characters that are illegal in XML 1.0 (docx escapes &<> itself). */
function clean(v: string | null | undefined): string {
  return (v ?? "").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, "");
}

type RunOpts = { bold?: boolean; italics?: boolean; color?: string; size?: number; font?: string };
/** Text runs; "\n" becomes a line break. size in half-points. */
function runs(text: string | null | undefined, o: RunOpts = {}): TextRun[] {
  return clean(text)
    .split(/\r?\n/)
    .map((line, i) => new TextRun({ text: line, break: i > 0 ? 1 : undefined, bold: o.bold, italics: o.italics, color: o.color, size: o.size, font: o.font }));
}
function para(text: string | null | undefined, o: RunOpts & { after?: number; before?: number; align?: (typeof AlignmentType)[keyof typeof AlignmentType]; keepNext?: boolean } = {}) {
  return new Paragraph({ children: runs(text, o), spacing: { after: o.after ?? 80, before: o.before ?? 0 }, alignment: o.align, keepNext: o.keepNext });
}
function heading(text: string, color: string) {
  return new Paragraph({
    children: runs(text, { bold: true, size: 26, color }),
    spacing: { before: 360, after: 120 },
    keepNext: true,
    border: { bottom: { style: BorderStyle.SINGLE, size: 6, color: LINE, space: 4 } },
  });
}
function subHeading(text: string) {
  return new Paragraph({ children: runs(text, { bold: true, size: 21 }), spacing: { before: 200, after: 80 }, keepNext: true });
}
function bullets(items: string[]) {
  return items.map((t) => new Paragraph({ children: runs(t), bullet: { level: 0 }, spacing: { after: 40 } }));
}
function notice(text: string) {
  return new Paragraph({
    children: runs(text, { bold: true, color: WARN }),
    spacing: { before: 160, after: 160 },
    shading: { type: ShadingType.CLEAR, color: "auto", fill: "FDF1D8" },
    border: { left: { style: BorderStyle.SINGLE, size: 18, color: WARN, space: 6 } },
  });
}

const noBorders = {
  top: { style: BorderStyle.NONE, size: 0, color: "FFFFFF" },
  bottom: { style: BorderStyle.NONE, size: 0, color: "FFFFFF" },
  left: { style: BorderStyle.NONE, size: 0, color: "FFFFFF" },
  right: { style: BorderStyle.NONE, size: 0, color: "FFFFFF" },
  insideHorizontal: { style: BorderStyle.NONE, size: 0, color: "FFFFFF" },
  insideVertical: { style: BorderStyle.NONE, size: 0, color: "FFFFFF" },
};
const gridBorders = {
  top: { style: BorderStyle.SINGLE, size: 4, color: LINE },
  bottom: { style: BorderStyle.SINGLE, size: 4, color: LINE },
  left: { style: BorderStyle.NONE, size: 0, color: "FFFFFF" },
  right: { style: BorderStyle.NONE, size: 0, color: "FFFFFF" },
  insideHorizontal: { style: BorderStyle.SINGLE, size: 4, color: LINE },
  insideVertical: { style: BorderStyle.NONE, size: 0, color: "FFFFFF" },
};

type CellContent = string | Paragraph[];
interface Col {
  header: string;
  /** fraction of content width */
  w: number;
  align?: "right";
}
function table(cols: Col[], rows: CellContent[][], o: { band?: string; header?: boolean; borders?: "grid" | "none" } = {}) {
  const widths = cols.map((c) => Math.round(c.w * CONTENT_TWIPS));
  const cell = (c: CellContent, i: number, opts: { head?: boolean; fill?: string; span?: number } = {}) =>
    new TableCell({
      width: { size: opts.span ? CONTENT_TWIPS : widths[i], type: WidthType.DXA },
      columnSpan: opts.span,
      shading: opts.fill ? { type: ShadingType.CLEAR, color: "auto", fill: opts.fill } : undefined,
      margins: { top: 60, bottom: 60, left: 80, right: 80 },
      verticalAlign: VerticalAlign.TOP,
      children:
        typeof c === "string"
          ? [new Paragraph({ children: runs(c, opts.head ? { bold: true, size: 17, color: MUTED } : { size: 19 }), alignment: cols[i]?.align === "right" ? AlignmentType.RIGHT : undefined })]
          : c.length
            ? c
            : [new Paragraph("")],
    });
  const out: TableRow[] = [];
  if (o.band) out.push(new TableRow({ cantSplit: true, children: [cell([para(o.band, { bold: true, after: 0 })], 0, { span: cols.length, fill: BAND })] }));
  if (o.header !== false) out.push(new TableRow({ tableHeader: true, cantSplit: true, children: cols.map((c, i) => cell(c.header, i, { head: true })) }));
  for (const r of rows) out.push(new TableRow({ cantSplit: true, children: r.map((c, i) => cell(c, i)) }));
  return new Table({
    rows: out,
    width: { size: CONTENT_TWIPS, type: WidthType.DXA },
    columnWidths: widths,
    layout: TableLayoutType.FIXED,
    borders: o.borders === "none" ? noBorders : gridBorders,
  });
}

function scaled(img: { width: number; height: number }, maxW: number, maxH: number) {
  const k = Math.min(maxW / img.width, maxH / img.height, 1);
  return { width: Math.max(1, Math.round(img.width * k)), height: Math.max(1, Math.round(img.height * k)) };
}

/** Renders the snapshot as a .docx buffer (ZIP container). */
export async function renderDocumentDocx(s: DocumentSnapshot, o: DocxRenderOptions): Promise<Buffer> {
  const brand = (s.org.branded ? s.org.brandColor : "#1F3A5F").replace("#", "").toUpperCase();
  const nums = photoNumbers(s);
  const photoById = new Map(s.photos.map((p) => [p.id, p]));
  const allBlocks = s.sections.flatMap((x) => x.blocks);
  const pricingCurrency = allBlocks.find((b): b is Extract<SnapshotBlock, { type: "pricing" }> => b.type === "pricing")?.pricing.currency ?? "USD";
  const scopeShowsAmounts = allBlocks.some((b) => b.type === "scope" && b.showPricing);
  const body: (Paragraph | Table)[] = [];

  /* ── Header block ── */
  const logo = s.org.branded ? o.images.get(LOGO) : undefined;
  const orgLines = [
    s.org.legalName && s.org.legalName !== s.org.name ? s.org.legalName : null,
    ...s.org.addressLines,
    [s.org.phone, s.org.email].filter(Boolean).join(" · ") || null,
    s.org.website,
    s.org.licenseText,
  ].filter((x): x is string => !!x);
  const brandCell: Paragraph[] = logo
    ? [new Paragraph({ children: [new ImageRun({ type: "png", data: logo.buf, transformation: scaled(logo, 220, 56) })] })]
    : o.images.get(MARK)
      ? [
          new Paragraph({
            children: [
              new ImageRun({ type: "png", data: o.images.get(MARK)!.buf, transformation: { width: 34, height: 34 } }),
              new TextRun({ text: `  ${s.org.name}`, bold: true, size: 30, color: s.org.branded ? brand : undefined }),
            ],
          }),
        ]
      : [para(s.org.name, { bold: true, size: 30, color: s.org.branded ? brand : undefined, after: 0 })];
  body.push(
    table(
      [{ header: "", w: 0.5 }, { header: "", w: 0.5, align: "right" }],
      [[brandCell, orgLines.map((l) => para(l, { size: 16, color: MUTED, after: 0, align: AlignmentType.RIGHT }))]],
      { header: false, borders: "none" },
    ),
  );

  /* ── Title block ── */
  body.push(
    para(s.kindLabel.toUpperCase(), { bold: true, size: 17, color: brand, before: 240, after: 40 }),
    new Paragraph({ children: runs(s.title, { bold: true, size: 40 }), spacing: { after: 200 } }),
  );
  const statusText = o.status === "approved" ? "Approved" : o.status === "superseded" ? "Superseded" : "Draft — not approved";
  const kv = (label: string, value: string) => [para(label.toUpperCase(), { size: 14, color: MUTED, after: 20, bold: true }), para(value, { size: 19, after: 0 })];
  body.push(
    table(
      [{ header: "", w: 0.25 }, { header: "", w: 0.25 }, { header: "", w: 0.25 }, { header: "", w: 0.25 }],
      [[kv("Document no.", s.number), kv("Revision", s.revisionCode), kv("Date", fmtDate(s.generatedAt)), kv("Status", statusText)]],
      { header: false, borders: "none" },
    ),
  );
  const party = (label: string, lines: (string | null | undefined)[]) => [
    para(label.toUpperCase(), { size: 14, color: MUTED, after: 20, bold: true }),
    ...lines.filter((l): l is string => !!l && !!l.trim()).map((l) => para(l, { size: 19, after: 0 })),
  ];
  const propLines = s.property
    ? [...(s.property.addressLines.some((l) => l.trim().toLowerCase() === s.property!.name.trim().toLowerCase()) ? [] : [s.property.name]), ...s.property.addressLines]
    : [];
  body.push(
    new Paragraph({ spacing: { after: 80 } }),
    table(
      [{ header: "", w: 1 / 3 }, { header: "", w: 1 / 3 }, { header: "", w: 1 / 3 }],
      [[
        party("Prepared for", s.customer ? [s.customer.name, s.customer.company, ...s.customer.addressLines, s.customer.email, s.customer.phone] : ["—"]),
        party("Property / project", [...propLines, `${s.project.name} (${s.project.referenceNumber})`]),
        party("Prepared by", [s.org.name, s.preparedBy]),
      ]],
      { header: false, borders: "grid" },
    ),
  );
  if (o.status === "draft") body.push(notice("DRAFT — not approved for delivery. Content may change before approval."));
  if (o.status === "superseded") body.push(notice("SUPERSEDED — a newer approved revision of this document exists."));

  /* ── Blocks ── */
  const photoCell = (p: SnapshotPhoto, maxW: number, maxH: number): Paragraph[] => {
    const img = o.images.get(p.key);
    const out: Paragraph[] = [];
    if (img) out.push(new Paragraph({ children: [new ImageRun({ type: "jpg", data: img.buf, transformation: scaled(img, maxW, maxH) })], spacing: { after: 40 } }));
    else out.push(para("[Photo not available]", { italics: true, color: MUTED, size: 17 }));
    out.push(para(photoMetaLine(p, nums.get(p.id)) + (p.annotated ? " · annotated" : ""), { size: 15, color: MUTED, after: 20 }));
    if (p.caption) out.push(para(p.caption, { size: 17, after: 20 }));
    for (const line of legendLines(p.markup)) out.push(para(line, { size: 15, after: 10 }));
    if (p.confirmedDescription) out.push(para(p.confirmedDescription, { size: 16, color: MUTED, after: 20 }));
    return out;
  };
  const photosBlock = (ids: string[], size: string, title: string | null) => {
    if (title) body.push(subHeading(title));
    const list = ids.map((id) => photoById.get(id)).filter((p): p is SnapshotPhoto => !!p);
    if (size === "large") {
      for (const p of list) body.push(table([{ header: "", w: 1 }], [[photoCell(p, CONTENT_PX - 20, 460)]], { header: false, borders: "none" }));
      return;
    }
    const rows: CellContent[][] = [];
    for (let i = 0; i < list.length; i += 2) rows.push([photoCell(list[i], CONTENT_PX / 2 - 20, 240), list[i + 1] ? photoCell(list[i + 1], CONTENT_PX / 2 - 20, 240) : []]);
    body.push(table([{ header: "", w: 0.5 }, { header: "", w: 0.5 }], rows, { header: false, borders: "none" }));
  };
  const scopeTable = (groups: SnapshotScopeGroup[], showPricing: boolean, showTrace: boolean, showQty: boolean) => {
    const cols: Col[] = [{ header: "Ref", w: 0.07 }];
    const fixed = 0.07 + 0.2 + (showQty ? 0.15 : 0) + (showPricing ? 0.13 : 0);
    cols.push({ header: "Work", w: 1 - fixed }, { header: s.options.organizeBy === "area" ? "Trade" : "Location / trade", w: 0.2 });
    if (showQty) cols.push({ header: "Quantity", w: 0.15, align: "right" });
    if (showPricing) cols.push({ header: "Amount", w: 0.13, align: "right" });
    for (const g of groups) {
      const rows = g.items.map((i) => {
        const work: Paragraph[] = [para(i.proposedAction, { bold: true, size: 19, after: 20 })];
        const meta = [i.category ? (CATEGORY_LABELS[i.category] ?? i.category) : null, i.priority !== "normal" ? `${PRIORITY_LABELS[i.priority] ?? i.priority} priority` : null].filter(Boolean).join(" · ");
        if (meta) work.push(para(meta, { size: 15, color: MUTED, after: 20 }));
        for (const d of scopeItemDetails(i, showTrace, nums))
          work.push(new Paragraph({ children: [...runs(`${d.label}: `, { bold: true, size: 16, color: d.tone === "warning" ? WARN : d.tone === "muted" ? MUTED : undefined }), ...runs(d.value, { size: 16, color: d.tone === "warning" ? WARN : d.tone === "muted" ? MUTED : undefined })], spacing: { after: 20 } }));
        const where = [i.location, i.tradeLabel].filter(Boolean).join(" · ");
        const row: CellContent[] = [i.ref, work, where];
        if (showQty) {
          const q = itemQuantityText(i);
          row.push([new Paragraph({ children: runs(q, { size: 19, color: i.quantityMarker && i.quantityMarker !== "≈" ? WARN : undefined }), alignment: AlignmentType.RIGHT })]);
        }
        if (showPricing) row.push(i.lineTotal ? money(i.lineTotal, pricingCurrency) : "—");
        return row;
      });
      body.push(table(cols, rows, { band: `${g.label} (${g.items.length})` }), new Paragraph({ spacing: { after: 120 } }));
    }
  };
  const pricingBlock = (p: SnapshotPricing) => {
    if (!scopeShowsAmounts)
      body.push(
        table(
          [{ header: "Ref", w: 0.08 }, { header: "Description", w: 0.54 }, { header: "Quantity", w: 0.2, align: "right" }, { header: "Amount", w: 0.18, align: "right" }],
          p.lines.map((l) => [l.ref, [para(l.description, { size: 19, after: 0 }), ...(l.location ? [para(l.location, { size: 15, color: MUTED, after: 0 })] : [])], quantityText(l.quantity, l.unitLabel, l.quantityMarker), money(l.total, p.currency)]),
        ),
      );
    const rows: [string, string][] = [["Subtotal", money(p.subtotal, p.currency)]];
    if (p.discountLabel && p.discount !== "0.00") rows.push([p.discountLabel, `−${money(p.discount, p.currency)}`]);
    if (p.tax !== "0.00" || p.taxRatePct !== "0") rows.push([`Tax (${p.taxRatePct}%)`, money(p.tax, p.currency)]);
    rows.push(["Total", money(p.total, p.currency)]);
    body.push(
      table(
        [{ header: "", w: 0.6 }, { header: "", w: 0.22 }, { header: "", w: 0.18, align: "right" }],
        rows.map(([l, v], i) => {
          const strong = i === rows.length - 1;
          return ["", [para(l, { bold: strong, after: 0, color: strong ? undefined : MUTED })], [para(v, { bold: strong, after: 0, align: AlignmentType.RIGHT })]];
        }),
        { header: false, borders: "none" },
      ),
    );
    const notes = [...p.assumptions];
    const validity = pricingValidityNote(s.kind, p.validDays);
    if (validity) notes.push(validity);
    if (p.notes) notes.push(p.notes);
    if (notes.length) body.push(subHeading("Calculation notes"), ...bullets(notes));
  };
  const block = (b: SnapshotBlock) => {
    switch (b.type) {
      case "heading":
        body.push(subHeading(b.text));
        break;
      case "paragraph":
        body.push(b.tone === "notice" ? notice(b.text) : para(b.text, { color: b.tone === "muted" ? MUTED : undefined, italics: b.tone === "muted" }));
        break;
      case "keyValues":
        body.push(table([{ header: "", w: 0.35 }, { header: "", w: 0.65 }], b.items.map((kv) => [[para(kv.label, { color: MUTED, after: 0 })], [para(kv.value, { after: 0 })]]), { header: false }));
        break;
      case "list":
        if (b.title) body.push(subHeading(b.title));
        body.push(...bullets(b.items));
        break;
      case "scope":
        scopeTable(b.groups, b.showPricing, b.showTrace, b.showQuantities !== false);
        break;
      case "observations":
        for (const g of b.groups)
          body.push(
            table(
              [{ header: "#", w: 0.06 }, { header: "Observation", w: 0.6 }, { header: "Type", w: 0.2 }, { header: "Photos", w: 0.14 }],
              g.items.map((ob, i) => [
                String(i + 1),
                [para(ob.text, { size: 19, after: 20 }), para([ob.trade, fmtDate(ob.recordedAt), ob.source === "voice" ? "voice note (verbatim)" : null].filter(Boolean).join(" · "), { size: 15, color: MUTED, after: 0 })],
                [para(ob.kindLabel, { size: 18, after: 0 }), ...(ob.severity ? [para(SEVERITY_LABELS[ob.severity] ?? ob.severity, { size: 16, color: ob.severity === "major" ? DANGER : MUTED, after: 0 })] : [])],
                photoRefText(ob.photoIds, nums).replace(/^Photos? /, ""),
              ]),
              { band: g.label },
            ),
            new Paragraph({ spacing: { after: 120 } }),
          );
        break;
      case "punch":
        body.push(
          table(
            [{ header: "#", w: 0.06 }, { header: "Item", w: 0.46 }, { header: "Area", w: 0.18 }, { header: "Status", w: 0.14 }, { header: "Assignee / due", w: 0.16 }],
            b.items.map((p) => [
              p.ref,
              [
                para(p.title, { bold: true, size: 19, after: 20 }),
                ...(p.description ? [para(p.description, { size: 17, after: 20 })] : []),
                ...([p.trade, p.priority !== "normal" ? `${PRIORITY_LABELS[p.priority] ?? p.priority} priority` : null, photoRefText(p.photoIds, nums) || null].filter(Boolean).length
                  ? [para([p.trade, p.priority !== "normal" ? `${PRIORITY_LABELS[p.priority] ?? p.priority} priority` : null, photoRefText(p.photoIds, nums) || null].filter(Boolean).join(" · "), { size: 15, color: MUTED, after: 0 })]
                  : []),
              ],
              p.areaName ?? "—",
              PUNCH_STATUS_LABELS[p.status] ?? p.status,
              [p.assignee, p.dueDate ? `Due ${fmtDate(p.dueDate)}` : null].filter(Boolean).join("\n") || "—",
            ]),
          ),
        );
        break;
      case "changeOrder": {
        const items: [string, string][] = [["Change order", `#${b.number} — ${b.title}`]];
        if (b.reasonLabel) items.push(["Reason", b.reasonDetail ? `${b.reasonLabel} — ${b.reasonDetail}` : b.reasonLabel]);
        if (b.description) items.push(["Description", b.description]);
        if (b.scheduleImpactDays !== null) items.push(["Schedule impact", `${b.scheduleImpactDays} day${b.scheduleImpactDays === 1 ? "" : "s"}`]);
        body.push(table([{ header: "", w: 0.3 }, { header: "", w: 0.7 }], items.map(([l, v]) => [[para(l, { color: MUTED, after: 0 })], [para(v, { after: 0 })]]), { header: false }));
        break;
      }
      case "photos":
        photosBlock(b.photoIds, b.size, b.title);
        break;
      case "beforeAfter":
        for (const pair of b.pairs) {
          const bp = photoById.get(pair.beforeId);
          const ap = photoById.get(pair.afterId);
          if (pair.areaName) body.push(subHeading(pair.areaName));
          body.push(
            table(
              [{ header: "Before", w: 0.5 }, { header: "After", w: 0.5 }],
              [[bp ? photoCell(bp, CONTENT_PX / 2 - 20, 260) : [], ap ? photoCell(ap, CONTENT_PX / 2 - 20, 260) : []]],
              { borders: "none" },
            ),
          );
        }
        break;
      case "pricing":
        pricingBlock(b.pricing);
        break;
    }
  };
  for (const sec of s.sections) {
    body.push(heading(sec.title, brand));
    for (const b of sec.blocks) block(b);
  }

  /* ── Closing sections ── */
  if (s.generalExclusions.length) body.push(heading("General exclusions", brand), ...bullets(s.generalExclusions));
  if (s.generalAssumptions.length) body.push(heading("General assumptions", brand), ...bullets(s.generalAssumptions));
  body.push(heading("Limitations", brand), ...bullets(s.limitations), notice(s.disclaimer));
  if (s.photos.length) body.push(para(s.evidenceNote, { color: MUTED, size: 17 }));

  body.push(
    heading("Acknowledgment of review", brand),
    para(s.acknowledgmentStatement, { after: 360 }),
    table(
      [{ header: "", w: 0.48 }, { header: "", w: 0.04 }, { header: "", w: 0.48 }],
      [[[para(" ", { after: 360 })], "", [para(" ", { after: 360 })]], ["Name", "", "Date"]],
      { header: false, borders: "grid" },
    ),
    para("This is an acknowledgment of review, not a certified signature. It does not by itself create a contract or accept any price.", { size: 16, color: MUTED, before: 120 }),
    para(`${s.revisionCode} · Integrity ${o.snapshotSha256.slice(0, 12)}`, { size: 15, color: MUTED, before: 240 }),
  );

  /* ── Header / footer ── */
  const footerLeft = s.org.branded && s.org.footer ? s.org.footer : s.org.name;
  const draftLabel = o.status === "draft" ? "DRAFT — not approved for delivery" : o.status === "superseded" ? "SUPERSEDED" : null;
  const header = new Header({
    children: [
      new Paragraph({
        children: [
          ...runs(`${s.org.name}  ·  ${s.title}`, { size: 15, color: MUTED }),
          ...(draftLabel ? runs(`   ${draftLabel}`, { size: 15, bold: true, color: DANGER }) : []),
        ],
      }),
    ],
  });
  const footer = new Footer({
    children: [
      new Paragraph({
        children: [
          ...runs(`${footerLeft}  ·  ${s.revisionCode}  ·  Page `, { size: 15, color: MUTED }),
          new TextRun({ children: [PageNumber.CURRENT], size: 15, color: MUTED }),
          ...runs(" of ", { size: 15, color: MUTED }),
          new TextRun({ children: [PageNumber.TOTAL_PAGES], size: 15, color: MUTED }),
        ],
      }),
      ...((s.org.poweredBy ?? !s.org.branded) ? [para("Prepared with PAPORWERK Scope", { size: 13, color: "84929C", after: 0 })] : []),
    ],
  });

  const doc = new Document({
    title: clean(`${s.title} — ${s.revisionCode}`),
    creator: clean(s.org.name),
    description: clean(`${s.kindLabel} ${s.revisionCode}`),
    styles: { default: { document: { run: { font: "Arial", size: 20 }, paragraph: { spacing: { line: 264 } } } } },
    sections: [
      {
        properties: { page: { size: { width: 12240, height: 15840 }, margin: { top: 1080, bottom: 1080, left: 1080, right: 1080, header: 540, footer: 540 } } },
        headers: { default: header },
        footers: { default: footer },
        children: body,
      },
    ],
  });
  return Packer.toBuffer(doc);
}
