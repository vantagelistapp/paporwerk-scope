/**
 * Deterministic scope extractor ("rules@1"). Turns free speech/text into draft scope
 * items + observations with exact character spans into the ORIGINAL input.
 *
 * Principles enforced here:
 *  - never infer a number that wasn't said (quantity null + quantity_missing flag),
 *  - hedged quantities are "approximate" + quantity_uncertain,
 *  - hazard language becomes an evaluation recommendation, never a conclusion,
 *  - every item/observation cites a span whose text is input.slice(start, end).
 */
import type { ExtractedItem, ExtractedObservation, ExtractionInput, ExtractionResult } from "@/lib/contracts/extraction";
import type { ReviewFlag } from "@/lib/contracts/trace";
import { UNIT_LABELS, isKnownUnit, type ObservationKind, type Priority, type ScopeCategory, type Trade } from "@/lib/contracts/domain";
import { analyze, findConditions, findHazards, isClauseStart, leftIsClause, leftStartsWithVerb, skipConnectors, stripExistential, strongestKind, type Analysis } from "./analyze";
import { COUNT_NOUNS, COPULAS, PRIORITY_RANK, SAFETY_FLAG_MESSAGE, TRADE_PHRASES, type HazardDef, type VerbDef } from "./lexicon";
import { headKeyOf, normLocKey, uniqueKnownForHead, type LocMention } from "./location";
import { findQuantities, type DimMatch, type QtyMatch } from "./quantity";
import { splitConjunctions, splitPieces, splitSentences, type Piece } from "./segment";
import { DETERMINERS, PREPOSITIONS, capitalize, isPluralWord, joinToks, matchSeq, singular, trimSpan, type Tok } from "./text";

export const RULES_ENGINE_ID = "rules@1";

/* ───────────── Segmentation + merge ───────────── */

interface Clause {
  s: number;
  e: number;
  sentence: number;
  first: boolean;
  colon: boolean;
  relation: boolean;
}

export function segmentClauses(text: string, known: string[]): Clause[] {
  const out: Clause[] = [];
  splitSentences(text).forEach((sent, si) => {
    const pieces: Piece[] = splitPieces(text, sent, si).flatMap((p) => splitConjunctions(text, p, isClauseStart, leftIsClause, leftStartsWithVerb));
    const merged: (Clause & { kind: Analysis["kind"]; viaPrepOnly: boolean })[] = [];
    pieces.forEach((p, idx) => {
      const a = analyze(text, p.s, p.e, known, p.relation === "because");
      const prev = merged[merged.length - 1];
      const prevContent = prev && (prev.kind === "action" || prev.kind === "condition");
      if (prev && prevContent && (a.kind === "other" || a.kind === "empty")) {
        prev.e = p.e;
        return;
      }
      // trailing "in the kitchen" belongs to the previous clause
      if (prev && prevContent && a.kind === "location" && a.header?.viaPrep && idx > 0) {
        prev.e = p.e;
        return;
      }
      merged.push({ s: p.s, e: p.e, sentence: si, first: idx === 0, colon: p.colon, relation: p.relation === "because", kind: a.kind, viaPrepOnly: false });
    });
    for (const m of merged) out.push({ s: m.s, e: m.e, sentence: m.sentence, first: m.first, colon: m.colon, relation: m.relation });
  });
  return out;
}

/* ───────────── Helpers ───────────── */

const FILLERS = [
  "as well", "too", "also", "please", "if possible", "if we can", "real quick", "just", "basically", "right away", "asap", "immediately", "eventually", "for sure",
  "as soon as possible", "at some point", "when convenient", "if budget allows", "if the budget allows", "probably", "maybe", "i think", "kind of", "sort of", "urgent",
  "urgently", "high priority", "low priority", "top priority", "first thing", "no rush", "not urgent", "okay", "um", "uh", "as needed", "for them", "for the customer",
  "for the owner", "if needed", "down the road", "possibly", "perhaps", "definitely", "right now", "though", "anyway", "a couple of", "a couple", "couple of",
  "a few", "several", "a bunch of", "bunch of", "a lot of", "lots of", "many", "various", "multiple",
].map((f) => f.split(" ")).sort((a, b) => b.length - a.length);
const NP_STOP = new Set(["and", "or", "with", "but", "so", "because", ",", ";", "since", "then", "plus", "&", "where", "that", "which", "who", "if", "so", "where"]);
const NP_LEAD_ADJ = new Set(["entire", "whole", "all", "new", "existing", "old", "remaining", "damaged", "broken", "cracked", "rest", "other", "both", "each", "every", "current", "original"]);
const TRAILING_JUNK = new Set(["and", "or", "with", "to", "of", "for", "the", "a", "an", ",", ".", ";", ":", "-", "in", "on", "at", "that", "so", "but", "then", "also", "out", "up"]);
const PRONOUNS_RESOLVABLE = new Set(["it", "them"]);
const DEMONSTRATIVES = new Set(["this", "that", "these", "those"]);
const PAST: Partial<Record<ScopeCategory, string>> = { replace: "replaced", repair: "repaired", install: "installed", remove: "removed", paint: "painted", clean: "cleaned", inspect: "inspected", maintain: "serviced" };

function fakeTok(t: string, at: Tok): Tok {
  return { t, l: t.toLowerCase(), s: at.s, e: at.e, k: "w" };
}

function npOf(toks: Tok[]): Tok[] {
  const out: Tok[] = [];
  for (const t of toks) {
    if (NP_STOP.has(t.l) || (PREPOSITIONS.has(t.l) && t.l !== "of") || t.t === "," ) break;
    if (t.l === "of" && !out.length) continue;
    out.push(t);
  }
  while (out.length && (NP_LEAD_ADJ.has(out[0].l) || DETERMINERS.has(out[0].l))) out.shift();
  while (out.length && TRAILING_JUNK.has(out[out.length - 1].l)) out.pop();
  return out;
}

function wordsOf(toks: Tok[]): string[] {
  return toks.filter((t) => t.k !== "p").flatMap((t) => t.l.split(/\s+/)).map((w) => singular(w.replace(/'s$/, "")));
}

/** Trade keyword match; `preferLast` picks the match ending latest (the head of a noun phrase). */
function tradeFromWords(words: string[], preferLast: boolean): Trade | null {
  let best: { trade: Trade; end: number; len: number } | null = null;
  for (let i = 0; i < words.length; i++) {
    for (const tp of TRADE_PHRASES) {
      let ok = true;
      for (let k = 0; k < tp.tokens.length; k++) if (words[i + k] !== tp.tokens[k]) ok = false;
      if (!ok) continue;
      const end = i + tp.tokens.length;
      if (!best) best = { trade: tp.trade, end, len: tp.tokens.length };
      else if (preferLast ? end > best.end || (end === best.end && tp.tokens.length > best.len) : false) best = { trade: tp.trade, end, len: tp.tokens.length };
      break;
    }
    if (best && !preferLast) return best.trade;
  }
  return best?.trade ?? null;
}

const VERB_TRADE: Record<string, Trade> = {
  insulate: "insulation", reroof: "roofing", regrout: "tile", tuckpoint: "masonry", repoint: "masonry", sod: "landscaping", mulch: "landscaping", plant: "landscaping",
  seed: "landscaping", grade: "landscaping", pour: "concrete", wire: "electrical", snake: "plumbing", unclog: "plumbing", tile: "tile", mow: "landscaping", prune: "landscaping",
  aerate: "landscaping", fertilize: "landscaping", treat: "pest", rekey: "turnover", recaulk: "tile", rescreen: "doors_windows", reglaze: "doors_windows", texture: "drywall",
  retexture: "drywall", skim: "drywall", restretch: "flooring", refinish: "flooring", service: "maintenance", winterize: "maintenance", lubricate: "maintenance",
};

const STRONG_VERB_TRADE = new Set(["tile", "regrout", "recaulk", "tuckpoint", "repoint", "insulate", "reroof", "rekey", "texture", "retexture", "skim", "rescreen", "reglaze", "restretch", "mow", "prune", "aerate", "fertilize", "sod", "mulch"]);

export function inferTrade(verbs: VerbDef[], np: Tok[], obj: Tok[], all: Tok[]): { trade: Trade; certain: boolean } {
  const keys = verbs.map((v) => v.key);
  for (const k of keys) if (STRONG_VERB_TRADE.has(k) && VERB_TRADE[k]) return { trade: VERB_TRADE[k], certain: true };
  const objTrade = tradeFromWords(wordsOf(np), true) ?? tradeFromWords(wordsOf(obj), false);
  if (keys.length && keys.every((k) => k === "paint" || k === "stain" || k === "touchup")) return { trade: "painting", certain: true };
  if (keys.includes("demo")) return { trade: "demolition", certain: true };
  if (keys.length && verbs.every((v) => v.category === "clean")) {
    if (objTrade === "gutters" || objTrade === "hvac") return { trade: objTrade, certain: true };
    return { trade: "cleaning", certain: true };
  }
  if (objTrade) return { trade: objTrade, certain: true };
  for (const k of keys) if (VERB_TRADE[k]) return { trade: VERB_TRADE[k], certain: true };
  const clauseTrade = tradeFromWords(wordsOf(all), false);
  if (clauseTrade) return { trade: clauseTrade, certain: true };
  if (keys.length && verbs.every((v) => v.category === "maintain")) return { trade: "maintenance", certain: true };
  return { trade: "general", certain: false };
}

const LF_HEADS = new Set(["baseboard", "base", "trim", "molding", "moulding", "casing", "crown", "shoe", "round", "rail", "railing", "handrail", "gutter", "fence", "fencing", "caulk", "caulking", "weatherstripping", "weatherstrip", "flashing", "fascia", "soffit", "drip", "edge", "downspout", "wainscoting", "countertop edge", "line", "pipe", "piping", "wire", "wiring", "curb", "edging", "border"]);
const SF_HEADS = new Set(["floor", "flooring", "carpet", "carpeting", "tile", "drywall", "sheetrock", "siding", "insulation", "countertop", "counter", "backsplash", "deck", "decking", "concrete", "slab", "sidewalk", "driveway", "patio", "sod", "lawn", "subfloor", "wallpaper", "laminate", "hardwood", "lvp", "vinyl", "plank", "paver", "pavers", "stucco", "ceiling", "wall", "walkway", "underlayment", "membrane", "texture", "plywood", "osb", "sheathing", "pad"]);
const SQ_HEADS = new Set(["roof", "roofing", "shingle", "shingles"]);
const CY_HEADS = new Set(["mulch", "gravel", "topsoil", "soil", "fill"]);

function needsQuantity(category: ScopeCategory, verbs: VerbDef[], trade: Trade, np: Tok[], obj: Tok[]): { unit: string; question: string } | null {
  if (verbs.some((v) => v.key === "touchup")) return null;
  const headTok = np[np.length - 1];
  const head = headTok?.l ?? "";
  const headSg = singular(head);
  const npText = joinToks(np) || "this work";
  const past = PAST[category] ?? "included";
  const plural = !!headTok && isPluralWord(head) && COUNT_NOUNS.has(headSg);
  const objWords = wordsOf(obj);
  if (category === "paint" || (trade === "painting" && verbs.some((v) => v.category === "paint"))) {
    if (headSg === "wall" || ROOMISH.has(headSg)) return { unit: "sf", question: objWords.includes("ceiling") && !objWords.includes("wall") ? "How many square feet of ceiling area should be painted?" : "How many square feet of wall area should be painted?" };
    if (headSg === "ceiling") return { unit: "sf", question: "How many square feet of ceiling area should be painted?" };
    if (plural) return { unit: "ea", question: `How many ${npText} should be painted?` };
    if (LF_HEADS.has(headSg) && !SF_HEADS.has(headSg)) return { unit: "lf", question: `How many linear feet of ${npText} should be painted?` };
    if (objWords.includes("ceiling") && !objWords.includes("wall")) return { unit: "sf", question: "How many square feet of ceiling area should be painted?" };
    if (!head || ROOMISH.has(headSg) || headSg === "wall" || headSg === "room" || headSg === "interior" || headSg === "house" || headSg === "unit") return { unit: "sf", question: "How many square feet of wall area should be painted?" };
    return { unit: "sf", question: `How many square feet of ${npText} should be painted?` };
  }
  if (!["replace", "install", "remove", "repair"].includes(category)) return null;
  if (plural) return { unit: "ea", question: `How many ${npText} should be ${past}?` };
  if (category === "repair") return null;
  if (SQ_HEADS.has(headSg) || (trade === "roofing" && (headSg === "roof" || headSg === "roofing"))) return { unit: "sq", question: `How many roofing squares (100 SF) of ${npText} should be ${past}?` };
  if (LF_HEADS.has(headSg)) return { unit: "lf", question: `How many linear feet of ${npText} should be ${past}?` };
  if (CY_HEADS.has(headSg)) return { unit: "cy", question: `How many cubic yards of ${npText} should be ${past === "installed" ? "placed" : past}?` };
  if (SF_HEADS.has(headSg) && !(headSg === "ceiling" || headSg === "wall") ) return { unit: "sf", question: `How many square feet of ${npText} should be ${past}?` };
  if ((headSg === "ceiling" || headSg === "wall") && (category === "replace" || category === "install")) return { unit: "sf", question: `How many square feet of ${npText} should be ${past}?` };
  return null;
}

const ROOMISH = new Set(["bathroom", "bath", "bedroom", "kitchen", "room", "hallway", "hall", "closet", "office", "den", "basement", "garage", "laundry", "foyer", "entry", "pantry", "loft", "nursery", "study", "attic", "stairway", "stairwell", "landing", "apartment", "suite", "mudroom", "sunroom", "playroom", "exterior", "interior", "house", "home", "unit", "space", "area"]);

/* ───────────── Main ───────────── */

interface LocState {
  cur: { label: string; headKey: string; key: string } | null;
  def: string | null;
  known: string[];
}

function locFromMention(m: LocMention) {
  return { label: m.label, headKey: m.headKey, key: m.key };
}

function resolveLocation(a: Analysis, st: LocState): string | null {
  const header = a.header;
  const prep = a.locs.find((l) => l.viaPrep && l !== header);
  const embedded = a.locs.find((l) => !l.viaPrep && l !== header);
  const strong = header ?? prep ?? null;
  const apply = (m: LocMention) => {
    if (st.cur && m.bare && m.headKey === st.cur.headKey) return; // "paint the bathroom" while in "Master bathroom"
    if (m.bare && !m.known) {
      if (!st.cur && st.def && headKeyOf(normLocKey(st.def)) === m.headKey) {
        st.cur = { label: st.def, headKey: m.headKey, key: normLocKey(st.def) };
        return;
      }
      const u = uniqueKnownForHead(m.headKey, st.known);
      if (u) {
        st.cur = { label: u, headKey: m.headKey, key: normLocKey(u) };
        return;
      }
    }
    st.cur = locFromMention(m);
  };
  if (strong) apply(strong);
  else if (embedded && !st.cur) apply(embedded);
  return st.cur?.label ?? st.def ?? null;
}

interface Pending {
  a: Analysis;
  s: number;
  e: number;
  loc: string | null;
  subjHead: string | null;
  kind: ObservationKind;
  clauseIdx: number;
}

interface Draft {
  item: ExtractedItem;
  obsKind: ObservationKind;
  clauseIdx: number;
  head: string | null;
}

function evaluatePhrase(a: Analysis, h: HazardDef): string {
  const toks = a.toks.slice(a.ci);
  const hazardRe = h.re;
  const isHazardWord = (t: Tok) => hazardRe.test(t.t) || /^(mou?ld|mildew|black|asbestos|lead|paint|rot|rotted|rotten|rotting|sagging|sag|sags|structural|spark|sparks|sparking|scorch|scorched|scorching|gas|smell|odor|odour|knob|tube|load|bearing|crack|cracks|cracked|cracking|possible|possibly|some|signs|sign|maybe|probably|looks|like|growing|growth)$/i.test(t.l);
  const where: Tok[] = [];
  let prepTok: Tok | null = null;
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    if (PREPOSITIONS.has(t.l) && t.l !== "of" && t.l !== "to" && t.l !== "for" && t.l !== "with" && t.l !== "from" && t.l !== "by") {
      const np: Tok[] = [];
      for (let k = i + 1; k < toks.length; k++) {
        const u = toks[k];
        if (NP_STOP.has(u.l) || u.k === "p" || (PREPOSITIONS.has(u.l) && u.l !== "of")) break;
        if (DETERMINERS.has(u.l) || isHazardWord(u)) continue;
        np.push(u);
      }
      if (np.length) {
        prepTok = t;
        where.push(...np);
        break;
      }
    }
  }
  let subj: Tok[] = [];
  if (!where.length) {
    let k = stripExistential(a.toks, a.ci, a.toks.length);
    for (; k < a.toks.length; k++) {
      const t = a.toks[k];
      if (COPULAS.has(t.l) || NP_STOP.has(t.l) || t.k === "p") break;
      if (DETERMINERS.has(t.l) || isHazardWord(t)) continue;
      if (findConditions(a.toks, k, k + 1).length) continue;
      subj.push(t);
    }
    subj = subj.filter((t) => !/^(we|i|you|they|there|have|has|got|is|are)$/.test(t.l));
  }
  if (h.id === "load_bearing") {
    const bi = a.toks.findIndex((t) => t.l === "bearing" || t.l === "load-bearing");
    const np = a.toks.slice(bi + 1).filter((t) => !DETERMINERS.has(t.l) && t.k !== "p");
    if (bi >= 0 && np.length) return `Evaluate load-bearing status of ${joinToks(np)} — recommend qualified professional assessment`;
  }
  let loc = "";
  if (where.length) loc = ` ${prepTok!.l} ${joinToks(where)}`;
  else if (subj.length) loc = h.id === "load_bearing" ? ` of ${joinToks(subj)}` : ` at ${joinToks(subj)}`;
  return `Evaluate ${h.neutral}${loc} — recommend qualified professional assessment`;
}

function confidenceOf(flags: ReviewFlag[], base = 0.85): number {
  let c = base;
  for (const f of flags) {
    if (f.code === "trade_uncertain") c -= 0.2;
    else if (f.code === "multiple_interpretations") c -= 0.25;
    else if (f.code === "location_unknown") c -= 0.1;
    else if (f.code === "low_confidence") c -= 0.15;
    else if (f.code === "unit_ambiguous") c -= 0.05;
  }
  return Math.max(0.2, Math.min(0.95, Math.round(c * 100) / 100));
}

function maxPriority(a: Priority, b: Priority): Priority {
  return PRIORITY_RANK[a] >= PRIORITY_RANK[b] ? a : b;
}

function cleanSpan(text: string, a: Analysis): { s: number; e: number } {
  const i = skipConnectors(a.toks, 0);
  const s = a.toks[i]?.s ?? a.s;
  return trimSpan(text, s, a.e);
}

export function extractRules(input: ExtractionInput): ExtractionResult {
  const text = input.text ?? "";
  const known = (input.knownLocations ?? []).filter((k) => k && k.trim());
  const st: LocState = { cur: null, def: input.defaultLocation?.trim() || null, known };
  const clauses = segmentClauses(text, known);
  const drafts: Draft[] = [];
  const observations: ExtractedObservation[] = [];
  const clarifications: { itemIndex: number | null; question: string }[] = [];
  const standalone: { obs: ExtractedObservation; question: string | null }[] = [];
  let antecedent: string | null = null;
  let pending: Pending | null = null;

  const flushPending = () => {
    if (!pending) return;
    const p = pending;
    pending = null;
    const span = { start: p.s, end: p.e };
    const words = p.a.toks;
    const trade = tradeFromWords(wordsOf(words), false);
    const quote = text.slice(p.s, p.e);
    standalone.push({
      obs: { locationLabel: p.loc, text: quote, kind: p.kind, trade, span, itemIndexes: [] },
      question: `What work, if any, is needed for: "${quote}"?`,
    });
  };

  clauses.forEach((c, ci) => {
    const a = analyze(text, c.s, c.e, known, c.relation);
    if (a.kind === "empty") return;
    const loc = resolveLocation(a, st);
    if (a.kind === "location") {
      flushPending();
      return;
    }
    const span = cleanSpan(text, a);
    if (span.e <= span.s) return;

    if (a.kind === "condition") {
      // subject of the condition becomes the antecedent for "it"
      const subj = conditionSubject(a);
      const subjText = subj ? joinToks(subj) : null;
      const subjIsPronoun = !subj || (subj.length === 1 && (PRONOUNS_RESOLVABLE.has(subj[0].l) || DEMONSTRATIVES.has(subj[0].l) || subj[0].l === "it's"));
      if (a.hazards.length) {
        flushPending();
        const h = [...a.hazards].sort((x, y) => PRIORITY_RANK[y.priority] - PRIORITY_RANK[x.priority])[0];
        const flags: ReviewFlag[] = [{ code: "safety_or_specialist", message: SAFETY_FLAG_MESSAGE }];
        if (!loc) flags.push({ code: "location_unknown", message: "No room or area was mentioned.", question: "Which room or area is this in?" });
        const quote = text.slice(span.s, span.e);
        drafts.push({
          item: {
            locationLabel: loc, trade: h.trade, category: "inspect",
            proposedAction: evaluatePhrase(a, h), requestedWork: quote, existingCondition: `As stated: "${quote}"`, quantity: null,
            priority: maxPriority(a.priority, h.priority), span: { start: span.s, end: span.e }, confidence: confidenceOf(flags, 0.7), flags,
          },
          obsKind: a.condKind ?? "deficiency",
          clauseIdx: ci,
          head: subj ? subj[subj.length - 1]?.l ?? null : null,
        });
        if (subj && !subjIsPronoun) antecedent = subjText;
        return;
      }
      const prevDraft = drafts[drafts.length - 1];
      if ((a.relation || subjIsPronoun) && prevDraft && prevDraft.clauseIdx === ci - 1 && !prevDraft.item.existingCondition && !pending) {
        // "replace the faucet because it leaks" / "replace the vanity, it's cracked"
        const it = prevDraft.item;
        it.existingCondition = capitalize(resolvePronouns(text.slice(span.s, span.e), antecedent));
        it.span = { start: it.span.start, end: span.e };
        it.requestedWork = text.slice(it.span.start, it.span.end);
        prevDraft.obsKind = a.condKind ?? prevDraft.obsKind;
        return;
      }
      flushPending();
      pending = { a, s: span.s, e: span.e, loc, subjHead: subj && !subjIsPronoun ? singular(subj[subj.length - 1].l) : null, kind: a.condKind ?? "existing_condition", clauseIdx: ci };
      if (subj && !subjIsPronoun) antecedent = subjText;
      return;
    }

    if (a.kind === "other") {
      flushPending();
      const trade = tradeFromWords(wordsOf(a.toks), false);
      if (trade) {
        const quote = text.slice(span.s, span.e);
        standalone.push({ obs: { locationLabel: loc, text: quote, kind: "note", trade, span: { start: span.s, end: span.e }, itemIndexes: [] }, question: `What work is needed for: "${quote}"?` });
      }
      return;
    }

    // ── action ──
    const { quantities, dims } = findQuantities(text, a.toks);
    const objStartIdx = a.obj.length ? a.toks.indexOf(a.obj[0]) : a.toks.length;
    const groups = splitByQuantities(a, quantities);
    const p = pending as Pending | null;
    let attachCond: Pending | null = null;
    groups.forEach((g, gi) => {
      const built = buildAction(text, a, g.obj, g.quantity, dims, antecedent, loc, objStartIdx);
      const it = built.item;
      if (gi === 0 && p && p.clauseIdx === ci - 1) {
        const objPron = built.usedAntecedent || built.emptyObj;
        const pTrade = tradeFromWords(wordsOf(p.a.toks), false);
        const sameSentence = clauses[p.clauseIdx]?.sentence === c.sentence && !!pTrade && pTrade === it.trade;
        if (objPron || sameSentence || (p.subjHead && built.head && singular(built.head.split(" ").pop()!.toLowerCase()) === p.subjHead)) {
          attachCond = p;
          it.existingCondition = capitalize(text.slice(p.s, p.e));
          it.span = { start: p.s, end: it.span.end };
          it.requestedWork = text.slice(p.s, it.span.end);
          if (!it.locationLabel && p.loc) it.locationLabel = p.loc;
        }
      }
      drafts.push({ item: it, obsKind: attachCond ? attachCond.kind : built.obsKind, clauseIdx: ci, head: built.head });
    });
    if (attachCond) pending = null;
    else flushPending();
    const last = drafts[drafts.length - 1];
    if (last?.head && !PRONOUNS_RESOLVABLE.has(last.head.toLowerCase())) antecedent = last.head;
  });
  flushPending();

  // ── assemble ──
  const items: ExtractedItem[] = drafts.map((d) => d.item);
  drafts.forEach((d, idx) => {
    const it = d.item;
    observations.push({
      locationLabel: it.locationLabel, text: text.slice(it.span.start, it.span.end), kind: d.obsKind, trade: it.trade,
      span: { ...it.span }, itemIndexes: [idx],
    });
    for (const f of it.flags) if (f.question) clarifications.push({ itemIndex: idx, question: f.question });
  });
  for (const s of standalone) {
    observations.push(s.obs);
    if (s.question) clarifications.push({ itemIndex: null, question: s.question });
  }
  observations.sort((x, y) => x.span.start - y.span.start);
  const locations: string[] = [];
  for (const l of [...items.map((i) => i.locationLabel), ...observations.map((o) => o.locationLabel)]) if (l && !locations.includes(l)) locations.push(l);
  return { observations, items, locations, clarifications, engine: RULES_ENGINE_ID };
}

/* ───────────── Action building ───────────── */

function conditionSubject(a: Analysis): Tok[] | null {
  const toks = a.toks;
  let k = stripExistential(toks, a.ci, toks.length);
  const before: Tok[] = [];
  for (; k < toks.length; k++) {
    const t = toks[k];
    if (COPULAS.has(t.l) || findConditions(toks, k, k + 3).some((c) => c.ti === k)) break;
    if (t.k === "p") break;
    if (DETERMINERS.has(t.l) && !DEMONSTRATIVES.has(t.l)) continue;
    before.push(t);
  }
  const header = a.header;
  const filtered = before.filter((t) => !(header && t.s >= header.s && t.e <= header.e));
  if (filtered.length) return filtered;
  // "water stain on the ceiling" -> ceiling
  const conds = findConditions(toks, a.ci, toks.length);
  const last = conds[conds.length - 1];
  if (last) {
    let m = last.tj;
    while (m < toks.length && (PREPOSITIONS.has(toks[m].l) || DETERMINERS.has(toks[m].l))) m++;
    const np = npOf(toks.slice(m));
    if (np.length) return np;
  }
  if (header) return null;
  return null;
}

function resolvePronouns(s: string, antecedent: string | null): string {
  if (!antecedent) return s;
  return s.replace(/\b(it's|it is)\b/gi, `${antecedent} is`).replace(/\bit\b/gi, antecedent).replace(/\bthey're\b/gi, `${antecedent} are`);
}

function splitByQuantities(a: Analysis, qs: QtyMatch[]): { obj: Tok[]; quantity: QtyMatch | null }[] {
  const objSet = new Set(a.obj);
  const inObj = qs.filter((q) => objSet.has(a.toks[q.ti]) || objSet.has(a.toks[q.numTi]));
  if (inObj.length >= 2 && a.verbs.length) {
    const cuts: number[] = [];
    for (let k = 1; k < inObj.length; k++) {
      let cut = -1;
      for (let t = inObj[k].ti - 1; t >= inObj[k - 1].tj; t--) {
        if (/^(and|,|plus|&)$/.test(a.toks[t].l)) {
          cut = t;
          break;
        }
      }
      if (cut < 0) return [{ obj: a.obj, quantity: inObj[0] }];
      cuts.push(cut);
    }
    const groups: { obj: Tok[]; quantity: QtyMatch | null }[] = [];
    let start = a.toks.indexOf(a.obj[0]);
    cuts.forEach((cut, k) => {
      groups.push({ obj: a.toks.slice(start, cut), quantity: inObj[k] });
      start = cut + 1;
      if (a.toks[start]?.l === "and") start++;
    });
    groups.push({ obj: a.toks.slice(start), quantity: inObj[inObj.length - 1] });
    return groups;
  }
  return [{ obj: a.obj, quantity: inObj[0] ?? qs[0] ?? null }];
}

interface Built {
  item: ExtractedItem;
  obsKind: ObservationKind;
  head: string | null;
  usedAntecedent: boolean;
  emptyObj: boolean;
}

function buildAction(text: string, a: Analysis, obj: Tok[], q: QtyMatch | null, dims: DimMatch[], antecedent: string | null, loc: string | null, objStartIdx: number): Built {
  void objStartIdx;
  const flags: ReviewFlag[] = [];
  const remove = new Set<Tok>();
  const idx = (t: Tok) => a.toks.indexOf(t);
  const objSet = new Set(obj);
  // quantities (all spoken quantities are removed from the action text; the chosen one becomes the item quantity)
  const { quantities } = findQuantities(text, a.toks);
  for (const qq of quantities) {
    const to = qq.countNoun ? qq.numTj : qq.tj;
    for (let k = qq.ti; k < to; k++) remove.add(a.toks[k]);
    if (!qq.countNoun && a.toks[qq.tj]?.l === "of") remove.add(a.toks[qq.tj]);
  }
  for (const d of dims) {
    if (d.lumber) continue;
    for (let k = d.ti; k < d.tj; k++) remove.add(a.toks[k]);
    if (a.toks[d.tj]?.l === "of") remove.add(a.toks[d.tj]);
  }
  // location prepositional phrases ("in the kitchen")
  for (const l of a.locs) {
    if (!l.viaPrep || l === a.header) continue;
    for (let k = l.prepTi; k < l.tj; k++) remove.add(a.toks[k]);
  }
  // fillers / priority words
  for (let k = 0; k < a.toks.length; k++) {
    for (const f of FILLERS) {
      const j = matchSeq(a.toks, k, f);
      if (j > 0) {
        for (let m = k; m < j; m++) remove.add(a.toks[m]);
        k = j - 1;
        break;
      }
    }
  }
  // build kept object tokens with pronoun resolution
  let usedAntecedent = false;
  const unresolved: string[] = [];
  const kept: Tok[] = [];
  for (let k = 0; k < obj.length; k++) {
    const t = obj[k];
    if (remove.has(t)) continue;
    const next = obj[k + 1];
    if (DETERMINERS.has(t.l)) {
      const standalone = DEMONSTRATIVES.has(t.l) && (!next || next.k === "p" || PREPOSITIONS.has(next.l) || NP_STOP.has(next.l) || remove.has(next));
      if (!standalone) continue;
    }
    if (PRONOUNS_RESOLVABLE.has(t.l) || (DEMONSTRATIVES.has(t.l))) {
      if (antecedent) {
        kept.push(fakeTok(antecedent, t));
        usedAntecedent = true;
      } else {
        unresolved.push(t.t);
        kept.push(t);
      }
      continue;
    }
    // sentence-initial capital on a common word ("Trees need trimming" -> "Trim trees")
    if (t.s === a.toks[a.ci]?.s && /^[A-Z][a-z]+$/.test(t.t) && !/^(I)$/.test(t.t)) kept.push({ ...t, t: t.t.toLowerCase() });
    else kept.push(t);
  }
  while (kept.length && TRAILING_JUNK.has(kept[kept.length - 1].l)) kept.pop();
  while (kept.length && (kept[0].k === "p" || kept[0].l === "of")) kept.shift();
  let objText = joinToks(kept);
  const emptyObj = !objText;
  if (!objText && loc) objText = loc.charAt(0).toLowerCase() + loc.slice(1);
  // verb display
  const displays: string[] = [];
  for (const v of a.verbs) if (!displays.some((d) => d.toLowerCase() === v.display.toLowerCase())) displays.push(v.display);
  const verbText = displays.map((d, i) => (i === 0 ? d : d.toLowerCase())).join(" and ");
  const category: ScopeCategory = a.verbs.some((v) => v.category === "replace") ? "replace" : a.verbs[a.verbs.length - 1]?.category ?? "other";
  const np = npOf(kept);
  const tr = inferTrade(a.verbs, np, kept, a.toks);
  const span = cleanSpan(text, a);
  let proposedAction = objText ? `${verbText} ${objText}` : verbText;
  proposedAction = proposedAction.replace(/\s+/g, " ").replace(/\s+([,.;:])/g, "$1").trim();
  let existingCondition: string | null = null;
  let obsKind: ObservationKind = category === "maintain" || category === "clean" ? "maintenance" : "request";
  const objConds = findConditions(obj, 0, obj.length).filter((c) => !obj.slice(c.ti, c.tj).some((t) => remove.has(t)));
  if (objConds.length) {
    const ctoks = obj.filter((t) => !remove.has(t) && !DETERMINERS.has(t.l));
    const npc = (() => {
      const out: Tok[] = [];
      for (const t of ctoks) {
        if (NP_STOP.has(t.l) || t.t === ",") break;
        out.push(t);
      }
      return out;
    })();
    existingCondition = capitalize(joinToks(npc));
    obsKind = strongestKind(objConds) ?? obsKind;
  }
  // quantity
  let quantity: ExtractedItem["quantity"] = null;
  if (q) {
    quantity = { value: q.value, unit: q.unit, status: q.status, spokenText: q.spokenText };
    const unitLong = isKnownUnit(q.unit) ? UNIT_LABELS[q.unit].long : q.unit;
    const npText = joinToks(np) || "this work";
    if (q.range) flags.push({ code: "quantity_uncertain", message: `A range was given ("${q.spokenText}"); the upper value was recorded — confirm the actual quantity.`, question: `What is the exact quantity of ${npText} (${unitLong})?` });
    else if (q.hedged) flags.push({ code: "quantity_uncertain", message: `Quantity was stated approximately ("${q.spokenText}") — verify before pricing.`, question: `What is the exact quantity of ${npText} (${unitLong})?` });
    if (q.unit === "yd") flags.push({ code: "unit_ambiguous", message: `Unit "yards" is ambiguous.`, question: "Is that cubic yards, square yards or linear yards?" });
  } else {
    const need = needsQuantity(category, a.verbs, tr.trade, np, kept);
    if (need) {
      const dim = dims.find((d) => !d.lumber);
      flags.push({
        code: "quantity_missing",
        message: dim ? `Quantity not stated (dimensions mentioned: "${dim.text}") — needed for pricing and materials.` : "Quantity not stated — needed for pricing and materials.",
        question: need.question,
      });
    }
  }
  if (!loc) flags.push({ code: "location_unknown", message: "No room or area was mentioned.", question: "Which room or area is this work in?" });
  if (unresolved.length) flags.push({ code: "multiple_interpretations", message: `Unclear reference "${unresolved[0]}".`, question: `What does "${unresolved[0]}" refer to?` });
  if (emptyObj && !loc) flags.push({ code: "multiple_interpretations", message: "The object of this work was not stated.", question: `What should be ${PAST[category] ?? "worked on"}?` });
  if (a.tentative && !(q && q.spokenText.toLowerCase().includes(a.tentative.toLowerCase()))) flags.push({ code: "low_confidence", message: `Spoken tentatively ("${a.tentative}") — confirm this work is wanted.`, question: "Should this work be included in the scope?" });
  if (!tr.certain) flags.push({ code: "trade_uncertain", message: "Trade could not be determined from what was said.", question: "Which trade should perform this work?" });
  // hazards inside an action clause: never state a conclusion; recommend evaluation
  const hazards = findHazards(text.slice(span.s, span.e));
  let priority = a.priority;
  let trade = tr.trade;
  let cat = category;
  if (hazards.length) {
    const h = [...hazards].sort((x, y) => PRIORITY_RANK[y.priority] - PRIORITY_RANK[x.priority])[0];
    flags.unshift({ code: "safety_or_specialist", message: SAFETY_FLAG_MESSAGE });
    proposedAction = evaluatePhrase(a, h);
    priority = maxPriority(priority, h.priority);
    trade = h.trade;
    cat = "inspect";
    existingCondition = `As stated: "${text.slice(span.s, span.e)}"`;
    obsKind = a.condKind ?? "deficiency";
    // quantity questions are moot until evaluated
    for (let k = flags.length - 1; k >= 0; k--) if (flags[k].code === "quantity_missing") flags.splice(k, 1);
  }
  void idx;
  void objSet;
  const item: ExtractedItem = {
    locationLabel: loc, trade, category: cat, proposedAction, requestedWork: text.slice(span.s, span.e), existingCondition, quantity, priority,
    span: { start: span.s, end: span.e }, confidence: confidenceOf(flags, hazards.length ? 0.7 : 0.85), flags,
  };
  const npStr = np.length ? joinToks(np) : null;
  const built: Built = { item, obsKind, head: npStr, usedAntecedent, emptyObj };
  return built;
}
