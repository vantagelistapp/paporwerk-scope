import "server-only";
import type { ExtractionProvider } from "@/lib/contracts/ai";
import { ExtractionResultSchema, type ExtractionInput, type ExtractionResult } from "@/lib/contracts/extraction";
import { env } from "@/server/env";
import { EXTRACTION_SYSTEM_PROMPT, estimateTokens, extractionUserPrompt, parseExtractionJson } from "@/server/ai/rules/prompt";
import { afterBilling } from "@/server/ai/paid-error";
import { callAnthropic, toStrictJsonSchema, tokenCostMicros } from "./anthropic-common";

export { anthropicPrices } from "./anthropic-common";

const MAX_TOKENS = 16_000;
let schemaCache: Record<string, unknown> | null = null;
const extractionSchema = () => (schemaCache ??= toStrictJsonSchema(ExtractionResultSchema));

/**
 * Single-transcript extraction adapter (Claude, structured outputs). Model: ANTHROPIC_MODEL
 * (default claude-opus-5-5). Output is zod-validated here and grounding-validated by the caller.
 */
export function anthropicExtractionProvider(opts: { apiKey?: string; model?: string; fetchImpl?: typeof fetch } = {}): ExtractionProvider {
  const model = opts.model ?? env().ANTHROPIC_MODEL;
  const apiKey = opts.apiKey ?? env().ANTHROPIC_API_KEY;
  const provider: ExtractionProvider = {
    id: `anthropic:${model}`,
    paid: true,
    estimateCostMicros(input: ExtractionInput) {
      const inTok = estimateTokens(EXTRACTION_SYSTEM_PROMPT().length + extractionUserPrompt(input).length) + 600; // + schema
      // JSON output ~3x the input text plus overhead; adaptive thinking is billed as output, so double it.
      const outTok = Math.min(MAX_TOKENS, (estimateTokens(input.text.length) * 3 + 1500) * 2);
      return tokenCostMicros(model, inTok, outTok);
    },
    async extract(input: ExtractionInput): Promise<ExtractionResult> {
      const reply = await callAnthropic({
        apiKey: apiKey ?? "", model, system: EXTRACTION_SYSTEM_PROMPT(), content: extractionUserPrompt(input), maxTokens: MAX_TOKENS,
        effort: env().ANTHROPIC_EFFORT, jsonSchema: extractionSchema(), timeoutMs: 90_000, fetchImpl: opts.fetchImpl, estimateMicros: provider.estimateCostMicros(input),
      });
      // billed: a parse failure still costs reply.costMicros (PaidCallError → metered records it)
      const parsed = afterBilling(reply.costMicros, () => parseExtractionJson(reply.text));
      return { ...parsed, engine: `anthropic:${model}` } as ExtractionResult;
    },
  };
  return provider;
}
