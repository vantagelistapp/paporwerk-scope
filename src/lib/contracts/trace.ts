/**
 * Traceability contract. Every generated scope item must carry at least one TraceRef
 * pointing at the evidence it is derived from. Items with no trace are "manual" and
 * attributed to the user who created them.
 */
export type TraceRef =
  | { kind: "transcript"; transcriptId: string; start: number; end: number; quote: string }
  | { kind: "observation"; observationId: string; quote?: string }
  | { kind: "photo"; photoId: string; /** Drafted from this photo's text: the exact words used. */ quote?: string; field?: "caption" | "ai_description" }
  | { kind: "project_notes"; projectId: string; start: number; end: number; quote: string }
  | { kind: "measurement"; measurementId: string }
  | { kind: "user_instruction"; userId: string; at: string; note?: string }
  | { kind: "template"; templateId: string; itemKey: string };

export type ReviewFlagCode =
  | "quantity_uncertain" // spoken with "about", "approximately", "maybe"...
  | "quantity_missing" // work implies a quantity but none was given
  | "unit_ambiguous"
  | "location_unknown"
  | "trade_uncertain"
  | "multiple_interpretations"
  | "safety_or_specialist" // possible structural / hazardous / mold language: requires qualified professional
  | "low_confidence"
  | "field_check"; // drafted suggestion that must be verified on site before it is relied on

export interface ReviewFlag {
  code: ReviewFlagCode;
  message: string; // user-facing explanation
  question?: string; // follow-up clarification prompt to show the user
}
