import "server-only";
import type { PhotoDescriptionResult, VisionProvider } from "@/lib/contracts/ai";
import { env } from "@/server/env";
import { parseVisionJson, visionSystemPrompt, visionUserText } from "./vision-common";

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
  ) {
    this.id = `anthropic:${model}`;
  }
  /** ~1.6k input tokens (≤1568px image + prompt) and ≤500 output tokens at Sonnet-tier rates, rounded up. */
  estimateCostMicros(): number {
    return 12_000;
  }
  async describe(image: Buffer, mimeType: string, context?: { location?: string; trade?: string }): Promise<PhotoDescriptionResult> {
    const res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": this.apiKey, "anthropic-version": "2023-06-01" },
      body: JSON.stringify({
        model: this.model,
        max_tokens: 1024,
        system: visionSystemPrompt(),
        messages: [
          {
            role: "user",
            content: [
              { type: "image", source: { type: "base64", media_type: mimeType, data: image.toString("base64") } },
              { type: "text", text: visionUserText(context) },
            ],
          },
        ],
      }),
      signal: AbortSignal.timeout(60_000),
    });
    if (!res.ok) throw new Error(`Anthropic vision request failed (${res.status})`);
    const body = (await res.json()) as { stop_reason?: string; content?: { type: string; text?: string }[] };
    if (body.stop_reason === "refusal") throw new Error("The AI provider declined to describe this photo");
    const text = (body.content ?? []).filter((b) => b.type === "text").map((b) => b.text ?? "").join("");
    return parseVisionJson(text);
  }
}

export function anthropicVisionFromEnv(): AnthropicVisionProvider | null {
  const e = env();
  if (e.AI_VISION_PROVIDER !== "anthropic" || !e.ANTHROPIC_API_KEY) return null;
  return new AnthropicVisionProvider(e.ANTHROPIC_API_KEY, e.ANTHROPIC_MODEL);
}
