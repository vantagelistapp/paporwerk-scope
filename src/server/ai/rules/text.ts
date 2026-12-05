/**
 * Tokenizer and small text helpers for the deterministic rules engine.
 * Pure functions only. Every token keeps ABSOLUTE character offsets into the
 * original input so that extracted spans always index the original text.
 */

export interface Tok {
  /** original text */
  t: string;
  /** lowercase, curly apostrophes normalized, trailing apostrophe removed */
  l: string;
  s: number;
  e: number;
  k: "w" | "n" | "p";
}

const TOKEN_RE = /[A-Za-z]+(?:['’][A-Za-z]+)*['’]?|\d+(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?(?:\/\d+)?|\S/g;

export function tokenize(text: string, start = 0, end = text.length): Tok[] {
  const out: Tok[] = [];
  const slice = text.slice(start, end);
  TOKEN_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = TOKEN_RE.exec(slice))) {
    const t = m[0];
    const k: Tok["k"] = /^[A-Za-z]/.test(t) ? "w" : /^\d/.test(t) ? "n" : "p";
    const l = t.toLowerCase().replace(/’/g, "'").replace(/([a-z])'$/, "$1");
    out.push({ t, l, s: start + m.index, e: start + m.index + t.length, k });
  }
  return out;
}

/** Rebuild readable text from (possibly non-contiguous) tokens, keeping original adjacency. */
export function joinToks(toks: { t: string; s: number; e: number }[]): string {
  let out = "";
  for (let i = 0; i < toks.length; i++) {
    const a = toks[i - 1];
    const b = toks[i];
    if (i > 0) {
      const adjacent = a.e === b.s;
      const closing = /^[,.;:!?)%]$/.test(b.t);
      if (!adjacent && !closing) out += " ";
    }
    out += b.t;
  }
  return out;
}

export function singular(w: string): string {
  if (w.length <= 3) return w;
  const irregular: Record<string, string> = { mice: "mouse", shelves: "shelf", leaves: "leaf", knives: "knife", people: "person", feet: "foot", geese: "goose", stairs: "stairs", series: "series", glasses: "glass", gas: "gas", blinds: "blind", louvres: "louvre" };
  if (irregular[w]) return irregular[w];
  if (/ies$/.test(w)) return w.slice(0, -3) + "y";
  if (/(ches|shes|sses|xes|zes)$/.test(w)) return w.slice(0, -2);
  if (/(ss|us|is|ous)$/.test(w)) return w;
  if (w.endsWith("s") && !w.endsWith("'s")) return w.slice(0, -1);
  return w;
}

export function isPluralWord(w: string): boolean {
  return singular(w) !== w && !/'s$/.test(w);
}

export function capitalize(s: string): string {
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : s;
}

/** Trim whitespace and punctuation from a [s,e) span of the original text. */
export function trimSpan(text: string, s: number, e: number, trimChars = /[\s,.;:!?\-–—"'“”]/): { s: number; e: number } {
  while (s < e && trimChars.test(text[s])) s++;
  while (e > s && trimChars.test(text[e - 1])) e--;
  // don't strip a closing inch/foot mark that belongs to a measurement (12'6")
  if (e < text.length && /["'”″′]/.test(text[e]) && /\d/.test(text[e - 1] ?? "")) e++;
  return { s, e };
}

/** Match a token-sequence phrase (array of lowercase words) at index i. Returns end index or -1. */
export function matchSeq(toks: Tok[], i: number, seq: readonly string[], key: (t: Tok) => string = (t) => t.l): number {
  if (i + seq.length > toks.length) return -1;
  for (let k = 0; k < seq.length; k++) if (key(toks[i + k]) !== seq[k]) return -1;
  return i + seq.length;
}

export const DETERMINERS = new Set(["the", "a", "an", "some", "their", "our", "my", "your", "his", "her", "its", "that", "this", "these", "those", "any", "both"]);
export const PREPOSITIONS = new Set(["in", "on", "at", "under", "behind", "near", "above", "below", "beneath", "around", "inside", "outside", "along", "by", "next", "between", "over", "from", "for", "to", "with", "within", "into", "across", "underneath", "against", "off", "of", "throughout", "through"]);
export const PRONOUNS = new Set(["it", "them", "they", "it's", "its", "that", "this", "those", "these"]);
