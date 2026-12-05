/**
 * Clause segmentation over the ORIGINAL text. Produces [s,e) spans that index the
 * input exactly. Splits on sentences, newlines, ":" headers, ";", commas, spaced
 * dashes, and on conjunctions ("and", "then", "also", "because") when the right-hand
 * side starts a new clause (decided by a caller-provided predicate).
 */
import { tokenize, trimSpan, type Tok } from "./text";

export interface Span {
  s: number;
  e: number;
}
export interface Sentence extends Span {
  /** ended with ":" — this sentence is a header for what follows ("upstairs hall bath:") */
  colon: boolean;
}
export interface Piece extends Span {
  sentence: number;
  /** index of the piece within its sentence (0 = first) */
  pos: number;
  /** sentence ended with ":" */
  colon: boolean;
  relation: "because" | null;
}

const ABBREV = new Set(["sq", "ft", "approx", "lin", "no", "st", "dr", "mr", "mrs", "ms", "etc", "vs", "cu", "yd", "yds", "hr", "hrs", "gal", "ea", "pcs", "est", "e.g", "i.e", "apt", "bldg", "ave", "rd", "blvd", "lf", "sf"]);

export function splitSentences(text: string): Sentence[] {
  const out: Sentence[] = [];
  const re = /([.!?]+)(?=\s|$)|(:)(?=\s|$)|(\n+)/g;
  let start = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    if (m[1]) {
      // abbreviation followed by lowercase/digit: "12 sq. ft. of tile"
      const before = text.slice(start, m.index).match(/([A-Za-z.]+)$/)?.[1]?.toLowerCase();
      const after = text.slice(m.index + m[0].length).match(/^\s*(\S)/)?.[1] ?? "";
      if (m[1] === "." && before && ABBREV.has(before.replace(/\.$/, "")) && /[a-z0-9]/.test(after)) continue;
    }
    const end = m.index + (m[2] ? 0 : m[3] ? 0 : m[0].length);
    const t = trimSpan(text, start, end);
    if (t.e > t.s) out.push({ ...t, colon: !!m[2] });
    start = m.index + m[0].length;
  }
  const t = trimSpan(text, start, text.length);
  if (t.e > t.s) out.push({ ...t, colon: false });
  return out;
}

/** Split a sentence on ";", "," (not thousands separators) and spaced dashes. */
export function splitPieces(text: string, sent: Sentence, sentenceIdx: number): Piece[] {
  const out: Piece[] = [];
  const seg = text.slice(sent.s, sent.e);
  const re = /,(?!\d{3}(?!\d))|;|\s[-–—]{1,2}\s|—|–/g;
  let start = 0;
  let m: RegExpExecArray | null;
  const push = (a: number, b: number) => {
    const t = trimSpan(text, sent.s + a, sent.s + b);
    if (t.e > t.s) out.push({ ...t, sentence: sentenceIdx, pos: out.length, colon: sent.colon, relation: null });
  };
  while ((m = re.exec(seg))) {
    push(start, m.index);
    start = m.index + m[0].length;
  }
  push(start, seg.length);
  return out;
}

const CONJ: string[][] = [["and", "then"], ["and", "also"], ["after", "that"], ["and", "because"], ["because"], ["since"], ["cause"], ["and"], ["then"], ["also"], ["plus"], ["but"], ["so"], ["&"], ["while"], ["whereas"]];

/**
 * Split a piece on conjunctions when `isClauseStart(tokens, index)` says the right side
 * begins a new clause and the left side has content of its own.
 */
export function splitConjunctions(
  text: string,
  piece: Piece,
  isClauseStart: (toks: Tok[], i: number) => boolean,
  leftIsClause: (toks: Tok[], from: number, to: number) => boolean,
  leftStartsWithVerb: (toks: Tok[], from: number, to: number) => boolean = () => true,
): Piece[] {
  const toks = tokenize(text, piece.s, piece.e);
  const cuts: { at: number; resume: number; relation: "because" | null }[] = [];
  let leftFrom = 0;
  for (let i = 1; i < toks.length; i++) {
    for (const seq of CONJ) {
      let ok = true;
      for (let k = 0; k < seq.length; k++) if (toks[i + k]?.l !== seq[k]) ok = false;
      if (!ok) continue;
      const resume = i + seq.length;
      if (resume >= toks.length) break;
      const relation = seq.includes("because") || seq[0] === "since" || seq[0] === "cause" ? "because" : null;
      const rightClause = relation || isClauseStart(toks, resume);
      // left is a clause of its own, or a list fragment ("..., and faucet and then paint") that will merge back into the previous piece
      const leftOk = leftIsClause(toks, leftFrom, i) || (!relation && !leftStartsWithVerb(toks, leftFrom, i) && i > leftFrom);
      if (rightClause && leftOk) {
        cuts.push({ at: i, resume, relation });
        leftFrom = resume;
        i = resume - 1;
      }
      break;
    }
  }
  if (!cuts.length) return [piece];
  const out: Piece[] = [];
  let s = piece.s;
  let rel: "because" | null = piece.relation;
  for (const c of cuts) {
    const t = trimSpan(text, s, toks[c.at].s);
    if (t.e > t.s) out.push({ ...piece, ...t, relation: rel });
    s = toks[c.resume].s;
    rel = c.relation;
  }
  const t = trimSpan(text, s, piece.e);
  if (t.e > t.s) out.push({ ...piece, ...t, relation: rel });
  return out.map((p, k) => ({ ...p, pos: piece.pos + (k === 0 ? 0 : 0.5 + k / 100) }));
}
