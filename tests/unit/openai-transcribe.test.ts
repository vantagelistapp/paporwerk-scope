import { describe, it, expect, vi } from "vitest";
import { OpenAITranscriptionProvider } from "@/server/ai/providers/openai-transcribe";

describe("OpenAITranscriptionProvider", () => {
  it("is paid and estimates cost per second (rounded up)", () => {
    const p = new OpenAITranscriptionProvider("sk-test", "whisper-1", vi.fn() as unknown as typeof fetch);
    expect(p.paid).toBe(true);
    expect(p.id).toBe("openai:whisper-1");
    expect(p.estimateCostMicros(10.2)).toBe(1100);
    expect(p.estimateCostMicros(0)).toBe(9000); // unknown duration → assume 90 s
    expect(new OpenAITranscriptionProvider("k", "gpt-4o-mini-transcribe", vi.fn() as unknown as typeof fetch).estimateCostMicros(60)).toBe(3000);
  });

  it("posts multipart audio and maps segments to ms", async () => {
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      const form = init.body as FormData;
      expect(form.get("model")).toBe("whisper-1");
      expect(form.get("response_format")).toBe("verbose_json");
      expect(form.get("language")).toBe("en");
      expect((form.get("file") as File).name).toBe("audio.m4a");
      expect((init.headers as Record<string, string>).Authorization).toBe("Bearer sk-test");
      return new Response(JSON.stringify({ text: " Replace the faucet. ", language: "english", duration: 3.2, segments: [{ start: 0.5, end: 2.25, text: " Replace the faucet." }] }), { status: 200 });
    });
    const p = new OpenAITranscriptionProvider("sk-test", "whisper-1", fetchMock as unknown as typeof fetch);
    const r = await p.transcribe(Buffer.from("fake audio"), "audio/mp4", { language: "en-US" });
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(r.text).toBe("Replace the faucet.");
    expect(r.segments).toEqual([{ start: 500, end: 2250, text: "Replace the faucet." }]);
  });

  it("throws a readable error on provider failure", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ error: { message: "Invalid file format." } }), { status: 400 }));
    const p = new OpenAITranscriptionProvider("sk-test", "whisper-1", fetchMock as unknown as typeof fetch);
    await expect(p.transcribe(Buffer.from("x"), "audio/webm")).rejects.toThrow(/400.*Invalid file format/);
  });
});
