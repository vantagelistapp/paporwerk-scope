import "server-only";
import type { PhotoDescriptionResult, VisionProvider } from "@/lib/contracts/ai";
import { env } from "@/server/env";
import { afterBilling } from "@/server/ai/paid-error";
import { callAnthropic, estimateTokens, imageTokens, toStrictJsonSchema, tokenCostMicros } from "./anthropic-common";
import { VisionResultSchema, parseVisionJson, visionSystemPrompt, visionUserText } from "./vision-common";

const MAX_TOKENS = 2048;

/**
 * Anthropic Messages API vision adapter (raw fetch — no SDK dependency in this project).
 * Only constructed when AI_VISION_PROVIDER=anthropic and ANTHROPIC_API_KEY is set;
 * every call goes through metered() in services/photos.ts.
 */
export class AnthropicVisionProvider implements VisionProvider {
  readonly id: string;
  readonly paid = true;
  constructor(
    private apiKey: string,
    private model: string,
    private fetchImpl?: typeof fetch,
  ) {
    this.id = `anthropic:${model}`;
  }
  /** Upper bound: one ≤1568px image + prompt in, MAX_TOKENS out (thinking counts as output). */
  estimateCostMicros(): number {
    return tokenCostMicros(this.model, imageTokens() + estimateTokens(visionSystemPrompt().length + 400), MAX_TOKENS);
  }
  async describe(image: Buffer, mimeType: string, context?: { location?: string; trade?: string }): Promise<PhotoDescriptionResult> {
    const reply = await callAnthropic({
      apiKey: this.apiKey, model: this.model, system: visionSystemPrompt(), maxTokens: MAX_TOKENS, effort: "low",
      jsonSchema: toStrictJsonSchema(VisionResultSchema), timeoutMs: 60_000, fetchImpl: this.fetchImpl, estimateMicros: this.estimateCostMicros(),
      content: [
        { type: "image", source: { type: "base64", media_type: mimeType, data: image.toString("base64") } },
        { type: "text", text: visionUserText(context) },
      ],
    });
    // billed: a parse failure still costs reply.costMicros (PaidCallError → metered records it)
    return afterBilling(reply.costMicros, () => parseVisionJson(reply.text));
  }
}

export function anthropicVisionFromEnv(): AnthropicVisionProvider | null {
  const e = env();
  if (e.AI_VISION_PROVIDER !== "anthropic" || !e.ANTHROPIC_API_KEY) return null;
  return new AnthropicVisionProvider(e.ANTHROPIC_API_KEY, e.ANTHROPIC_MODEL);
}
