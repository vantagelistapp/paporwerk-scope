import "server-only";
import type { OrgContext } from "@/server/context";
import type { ReviewFlag } from "@/lib/contracts/trace";

/**
 * CONTRACT (Lane G implements; Lane D/E calls).
 * Turns a stored transcript (uses editedText ?? originalText) into observations + draft scope items,
 * persisting them with TraceRefs. Idempotent per transcript: re-running replaces items that are
 * still `origin in (rules, ai)` AND not user-confirmed; user-confirmed/edited items are kept.
 */
export interface ProcessTranscriptOptions {
  walkthroughId?: string | null;
  /** Area the user was "standing in" when recording; used when no location is spoken. */
  areaId?: string | null;
}
export interface ProcessTranscriptResult {
  observationIds: string[];
  scopeItemIds: string[];
  createdAreaIds: string[];
  clarifications: { scopeItemId: string | null; question: string }[];
  flags: { scopeItemId: string; flags: ReviewFlag[] }[];
  engine: string;
}
export async function processTranscript(ctx: OrgContext, transcriptId: string, opts: ProcessTranscriptOptions = {}): Promise<ProcessTranscriptResult> {
  void ctx; void transcriptId; void opts;
  throw new Error("processTranscript not implemented yet (Lane G)");
}
