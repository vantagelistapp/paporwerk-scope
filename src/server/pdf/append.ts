/**
 * Appends the pages of one PDF to another as an INCREMENTAL UPDATE: the original file's bytes are
 * kept verbatim as a prefix of the result (so its SHA-256 can still be verified by truncating the
 * signed file at `originalLength`), and new objects + a new xref section are written after it.
 *
 * Supports classic (non-stream) cross-reference tables as written by pdfkit, which is what this app
 * produces for every document. Throws on anything else; callers fall back to re-rendering with pdfkit.
 */

interface Xref {
  offsets: Map<number, number>;
  trailer: string;
}

const enc = (b: Buffer) => b.toString("latin1");

function lastStartXref(s: string): number {
  const m = /startxref\s+(\d+)\s+%%EOF\s*$/.exec(s.slice(-1024));
  if (!m) throw new Error("PDF: startxref not found");
  return Number(m[1]);
}

function readXref(s: string, at: number, seen = new Set<number>()): Xref {
  if (seen.has(at)) throw new Error("PDF: xref loop");
  seen.add(at);
  if (s.slice(at, at + 4) !== "xref") throw new Error("PDF: unsupported cross-reference (stream xref)");
  const offsets = new Map<number, number>();
  let pos = at + 4;
  const re = /\s*(\d+) (\d+)\s*\r?\n/y;
  for (;;) {
    re.lastIndex = pos;
    const h = re.exec(s);
    if (!h) break;
    const start = Number(h[1]);
    const count = Number(h[2]);
    pos = re.lastIndex;
    for (let i = 0; i < count; i++) {
      const line = s.slice(pos, pos + 20);
      const m = /^(\d{10}) (\d{5}) ([nf])/.exec(line);
      if (!m) throw new Error("PDF: bad xref entry");
      if (m[3] === "n") offsets.set(start + i, Number(m[1]));
      pos += 20;
    }
  }
  const t = s.indexOf("trailer", pos);
  if (t < 0) throw new Error("PDF: trailer not found");
  const end = s.indexOf("startxref", t);
  const trailer = s.slice(t + 7, end < 0 ? undefined : end);
  const prev = /\/Prev\s+(\d+)/.exec(trailer);
  if (prev) {
    const older = readXref(s, Number(prev[1]), seen);
    for (const [k, v] of older.offsets) if (!offsets.has(k)) offsets.set(k, v);
  }
  return { offsets, trailer };
}

function objectText(s: string, xref: Xref, num: number): string {
  const off = xref.offsets.get(num);
  if (off === undefined) throw new Error(`PDF: object ${num} missing`);
  const end = s.indexOf("endobj", off);
  if (end < 0) throw new Error(`PDF: object ${num} unterminated`);
  return s.slice(off, end);
}

const ref = (dict: string, key: string): number => {
  const m = new RegExp(`/${key}\\s+(\\d+)\\s+0\\s+R`).exec(dict);
  if (!m) throw new Error(`PDF: /${key} not found`);
  return Number(m[1]);
};

function pageRefs(s: string, xref: Xref, pagesNum: number): number[] {
  const pages = objectText(s, xref, pagesNum);
  const kids = /\/Kids\s*\[([^\]]*)\]/.exec(pages);
  if (!kids) throw new Error("PDF: /Kids not found");
  const out: number[] = [];
  for (const m of kids[1].matchAll(/(\d+)\s+0\s+R/g)) {
    const n = Number(m[1]);
    const body = objectText(s, xref, n);
    if (/\/Type\s*\/Pages\b/.test(body)) out.push(...pageRefs(s, xref, n));
    else out.push(n);
  }
  return out;
}

/** Number of pages in a (pdfkit-style) PDF. */
export function pdfPageCount(pdf: Buffer): number {
  const s = enc(pdf);
  const xref = readXref(s, lastStartXref(s));
  const root = ref(xref.trailer, "Root");
  return pageRefs(s, xref, ref(objectText(s, xref, root), "Pages")).length;
}

export function appendPdfPages(base: Buffer, extra: Buffer): { pdf: Buffer; originalLength: number; addedPages: number; basePages: number } {
  const bs = enc(base);
  const es = enc(extra);
  const bx = readXref(bs, lastStartXref(bs));
  const ex = readXref(es, lastStartXref(es));

  const baseSize = Number(/\/Size\s+(\d+)/.exec(bx.trailer)?.[1] ?? NaN);
  const extraSize = Number(/\/Size\s+(\d+)/.exec(ex.trailer)?.[1] ?? NaN);
  if (!Number.isFinite(baseSize) || !Number.isFinite(extraSize)) throw new Error("PDF: /Size missing");
  const baseRoot = ref(bx.trailer, "Root");
  const basePagesNum = ref(objectText(bs, bx, baseRoot), "Pages");
  const basePagesText = objectText(bs, bx, basePagesNum);
  const basePageList = pageRefs(bs, bx, basePagesNum);
  const directKids = [...(/\/Kids\s*\[([^\]]*)\]/.exec(basePagesText)?.[1] ?? "").matchAll(/\d+\s+0\s+R/g)].length;
  if (directKids !== basePageList.length) throw new Error("PDF: nested page tree not supported");

  const extraRoot = ref(ex.trailer, "Root");
  const extraPages = pageRefs(es, ex, ref(objectText(es, ex, extraRoot), "Pages"));
  if (!extraPages.length) throw new Error("PDF: nothing to append");

  const shift = baseSize - 1; // extra obj k (k ≥ 1) → k + shift
  const renum = (txt: string) => txt.replace(/(\d+)(\s+)0(\s+)R\b/g, (_m, n: string, a: string, b: string) => `${Number(n) + shift}${a}0${b}R`);
  const extraPageSet = new Set(extraPages);

  const chunks: string[] = [];
  let cursor = base.length;
  const push = (txt: string) => {
    chunks.push(txt);
    cursor += Buffer.byteLength(txt, "latin1");
  };
  if (!bs.endsWith("\n")) push("\n");

  const newOffsets = new Map<number, number>();
  const sortedExtra = [...ex.offsets.entries()].sort((a, b) => a[1] - b[1]);
  const extraXrefAt = lastStartXref(es);
  for (let i = 0; i < sortedExtra.length; i++) {
    const [num, off] = sortedExtra[i];
    const nextOff = i + 1 < sortedExtra.length ? sortedExtra[i + 1][1] : extraXrefAt;
    let raw = es.slice(off, nextOff);
    const endObj = raw.lastIndexOf("endobj");
    if (endObj < 0) throw new Error("PDF: object without endobj");
    raw = raw.slice(0, endObj + 6);
    const header = /^(\d+)\s+0\s+obj/.exec(raw);
    if (!header || Number(header[1]) !== num) throw new Error("PDF: object header mismatch");
    const streamAt = raw.search(/stream\r?\n/);
    let dict = streamAt >= 0 ? raw.slice(header[0].length, streamAt) : raw.slice(header[0].length);
    const rest = streamAt >= 0 ? raw.slice(streamAt) : "";
    dict = renum(dict);
    if (extraPageSet.has(num)) dict = dict.replace(/\/Parent\s+\d+\s+0\s+R/, `/Parent ${basePagesNum} 0 R`);
    newOffsets.set(num + shift, cursor);
    push(`${num + shift} 0 obj${dict}${rest}\n`);
  }

  // New version of the base page tree root with the appended pages.
  const kids = [...basePageList, ...extraPages.map((n) => n + shift)].map((n) => `${n} 0 R`).join(" ");
  const total = basePageList.length + extraPages.length;
  let pagesBody = basePagesText.replace(/^\d+\s+0\s+obj/, "");
  pagesBody = pagesBody.replace(/\/Kids\s*\[[^\]]*\]/, `/Kids [${kids}]`).replace(/\/Count\s+\d+/, `/Count ${total}`);
  newOffsets.set(basePagesNum, cursor);
  push(`${basePagesNum} 0 obj${pagesBody}endobj\n`);

  // Cross-reference section: contiguous runs.
  const nums = [...newOffsets.keys()].sort((a, b) => a - b);
  const xrefAt = cursor;
  let x = "xref\n";
  for (let i = 0; i < nums.length; ) {
    let j = i;
    while (j + 1 < nums.length && nums[j + 1] === nums[j] + 1) j++;
    x += `${nums[i]} ${j - i + 1}\n`;
    for (let k = i; k <= j; k++) x += `${String(newOffsets.get(nums[k])).padStart(10, "0")} 00000 n \n`;
    i = j + 1;
  }
  const info = /\/Info\s+\d+\s+0\s+R/.exec(bx.trailer)?.[0] ?? "";
  const id = /\/ID\s*\[[^\]]*\]/.exec(bx.trailer)?.[0] ?? "";
  const size = baseSize + extraSize - 1;
  x += `trailer\n<<\n/Size ${size}\n/Root ${baseRoot} 0 R\n${info ? `${info}\n` : ""}${id ? `${id}\n` : ""}/Prev ${lastStartXref(bs)}\n>>\nstartxref\n${xrefAt}\n%%EOF\n`;
  push(x);

  return { pdf: Buffer.concat([base, Buffer.from(chunks.join(""), "latin1")]), originalLength: base.length, addedPages: extraPages.length, basePages: basePageList.length };
}
