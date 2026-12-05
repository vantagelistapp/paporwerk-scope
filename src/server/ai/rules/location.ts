/**
 * Location recognition: known project areas (case-insensitive, fuzzy plural /
 * possessive / bath~bathroom / primary~master) and a room/exterior lexicon with
 * modifiers ("upstairs hall bath", "kids' bathroom") and ordinals ("bedroom 2",
 * "second bedroom" -> "Bedroom 2").
 */
import { ORDINALS, SMALL_NUMBERS } from "./lexicon";
import { capitalize, joinToks, singular, tokenize, type Tok } from "./text";

export interface LocMention {
  ti: number;
  tj: number;
  s: number;
  e: number;
  label: string;
  key: string;
  headKey: string;
  /** only a head word was spoken ("bathroom"), no modifiers */
  bare: boolean;
  /** introduced by a preposition ("in the kitchen") */
  viaPrep: boolean;
  /** token index where the prepositional phrase starts (== ti when not viaPrep) */
  prepTi: number;
  known: boolean;
}

export const ROOM_HEADS = new Set([
  "kitchen", "kitchenette", "bathroom", "bath", "restroom", "washroom", "bedroom", "mudroom", "sunroom", "playroom", "den", "office", "study", "library",
  "laundry", "hallway", "hall", "corridor", "entry", "entryway", "foyer", "vestibule", "landing", "stairway", "staircase", "stairwell", "stairs",
  "basement", "cellar", "attic", "garage", "carport", "closet", "pantry", "loft", "nursery", "porch", "deck", "patio", "balcony", "terrace", "driveway",
  "walkway", "yard", "backyard", "frontyard", "roof", "exterior", "crawlspace", "shed", "workshop", "gym", "breezeway", "lanai", "gazebo", "lobby",
  "ensuite", "suite", "unit", "apartment", "apt", "powder", "toilet room", "wc",
]);
const NEEDS_NUMBER = new Set(["unit", "suite", "apartment", "apt"]);
const ROOM_SUFFIX = new Set(["room", "space", "area"]);
const ROOM_PREFIX = new Set([
  "living", "dining", "family", "laundry", "powder", "great", "bonus", "utility", "mud", "sun", "rec", "recreation", "game", "media", "guest", "play",
  "storage", "mechanical", "furnace", "boiler", "front", "back", "spare", "kids", "kid", "computer", "sitting", "music", "exercise", "craft", "server",
  "break", "conference", "waiting", "common", "pool", "crawl", "eating", "dressing", "changing", "locker", "seating", "bonus", "TV", "tv", "keeping",
  "hearth", "work", "art", "billiard", "theater", "theatre", "fitness", "mail", "trash", "meter", "electrical", "equipment", "copy", "dining",
]);
const MODIFIERS = new Set([
  "master", "primary", "main", "guest", "kids", "kid's", "kids'", "children's", "childrens", "hall", "upstairs", "downstairs", "front", "back", "rear",
  "side", "left", "right", "north", "south", "east", "west", "northeast", "northwest", "southeast", "southwest", "half", "full", "small", "large", "big",
  "little", "upper", "lower", "middle", "basement", "ground", "top", "bottom", "girls", "boys", "girls'", "boys'", "girl's", "boy's", "owner's", "owners",
  "jack", "jill", "en", "walk", "in", "-", "attached", "detached", "finished", "unfinished", "outdoor", "covered", "screened", "secondary", "shared",
  "first", "second", "third", "fourth", "fifth", "floor", "level", "1st", "2nd", "3rd", "4th", "5th", "kitchen", "laundry", "hallway", "garage", "bedroom",
  "pool",
]);
const LOC_PREPS = new Set(["between", "in", "inside", "at", "on", "for", "within", "into", "to", "throughout", "through", "outside", "off", "of", "from"]);
const DETS = new Set(["the", "a", "an", "our", "their", "my", "your", "his", "her", "that", "this", "entire", "whole", "all", "each", "every"]);
const SYNONYMS: Record<string, string> = { bath: "bathroom", primary: "master", br: "bedroom", bdrm: "bedroom", ba: "bathroom", rm: "room", backyard: "back yard", frontyard: "front yard", kid: "kids", "kid's": "kids", "kids'": "kids", "children's": "kids", childrens: "kids", hallway: "hall", entryway: "entry", washroom: "bathroom", restroom: "bathroom", crawlspace: "crawl space", apt: "apartment", stair: "stairs", owner: "master", "owner's": "master", owners: "master", ensuite: "en suite" };

function isHeadTok(t: Tok, prevInSeq: Tok | undefined): boolean {
  const l = t.l;
  if (ROOM_SUFFIX.has(l)) return !!prevInSeq && (ROOM_PREFIX.has(prevInSeq.l) || MODIFIERS.has(prevInSeq.l) || /'s$/.test(prevInSeq.l));
  if (l === "stairs") return true;
  if (l === "powder" || l === "toilet") return false;
  const sg = singular(l);
  return ROOM_HEADS.has(l) || (ROOM_HEADS.has(sg) && sg !== "unit");
}

function numberAfter(toks: Tok[], k: number): { n: string; j: number } | null {
  const t = toks[k];
  if (!t) return null;
  if (t.k === "n" && /^\d+$/.test(t.t)) {
    // "unit 4 b" / "4B"
    const nx = toks[k + 1];
    if (nx && nx.k === "w" && nx.s === t.e && nx.t.length === 1) return { n: t.t + nx.t.toUpperCase(), j: k + 2 };
    return { n: t.t, j: k + 1 };
  }
  if (t.l in SMALL_NUMBERS && SMALL_NUMBERS[t.l] > 0 && SMALL_NUMBERS[t.l] <= 12) return { n: String(SMALL_NUMBERS[t.l]), j: k + 1 };
  if (t.l === "#" || t.l === "number" || t.l === "no") return numberAfter(toks, k + 1);
  return null;
}

function ordinalAt(toks: Tok[], k: number): { n: number; j: number } | null {
  const t = toks[k];
  if (!t) return null;
  if (t.l in ORDINALS) return { n: ORDINALS[t.l], j: k + 1 };
  if (t.k === "n" && /^\d+$/.test(t.t) && toks[k + 1] && toks[k + 1].s === t.e && /^(st|nd|rd|th)$/.test(toks[k + 1].l)) return { n: Number(t.t), j: k + 2 };
  return null;
}

export function normLocKey(s: string): string {
  const toks = tokenize(s).filter((t) => t.k !== "p" || t.t === "#");
  const words: string[] = [];
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    const ord = ordinalAt(toks, i);
    if (ord) {
      words.push(String(ord.n));
      i = ord.j - 1;
      continue;
    }
    let l = t.l;
    if (l === "the" || l === "a" || l === "an" || l === "#" || l === "number" || l === "no") continue;
    if (l in SMALL_NUMBERS) l = String(SMALL_NUMBERS[l]);
    l = SYNONYMS[l] ?? l;
    l = l.replace(/'s$/, "").replace(/'$/, "");
    l = SYNONYMS[l] ?? singular(l);
    l = SYNONYMS[l] ?? l;
    words.push(...l.split(" "));
  }
  // "2 bedroom" (from "second bedroom") -> "bedroom 2"
  if (words.length === 2 && /^\d+$/.test(words[0]) && !/^\d+$/.test(words[1])) words.reverse();
  return words.join(" ");
}

export function headKeyOf(key: string): string {
  const parts = key.split(" ").filter((p) => !/^\d+[a-z]?$/i.test(p));
  return parts[parts.length - 1] ?? key;
}

function prepBefore(toks: Tok[], ti: number): number {
  let k = ti - 1;
  while (k >= 0 && DETS.has(toks[k].l)) k--;
  if (k >= 0 && LOC_PREPS.has(toks[k].l)) {
    // "out in", "up in", "over in", "down in", "back in"
    if (k - 1 >= 0 && /^(out|up|over|down|back|here|there)$/.test(toks[k - 1].l)) return k - 1;
    return k;
  }
  return -1;
}

function lexiconMention(toks: Tok[], i: number): { tj: number; label: string; bare: boolean } | null {
  const prev = toks[i - 1];
  if (prev && prev.k === "n") return null; // "3 bedrooms" is a count, not a place
  let k = i;
  let lastHead = -1;
  let modifiers = 0;
  const seq: Tok[] = [];
  while (k < toks.length) {
    const t = toks[k];
    const ord = ordinalAt(toks, k);
    if (ord && seq.length < 4) {
      for (let m = k; m < ord.j; m++) seq.push(toks[m]);
      modifiers++;
      k = ord.j;
      continue;
    }
    if (t.k === "w" && /^[A-Z][a-z]+'s$/.test(t.t.replace(/’/g, "'")) && seq.length === 0) {
      // possessive name: "Jake's room"
      const nx = toks[k + 1];
      if (nx && (nx.l === "room" || isHeadTok(nx, t))) {
        seq.push(t);
        modifiers++;
        k++;
        continue;
      }
      break;
    }
    if (t.t === "-" ) {
      if (seq.length && toks[k + 1] && seq[seq.length - 1].e === t.s && toks[k + 1].s === t.e) {
        seq.push(t);
        k++;
        continue;
      }
      break;
    }
    if (t.k !== "w") break;
    if (isHeadTok(t, seq[seq.length - 1])) {
      seq.push(t);
      lastHead = k;
      k++;
      continue;
    }
    if (t.l === "in" && !(seq.length >= 2 && seq[seq.length - 1].t === "-" && seq[seq.length - 2].l === "walk")) break;
    if (MODIFIERS.has(t.l) || ROOM_PREFIX.has(t.l)) {
      if (seq.length >= 5) break;
      seq.push(t);
      modifiers++;
      k++;
      continue;
    }
    break;
  }
  if (lastHead < 0) return null;
  let tj = lastHead + 1;
  // leading tokens that are modifiers but not attached ("in" from "walk-in" only valid after "walk -")
  let start = i;
  while (start < lastHead && (toks[start].l === "in" || toks[start].t === "-" || toks[start].l === "floor" || toks[start].l === "level")) start++;
  if (start !== i) return null;
  const headTok = toks[lastHead];
  const num = numberAfter(toks, tj);
  const headWords = toks.slice(i, tj);
  const headNeedsNum = NEEDS_NUMBER.has(headTok.l);
  if (headNeedsNum && !num) return null;
  let label: string;
  // "second bedroom" -> "Bedroom 2" (but not "second floor bedroom")
  const ord = ordinalAt(toks, i);
  if (ord && ord.j === lastHead && !num) {
    label = `${capitalize(headTok.t.toLowerCase())} ${ord.n}`;
  } else if (num && (toks[tj].k === "n" || toks[tj].l in SMALL_NUMBERS || toks[tj].l === "#" || toks[tj].l === "number" || toks[tj].l === "no")) {
    label = `${joinToks(headWords)} ${num.n}`;
    tj = num.j;
  } else {
    label = joinToks(headWords);
  }
  const bare = modifiers === 0 && !num && headWords.length === 1;
  return { tj, label: capitalize(label), bare };
}

export function findLocations(toks: Tok[], known: string[] = []): LocMention[] {
  const out: LocMention[] = [];
  const knownKeys = known.map((name) => ({ name, key: normLocKey(name) })).filter((k) => k.key);
  // 1) known project areas by normalized token sequence (longest first)
  const normToks = toks.map((t) => {
    let l = t.l.replace(/'s$/, "").replace(/'$/, "");
    if (l in SMALL_NUMBERS) l = String(SMALL_NUMBERS[l]);
    l = SYNONYMS[l] ?? l;
    l = SYNONYMS[singular(l)] ?? singular(l);
    return l;
  });
  const sortedKnown = [...knownKeys].sort((a, b) => b.key.split(" ").length - a.key.split(" ").length);
  const taken = new Array(toks.length).fill(false);
  for (const kk of sortedKnown) {
    const parts = kk.key.split(" ");
    for (let i = 0; i + parts.length <= toks.length; i++) {
      if (taken[i]) continue;
      let ok = true;
      for (let p = 0; p < parts.length; p++) {
        // known "Back yard" key "back yard" matches spoken "backyard" -> normalized "back yard" (two words in one token)
        if (normToks[i + p] !== parts[p]) ok = false;
      }
      if (!ok && normToks[i] === kk.key) ok = true; // single token normalized to multiword
      if (!ok) continue;
      const tj = normToks[i] === kk.key ? i + 1 : i + parts.length;
      if (toks[i - 1]?.k === "n") continue;
      for (let m = i; m < tj; m++) taken[m] = true;
      const prepTi = prepBefore(toks, i);
      const key = kk.key;
      out.push({ ti: i, tj, s: toks[i].s, e: toks[tj - 1].e, label: kk.name, key, headKey: headKeyOf(key), bare: parts.length === 1, viaPrep: prepTi >= 0, prepTi: prepTi >= 0 ? prepTi : i, known: true });
    }
  }
  // 2) lexicon rooms
  for (let i = 0; i < toks.length; i++) {
    if (taken[i]) continue;
    const m = lexiconMention(toks, i);
    if (!m) continue;
    let overlaps = false;
    for (let k = i; k < m.tj; k++) if (taken[k]) overlaps = true;
    if (overlaps) continue;
    for (let k = i; k < m.tj; k++) taken[k] = true;
    const key = normLocKey(m.label);
    const hit = knownKeys.find((k) => k.key === key);
    const prepTi = prepBefore(toks, i);
    out.push({
      ti: i, tj: m.tj, s: toks[i].s, e: toks[m.tj - 1].e, label: hit ? hit.name : m.label, key, headKey: headKeyOf(key), bare: m.bare,
      viaPrep: prepTi >= 0, prepTi: prepTi >= 0 ? prepTi : i, known: !!hit,
    });
    i = m.tj - 1;
  }
  return out.sort((a, b) => a.ti - b.ti);
}

/** Resolve a bare head ("bathroom") to a unique known area with the same head. */
export function uniqueKnownForHead(headKey: string, known: string[]): string | null {
  const hits = known.filter((k) => headKeyOf(normLocKey(k)) === headKey);
  return hits.length === 1 ? hits[0] : null;
}
