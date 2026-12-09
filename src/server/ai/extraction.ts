import "server-only";
import type { ExtractionProvider } from "@/lib/contracts/ai";
import type { ExtractionInput, ExtractionResult } from "@/lib/contracts/extraction";
import type { OrgContext } from "@/server/context";
import { env } from "@/server/env";
import { AppError } from "@/server/errors";
import { metered } from "@/server/ai/metering";
import { rulesProvider } from "@/server/ai/rules";
import { validateGrounding, type GroundingReport } from "@/server/ai/rules/grounding";
import { anthropicExtractionProvider } from "@/server/ai/providers/anthropic-extract";
import { openaiExtractionProvider } from "@/server/ai/providers/openai-extract";

export { validateGrounding } from "@/server/ai/rules/grounding";
export type { GroundingReport } from "@/server/ai/rules/grounding";

export interface ExtractionRun extends ExtractionResult {
  /** Why the configured paid provider was not used (null when it ran or rules was configured). */
  fallbackReason: string | null;
  grounding: GroundingReport | null;
}

/** The configured paid provider, or null (rules) with the reason. */
export function configuredExtractionProvider(): { provider: ExtractionProvider | null; reason: string | null } {
  const e = env();
  if (e.AI_EXTRACTION_PROVIDER === "anthropic") {
    if (!e.ANTHROPIC_API_KEY) return { provider: null, reason: "ANTHROPIC_API_KEY missing" };
    return { provider: anthropicExtractionProvider(), reason: null };
  }
  if (e.AI_EXTRACTION_PROVIDER === "openai") {
    if (!e.OPENAI_API_KEY) return { provider: null, reason: "OPENAI_API_KEY missing" };
    return { provider: openaiExtractionProvider(), reason: null };
  }
  return { provider: null, reason: null };
}

/**
 * Runs scope extraction for an org. Without an explicit `opts.provider` this is ALWAYS the free
 * rules engine: automatic per-capture processing never spends money. Paid models run only through
 * the explicit "Draft scope with AI" action (services/ai-drafting.ts), which shows a cost estimate
 * first and checks the global kill switch, the org opt-in and both spend caps.
 * With an explicit paid provider: Paid providers run through metered() and their output is
 * grounding-validated; on missing key, limit errors or provider failure we fall back to the
 * deterministic rules engine (which also counts as a processing run). `engine` records what ran.
 */
export async function runExtraction(ctx: OrgContext, input: ExtractionInput, opts: { provider?: ExtractionProvider | null } = {}): Promise<ExtractionRun> {
  const chosen = { provider: opts.provider ?? null, reason: null as string | null };
  let fallbackReason = chosen.reason;
  if (chosen.provider && chosen.provider.paid) {
    const p = chosen.provider;
    try {
      const raw = await metered(ctx, { provider: p, operation: "extract", estimateMicros: p.estimateCostMicros(input), units: String(input.text.length) }, () => p.extract(input));
      const { result, report } = validateGrounding(input, raw);
      return { ...result, engine: raw.engine || p.id, fallbackReason: null, grounding: report };
    } catch (e) {
      fallbackReason = e instanceof AppError && e.code === "limit" ? `limit: ${e.message}` : `provider failed: ${e instanceof Error ? e.message : String(e)}`;
    }
  }
  const r = await metered(ctx, { provider: rulesProvider, operation: "extract", estimateMicros: 0, units: String(input.text.length) }, () => rulesProvider.extract(input));
  return { ...r, fallbackReason, grounding: null };
}
