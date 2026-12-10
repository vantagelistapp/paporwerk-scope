import "server-only";
import type { ExtractionProvider } from "@/lib/contracts/ai";
import type { ExtractionInput, ExtractionResult } from "@/lib/contracts/extraction";
import { env } from "@/server/env";
import { afterBilling, PaidCallError } from "@/server/ai/paid-error";
import { EXTRACTION_SYSTEM_PROMPT, estimateTokens, extractionUserPrompt, parseExtractionJson } from "@/server/ai/rules/prompt";

/**
 * OpenAI chat-completions extraction adapter (JSON mode). Model via OPENAI_EXTRACT_MODEL
 * (default gpt-4.1-mini); prices (USD / 1M tokens) via OPENAI_EXTRACT_PRICE_IN / _OUT.
 */
export function openaiExtractionProvider(opts: { apiKey?: string; model?: string; fetchImpl?: typeof fetch } = {}): ExtractionProvider {
  const model = opts.model ?? process.env.OPENAI_EXTRACT_MODEL ?? "gpt-4.1-mini";
  const apiKey = opts.apiKey ?? env().OPENAI_API_KEY;
  const doFetch = opts.fetchImpl ?? fetch;
  const pin = Number(process.env.OPENAI_EXTRACT_PRICE_IN) || 0.4;
  const pout = Number(process.env.OPENAI_EXTRACT_PRICE_OUT) || 1.6;
  const provider: ExtractionProvider = {
    id: `openai:${model}`,
    paid: true,
    estimateCostMicros(input: ExtractionInput) {
      const inTok = estimateTokens(EXTRACTION_SYSTEM_PROMPT().length + extractionUserPrompt(input).length);
      const outTok = Math.min(16000, estimateTokens(input.text.length) * 3 + 1500);
      return Math.ceil(inTok * pin + outTok * pout);
    },
    async extract(input: ExtractionInput): Promise<ExtractionResult> {
      if (!apiKey) throw new Error("OPENAI_API_KEY is not configured");
      const res = await doFetch("https://api.openai.com/v1/chat/completions", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${apiKey}` },
        body: JSON.stringify({
          model,
          response_format: { type: "json_object" },
          messages: [
            { role: "system", content: EXTRACTION_SYSTEM_PROMPT() },
            { role: "user", content: extractionUserPrompt(input) },
          ],
        }),
        signal: AbortSignal.timeout(90_000),
      });
      if (!res.ok) throw new Error(`OpenAI extraction failed (${res.status})`);
      // A 200 reply is billed: failures from here on carry the cost (usage when reported, else the estimate).
      let body: { choices?: { message?: { content?: string; refusal?: string | null }; finish_reason?: string }[]; usage?: { prompt_tokens?: number; completion_tokens?: number } };
      try {
        body = (await res.json()) as typeof body;
      } catch (e) {
        throw new PaidCallError("OpenAI extraction reply could not be read", provider.estimateCostMicros(input), { cause: e });
      }
      const cost = body.usage ? Math.ceil((body.usage.prompt_tokens ?? 0) * pin + (body.usage.completion_tokens ?? 0) * pout) : provider.estimateCostMicros(input);
      const choice = body.choices?.[0];
      if (choice?.message?.refusal) throw new PaidCallError("OpenAI declined the extraction request", cost);
      if (choice?.finish_reason === "length") throw new PaidCallError("OpenAI extraction output was truncated", cost);
      const parsed = afterBilling(cost, () => parseExtractionJson(choice?.message?.content ?? ""));
      return { ...parsed, engine: `openai:${model}` } as ExtractionResult;
    },
  };
  return provider;
}
