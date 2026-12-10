import "server-only";
import type { TranscriptionProvider, TranscriptionResult, TranscriptSegment } from "@/lib/contracts/ai";
import { env } from "@/server/env";
import { PaidCallError } from "@/server/ai/paid-error";

/**
 * OpenAI audio transcription (whisper-1 / gpt-4o-*-transcribe). PAID.
 * Only constructed when AI_TRANSCRIPTION_PROVIDER=openai AND OPENAI_API_KEY is set
 * (see `serverTranscriptionProvider()` in services/transcripts.ts), and every call goes
 * through `metered()` which enforces plan + global spend ceilings first.
 */
const ENDPOINT = "https://api.openai.com/v1/audio/transcriptions";

/** Published list prices, micro-USD per second of audio (rounded up). */
const PRICE_MICROS_PER_SEC: Record<string, number> = {
  "whisper-1": 100, // $0.006 / min
  "gpt-4o-transcribe": 100, // $0.006 / min
  "gpt-4o-mini-transcribe": 50, // $0.003 / min
};

const EXT: Record<string, string> = { "audio/webm": "webm", "audio/mp4": "m4a", "audio/ogg": "ogg", "audio/wav": "wav", "audio/mpeg": "mp3" };

export class OpenAITranscriptionProvider implements TranscriptionProvider {
  readonly id: string;
  readonly paid = true;
  constructor(
    private apiKey: string,
    private model: string = env().OPENAI_TRANSCRIBE_MODEL,
    private fetchImpl: typeof fetch = fetch,
  ) {
    this.id = `openai:${model}`;
  }

  estimateCostMicros(durationSec: number): number {
    const rate = PRICE_MICROS_PER_SEC[this.model] ?? 100;
    // Unknown duration → assume a 90 s chunk (continuous-mode maximum) so the meter errs high.
    const secs = Number.isFinite(durationSec) && durationSec > 0 ? durationSec : 90;
    return Math.ceil(secs) * rate;
  }

  async transcribe(audio: Buffer, mimeType: string, opts: { language?: string; prompt?: string } = {}): Promise<TranscriptionResult> {
    const form = new FormData();
    const ext = EXT[mimeType] ?? "webm";
    form.append("file", new Blob([new Uint8Array(audio)], { type: mimeType }), `audio.${ext}`);
    form.append("model", this.model);
    // Only whisper-1 supports verbose_json with segments; the 4o models return plain json.
    const verbose = this.model === "whisper-1";
    form.append("response_format", verbose ? "verbose_json" : "json");
    if (opts.language) form.append("language", opts.language.slice(0, 2).toLowerCase());
    if (opts.prompt) form.append("prompt", opts.prompt.slice(0, 800));

    const res = await this.fetchImpl(ENDPOINT, {
      method: "POST",
      headers: { Authorization: `Bearer ${this.apiKey}` },
      body: form,
      signal: AbortSignal.timeout(120_000),
    });
    if (!res.ok) {
      let detail = "";
      try {
        const j = (await res.json()) as { error?: { message?: string } };
        detail = j.error?.message ?? "";
      } catch {
        /* ignore body parse errors */
      }
      throw new Error(`Transcription provider error (${res.status})${detail ? `: ${detail.slice(0, 200)}` : ""}`);
    }
    let j: { text?: string; language?: string; duration?: number; segments?: { start: number; end: number; text: string }[] };
    try {
      j = (await res.json()) as typeof j;
    } catch (e) {
      // billed (200) but unreadable: record the estimate (duration unknown here → 90 s upper bound)
      throw new PaidCallError("Transcription reply could not be read", this.estimateCostMicros(0), { cause: e });
    }
    const segments: TranscriptSegment[] | undefined = j.segments?.map((s) => ({
      start: Math.round(s.start * 1000),
      end: Math.round(s.end * 1000),
      text: s.text.trim(),
    }));
    return { text: (j.text ?? "").trim(), language: j.language, segments, durationSec: j.duration };
  }
}
