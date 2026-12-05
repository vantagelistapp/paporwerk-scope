/**
 * Per-clause analysis: strips lead-in phrases ("and", "we need to", "maybe"),
 * detects a location header, the action verb(s) and object, passive requests
 * ("the vanity needs to be replaced"), conditions ("the vanity is cracked") and
 * hazard language. Pure functions over tokens with absolute offsets.
 */
import type { ObservationKind, Priority } from "@/lib/contracts/domain";
import { CONDITION_PHRASES, COPULAS, HAZARDS, NOUN_ACTIONS, NOUN_FOLLOWERS, NOUN_SENSE_VERBS, OBS_KIND_RANK, PRIORITY_PATTERNS, PRIORITY_RANK, VERBS, VERB_FORMS, type HazardDef, type VerbDef } from "./lexicon";
import { findLocations, type LocMention } from "./location";
import { DETERMINERS, PREPOSITIONS, matchSeq, tokenize, type Tok } from "./text";

const seqs = (xs: string[]) => xs.map((x) => x.split(" "));

const LEAD_CONNECTORS = seqs([
  "and then", "and also", "after that", "and", "then", "also", "plus", "so", "but", "or", "now", "next", "okay", "ok", "alright", "all right", "um", "uh", "umm", "uhh",
  "well", "oh", "lastly", "finally", "first ,", "second ,", "third ,", "additionally", "besides that", "other than that", "in addition", "as well", "too", "yeah", "yes",
]);
const LEAD_RELATION = seqs(["because", "since", "cause", "'cause", "as"]);
const LEAD_REQUEST = seqs([
  "we need to", "we'll need to", "we will need to", "we're going to need to", "we are going to need to", "we need", "need to", "needs to", "i need to", "i want to", "we want to",
  "they want to", "they want us to", "they'd like us to", "they'd like to", "they would like us to", "they would like to", "owner wants to", "owner wants us to",
  "the owner wants to", "the owner wants us to", "customer wants to", "the customer wants to", "the customer wants us to", "client wants to", "the client wants to",
  "the client wants us to", "the tenant wants us to", "the landlord wants us to", "we're going to", "we are going to", "i'm going to", "going to", "gonna", "we're gonna",
  "we'll", "we will", "i'll", "let's", "lets", "please", "go ahead and", "make sure to", "make sure we", "we should", "should", "we have to", "have to", "has to", "got to",
  "gotta", "we gotta", "i'd like to", "i would like to", "would like to", "we can", "can you", "could you", "you need to", "you'll need to", "want to", "wants to",
  "i recommend", "we recommend", "i'd recommend", "i would recommend", "recommend", "i suggest", "we suggest", "suggest", "we plan to", "plan to", "just", "definitely",
  "basically", "will need to", "will", "to", "also need to", "have someone", "get someone to", "have a pro", "have them", "we must", "must", "need", "needs",
  "the plan is to", "plan is to", "the idea is to", "we're looking to", "looking to", "the scope is to", "scope is to", "scope includes", "include", "includes", "we'd", "i'd",
]);
const LEAD_TENTATIVE = seqs([
  "maybe", "probably", "might want to", "might need to", "may need to", "might", "may", "possibly", "perhaps", "consider", "think about", "i think we should",
  "i think we need to", "i think we'll", "i think", "we might", "we may", "could", "optionally", "potentially",
]);
const EXISTENTIAL = seqs([
  "there is", "there's", "there are", "there was", "there were", "i see", "we see", "i noticed", "we noticed", "noticed", "i found", "we found", "found", "it looks like",
  "looks like", "you can see", "i can see", "we have", "we've got", "we got", "got", "has", "have", "with",
]);

type Lead = { seq: string[]; tag: "conn" | "rel" | "req" | "tent" };
const LEADS: Lead[] = [
  ...LEAD_CONNECTORS.map((seq) => ({ seq, tag: "conn" as const })),
  ...LEAD_RELATION.map((seq) => ({ seq, tag: "rel" as const })),
  ...LEAD_REQUEST.map((seq) => ({ seq, tag: "req" as const })),
  ...LEAD_TENTATIVE.map((seq) => ({ seq, tag: "tent" as const })),
].sort((a, b) => b.seq.length - a.seq.length);

/** Index after leading connectors only ("and", "then", "also") — used for verbatim spans. */
export function skipConnectors(toks: Tok[], i = 0): number {
  for (let guard = 0; guard < 10 && i < toks.length; guard++) {
    if (toks[i].k === "p" && toks[i].t !== "&") {
      i++;
      continue;
    }
    let hit = 0;
    for (const seq of LEAD_CONNECTORS) {
      const j = matchSeq(toks, i, seq);
      if (j > 0) {
        hit = j;
        break;
      }
    }
    if (!hit) break;
    i = hit;
  }
  return i;
}

export interface StripResult {
  i: number;
  tentative: string | null;
  relation: boolean;
}

export function stripLead(toks: Tok[], i: number, end = toks.length): StripResult {
  let tentative: string | null = null;
  let relation = false;
  let guard = 0;
  while (i < end && guard++ < 20) {
    if (toks[i].k === "p" && toks[i].t !== "&") {
      i++;
      continue;
    }
    let hit: Lead | null = null;
    for (const ld of LEADS) {
      const j = matchSeq(toks, i, ld.seq);
      if (j > 0 && j <= end) {
        // don't strip a verb-looking request word if nothing follows
        hit = ld;
        break;
      }
    }
    if (!hit) break;
    // keep "need"/"needs" when it starts a passive ("needs paint") — only strip when followed by a verb
    if ((hit.seq.join(" ") === "need" || hit.seq.join(" ") === "needs") && !verbAt(toks, i + 1, end)) break;
    // "as" only as relation when followed by a pronoun/determiner ("as it is leaking")
    if (hit.seq[0] === "as" && !/^(it|it's|the|they|there|that|this)$/.test(toks[i + 1]?.l ?? "")) break;
    if (hit.tag === "tent") tentative = toks.slice(i, i + hit.seq.length).map((t) => t.t).join(" ");
    if (hit.tag === "rel") relation = true;
    i += hit.seq.length;
  }
  return { i, tentative, relation };
}

export interface VerbHit {
  defs: VerbDef[];
  ti: number;
  tj: number;
}

function matchVerbForm(toks: Tok[], i: number, end: number, forms: ("base" | "s" | "ed" | "ing")[], start: boolean) {
  for (const vf of VERB_FORMS) {
    if (!forms.includes(vf.form)) continue;
    if (start && vf.form === "ing" && !vf.def.ingAtStart) continue;
    const j = matchSeq(toks, i, vf.tokens);
    if (j > 0 && j <= end) return { def: vf.def, j };
  }
  return null;
}

/** Verb (and coordinated verbs: "remove and replace", "patch and paint") at position i. */
export function verbAt(toks: Tok[], i: number, end = toks.length, forms: ("base" | "s" | "ed" | "ing")[] = ["base", "ing"], atStart = true): VerbHit | null {
  const first = matchVerbForm(toks, i, end, forms, atStart);
  if (!first) return null;
  const defs = [first.def];
  let j = first.j;
  // coordination
  for (let guard = 0; guard < 3; guard++) {
    const c = toks[j];
    if (!c || !(c.l === "and" || c.l === "&" || c.l === "or" || c.t === "," || c.t === "/")) break;
    let k = j + 1;
    if (toks[k]?.l === "and") k++;
    const nx = matchVerbForm(toks, k, end, forms, false);
    if (!nx) break;
    defs.push(nx.def);
    j = nx.j;
  }
  // noun guard: "paint is peeling", "stain on the ceiling", "paint job"
  const after = toks[j];
  if (after && j <= end) {
    if (COPULAS.has(after.l)) return null;
    if (NOUN_FOLLOWERS.has(after.l)) {
      if (!PREPOSITIONS.has(after.l)) return null;
      if (defs.length === 1 && NOUN_SENSE_VERBS.has(defs[0].base)) return null;
    }
  }
  return { defs, ti: i, tj: j };
}

const NEW_VERB: VerbDef = { base: "new", display: "Install new", category: "install", key: "install", ingAtStart: false };
const AUX_CHAIN = new Set(["needs", "need", "needed", "needing", "requires", "require", "required", "should", "must", "has", "have", "will", "would", "gotta", "got", "ought", "could", "may", "might", "to", "be", "been", "get", "getting", "gets", "probably", "definitely", "also", "really", "eventually", "completely", "totally", "just", "all", "some", "a", "an", "is", "are", "going", "gonna", "'ll", "is", "being", "either", "possibly", "likely", "fully"]);
const AUX_START = new Set(["needs", "need", "needed", "needing", "requires", "require", "should", "must", "has", "have", "will", "gotta", "got", "ought", "could", "might", "may", "is", "are"]);
const WANT_WORDS = new Set(["want", "wants", "like", "need", "needs", "have", "get", "would"]);

export interface Passive {
  defs: VerbDef[];
  subj: Tok[];
  verbTi: number;
  verbTj: number;
  newPrefix: boolean;
}

function verbByKey(key: string): VerbDef | undefined {
  return VERBS.find((v) => v.base === key) ?? VERBS.find((v) => v.key === key);
}

export function findPassive(toks: Tok[], i: number, end: number): Passive | null {
  // "<subject> needs (to be) replaced" / "<subject> needs paint" / "<subject> needs a new X"
  for (let a = i; a < end; a++) {
    if (!AUX_START.has(toks[a].l)) continue;
    // "is" / "are" only followed by "going to" / "getting" chains or past participle ("is cracked" is a condition, not a request)
    let k = a;
    while (k < end && AUX_CHAIN.has(toks[k].l) && !(toks[k].l === "a" || toks[k].l === "an")) k++;
    const hadToBe = toks.slice(a, k).some((t) => t.l === "be" || t.l === "get" || t.l === "getting" || t.l === "being");
    if (k >= end) continue;
    if (toks[k].l === "new" || ((toks[k].l === "a" || toks[k].l === "an") && toks[k + 1]?.l === "new")) {
      if (toks[a].l === "is" || toks[a].l === "are") continue;
      const nk = toks[k].l === "new" ? k : k + 1;
      if (/^(paint|coat|coats)$/.test(toks[nk + 1]?.l ?? "")) {
        const paint = verbByKey("paint")!;
        return { defs: [paint], subj: toks.slice(i, a), verbTi: a, verbTj: nk + 2, newPrefix: false };
      }
      return { defs: [NEW_VERB], subj: toks.slice(i, a), verbTi: a, verbTj: nk + 1, newPrefix: true };
    }
    if (toks[k].l === "a" || toks[k].l === "an") k++;
    const isBe = toks[a].l === "is" || toks[a].l === "are";
    const vh = verbAt(toks, k, end, isBe ? ["ed"] : hadToBe ? ["ed", "base"] : ["base", "ing", "ed"], false);
    if (vh && (!isBe || hadToBe || toks[a + 1]?.l === "going" || toks[a + 1]?.l === "gonna")) {
      return { defs: vh.defs, subj: toks.slice(i, a), verbTi: a, verbTj: vh.tj, newPrefix: false };
    }
    if (!isBe && NOUN_ACTIONS[toks[k].l]) {
      const def = verbByKey(NOUN_ACTIONS[toks[k].l]);
      if (def) return { defs: [def], subj: toks.slice(i, a), verbTi: a, verbTj: k + 1, newPrefix: false };
    }
  }
  // "about 12 feet of countertop to replace"
  for (let a = i + 1; a < end; a++) {
    if (toks[a].l !== "to") continue;
    const vh = verbAt(toks, a + 1, end, ["base"], false);
    if (vh && a - i >= 1) return { defs: vh.defs, subj: toks.slice(i, a), verbTi: a, verbTj: vh.tj, newPrefix: false };
  }
  // "I want the vanity replaced"
  for (let a = i; a < end; a++) {
    if (!WANT_WORDS.has(toks[a].l)) continue;
    for (let b = a + 2; b < Math.min(end, a + 8); b++) {
      const vh = verbAt(toks, b, end, ["ed"]);
      if (vh) return { defs: vh.defs, subj: toks.slice(a + 1, b), verbTi: b, verbTj: vh.tj, newPrefix: false };
    }
  }
  return null;
}

export interface CondHit {
  kind: ObservationKind;
  ti: number;
  tj: number;
}
export function findConditions(toks: Tok[], i: number, end: number): CondHit[] {
  const out: CondHit[] = [];
  for (let k = i; k < end; k++) {
    for (const cp of CONDITION_PHRASES) {
      const j = matchSeq(toks, k, cp.tokens);
      if (j > 0 && j <= end) {
        // "running" only as a condition for toilets/water; "old" etc only adjectivally — accept
        out.push({ kind: cp.kind, ti: k, tj: j });
        k = j - 1;
        break;
      }
    }
  }
  return out;
}

export function strongestKind(hits: CondHit[]): ObservationKind | null {
  let best: ObservationKind | null = null;
  for (const h of hits) if (!best || OBS_KIND_RANK[h.kind] > OBS_KIND_RANK[best]) best = h.kind;
  return best;
}

export function findHazards(text: string): HazardDef[] {
  const out: HazardDef[] = [];
  for (const h of HAZARDS) {
    if (!h.re.test(text)) continue;
    // "sagging" is covered by more specific structural hazards; avoid duplicates
    out.push(h);
  }
  // keep the most specific of overlapping structural notions
  if (out.some((h) => h.id === "member_rot" || h.id === "member_crack" || h.id === "foundation")) return out.filter((h) => h.id !== "structural" && h.id !== "sagging");
  return out;
}

export function findPriority(text: string): Priority {
  let p: Priority = "normal";
  for (const pp of PRIORITY_PATTERNS) if (pp.re.test(text) && PRIORITY_RANK[pp.priority] > PRIORITY_RANK[p] && !(pp.priority === "low" && p !== "normal")) p = pp.priority;
  // "low priority" also matches "priority" (high): explicit low wins
  if (/\b(low priority|not urgent|no rush)\b/i.test(text)) p = "low";
  return p;
}

export interface Analysis {
  s: number;
  e: number;
  toks: Tok[];
  /** start index of meaningful content (after lead strip / header) */
  ci: number;
  kind: "action" | "condition" | "location" | "other" | "empty";
  locs: LocMention[];
  header: LocMention | null;
  verbs: VerbDef[];
  verbTi: number;
  verbTj: number;
  /** object tokens (may be non-contiguous for passives: subject + trailing words) */
  obj: Tok[];
  subj: Tok[] | null;
  tentative: string | null;
  relation: boolean;
  conds: CondHit[];
  condKind: ObservationKind | null;
  hazards: HazardDef[];
  priority: Priority;
}

function isCondStart(toks: Tok[], i: number, end: number): boolean {
  let k = i;
  for (const ex of EXISTENTIAL) {
    const j = matchSeq(toks, k, ex);
    if (j > 0) {
      k = j;
      break;
    }
  }
  const conds = findConditions(toks, k, Math.min(end, k + 9));
  if (!conds.length) return false;
  return true;
}

/** Strip existential lead ("there's", "I noticed") and determiners. */
export function stripExistential(toks: Tok[], i: number, end: number): number {
  for (const ex of EXISTENTIAL) {
    const j = matchSeq(toks, i, ex);
    if (j > 0 && j < end) return j;
  }
  return i;
}

export function analyze(text: string, s: number, e: number, known: string[], relationIn = false): Analysis {
  const toks = tokenize(text, s, e);
  const base: Analysis = {
    s, e, toks, ci: 0, kind: "empty", locs: [], header: null, verbs: [], verbTi: -1, verbTj: -1, obj: [], subj: null, tentative: null,
    relation: relationIn, conds: [], condKind: null, hazards: [], priority: "normal",
  };
  if (!toks.length) return base;
  const locs = findLocations(toks, known);
  base.locs = locs;
  let st = stripLead(toks, 0);
  let i = st.i;
  base.tentative = st.tentative;
  base.relation = relationIn || st.relation;
  // location header at start ("Master bathroom, ...", "In the kitchen we need to ...", "Kitchen: ...")
  const atStart = locs.find((l) => l.prepTi === i || (l.ti >= i && toks.slice(i, l.ti).every((t) => DETERMINERS.has(t.l) || PREPOSITIONS.has(t.l) || /^(out|up|over|down|back|here|there|moving|move|head|heading|go|going|onto|now|next)$/.test(t.l))));
  if (atStart) {
    const rest = atStart.tj;
    // header only when what follows isn't the clause's own verb object ("the kitchen needs paint" still uses kitchen as subject)
    base.header = atStart;
    const st2 = stripLead(toks, rest);
    if (st2.tentative) base.tentative = st2.tentative;
    if (st2.relation) base.relation = true;
    i = st2.i;
    // "is", "has", "needs" right after a location means the location is the subject — keep it as subject
  }
  if (i < toks.length && toks[i].l === "we" && toks[i + 1]?.l === "need") {
    st = stripLead(toks, i + 1);
    i = st.i;
  }
  base.ci = i;
  const end = toks.length;
  base.hazards = findHazards(text.slice(s, e));
  base.priority = findPriority(text.slice(s, e));
  base.conds = findConditions(toks, i, end);
  base.condKind = strongestKind(base.conds);
  if (i >= end) {
    base.kind = base.header ? "location" : "empty";
    return base;
  }
  // 1) imperative verb
  const vh = verbAt(toks, i, end);
  if (vh) {
    base.kind = "action";
    base.verbs = vh.defs;
    base.verbTi = vh.ti;
    base.verbTj = vh.tj;
    base.obj = toks.slice(vh.tj);
    return base;
  }
  // 2) "new faucet"
  if (toks[i].l === "new" && toks[i + 1] && toks[i + 1].k === "w") {
    base.kind = "action";
    base.verbs = [NEW_VERB];
    base.verbTi = i;
    base.verbTj = i + 1;
    base.obj = toks.slice(i + 1);
    return base;
  }
  // 3) passive / needs
  const pv = findPassive(toks, i, end);
  if (pv) {
    base.kind = "action";
    base.verbs = pv.defs;
    base.verbTi = pv.verbTi;
    base.verbTj = pv.verbTj;
    const subj = pv.subj.filter((t) => !DETERMINERS.has(t.l) || PRONOUN_OBJ.has(t.l));
    base.subj = subj.length ? pv.subj : null;
    base.obj = [...pv.subj, ...toks.slice(pv.verbTj)];
    return base;
  }
  // 4) condition statement
  if (base.conds.length || base.hazards.length) {
    base.kind = "condition";
    return base;
  }
  // 5) only a location
  const rest = toks.slice(i).filter((t) => t.k !== "p" && !DETERMINERS.has(t.l));
  if (!rest.length && base.header) {
    base.kind = "location";
    return base;
  }
  const onlyLoc = locs.length && toks.slice(i).every((t, k) => t.k === "p" || DETERMINERS.has(t.l) || PREPOSITIONS.has(t.l) || locs.some((l) => i + k >= l.ti && i + k < l.tj) || /^(now|next|moving|on|to|over|heading|let's|go|onto)$/.test(t.l));
  if (onlyLoc) {
    base.kind = "location";
    if (!base.header) base.header = locs[0];
    return base;
  }
  base.kind = "other";
  return base;
}

const PRONOUN_OBJ = new Set(["it", "them", "they", "this", "that", "these", "those"]);

/** Clause-start predicate for conjunction splitting. */
export function isClauseStart(toks: Tok[], i: number): boolean {
  const st = stripLead(toks, i);
  const k = st.i;
  if (k >= toks.length) return false;
  // location then verb: "and in the kitchen replace the faucet"
  const locs = findLocations(toks.slice(k));
  if (locs[0] && (locs[0].prepTi === 0 || locs[0].ti === 0)) {
    const after = stripLead(toks, k + locs[0].tj).i;
    if (verbAt(toks, after)) return true;
  }
  if (verbAt(toks, k)) return true;
  if (toks[k].l === "new") return false;
  // condition with a subject: "the faucet leaks", "there's a stain", "it's leaking"
  if (/^(the|a|an|there|there's|it|it's|its|they|they're|this|that|these|those|i|we|our|their|his|her|my)$/.test(toks[k].l)) {
    if (isCondStart(toks, k, toks.length)) return true;
    if (findPassive(toks, k, toks.length)) return true;
  }
  return false;
}

/** Left side of a conjunction must be a clause of its own (verb, condition or passive). */
export function leftIsClause(toks: Tok[], from: number, to: number): boolean {
  const st = stripLead(toks, from, to);
  const k = st.i;
  if (k >= to) return false;
  const v = verbAt(toks, k, to);
  if (v) return v.tj < to; // needs an object
  if (findConditions(toks, k, to).length) return true;
  if (findPassive(toks, k, to)) return true;
  // location header followed by a verb
  const locs = findLocations(toks.slice(k, to));
  if (locs[0] && (locs[0].prepTi === 0 || locs[0].ti === 0)) {
    const after = stripLead(toks, k + locs[0].tj, to).i;
    const v2 = verbAt(toks, after, to);
    if (v2) return v2.tj < to;
  }
  return false;
}

/** Left side begins with an action verb (so "remove and replace" must not be split). */
export function leftStartsWithVerb(toks: Tok[], from: number, to: number): boolean {
  const k = stripLead(toks, from, to).i;
  return k < to && !!verbAt(toks, k, to + 2);
}
