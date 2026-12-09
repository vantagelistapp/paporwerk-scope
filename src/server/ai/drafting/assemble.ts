/**
 * Turns extractor output (model or rules) into grounded, per-source draft candidates. Pure.
 *
 * Grounding is mandatory for model output: each item is re-located inside the text of the source
 * it cites and run through validateGrounding() (drops invented items, removes quantities/conditions
 * that weren't said, rewrites hazard conclusions). Quantities are re-parsed by the deterministic
 * rules engine and must match exactly what was said.
 */
import type { ExtractedItem, ExtractionResult } from "@/lib/contracts/extraction";
import type { ReviewFlag } from "@/lib/contracts/trace";
import { extractRules } from "@/server/ai/rules";
import { validateGrounding } from "@/server/ai/rules/grounding";
import type { DraftModelOutput } from "./prompt";
import type { DraftSource } from "./sources";

export interface DraftCandidate {
  source: DraftSource;
  item: ExtractedItem;
  confidence: number;
  /** "ai" = a paid model proposed it (grounded); "rules" = deterministic engine. */
  engine: "ai" | "rules";
}

export interface AssembleReport {
  droppedItems: { sourceId: string; quote: string; reason: string }[];
  clarifications: { sourceId: string | null; question: string }[];
}

/** Items at or above this confidence with no open flags can be accepted in one tap. */
export const HIGH_CONFIDENCE = 0.8;
/** Model confidence is capped here unless the rules engine independently found the same item. */
export const UNCORROBORATED_MAX_CONFIDENCE = 0.75;

/** A model citation must be a real phrase: at least 3 words or 12 characters. */
export const MIN_QUOTE_WORDS = 3;
export const MIN_QUOTE_CHARS = 12;

export function quoteLongEnough(quote: string): boolean {
  const q = quote.trim();
  return q.length >= MIN_QUOTE_CHARS || q.split(/\s+/).filter(Boolean).length >= MIN_QUOTE_WORDS;
}

/** Work verbs / filler that say nothing about WHAT the item is about. */
const GENERIC_ACTION_WORDS = new Set([
  "replace", "repair", "install", "remove", "patch", "paint", "clean", "inspect", "evaluate", "provide", "check", "verify", "existing", "new", "area",
  "with", "from", "into", "the", "and", "for", "item", "items", "work", "scope", "assess", "assessment", "professional", "qualified", "recommend", "reported",
  "condition", "conditions", "as", "stated", "needed", "required", "per", "unit", "units", "about", "approximately", "approx", "around",
]);
const stem = (w: string) => w.slice(0, Math.max(4, w.length - 2));
const words = (s: string) => (s.toLowerCase().match(/[a-z]{3,}/g) ?? []);

/**
 * The proposed action must be ABOUT the quoted words: at least one content word of the action
 * (ignoring generic work verbs; matched on a stem, so "faucets"≈"faucet") must appear in the quote.
 * An action made only of generic words (e.g. the safety rewrite "Evaluate reported condition") names
 * no object, so there is nothing to contradict the quote.
 */
export function actionOverlapsQuote(action: string, quote: string): boolean {
  const q = words(quote).filter((w) => !GENERIC_ACTION_WORDS.has(w)).map(stem);
  const has = (w: string) => {
    const a = stem(w);
    return q.some((x) => x === a || (x.length >= 4 && a.length >= 4 && (x.startsWith(a) || a.startsWith(x))));
  };
  const content = words(action).filter((w) => !GENERIC_ACTION_WORDS.has(w));
  return content.length === 0 || content.some(has);
}

/**
 * Model items keep their confidence only when the deterministic rules engine found an item on an
 * overlapping span of the same source; otherwise confidence is capped below HIGH_CONFIDENCE so the
 * one-tap "accept high confidence" never accepts an AI-only suggestion.
 */
export function corroborate(ai: DraftCandidate[], rules: DraftCandidate[]): DraftCandidate[] {
  return ai.map((c) => {
    const ok = rules.some((r) => r.source.id === c.source.id && r.item.span.start < c.item.span.end && c.item.span.start < r.item.span.end);
    return ok ? c : { ...c, confidence: Math.min(c.confidence, UNCORROBORATED_MAX_CONFIDENCE) };
  });
}

function addFlag(flags: ReviewFlag[], f: ReviewFlag) {
  if (!flags.some((x) => x.code === f.code)) flags.push(f);
}

/** Adds the "field_check" flag where the evidence is weak or AI-derived. */
export function withFieldCheck(item: ExtractedItem, source: DraftSource, reason: string | null): ExtractedItem {
  const flags = [...item.flags] as ReviewFlag[];
  if (source.aiDerived) addFlag(flags, { code: "field_check", message: "Based on an unconfirmed AI photo description — verify on site." });
  else if (reason) addFlag(flags, { code: "field_check", message: `Verify on site: ${reason.slice(0, 200)}` });
  else if (item.confidence < 0.5) addFlag(flags, { code: "field_check", message: "Low-confidence suggestion — verify on site before relying on it." });
  return { ...item, flags: flags as ExtractedItem["flags"] };
}

export function modelOutputToCandidates(sources: DraftSource[], out: DraftModelOutput, engine: string): { candidates: DraftCandidate[]; report: AssembleReport } {
  const byId = new Map(sources.map((s) => [s.id, s]));
  const report: AssembleReport = { droppedItems: [], clarifications: [] };
  const grouped = new Map<string, { raw: DraftModelOutput["items"][number]; idx: number }[]>();
  out.items.forEach((raw, idx) => {
    if (!byId.has(raw.sourceId)) {
      report.droppedItems.push({ sourceId: raw.sourceId, quote: raw.quote, reason: "unknown source" });
      return;
    }
    if (!quoteLongEnough(raw.quote)) {
      report.droppedItems.push({ sourceId: raw.sourceId, quote: raw.quote, reason: "quote too short to ground the item" });
      return;
    }
    if (!actionOverlapsQuote(raw.proposedAction, raw.quote)) {
      report.droppedItems.push({ sourceId: raw.sourceId, quote: raw.quote, reason: "proposed work is not about the quoted words" });
      return;
    }
    const list = grouped.get(raw.sourceId) ?? [];
    list.push({ raw, idx });
    grouped.set(raw.sourceId, list);
  });
  const candidates: DraftCandidate[] = [];
  for (const [sid, list] of grouped) {
    const source = byId.get(sid)!;
    const text = source.safeText;
    const items: ExtractedItem[] = list.map(({ raw }) => {
      const at = text.indexOf(raw.quote);
      return {
        locationLabel: raw.locationLabel ?? source.areaName,
        trade: raw.trade,
        category: raw.category,
        proposedAction: raw.proposedAction,
        requestedWork: raw.quote,
        existingCondition: raw.existingCondition,
        quantity: raw.quantity,
        priority: raw.priority,
        span: at >= 0 ? { start: at, end: at + raw.quote.length } : { start: 0, end: Math.max(1, Math.min(text.length, raw.quote.length)) },
        confidence: raw.confidence,
        flags: raw.flags.map((f) => ({ code: f.code, message: f.message, ...(f.question ? { question: f.question } : {}) })),
      };
    });
    const result: ExtractionResult = { observations: [], items, locations: [], clarifications: [], engine };
    const { result: grounded, report: g } = validateGrounding({ text }, result);
    for (const d of g.droppedItems) report.droppedItems.push({ sourceId: sid, quote: d.requestedWork, reason: d.reason });
    // map grounded items back to their model item (validateGrounding preserves order of survivors)
    const surviving = list.filter((_, i) => !g.droppedItems.some((d) => d.index === i));
    grounded.items.forEach((it, i) => {
      const raw = surviving[i]?.raw;
      if (!it.locationLabel) addFlag(it.flags as ReviewFlag[], { code: "location_unknown", message: "No room or area was stated for this item." });
      candidates.push({ source, item: withFieldCheck(it, source, raw?.needsFieldCheck ? (raw.fieldCheckReason ?? "suggested by AI") : null), confidence: it.confidence, engine: "ai" });
    });
  }
  for (const c of out.clarifications) if (c.sourceId === null || byId.has(c.sourceId)) report.clarifications.push(c);
  return { candidates, report };
}

/** Free deterministic path: rules engine per source (its location context stays per capture). */
export function rulesCandidates(sources: DraftSource[], knownLocations: string[]): { candidates: DraftCandidate[]; report: AssembleReport } {
  const candidates: DraftCandidate[] = [];
  const report: AssembleReport = { droppedItems: [], clarifications: [] };
  for (const source of sources) {
    const r = extractRules({ text: source.safeText, knownLocations, defaultLocation: source.areaName });
    r.items.forEach((it, i) => {
      candidates.push({ source, item: withFieldCheck(it, source, null), confidence: it.confidence, engine: "rules" });
      for (const c of r.clarifications) if (c.itemIndex === i) report.clarifications.push({ sourceId: source.id, question: c.question });
    });
    for (const c of r.clarifications) if (c.itemIndex === null) report.clarifications.push({ sourceId: source.id, question: c.question });
  }
  return { candidates, report };
}

/** Same-source duplicates (identical quote) collapse to the higher-confidence one. */
export function dedupeCandidates(cands: DraftCandidate[]): DraftCandidate[] {
  const best = new Map<string, DraftCandidate>();
  for (const c of cands) {
    const key = `${c.source.id}|${c.item.span.start}|${c.item.span.end}|${c.item.proposedAction.toLowerCase()}`;
    const cur = best.get(key);
    if (!cur || c.confidence > cur.confidence) best.set(key, c);
  }
  return [...best.values()];
}

export const isHighConfidence = (confidence: number | null, flags: ReviewFlag[]) => (confidence ?? 0) >= HIGH_CONFIDENCE && flags.length === 0;
