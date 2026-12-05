import "server-only";
import type { ExtractionProvider } from "@/lib/contracts/ai";
import type { ExtractionInput, ExtractionResult } from "@/lib/contracts/extraction";
import { env } from "@/server/env";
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
  return {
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
      const body = (await res.json()) as { choices?: { message?: { content?: string; refusal?: string | null }; finish_reason?: string }[] };
      const choice = body.choices?.[0];
      if (choice?.message?.refusal) throw new Error("OpenAI declined the extraction request");
      if (choice?.finish_reason === "length") throw new Error("OpenAI extraction output was truncated");
      const parsed = parseExtractionJson(choice?.message?.content ?? "");
      return { ...parsed, engine: `openai:${model}` } as ExtractionResult;
    },
  };
}
