import "server-only";
import type { ExtractionProvider } from "@/lib/contracts/ai";
import type { ExtractionInput, ExtractionResult } from "@/lib/contracts/extraction";
import { env } from "@/server/env";
import { EXTRACTION_SYSTEM_PROMPT, estimateTokens, extractionUserPrompt, parseExtractionJson } from "@/server/ai/rules/prompt";

/** USD per million tokens (input, output) by model family. Override with ANTHROPIC_PRICE_IN / ANTHROPIC_PRICE_OUT. */
const PRICES: [RegExp, number, number][] = [
  [/haiku-5/, 0.1, 0.5],
  [/haiku/, 1, 5],
  [/sonnet-5/, 2, 10],
  [/sonnet/, 3, 15],
  [/opus-5-5/, 4, 20],
  [/opus/, 5, 25],
  [/fable|mythos/, 10, 50],
];

function pricesFor(model: string): [number, number] {
  const pin = Number(process.env.ANTHROPIC_PRICE_IN);
  const pout = Number(process.env.ANTHROPIC_PRICE_OUT);
  if (pin > 0 && pout > 0) return [pin, pout];
  const hit = PRICES.find(([re]) => re.test(model));
  return hit ? [hit[1], hit[2]] : [5, 25];
}

export function anthropicExtractionProvider(opts: { apiKey?: string; model?: string; fetchImpl?: typeof fetch } = {}): ExtractionProvider {
  const model = opts.model ?? env().ANTHROPIC_MODEL;
  const apiKey = opts.apiKey ?? env().ANTHROPIC_API_KEY;
  const doFetch = opts.fetchImpl ?? fetch;
  const [pin, pout] = pricesFor(model);
  return {
    id: `anthropic:${model}`,
    paid: true,
    estimateCostMicros(input: ExtractionInput) {
      const inTok = estimateTokens(EXTRACTION_SYSTEM_PROMPT().length + extractionUserPrompt(input).length);
      // output JSON is ~3x the input text plus fixed overhead; thinking tokens are billed as output
      const outTok = Math.min(16000, estimateTokens(input.text.length) * 3 + 1500) * 2;
      return Math.ceil(inTok * pin + outTok * pout);
    },
    async extract(input: ExtractionInput): Promise<ExtractionResult> {
      if (!apiKey) throw new Error("ANTHROPIC_API_KEY is not configured");
      const res = await doFetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: { "content-type": "application/json", "x-api-key": apiKey, "anthropic-version": "2023-06-01" },
        body: JSON.stringify({
          model,
          max_tokens: 16000,
          system: EXTRACTION_SYSTEM_PROMPT(),
          output_config: { effort: "medium" },
          messages: [{ role: "user", content: extractionUserPrompt(input) }],
        }),
        signal: AbortSignal.timeout(90_000),
      });
      if (!res.ok) throw new Error(`Anthropic extraction failed (${res.status})`);
      const body = (await res.json()) as { stop_reason?: string; content?: { type: string; text?: string }[] };
      if (body.stop_reason === "refusal") throw new Error("Anthropic declined the extraction request");
      if (body.stop_reason === "max_tokens") throw new Error("Anthropic extraction output was truncated");
      const text = (body.content ?? []).filter((b) => b.type === "text").map((b) => b.text ?? "").join("");
      const parsed = parseExtractionJson(text);
      return { ...parsed, engine: `anthropic:${model}` } as ExtractionResult;
    },
  };
}
