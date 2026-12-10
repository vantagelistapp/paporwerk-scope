/**
 * Shared Anthropic Messages API plumbing (raw fetch: the SDK is not installed in this project).
 * Pure apart from the injected fetch. Nothing here runs unless a paid provider was explicitly
 * configured AND the caller went through metered().
 *
 * API facts (from the claude-api reference, cached 2026-11):
 *  - POST https://api.anthropic.com/v1/messages, headers x-api-key + anthropic-version 2026-10-21.
 *  - Current models think adaptively by default; depth is set with output_config.effort. Sampling
 *    params (temperature/top_p/top_k) are rejected on 2026-10-21, so none are sent.
 *  - Structured outputs: output_config.format = { type: "json_schema", schema } (no min/max/length
 *    constraints; every object needs additionalProperties:false). We still zod-validate the reply.
 *  - stop_reason "refusal" / "max_tokens" mean the JSON may be missing or truncated. Both are
 *    billed: they throw PaidCallError carrying the cost so metered() records it.
 */
import { z } from "zod";
import { PaidCallError } from "@/server/ai/paid-error";

export const ANTHROPIC_MESSAGES_URL = "https://api.anthropic.com/v1/messages";
export const ANTHROPIC_VERSION = "2026-10-21";

/**
 * First-party list prices, USD per 1M tokens (input, output). Order matters: first match wins.
 * Source: claude-api skill model table (cached 2026-11-03). Override with ANTHROPIC_PRICE_IN / _OUT.
 */
const PRICES: [RegExp, number, number][] = [
  [/haiku-5/, 0.1, 0.5], // Claude Haiku 5.5 (prompts ≤100K tokens)
  [/haiku/, 1, 5], // Claude Haiku 4.5
  [/sonnet-5/, 2, 10], // Claude Sonnet 5.5 / 5
  [/sonnet/, 3, 15], // Claude Sonnet 4.6
  [/opus-5-5/, 4, 20], // Claude Opus 5.5 (default)
  [/opus/, 5, 25], // Claude Opus 5 / 4.8 / 4.7 / 4.6
  [/(fable|mythos)-5-2/, 8, 40],
  [/fable|mythos/, 10, 50], // Fable / Mythos 5 and 5.1
];

/** [input, output] USD per 1M tokens for a model id. Unknown models are priced like Opus 5 (errs high). */
export function anthropicPrices(model: string): [number, number] {
  const pin = Number(process.env.ANTHROPIC_PRICE_IN);
  const pout = Number(process.env.ANTHROPIC_PRICE_OUT);
  if (pin > 0 && pout > 0) return [pin, pout];
  const hit = PRICES.find(([re]) => re.test(model));
  return hit ? [hit[1], hit[2]] : [5, 25];
}

/** micro-USD for a token count (USD/1M tokens × tokens = micro-USD). */
export function tokenCostMicros(model: string, inputTokens: number, outputTokens: number): number {
  const [pin, pout] = anthropicPrices(model);
  return Math.ceil(inputTokens * pin + outputTokens * pout);
}

/** Conservative token estimate for English text (~3 chars/token; real text averages ~3.5-4). */
export const estimateTokens = (chars: number) => Math.ceil(chars / 3);

/** Visual tokens for an image after Anthropic's resize: ceil(w/28)*ceil(h/28); we downscale to ≤1568px first. */
export function imageTokens(width = 1568, height = 1176): number {
  return Math.ceil(width / 28) * Math.ceil(height / 28);
}

const UNSUPPORTED_KEYS = new Set([
  "$schema", "minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "multipleOf",
  "minLength", "maxLength", "pattern", "minItems", "maxItems", "uniqueItems", "default", "format",
]);

/**
 * zod → JSON Schema accepted by structured outputs: strips numeric/string/array constraints
 * (zod re-checks them on the reply), forces additionalProperties:false and makes every property
 * required (nullable fields are expressed with anyOf null).
 */
export function toStrictJsonSchema(schema: z.ZodType): Record<string, unknown> {
  const raw = z.toJSONSchema(schema, { io: "output", unrepresentable: "any" }) as Record<string, unknown>;
  const walk = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(walk);
    if (!node || typeof node !== "object") return node;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
      if (UNSUPPORTED_KEYS.has(k)) continue;
      out[k] = k === "properties" ? Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([pk, pv]) => [pk, walk(pv)])) : walk(v);
    }
    if (out.type === "object" || out.properties) {
      out.additionalProperties = false;
      out.required = Object.keys((out.properties as Record<string, unknown>) ?? {});
    }
    return out;
  };
  return walk(raw) as Record<string, unknown>;
}

export interface AnthropicUsage {
  input_tokens?: number;
  output_tokens?: number;
  cache_creation_input_tokens?: number;
  cache_read_input_tokens?: number;
}

export interface AnthropicCall {
  apiKey: string;
  model: string;
  system: string;
  content: string | unknown[];
  maxTokens: number;
  effort?: "low" | "medium" | "high";
  /** JSON schema for output_config.format (structured outputs). */
  jsonSchema?: Record<string, unknown>;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  /** Cost recorded when a billed (200) reply can't even be read. */
  estimateMicros?: number;
}

export interface AnthropicReply {
  text: string;
  usage: AnthropicUsage;
  /** Actual cost from the reply's usage block (cache writes billed at 1.25x, reads at 0.1x input). */
  costMicros: number;
}

/** The request body we send. Exported for tests (prompt / schema assertions). */
export function anthropicRequestBody(c: AnthropicCall) {
  const output_config: Record<string, unknown> = { effort: c.effort ?? "medium" };
  if (c.jsonSchema) output_config.format = { type: "json_schema", schema: c.jsonSchema };
  return {
    model: c.model,
    max_tokens: c.maxTokens,
    system: c.system,
    output_config,
    messages: [{ role: "user", content: c.content }],
  };
}

/** Actual cost of a reply from its usage block (cache writes billed at 1.25x input, reads at 0.1x). */
export function usageCostMicros(model: string, u: AnthropicUsage): number {
  const [pin, pout] = anthropicPrices(model);
  return Math.ceil(
    (u.input_tokens ?? 0) * pin + (u.cache_creation_input_tokens ?? 0) * pin * 1.25 + (u.cache_read_input_tokens ?? 0) * pin * 0.1 + (u.output_tokens ?? 0) * pout,
  );
}

export async function callAnthropic(c: AnthropicCall): Promise<AnthropicReply> {
  if (!c.apiKey) throw new Error("ANTHROPIC_API_KEY is not configured");
  const res = await (c.fetchImpl ?? fetch)(ANTHROPIC_MESSAGES_URL, {
    method: "POST",
    headers: { "content-type": "application/json", "x-api-key": c.apiKey, "anthropic-version": ANTHROPIC_VERSION },
    body: JSON.stringify(anthropicRequestBody(c)),
    signal: AbortSignal.timeout(c.timeoutMs ?? 120_000),
  });
  if (!res.ok) {
    let detail = "";
    try {
      const j = (await res.json()) as { error?: { type?: string; message?: string } };
      detail = j.error?.type ?? "";
    } catch {
      /* body not JSON */
    }
    throw new Error(`Anthropic request failed (${res.status}${detail ? ` ${detail}` : ""})`);
  }
  // A 200 reply is billed: work out the cost BEFORE any check that can fail, so a truncated or
  // refused reply is still recorded at its real cost (PaidCallError) and counts against the caps.
  let body: { stop_reason?: string; content?: { type: string; text?: string }[]; usage?: AnthropicUsage };
  try {
    body = (await res.json()) as typeof body;
  } catch (e) {
    throw new PaidCallError("Anthropic reply could not be read", c.estimateMicros ?? 0, { cause: e });
  }
  const u = body.usage ?? {};
  const costMicros = usageCostMicros(c.model, u);
  if (body.stop_reason === "refusal") throw new PaidCallError("Anthropic declined the request", costMicros);
  if (body.stop_reason === "max_tokens") throw new PaidCallError("Anthropic output was truncated (max_tokens)", costMicros);
  const text = (body.content ?? []).filter((b) => b.type === "text").map((b) => b.text ?? "").join("");
  return { text, usage: u, costMicros };
}

/** Pull a JSON object out of model text (structured outputs return bare JSON; tolerate fences anyway). */
export function jsonFromText(raw: string): unknown {
  let s = raw.trim();
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (fence) s = fence[1].trim();
  const first = s.indexOf("{");
  const last = s.lastIndexOf("}");
  if (first < 0 || last < first) throw new Error("Model returned no JSON object");
  return JSON.parse(s.slice(first, last + 1));
}
