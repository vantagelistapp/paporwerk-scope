import "server-only";
import { env } from "@/server/env";
import { callAnthropic, estimateTokens, jsonFromText, toStrictJsonSchema, tokenCostMicros } from "@/server/ai/providers/anthropic-common";
import { afterBilling, PaidCallError } from "@/server/ai/paid-error";
import { DraftModelOutputSchema, draftSystemPrompt, draftUserPrompt, parseDraftOutput, type DraftModelOutput } from "./prompt";
import type { DraftSource } from "./sources";

export interface DraftInput {
  sources: DraftSource[];
  knownLocations: string[];
  nonce: string;
}
export interface DraftReply {
  output: DraftModelOutput;
  /** Actual cost from the provider's usage report (falls back to the estimate when absent). */
  costMicros: number | null;
}

/** A paid model that drafts scope items from a batch of sources (one request per batch). */
export interface DraftingProvider {
  readonly id: string;
  readonly paid: boolean;
  /** Upper-bound estimate in micro-USD; metered() refuses the call if it doesn't fit under the caps. */
  estimateCostMicros(input: DraftInput): number;
  draft(input: DraftInput): Promise<DraftReply>;
}

/**
 * Output cap per batch. Adaptive thinking is billed as output and counts toward max_tokens, so the
 * cap is set well above the estimate for a full batch (DRAFT_CHUNK_CHARS of notes ≈ 12K tokens
 * estimated) — a typical big walkthrough never hits max_tokens. Unused headroom costs nothing.
 */
export const DRAFT_MAX_TOKENS = 32_000;
const MAX_TOKENS = DRAFT_MAX_TOKENS;
let schemaCache: Record<string, unknown> | null = null;
export const draftJsonSchema = () => (schemaCache ??= toStrictJsonSchema(DraftModelOutputSchema));

/**
 * Output budget (upper bound): ~1 item per 250 input chars × ~110 JSON tokens + 800 overhead,
 * doubled for adaptive thinking (billed as output). Uncapped, so callers can compare it with
 * DRAFT_MAX_TOKENS (cost estimates cap it there: the provider can't bill more).
 */
export function estimateDraftOutputTokens(inputChars: number) {
  return Math.ceil((Math.ceil(inputChars / 250) * 110 + 800) * 2);
}

export function anthropicDraftingProvider(opts: { apiKey?: string; model?: string; fetchImpl?: typeof fetch } = {}): DraftingProvider {
  const model = opts.model ?? env().ANTHROPIC_MODEL;
  const apiKey = opts.apiKey ?? env().ANTHROPIC_API_KEY ?? "";
  return {
    id: `anthropic:${model}`,
    paid: true,
    estimateCostMicros(input) {
      const user = draftUserPrompt(input.sources, input.knownLocations, input.nonce);
      const schemaChars = JSON.stringify(draftJsonSchema()).length;
      const inTok = estimateTokens(draftSystemPrompt().length + user.length + schemaChars);
      const textChars = input.sources.reduce((n, s) => n + s.safeText.length, 0);
      return tokenCostMicros(model, inTok, Math.min(MAX_TOKENS, estimateDraftOutputTokens(textChars)));
    },
    async draft(input) {
      const reply = await callAnthropic({
        apiKey, model, system: draftSystemPrompt(), content: draftUserPrompt(input.sources, input.knownLocations, input.nonce), maxTokens: MAX_TOKENS,
        effort: env().ANTHROPIC_EFFORT, jsonSchema: draftJsonSchema(), timeoutMs: 300_000, fetchImpl: opts.fetchImpl, estimateMicros: this.estimateCostMicros(input),
      });
      // billed: a JSON / schema failure still costs reply.costMicros (PaidCallError → metered records it)
      return { output: afterBilling(reply.costMicros, () => parseDraftOutput(jsonFromText(reply.text))), costMicros: reply.costMicros };
    },
  };
}

/** OpenAI chat-completions drafting (json_schema strict). Model OPENAI_EXTRACT_MODEL; prices OPENAI_EXTRACT_PRICE_IN/_OUT. */
export function openaiDraftingProvider(opts: { apiKey?: string; model?: string; fetchImpl?: typeof fetch } = {}): DraftingProvider {
  const model = opts.model ?? process.env.OPENAI_EXTRACT_MODEL ?? "gpt-4.1-mini";
  const apiKey = opts.apiKey ?? env().OPENAI_API_KEY ?? "";
  const pin = Number(process.env.OPENAI_EXTRACT_PRICE_IN) || 0.4;
  const pout = Number(process.env.OPENAI_EXTRACT_PRICE_OUT) || 1.6;
  return {
    id: `openai:${model}`,
    paid: true,
    estimateCostMicros(input) {
      const inTok = estimateTokens(draftSystemPrompt().length + draftUserPrompt(input.sources, input.knownLocations, input.nonce).length + JSON.stringify(draftJsonSchema()).length);
      const textChars = input.sources.reduce((n, s) => n + s.safeText.length, 0);
      return Math.ceil(inTok * pin + Math.min(MAX_TOKENS, estimateDraftOutputTokens(textChars)) * pout);
    },
    async draft(input) {
      if (!apiKey) throw new Error("OPENAI_API_KEY is not configured");
      const res = await (opts.fetchImpl ?? fetch)("https://api.openai.com/v1/chat/completions", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${apiKey}` },
        body: JSON.stringify({
          model,
          response_format: { type: "json_schema", json_schema: { name: "scope_draft", strict: true, schema: draftJsonSchema() } },
          messages: [
            { role: "system", content: draftSystemPrompt() },
            { role: "user", content: draftUserPrompt(input.sources, input.knownLocations, input.nonce) },
          ],
        }),
        signal: AbortSignal.timeout(300_000),
      });
      if (!res.ok) throw new Error(`OpenAI drafting failed (${res.status})`);
      // A 200 reply is billed: failures from here on carry the cost (usage when reported, else the estimate).
      let body: { choices?: { message?: { content?: string; refusal?: string | null }; finish_reason?: string }[]; usage?: { prompt_tokens?: number; completion_tokens?: number } };
      try {
        body = (await res.json()) as typeof body;
      } catch (e) {
        throw new PaidCallError("OpenAI drafting reply could not be read", this.estimateCostMicros(input), { cause: e });
      }
      const cost = body.usage ? Math.ceil((body.usage.prompt_tokens ?? 0) * pin + (body.usage.completion_tokens ?? 0) * pout) : null;
      const billed = cost ?? this.estimateCostMicros(input);
      const choice = body.choices?.[0];
      if (choice?.message?.refusal) throw new PaidCallError("OpenAI declined the drafting request", billed);
      if (choice?.finish_reason === "length") throw new PaidCallError("OpenAI drafting output was truncated", billed);
      return { output: afterBilling(billed, () => parseDraftOutput(jsonFromText(choice?.message?.content ?? ""))), costMicros: cost };
    },
  };
}

/** The configured paid drafting provider (from AI_EXTRACTION_PROVIDER + key), or null with a reason. */
export function configuredDraftingProvider(): { provider: DraftingProvider | null; reason: string | null } {
  const e = env();
  if (e.AI_EXTRACTION_PROVIDER === "anthropic") return e.ANTHROPIC_API_KEY ? { provider: anthropicDraftingProvider(), reason: null } : { provider: null, reason: "ANTHROPIC_API_KEY is not set" };
  if (e.AI_EXTRACTION_PROVIDER === "openai") return e.OPENAI_API_KEY ? { provider: openaiDraftingProvider(), reason: null } : { provider: null, reason: "OPENAI_API_KEY is not set" };
  return { provider: null, reason: "No AI provider is configured (AI_EXTRACTION_PROVIDER=rules)" };
}
