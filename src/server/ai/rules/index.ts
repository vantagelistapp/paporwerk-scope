/**
 * Deterministic, zero-cost extraction provider ("rules@1"). Pure: no I/O.
 */
import type { ExtractionProvider } from "@/lib/contracts/ai";
import type { ExtractionInput, ExtractionResult } from "@/lib/contracts/extraction";
import { extractRules, RULES_ENGINE_ID } from "./extract";

export { extractRules, RULES_ENGINE_ID } from "./extract";
export { parseNumber } from "./numbers";
export { findQuantities } from "./quantity";
export { findHazards } from "./analyze";
export { tokenize } from "./text";

export const rulesProvider: ExtractionProvider = {
  id: RULES_ENGINE_ID,
  paid: false,
  estimateCostMicros: () => 0,
  extract: async (input: ExtractionInput): Promise<ExtractionResult> => extractRules(input),
};
