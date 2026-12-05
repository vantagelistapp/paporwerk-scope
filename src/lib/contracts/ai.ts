import type { ExtractionInput, ExtractionResult } from "./extraction";

/**
 * Provider-independent AI adapter interfaces. Implementations live in src/server/ai/providers.
 * Every call that can cost money goes through `meteredCall()` (src/server/ai/metering.ts), which
 * enforces per-org plan limits and the global hard ceiling BEFORE the provider is invoked.
 */

export interface TranscriptSegment {
  start: number; // ms
  end: number; // ms
  text: string;
}

export interface TranscriptionResult {
  text: string;
  language?: string;
  segments?: TranscriptSegment[];
  durationSec?: number;
}

export interface TranscriptionProvider {
  readonly id: string;
  readonly paid: boolean;
  estimateCostMicros(durationSec: number): number;
  transcribe(audio: Buffer, mimeType: string, opts?: { language?: string; prompt?: string }): Promise<TranscriptionResult>;
}

export interface ExtractionProvider {
  readonly id: string;
  readonly paid: boolean;
  estimateCostMicros(input: ExtractionInput): number;
  extract(input: ExtractionInput): Promise<ExtractionResult>;
}

export interface PhotoDescriptionResult {
  description: string; // visible conditions only
  tags: string[];
  /** Model's own hedges; the UI shows these as "suggested — confirm before use". */
  caveats: string[];
}

export interface VisionProvider {
  readonly id: string;
  readonly paid: boolean;
  estimateCostMicros(): number;
  describe(image: Buffer, mimeType: string, context?: { location?: string; trade?: string }): Promise<PhotoDescriptionResult>;
}

/** Guardrail text that EVERY generative prompt must include. */
export const AI_GUARDRAILS = `You assist a contractor in documenting a property. Rules:
- Describe only what is explicitly stated in the input or plainly visible. Never invent conditions, dimensions, defects, causes or completed work.
- Do not state or imply structural engineering conclusions, code compliance, or certification.
- Do not identify mold, asbestos, lead or other hazardous materials; at most say "possible discoloration/staining — recommend evaluation by a qualified professional".
- Do not claim hidden damage. Do not guess measurements. If a quantity is unclear, mark it uncertain.
- Do not make commitments, prices or schedules on behalf of the contractor.`;
