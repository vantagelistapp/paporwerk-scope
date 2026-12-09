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
