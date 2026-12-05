/**
 * Number recognition over the ORIGINAL token stream: digits, decimals, thousands
 * separators, fractions ("3/4", "1 1/2", "1-1/2"), number words ("twelve",
 * "twenty-five", "one hundred and twenty"), "a dozen", "half a dozen",
 * "one and a half", "two point five", and "-ish" suffixes.
 * Values are returned as decimal strings (never floats).
 */
import { D } from "@/lib/calc/decimal";
import { SMALL_NUMBERS, TENS } from "./lexicon";
import type { Tok } from "./text";

export interface NumMatch {
  /** decimal string, e.g. "12", "1.5", "0.75" */
  value: string;
  /** token index range [i, j) */
  i: number;
  j: number;
  s: number;
  e: number;
  /** "-ish" / "ish" suffix present */
  ish: boolean;
  /** spelled with digits */
  digits: boolean;
}

type Dec = InstanceType<typeof D>;

export function decStr(d: Dec): string {
  const r = d.toDecimalPlaces(4, D.ROUND_HALF_UP);
  return r.toFixed();
}

function adjacent(a: Tok | undefined, b: Tok | undefined) {
  return !!a && !!b && a.e === b.s;
}

function digitValue(t: string): Dec | null {
  const clean = t.replace(/,/g, "");
  if (/^\d+\/\d+$/.test(clean)) {
    const [a, b] = clean.split("/");
    if (Number(b) === 0) return null;
    return new D(a).div(b);
  }
  if (/^\d+(\.\d+)?$/.test(clean)) return new D(clean);
  return null;
}

function isNumberWord(l: string) {
  return l in SMALL_NUMBERS || l in TENS || l === "hundred" || l === "thousand" || l === "dozen";
}

/** Parse "<fraction words>" after "and": "a half", "a quarter", "three quarters". */
function fractionWords(toks: Tok[], i: number): { v: Dec; j: number } | null {
  const a = toks[i]?.l;
  const b = toks[i + 1]?.l;
  if ((a === "a" || a === "one") && (b === "half")) return { v: new D("0.5"), j: i + 2 };
  if ((a === "a" || a === "one") && (b === "quarter")) return { v: new D("0.25"), j: i + 2 };
  if (a === "three" && (b === "quarters" || b === "quarter")) return { v: new D("0.75"), j: i + 2 };
  if ((a === "a" || a === "one") && b === "third") return null; // non-terminating; don't guess
  return null;
}

export function parseNumber(toks: Tok[], i: number): NumMatch | null {
  const t0 = toks[i];
  if (!t0) return null;
  let value: Dec | null = null;
  let j = i;
  let digits = false;
  let ish = false;

  if (t0.k === "n") {
    // reject things like "2nd" (ordinal) — handled by location code
    if (adjacent(t0, toks[i + 1]) && /^(st|nd|rd|th)$/.test(toks[i + 1].l)) return null;
    value = digitValue(t0.t);
    if (!value) return null;
    digits = true;
    j = i + 1;
    // mixed numbers: "1 1/2", "1-1/2"
    if (!t0.t.includes("/") && !t0.t.includes(".")) {
      const n1 = toks[j];
      if (n1 && n1.k === "n" && n1.t.includes("/") && n1.s - t0.e <= 1) {
        value = value.plus(digitValue(n1.t)!);
        j++;
      } else if (n1 && n1.t === "-" && adjacent(t0, n1) && toks[j + 1]?.k === "n" && toks[j + 1].t.includes("/") && adjacent(n1, toks[j + 1])) {
        value = value.plus(digitValue(toks[j + 1].t)!);
        j += 2;
      }
    }
    if (toks[j] && adjacent(toks[j - 1], toks[j]) && toks[j].l === "ish") {
      ish = true;
      j++;
    } else if (toks[j]?.t === "-" && adjacent(toks[j - 1], toks[j]) && toks[j + 1]?.l === "ish") {
      ish = true;
      j += 2;
    }
  } else if (t0.k === "w") {
    // "half a dozen"
    if (t0.l === "half" && toks[i + 1]?.l === "a" && toks[i + 2]?.l === "dozen") {
      return finish(toks, i, i + 3, new D(6), false, false);
    }
    let k = i;
    let total = new D(0);
    let current = new D(0);
    let consumed = 0;
    let lastKind: "unit" | "tens" | "mult" | null = null;
    // "a dozen", "a hundred"
    if (t0.l === "a" || t0.l === "an") {
      const nx = toks[i + 1]?.l;
      if (nx === "dozen" || nx === "hundred" || nx === "thousand") {
        current = new D(1);
        k = i + 1;
      } else return null;
    }
    while (k < toks.length) {
      const tk = toks[k];
      let l = tk.l;
      let suffixIsh = false;
      if (tk.k === "w" && l.endsWith("ish") && isNumberWord(l.slice(0, -3))) {
        l = l.slice(0, -3);
        suffixIsh = true;
      }
      if (tk.k !== "w") {
        // hyphen inside compound number: twenty-five
        if (tk.t === "-" && lastKind === "tens" && adjacent(toks[k - 1], tk) && toks[k + 1] && toks[k + 1].l in SMALL_NUMBERS && adjacent(tk, toks[k + 1])) {
          k++;
          continue;
        }
        break;
      }
      if (l in SMALL_NUMBERS) {
        if (lastKind === "unit") break; // "one two" is not a number
        if (lastKind === "tens" && SMALL_NUMBERS[l] >= 10) break;
        current = current.plus(SMALL_NUMBERS[l]);
        lastKind = "unit";
      } else if (l in TENS) {
        if (lastKind === "unit" || lastKind === "tens") break;
        current = current.plus(TENS[l]);
        lastKind = "tens";
      } else if (l === "hundred") {
        current = (current.isZero() ? new D(1) : current).times(100);
        lastKind = "mult";
      } else if (l === "thousand") {
        total = total.plus((current.isZero() ? new D(1) : current).times(1000));
        current = new D(0);
        lastKind = "mult";
      } else if (l === "dozen") {
        current = (current.isZero() ? new D(1) : current).times(12);
        lastKind = "mult";
      } else if (l === "and" && lastKind === "mult" && toks[k + 1] && (toks[k + 1].l in SMALL_NUMBERS || toks[k + 1].l in TENS) && !fractionWords(toks, k + 1)) {
        k++;
        continue;
      } else break;
      consumed++;
      k++;
      if (suffixIsh) {
        ish = true;
        break;
      }
    }
    if (!consumed) return null;
    value = total.plus(current);
    j = k;
    // "-ish"
    if (!ish && toks[j]?.t === "-" && adjacent(toks[j - 1], toks[j]) && toks[j + 1]?.l === "ish") {
      ish = true;
      j += 2;
    }
    // "two point five"
    if (!ish && toks[j]?.l === "point" && toks[j + 1] && toks[j + 1].l in SMALL_NUMBERS && SMALL_NUMBERS[toks[j + 1].l] < 10) {
      let frac = "";
      let m = j + 1;
      while (toks[m] && toks[m].l in SMALL_NUMBERS && SMALL_NUMBERS[toks[m].l] < 10) {
        frac += String(SMALL_NUMBERS[toks[m].l]);
        m++;
      }
      value = new D(`${value.toFixed()}.${frac}`);
      j = m;
    }
  } else return null;

  // "and a half", "and a quarter", "and three quarters"
  if (!ish && toks[j]?.l === "and") {
    const fw = fractionWords(toks, j + 1);
    if (fw) {
      value = value!.plus(fw.v);
      j = fw.j;
    }
  }
  return finish(toks, i, j, value!, ish, digits);
}

function finish(toks: Tok[], i: number, j: number, value: Dec, ish: boolean, digits: boolean): NumMatch {
  return { value: decStr(value), i, j, s: toks[i].s, e: toks[j - 1].e, ish, digits };
}
