/**
 * Grounding validation for ANY extraction result (LLM output in particular).
 * Enforces "AI must not invent conditions/dimensions":
 *  - items whose quoted text does not literally occur in the input are dropped,
 *  - spans are repaired when the quote exists elsewhere,
 *  - quantities whose spokenText is not inside the item's span (or whose number
 *    differs from what was said) are removed and flagged,
 *  - hedged quantities are forced to "approximate",
 *  - existing conditions not supported by the input are removed,
 *  - hazard language is re-phrased as an evaluation recommendation.
 * Pure function.
 */
import type { ExtractedItem, ExtractedObservation, ExtractionInput, ExtractionResult } from "@/lib/contracts/extraction";
import type { ReviewFlag } from "@/lib/contracts/trace";
import { findHazards } from "./analyze";
import { extractRules } from "./extract";
import { SAFETY_FLAG_MESSAGE } from "./lexicon";
import { findQuantities } from "./quantity";
import { tokenize } from "./text";

export interface GroundingReport {
  droppedItems: { index: number; reason: string; requestedWork: string }[];
  droppedObservations: number;
  repairedSpans: number;
  removedQuantities: number;
  removedConditions: number;
  safetyRewrites: number;
}

const HEDGE_RE = /\b(about|approx(imately)?|around|roughly|maybe|probably|give or take|or so|i think|i'd say|i guess|close to|nearly|almost|estimated|ballpark|something like|more or less)\b|ish\b/i;
const IDENTIFYING_RE = /\b(mou?ld|mildew|asbestos|lead[- ]based|lead paint|structural(ly)? (damage|failure|issue|problem)|foundation failure|termite damage|rot(ted|ten)? (joist|beam)s?)\b/i;

const FLAG_CODES = new Set(["quantity_uncertain", "quantity_missing", "unit_ambiguous", "location_unknown", "trade_uncertain", "multiple_interpretations", "safety_or_specialist", "low_confidence"]);

function locate(text: string, quote: string, near: number): { start: number; end: number } | null {
  if (!quote) return null;
  let best = -1;
  let from = 0;
  for (;;) {
    const i = text.indexOf(quote, from);
    if (i < 0) break;
    if (best < 0 || Math.abs(i - near) < Math.abs(best - near)) best = i;
    from = i + 1;
  }
  return best < 0 ? null : { start: best, end: best + quote.length };
}

function contentWords(s: string) {
  return s.toLowerCase().replace(/^as stated:\s*/, "").match(/[a-z]{4,}/g) ?? [];
}

function addFlag(flags: ReviewFlag[], f: ReviewFlag) {
  if (!flags.some((x) => x.code === f.code)) flags.push(f);
}

export function validateGrounding(input: ExtractionInput, result: ExtractionResult): { result: ExtractionResult; report: GroundingReport } {
  const text = input.text ?? "";
  const lowerText = text.toLowerCase();
  const report: GroundingReport = { droppedItems: [], droppedObservations: 0, repairedSpans: 0, removedQuantities: 0, removedConditions: 0, safetyRewrites: 0 };
  const indexMap = new Map<number, number>();
  const items: ExtractedItem[] = [];

  result.items.forEach((raw, idx) => {
    const flags = (raw.flags ?? []).map((f) => (FLAG_CODES.has(f.code) ? f : { ...f, code: "low_confidence" })) as ReviewFlag[];
    const it: ExtractedItem = { ...raw, flags, span: { ...raw.span }, quantity: raw.quantity ? { ...raw.quantity } : null };
    const inBounds = it.span.start >= 0 && it.span.end <= text.length && it.span.end > it.span.start;
    const atSpan = inBounds ? text.slice(it.span.start, it.span.end) : "";
    const quote = it.requestedWork?.trim() ? it.requestedWork : atSpan;
    if (!quote || atSpan !== quote) {
      const found = locate(text, quote, it.span.start);
      if (!found) {
        report.droppedItems.push({ index: idx, reason: "quoted text not found in input", requestedWork: it.requestedWork });
        return;
      }
      it.span = found;
      report.repairedSpans++;
    }
    it.requestedWork = text.slice(it.span.start, it.span.end);
    const spanText = it.requestedWork;

    // quantities must be literally inside the span and numerically match what was said
    if (it.quantity) {
      const q = it.quantity;
      let ok = spanText.includes(q.spokenText) && q.spokenText.trim().length > 0;
      if (ok) {
        const parsed = findQuantities(q.spokenText, tokenize(q.spokenText)).quantities[0];
        if (!parsed || parsed.value !== q.value) ok = false;
      }
      if (!ok) {
        it.quantity = null;
        report.removedQuantities++;
        it.flags = it.flags.filter((f) => f.code !== "quantity_uncertain") as ExtractedItem["flags"];
        addFlag(it.flags, { code: "quantity_missing", message: "A quantity was suggested that could not be matched to what was said — please enter it.", question: "What quantity should be used for this item?" });
      } else if (HEDGE_RE.test(q.spokenText) && q.status === "confirmed") {
        q.status = "approximate";
        addFlag(it.flags, { code: "quantity_uncertain", message: `Quantity was stated approximately ("${q.spokenText}") — verify before pricing.` });
      }
    }

    // conditions must be supported by the input
    if (it.existingCondition) {
      const words = contentWords(it.existingCondition);
      const unsupported = words.filter((w) => !lowerText.includes(w.slice(0, Math.max(4, w.length - 2))));
      if (words.length && unsupported.length > 0) {
        it.existingCondition = null;
        report.removedConditions++;
        addFlag(it.flags, { code: "low_confidence", message: "A suggested existing condition was not supported by what was said and was removed." });
      }
    }

    // hazard language -> evaluation recommendation, never a conclusion
    if (findHazards(spanText).length) {
      addFlag(it.flags, { code: "safety_or_specialist", message: SAFETY_FLAG_MESSAGE });
      if (IDENTIFYING_RE.test(it.proposedAction) || !/^evaluate\b/i.test(it.proposedAction)) {
        const rules = extractRules({ text: spanText });
        const safe = rules.items.find((r) => r.flags.some((f) => f.code === "safety_or_specialist"));
        it.proposedAction = safe?.proposedAction ?? "Evaluate reported condition — recommend qualified professional assessment";
        it.category = "inspect";
        report.safetyRewrites++;
      }
    } else if (IDENTIFYING_RE.test(it.proposedAction)) {
      it.proposedAction = "Evaluate reported condition — recommend qualified professional assessment";
      it.category = "inspect";
      addFlag(it.flags, { code: "safety_or_specialist", message: SAFETY_FLAG_MESSAGE });
      report.safetyRewrites++;
    }
    indexMap.set(idx, items.length);
    items.push(it);
  });

  const observations: ExtractedObservation[] = [];
  for (const raw of result.observations) {
    const o: ExtractedObservation = { ...raw, span: { ...raw.span } };
    const inBounds = o.span.start >= 0 && o.span.end <= text.length && o.span.end > o.span.start;
    if (!inBounds || text.slice(o.span.start, o.span.end) !== o.text) {
      const found = locate(text, o.text, o.span.start);
      if (!found) {
        report.droppedObservations++;
        continue;
      }
      o.span = found;
      report.repairedSpans++;
    }
    o.itemIndexes = o.itemIndexes.map((i) => indexMap.get(i)).filter((i): i is number => i !== undefined);
    observations.push(o);
  }
  const clarifications = result.clarifications
    .map((c) => ({ itemIndex: c.itemIndex === null ? null : (indexMap.get(c.itemIndex) ?? -1), question: c.question }))
    .filter((c) => c.itemIndex !== -1);
  const locations = [...new Set(items.map((i) => i.locationLabel).filter((l): l is string => !!l).concat(result.locations.filter((l) => lowerText.includes(l.toLowerCase().split(" ")[0] ?? ""))))];
  return { result: { ...result, items, observations, clarifications, locations }, report };
}
