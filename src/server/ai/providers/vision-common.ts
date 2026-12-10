import "server-only";
import { z } from "zod";
import { AI_GUARDRAILS, type PhotoDescriptionResult } from "@/lib/contracts/ai";

/** Shared prompt + response parsing for vision providers (Lane F). */
export function visionSystemPrompt(): string {
  return `${AI_GUARDRAILS}

Task: describe the VISIBLE conditions in one property-documentation photo, for a contractor's report.
- 1 to 3 short, factual sentences in neutral professional language. Describe materials, components, finishes and visible wear, stains, cracks, gaps or missing parts exactly as seen.
- Do not speculate about causes, hidden conditions, age, cost, required repairs, safety, compliance or hazardous materials.
- If the image is unclear, say what cannot be determined.
Respond with ONLY a JSON object, no markdown: {"description": string, "tags": string[] (max 8 short lowercase nouns, e.g. "drywall", "ceiling"), "caveats": string[] (what could not be determined from the photo)}`;
}

export function visionUserText(context?: { location?: string; trade?: string }): string {
  const parts = ["Describe the visible conditions in this photo."];
  if (context?.location) parts.push(`Location label supplied by the user (not verified from the image): ${context.location.slice(0, 120)}.`);
  if (context?.trade) parts.push(`Relevant trade: ${context.trade.slice(0, 60)}.`);
  return parts.join(" ");
}

export const VisionResultSchema = z.object({
  description: z.string().trim().min(1).max(2000),
  tags: z.array(z.string()).max(30).optional().default([]),
  caveats: z.array(z.string()).max(20).optional().default([]),
});

/** Extract the first JSON object from model text and validate it. */
export function parseVisionJson(text: string): PhotoDescriptionResult {
  const cleaned = text.replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "").trim();
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("Vision provider returned no JSON");
  const parsed = VisionResultSchema.parse(JSON.parse(cleaned.slice(start, end + 1)));
  return { description: parsed.description, tags: parsed.tags.map(String), caveats: parsed.caveats.map(String) };
}
