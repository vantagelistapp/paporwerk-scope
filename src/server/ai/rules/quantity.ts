/**
 * Quantity recognition: number + unit ("12 LF", "approximately twelve feet",
 * "12'6\"", "3 outlets" -> 3 EA), hedges ("about", "-ish", "or so", "I think"),
 * ranges ("10 to 12 feet"), and dimensions ("10 by 12", "two by four" lumber).
 * Never invents a number: only what was literally said is returned.
 */
import type { QuantityStatus } from "@/lib/contracts/domain";
import { D } from "@/lib/calc/decimal";
import { COUNT_GAP_WORDS, COUNT_NOUNS, NON_QUANTITY_FOLLOWERS, POST_HEDGES, PRE_HEDGES, UNIT_PHRASES } from "./lexicon";
import { decStr, parseNumber, type NumMatch } from "./numbers";
import { matchSeq, singular, type Tok } from "./text";

export interface QtyMatch {
  value: string;
  unit: string;
  status: QuantityStatus;
  spokenText: string;
  /** absolute span of spokenText */
  s: number;
  e: number;
  /** token index range [ti, tj) of the whole spoken quantity incl. hedges */
  ti: number;
  tj: number;
  /** token range of number+unit only (without hedges / count noun) */
  numTi: number;
  numTj: number;
  hedged: boolean;
  range: boolean;
  countNoun: string | null;
}

export interface DimMatch {
  s: number;
  e: number;
  text: string;
  lumber: boolean;
  ti: number;
  tj: number;
}

const FEET_MARKS = new Set(["'", "’", "′"]);
const INCH_MARKS = new Set(['"', "”", "″", "“"]);
const LABEL_BEFORE = new Set(["bedroom", "bathroom", "bath", "room", "unit", "suite", "apt", "apartment", "building", "bldg", "floor", "level", "lot", "model", "number", "no", "#", "phase", "stage", "step", "item", "closet", "office", "garage", "stall", "page", "line", "zone", "area", "section", "house", "address", "circuit", "breaker"]);
const LUMBER = new Set(["1x2", "1x3", "1x4", "1x6", "1x8", "1x10", "1x12", "2x2", "2x3", "2x4", "2x6", "2x8", "2x10", "2x12", "4x4", "4x6", "6x6", "4x8", "5/4x6"]);
const RANGE_WORDS = new Set(["to", "-", "or", "through", "–"]);
const HEDGE_GAP = new Set(["it's", "it", "is", "about", "be", "maybe", "like", "around", "roughly", "approximately", "'s", "there's", "there", "are", "we", "have", "got", "need", "probably", "say", ",", "that's", "that", "was", "were", "its", "only", "just", "the", "of", "a", "total"]);

function adjacent(a?: Tok, b?: Tok) {
  return !!a && !!b && a.e === b.s;
}

function matchUnit(toks: Tok[], i: number): { unit: string; j: number } | null {
  let k = i;
  // allow "12-foot", "12-ft"
  if (toks[k]?.t === "-" && adjacent(toks[k - 1], toks[k])) k++;
  for (const up of UNIT_PHRASES) {
    const j = matchSeq(toks, k, up.tokens);
    if (j > 0) {
      // "square" (roofing) must not swallow "square feet" — handled by sort; and "yard" as a location ("front yard") is fine because a number precedes it
      // "in" never treated as inches (preposition) — not in table
      let jj = j;
      // absorb abbreviation dot: "sq. ft." / "ft."
      if (toks[jj]?.t === "." && adjacent(toks[jj - 1], toks[jj]) && /^(ft|sq|yd|yds|hr|hrs|gal|lf|sf|cy|cf|ea|pcs|lin|cu)$/.test(toks[jj - 1].l) && toks[jj + 1] && /^[a-z]/.test(toks[jj + 1].t)) jj++;
      return { unit: up.unit, j: jj };
    }
  }
  return null;
}

function matchCountNoun(toks: Tok[], i: number): { noun: string; j: number } | null {
  for (let k = i; k < Math.min(toks.length, i + 5); k++) {
    const tk = toks[k];
    if (tk.k !== "w") return null;
    const sg = singular(tk.l);
    // two-word nouns like "window well", "grab bar"
    if (COUNT_NOUNS.has(sg)) {
      // prefer a later count noun if the current one is used as a modifier ("3 light switches", "2 smoke detectors")
      const nx = toks[k + 1];
      if (nx && nx.k === "w" && COUNT_NOUNS.has(singular(nx.l)) && adjacent(tk, nx) === false && nx.s - tk.e === 1) {
        return { noun: nx.l, j: k + 2 };
      }
      return { noun: tk.l, j: k + 1 };
    }
    if (NON_QUANTITY_FOLLOWERS.has(tk.l)) return null;
    if (!COUNT_GAP_WORDS.has(tk.l)) return null;
  }
  return null;
}

function findPreHedge(toks: Tok[], i: number, floor: number): number | null {
  const from = Math.max(floor, i - 7);
  for (let p = from; p < i; p++) {
    for (const seq of PRE_HEDGES) {
      const end = matchSeq(toks, p, seq);
      if (end < 0 || end > i) continue;
      let ok = true;
      for (let g = end; g < i; g++) if (!HEDGE_GAP.has(toks[g].l)) ok = false;
      if (ok) return p;
    }
  }
  return null;
}

function matchPostHedge(toks: Tok[], j: number): number {
  for (const seq of POST_HEDGES) {
    let k = j;
    if (toks[k]?.t === "," ) k++;
    if (toks[k]?.t === "-" && seq[0] === "ish") k++;
    const end = matchSeq(toks, k, seq);
    if (end > 0) return end;
  }
  return -1;
}

export function findQuantities(text: string, toks: Tok[]): { quantities: QtyMatch[]; dims: DimMatch[] } {
  const quantities: QtyMatch[] = [];
  const dims: DimMatch[] = [];
  let i = 0;
  let floor = 0;
  while (i < toks.length) {
    const prev = toks[i - 1];
    if (prev && LABEL_BEFORE.has(prev.l) && toks[i].k === "n") {
      i++;
      continue;
    }
    let n: NumMatch | null = parseNumber(toks, i);
    if (!n) {
      i++;
      continue;
    }
    // a lone word number used as a pronoun ("the broken one") is not a quantity — requires unit/count noun below
    const startTok = i;
    let range = false;
    // ranges: "10 to 12 feet", "10-12 feet"
    const rw = toks[n.j];
    if (rw && RANGE_WORDS.has(rw.l)) {
      const n2 = parseNumber(toks, n.j + 1);
      if (n2 && (matchUnit(toks, n2.j) || matchCountNoun(toks, n2.j) || FEET_MARKS.has(toks[n2.j]?.t ?? ""))) {
        range = true;
        n = { ...n2, i: n.i, s: n.s };
      }
    }
    // dimensions: "10 by 12", "2x4", "two by four"
    let dj = n.j;
    const unitAfterFirst = matchUnit(toks, dj);
    if (unitAfterFirst && unitAfterFirst.unit === "lf") dj = unitAfterFirst.j;
    else if (FEET_MARKS.has(toks[dj]?.t ?? "") && adjacent(toks[dj - 1], toks[dj])) dj++;
    const byTok = toks[dj];
    if (byTok && (byTok.l === "by" || byTok.l === "x" || byTok.t === "×")) {
      const n2 = parseNumber(toks, dj + 1);
      if (n2) {
        let end = n2.j;
        const u2 = matchUnit(toks, end);
        if (u2) end = u2.j;
        else if (FEET_MARKS.has(toks[end]?.t ?? "")) end++;
        // chained "by 8"
        if (toks[end] && (toks[end].l === "by" || toks[end].l === "x")) {
          const n3 = parseNumber(toks, end + 1);
          if (n3) {
            end = n3.j;
            const u3 = matchUnit(toks, end);
            if (u3) end = u3.j;
          }
        }
        const key = `${n.value}x${n2.value}`;
        const lumber = LUMBER.has(key) && !unitAfterFirst && !u2;
        const s = toks[startTok].s;
        const e = toks[end - 1].e;
        dims.push({ s, e, text: text.slice(s, e), lumber, ti: startTok, tj: end });
        i = end;
        floor = end;
        continue;
      }
    }

    let unit: string | null = null;
    let value = new D(n.value);
    let endTok = n.j;
    let countNoun: string | null = null;
    // feet/inch marks: 12'6", 12', 6"
    const mark = toks[n.j];
    if (mark && FEET_MARKS.has(mark.t) && adjacent(toks[n.j - 1], mark)) {
      unit = "lf";
      endTok = n.j + 1;
      const inch = parseNumber(toks, endTok);
      if (inch && inch.digits && inch.s - mark.e <= 1) {
        const im = toks[inch.j];
        const doubleApos = im && FEET_MARKS.has(im.t) && FEET_MARKS.has(toks[inch.j + 1]?.t ?? "");
        if (im && (INCH_MARKS.has(im.t) || doubleApos) && adjacent(toks[inch.j - 1], im)) {
          value = value.plus(new D(inch.value).div(12));
          endTok = inch.j + (doubleApos ? 2 : 1);
        } else if (!im || im.k === "p" || /^(of|long|wide|tall|high|run)$/.test(im.l)) {
          value = value.plus(new D(inch.value).div(12));
          endTok = inch.j;
        }
      }
    } else if (mark && INCH_MARKS.has(mark.t) && adjacent(toks[n.j - 1], mark)) {
      unit = "in";
      endTok = n.j + 1;
    } else {
      if (mark && NON_QUANTITY_FOLLOWERS.has(mark.l) && !matchUnit(toks, n.j)) {
        i = n.j;
        continue;
      }
      const um = matchUnit(toks, n.j);
      if (um) {
        unit = um.unit;
        endTok = um.j;
        // "12 feet 6 inches" / "12 foot 6"
        if (unit === "lf") {
          const inch = parseNumber(toks, endTok);
          if (inch) {
            const iu = matchUnit(toks, inch.j);
            if (iu && iu.unit === "in") {
              value = value.plus(new D(inch.value).div(12));
              endTok = iu.j;
            } else if (INCH_MARKS.has(toks[inch.j]?.t ?? "")) {
              value = value.plus(new D(inch.value).div(12));
              endTok = inch.j + 1;
            }
          }
        }
      } else {
        const cn = matchCountNoun(toks, n.j);
        if (cn) {
          unit = "ea";
          countNoun = cn.noun;
          endTok = cn.j;
        }
      }
    }
    if (!unit) {
      i = n.j;
      continue;
    }
    let hedged = n.ish;
    let tj = endTok;
    const post = matchPostHedge(toks, endTok);
    if (post > 0) {
      hedged = true;
      tj = post;
    }
    let ti = startTok;
    const pre = findPreHedge(toks, startTok, floor);
    if (pre !== null) {
      hedged = true;
      ti = pre;
    }
    const s = toks[ti].s;
    const e = toks[tj - 1].e;
    quantities.push({
      value: decStr(value),
      unit,
      status: range ? "needs_verification" : hedged ? "approximate" : "confirmed",
      spokenText: text.slice(s, e),
      s,
      e,
      ti,
      tj,
      numTi: startTok,
      numTj: countNoun ? n.j : endTok,
      hedged: hedged || range,
      range,
      countNoun,
    });
    i = tj;
    floor = tj;
  }
  return { quantities, dims };
}
