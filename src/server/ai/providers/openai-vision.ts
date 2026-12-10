import "server-only";
import type { PhotoDescriptionResult, VisionProvider } from "@/lib/contracts/ai";
import { env } from "@/server/env";
import { afterBilling, PaidCallError } from "@/server/ai/paid-error";
import { parseVisionJson, visionSystemPrompt, visionUserText } from "./vision-common";

/**
 * OpenAI Chat Completions vision adapter (raw fetch). Only constructed when
 * AI_VISION_PROVIDER=openai and OPENAI_API_KEY is set. Model: OPENAI_VISION_MODEL (default gpt-4o-mini).
 */
export class OpenAIVisionProvider implements VisionProvider {
  readonly id: string;
  readonly paid = true;
  constructor(
    private apiKey: string,
    private model: string,
  ) {
    this.id = `openai:${model}`;
  }
  estimateCostMicros(): number {
    return 6_000;
  }
  async describe(image: Buffer, mimeType: string, context?: { location?: string; trade?: string }): Promise<PhotoDescriptionResult> {
    const res = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${this.apiKey}` },
      body: JSON.stringify({
        model: this.model,
        max_tokens: 800,
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: visionSystemPrompt() },
          {
            role: "user",
            content: [
              { type: "text", text: visionUserText(context) },
              { type: "image_url", image_url: { url: `data:${mimeType};base64,${image.toString("base64")}`, detail: "high" } },
            ],
          },
        ],
      }),
      signal: AbortSignal.timeout(60_000),
    });
    if (!res.ok) throw new Error(`OpenAI vision request failed (${res.status})`);
    // A 200 reply is billed: failures from here on carry the cost (usage when reported, else the estimate).
    let body: { choices?: { message?: { content?: string | null; refusal?: string | null } }[]; usage?: { prompt_tokens?: number; completion_tokens?: number } };
    try {
      body = (await res.json()) as typeof body;
    } catch (e) {
      throw new PaidCallError("OpenAI vision reply could not be read", this.estimateCostMicros(), { cause: e });
    }
    const cost = this.estimateCostMicros();
    const msg = body.choices?.[0]?.message;
    if (msg?.refusal) throw new PaidCallError("The AI provider declined to describe this photo", cost);
    return afterBilling(cost, () => parseVisionJson(msg?.content ?? ""));
  }
}

export function openaiVisionFromEnv(): OpenAIVisionProvider | null {
  const e = env();
  if (e.AI_VISION_PROVIDER !== "openai" || !e.OPENAI_API_KEY) return null;
  return new OpenAIVisionProvider(e.OPENAI_API_KEY, process.env.OPENAI_VISION_MODEL || "gpt-4o-mini");
}
