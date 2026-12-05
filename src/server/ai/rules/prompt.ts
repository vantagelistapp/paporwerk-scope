/**
 * Prompt for LLM extraction adapters (Anthropic / OpenAI). Pure — no I/O.
 * Always embeds AI_GUARDRAILS. Output is validated with ExtractionResultSchema and
 * then validateGrounding() before anything is persisted.
 */
import { z } from "zod";
import { AI_GUARDRAILS } from "@/lib/contracts/ai";
import { ExtractionResultSchema, type ExtractionInput } from "@/lib/contracts/extraction";
import { TRADES, SCOPE_CATEGORIES, UNITS } from "@/lib/contracts/domain";

let schemaJson: string | null = null;
function schemaText() {
  if (!schemaJson) {
    try {
      schemaJson = JSON.stringify(z.toJSONSchema(ExtractionResultSchema, { io: "input" }));
    } catch {
      schemaJson = "{observations:[{locationLabel,text,kind,trade,span:{start,end},itemIndexes}],items:[{locationLabel,trade,category,proposedAction,requestedWork,existingCondition,quantity:{value,unit,status,spokenText}|null,priority,span:{start,end},confidence,flags:[{code,message,question}]}],locations:[],clarifications:[{itemIndex,question}]}";
    }
  }
  return schemaJson;
}

export const EXTRACTION_SYSTEM_PROMPT = () => `${AI_GUARDRAILS}

Task: convert a contractor's spoken or typed walkthrough notes into draft scope-of-work items and observations.

Output: ONE JSON object and nothing else, matching this JSON Schema:
${schemaText()}

Rules:
- One item per actionable clause. "Master bathroom, replace the vanity, repair the drywall behind it" = two items in "Master bathroom".
- span.start/span.end are character offsets into the ORIGINAL input text; requestedWork MUST equal input.slice(start, end) exactly (verbatim, same case and punctuation).
- locationLabel: the most recently spoken room/area (carry it forward); prefer an exact name from knownLocations; else defaultLocation; else null with a "location_unknown" flag.
- trade: one of ${TRADES.join(", ")}. category: one of ${SCOPE_CATEGORIES.join(", ")}.
- proposedAction: short professional phrasing faithful to what was said (e.g. "Replace vanity", "Repair drywall behind vanity"). Resolve pronouns. Do not add materials, specs or work that was not said.
- quantity: ONLY if a number was spoken. value is a decimal string; unit is one of ${UNITS.join(", ")} or the stated unit verbatim (e.g. "sq yd"); spokenText is the exact words including hedges (e.g. "approximately twelve feet"). Hedged ("about", "maybe", "-ish", "I think") => status "approximate" plus flag "quantity_uncertain". Exact => "confirmed". Never compute or guess a number.
- Work that needs a quantity but none was said => quantity null and flag "quantity_missing" with a clarifying question (e.g. "How many square feet of wall area should be painted?").
- existingCondition: only conditions the speaker stated, nearly verbatim; otherwise null.
- Mold, mildew, asbestos, lead paint, structural, foundation cracks, sagging, load-bearing, rot in framing, gas smell, sparking, scorching, knob and tube: flag "safety_or_specialist" with message "Recommend evaluation by a qualified professional", category "inspect", and proposedAction like "Evaluate discoloration on ceiling — recommend qualified professional assessment". Never name the hazard as a conclusion.
- Flag codes allowed: quantity_uncertain, quantity_missing, unit_ambiguous, location_unknown, trade_uncertain, multiple_interpretations, safety_or_specialist, low_confidence.
- observations: the verbatim statements (kind: existing_condition, damage, deficiency, maintenance, progress, request, note) with spans and the indexes of items derived from them.
- clarifications: every question the user should answer (itemIndex null for questions not tied to an item).`;

export function extractionUserPrompt(input: ExtractionInput) {
  return JSON.stringify({ text: input.text, knownLocations: input.knownLocations ?? [], defaultLocation: input.defaultLocation ?? null });
}

/** Parse model text into a validated result (throws on invalid output). */
export function parseExtractionJson(raw: string) {
  let s = raw.trim();
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (fence) s = fence[1].trim();
  const first = s.indexOf("{");
  const last = s.lastIndexOf("}");
  if (first < 0 || last < first) throw new Error("Model returned no JSON object");
  const data = JSON.parse(s.slice(first, last + 1));
  return ExtractionResultSchema.parse(data);
}

/** Rough token estimate (chars / 3.5). */
export function estimateTokens(chars: number) {
  return Math.ceil(chars / 3.5);
}
