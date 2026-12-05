import { z } from "zod";
import { TRADES, SCOPE_CATEGORIES, QUANTITY_STATUSES, PRIORITIES, OBSERVATION_KINDS } from "./domain";
import type { ReviewFlag, TraceRef } from "./trace";

/**
 * Output contract for any scope extractor (deterministic rules engine or an LLM adapter).
 * The LLM path MUST validate against `ExtractionResultSchema` and every item MUST cite a
 * character span in the input text. Items whose span does not literally occur in the input
 * are discarded by `validateGrounding()` — this is how "AI must not invent conditions" is enforced.
 */

export const ExtractedQuantitySchema = z.object({
  value: z.string().regex(/^\d+(\.\d+)?$/), // decimal string, never a float
  unit: z.string(), // UnitCode or custom
  status: z.enum(QUANTITY_STATUSES),
  spokenText: z.string(), // exactly what was said, e.g. "approximately twelve feet"
});
export type ExtractedQuantity = z.infer<typeof ExtractedQuantitySchema>;

export const ExtractedItemSchema = z.object({
  locationLabel: z.string().nullable(),
  trade: z.enum(TRADES),
  category: z.enum(SCOPE_CATEGORIES),
  proposedAction: z.string().min(1), // normalized professional phrasing
  requestedWork: z.string(), // verbatim clause from input
  existingCondition: z.string().nullable(),
  quantity: ExtractedQuantitySchema.nullable(),
  priority: z.enum(PRIORITIES).default("normal"),
  span: z.object({ start: z.number().int().nonnegative(), end: z.number().int().positive() }),
  confidence: z.number().min(0).max(1),
  flags: z.array(z.object({ code: z.string(), message: z.string(), question: z.string().optional() })),
});
export type ExtractedItem = z.infer<typeof ExtractedItemSchema> & { flags: ReviewFlag[] };

export const ExtractedObservationSchema = z.object({
  locationLabel: z.string().nullable(),
  text: z.string(),
  kind: z.enum(OBSERVATION_KINDS),
  trade: z.enum(TRADES).nullable(),
  span: z.object({ start: z.number().int().nonnegative(), end: z.number().int().positive() }),
  itemIndexes: z.array(z.number().int()), // which ExtractedItems came from this observation
});
export type ExtractedObservation = z.infer<typeof ExtractedObservationSchema>;

export const ExtractionResultSchema = z.object({
  observations: z.array(ExtractedObservationSchema),
  items: z.array(ExtractedItemSchema),
  locations: z.array(z.string()),
  clarifications: z.array(z.object({ itemIndex: z.number().int().nullable(), question: z.string() })),
});
export type ExtractionResult = {
  observations: ExtractedObservation[];
  items: ExtractedItem[];
  locations: string[];
  clarifications: { itemIndex: number | null; question: string }[];
  engine: string; // "rules@1" | "anthropic:<model>" ...
};

export interface ExtractionInput {
  text: string;
  /** Known area names in this project — helps location recognition. */
  knownLocations?: string[];
  /** Location to assume when none is spoken (e.g. the area the user is standing in). */
  defaultLocation?: string | null;
}

/** Helper for persisting: convert extraction span to TraceRef. */
export function spanTrace(transcriptId: string, text: string, span: { start: number; end: number }): TraceRef {
  return { kind: "transcript", transcriptId, start: span.start, end: span.end, quote: text.slice(span.start, span.end) };
}
