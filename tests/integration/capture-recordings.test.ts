import { describe, it, expect, vi, beforeEach } from "vitest";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";

process.env.STORAGE_LOCAL_DIR = path.join(os.tmpdir(), "scope-test-storage-capture");

const processMock = vi.hoisted(() => ({ impl: null as null | ((id: string) => Promise<unknown>) }));
vi.mock("@/server/services/scope-extraction", () => ({
  processTranscript: vi.fn(async (_ctx: unknown, id: string) => {
    if (!processMock.impl) throw new Error("processTranscript not implemented yet (Lane G)");
    return processMock.impl(id);
  }),
}));

import { makeTenant } from "../helpers/ctx";
import { db } from "@/server/db";
import { recordings, scopeItems, transcripts } from "@/server/db/schema";
import { createArea, createProject, startWalkthrough } from "@/server/services/projects";
import { deleteRecording, getRecording, ingestAudioCapture, listRecordings, saveRecording } from "@/server/services/recordings";
import {
  captureTypedNote,
  createTranscript,
  editTranscript,
  getTranscript,
  listCaptureFeed,
  listTranscripts,
  processTranscriptSafe,
  provideRecordingText,
  transcribeRecording,
} from "@/server/services/transcripts";
import { storage } from "@/server/storage";
import type { TranscriptionProvider } from "@/lib/contracts/ai";

/** Minimal byte sequences that sniffMime() recognises. */
const webm = () => Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.from(randomUUID())]);
const m4a = () => Buffer.concat([Buffer.from([0, 0, 0, 0x20]), Buffer.from("ftypM4A "), Buffer.from(randomUUID())]);
const png = () => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from(randomUUID())]);

const okResult = { observationIds: [], scopeItemIds: [], createdAreaIds: [], clarifications: [{ scopeItemId: null, question: "Which wall?" }], flags: [], engine: "test@1" };

beforeEach(() => {
  processMock.impl = null;
});

async function setup() {
  const a = await makeTenant();
  const p = await createProject(a, { name: "Capture job", mode: "walkthrough" });
  return { a, p };
}

describe("recordings", () => {
  it("is idempotent on clientId (same clientId twice → one row, one object)", async () => {
    const { a, p } = await setup();
    const clientId = randomUUID();
    const r1 = await saveRecording(a, { projectId: p.id, clientId, data: webm(), mode: "push_to_talk", durationMs: 4200 });
    const r2 = await saveRecording(a, { projectId: p.id, clientId, data: webm(), mode: "push_to_talk" });
    expect(r2.id).toBe(r1.id);
    const rows = await db.select().from(recordings).where(eq(recordings.clientId, clientId));
    expect(rows).toHaveLength(1);
    expect(r1.mimeType).toBe("audio/webm");
    expect(r1.storageKey).toMatch(new RegExp(`^org/${a.orgId}/audio/[0-9a-f-]{36}\\.webm$`));
    expect(r1.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect((await storage().get(r1.storageKey)).length).toBe(r1.sizeBytes);
  });

  it("handles concurrent duplicate uploads", async () => {
    const { a, p } = await setup();
    const clientId = randomUUID();
    const rs = await Promise.all([1, 2, 3].map(() => saveRecording(a, { projectId: p.id, clientId, data: webm(), mode: "continuous" })));
    expect(new Set(rs.map((r) => r.id)).size).toBe(1);
  });

  it("stores m4a with the right extension", async () => {
    const { a, p } = await setup();
    const r = await saveRecording(a, { projectId: p.id, clientId: randomUUID(), data: m4a(), mode: "upload" });
    expect(r.mimeType).toBe("audio/mp4");
    expect(r.storageKey.endsWith(".m4a")).toBe(true);
  });

  it("rejects non-audio bytes regardless of claimed type", async () => {
    const { a, p } = await setup();
    await expect(saveRecording(a, { projectId: p.id, clientId: randomUUID(), data: png(), mode: "upload" })).rejects.toThrow(/audio format/i);
    await expect(saveRecording(a, { projectId: p.id, clientId: randomUUID(), data: Buffer.from("hello world, not audio at all"), mode: "upload" })).rejects.toThrow(/audio format/i);
    await expect(saveRecording(a, { projectId: p.id, clientId: randomUUID(), data: Buffer.alloc(0), mode: "upload" })).rejects.toThrow(/empty/i);
  });

  it("rejects an area from another project", async () => {
    const { a, p } = await setup();
    const other = await createProject(a, { name: "Other" });
    const area = await createArea(a, other.id, { name: "Kitchen" });
    await expect(saveRecording(a, { projectId: p.id, areaId: area.id, clientId: randomUUID(), data: webm(), mode: "push_to_talk" })).rejects.toThrow(/different project/i);
  });

  it("lists with signed playback URLs and deletes (audited, object removed)", async () => {
    const { a, p } = await setup();
    const r = await saveRecording(a, { projectId: p.id, clientId: randomUUID(), data: webm(), mode: "push_to_talk" });
    const list = await listRecordings(a, p.id);
    expect(list[0].playbackUrl).toMatch(/^\/api\/media\/org\/.+\?exp=\d+&sig=/);
    expect((await getRecording(a, r.id)).playbackUrl).toContain("sig=");
    await deleteRecording(a, r.id);
    await expect(getRecording(a, r.id)).rejects.toThrow(/not found/i);
    await expect(storage().get(r.storageKey)).rejects.toThrow();
  });

  it("viewer cannot upload or delete", async () => {
    const { a, p } = await setup();
    const r = await saveRecording(a, { projectId: p.id, clientId: randomUUID(), data: webm(), mode: "push_to_talk" });
    const v = { ...a, role: "viewer" as const };
    await expect(saveRecording(v, { projectId: p.id, clientId: randomUUID(), data: webm(), mode: "push_to_talk" })).rejects.toThrow(/permission/i);
    await expect(deleteRecording(v, r.id)).rejects.toThrow(/permission/i);
  });
});

describe("tenant isolation — recordings & transcripts", () => {
  it("another org gets not found everywhere", async () => {
    const { a, p } = await setup();
    const b = await makeTenant();
    const r = await saveRecording(a, { projectId: p.id, clientId: randomUUID(), data: webm(), mode: "push_to_talk" });
    const t = await createTranscript(a, { projectId: p.id, recordingId: r.id, provider: "browser_speech", text: "Replace the kitchen faucet" });
    await expect(getRecording(b, r.id)).rejects.toThrow(/not found/i);
    await expect(deleteRecording(b, r.id)).rejects.toThrow(/not found/i);
    await expect(listRecordings(b, p.id)).rejects.toThrow(/not found/i);
    await expect(saveRecording(b, { projectId: p.id, clientId: randomUUID(), data: webm(), mode: "push_to_talk" })).rejects.toThrow(/not found/i);
    await expect(getTranscript(b, t.id)).rejects.toThrow(/not found/i);
    await expect(editTranscript(b, t.id, "hacked")).rejects.toThrow(/not found/i);
    await expect(listTranscripts(b, p.id)).rejects.toThrow(/not found/i);
    await expect(listCaptureFeed(b, p.id)).rejects.toThrow(/not found/i);
    await expect(processTranscriptSafe(b, t.id)).rejects.toThrow(/not found/i);
    await expect(transcribeRecording(b, r.id, { provider: fakeProvider("x") })).rejects.toThrow(/not found/i);
    // b's own project cannot reference a's recording
    const pb = await createProject(b, { name: "B" });
    await expect(createTranscript(b, { projectId: pb.id, recordingId: r.id, provider: "manual", text: "x" })).rejects.toThrow(/not found/i);
    // Same clientId in a different org is a different upload.
    const shared = randomUUID();
    const ra = await saveRecording(a, { projectId: p.id, clientId: shared, data: webm(), mode: "push_to_talk" });
    const rb = await saveRecording(b, { projectId: pb.id, clientId: shared, data: webm(), mode: "push_to_talk" });
    expect(ra.id).not.toBe(rb.id);
  });
});

describe("transcripts", () => {
  it("editTranscript never touches originalText", async () => {
    const { a, p } = await setup();
    const t = await createTranscript(a, { projectId: p.id, provider: "manual", text: "Patch drywall in hallway about 4 square feet" });
    const e = await editTranscript(a, t.id, "Patch drywall in hallway, 4 square feet");
    expect(e.originalText).toBe("Patch drywall in hallway about 4 square feet");
    expect(e.editedText).toBe("Patch drywall in hallway, 4 square feet");
    expect(e.editedBy).toBe(a.userId);
    expect(e.editedAt).toBeInstanceOf(Date);
    const e2 = await editTranscript(a, t.id, "Second correction");
    expect(e2.originalText).toBe(t.originalText);
    // Editing back to the original clears the edit.
    const e3 = await editTranscript(a, t.id, t.originalText);
    expect(e3.editedText).toBeNull();
    expect(e3.originalText).toBe(t.originalText);
    await expect(editTranscript(a, t.id, "   ")).rejects.toThrow();
  });

  it("inherits walkthrough/area from the recording", async () => {
    const { a, p } = await setup();
    const w = await startWalkthrough(a, p.id, {});
    const area = await createArea(a, p.id, { name: "Bathroom" });
    const r = await saveRecording(a, { projectId: p.id, walkthroughId: w.id, areaId: area.id, clientId: randomUUID(), data: webm(), mode: "continuous" });
    const t = await createTranscript(a, { projectId: p.id, recordingId: r.id, provider: "browser_speech", text: "Caulk the tub" });
    expect(t.walkthroughId).toBe(w.id);
    expect(t.areaId).toBe(area.id);
    expect((await listTranscripts(a, p.id, { walkthroughId: w.id })).map((x) => x.id)).toContain(t.id);
  });

  it("server transcription is unavailable by default (no paid AI)", async () => {
    const { a, p } = await setup();
    const r = await saveRecording(a, { projectId: p.id, clientId: randomUUID(), data: webm(), mode: "push_to_talk" });
    expect(await transcribeRecording(a, r.id)).toEqual({ status: "unavailable" });
  });

  it("paid transcription is blocked by the global ceiling (default 0) and never calls the provider", async () => {
    const { a, p } = await setup();
    const r = await saveRecording(a, { projectId: p.id, clientId: randomUUID(), data: webm(), mode: "push_to_talk", durationMs: 10_000 });
    const prov = fakeProvider("Should not be used");
    const out = await transcribeRecording(a, r.id, { provider: prov });
    expect(out.status).toBe("failed");
    expect(prov.transcribe).not.toHaveBeenCalled();
    const [row] = await db.select().from(recordings).where(eq(recordings.id, r.id));
    expect(row.status).toBe("failed");
  });

  it("a free provider transcribes through metered() and creates an openai-style transcript", async () => {
    const { a, p } = await setup();
    const r = await saveRecording(a, { projectId: p.id, clientId: randomUUID(), data: webm(), mode: "push_to_talk" });
    const prov = fakeProvider("Replace two outlet covers in the garage", false);
    const out = await transcribeRecording(a, r.id, { provider: prov });
    expect(out.status).toBe("ok");
    if (out.status === "ok") expect(out.transcript.originalText).toBe("Replace two outlet covers in the garage");
    // Second call returns the existing transcript without calling the provider again.
    await transcribeRecording(a, r.id, { provider: prov });
    expect(prov.transcribe).toHaveBeenCalledTimes(1);
  });
});

describe("audio capture ingest (POST /api/uploads/audio logic)", () => {
  it("saves recording + browser transcript; survives processing failure; replay is idempotent", async () => {
    const { a, p } = await setup();
    const area = await createArea(a, p.id, { name: "Kitchen" });
    const clientId = randomUUID();
    const fields = { projectId: p.id, areaId: area.id, clientId, durationMs: "5300", mode: "push_to_talk", browserTranscript: "  Replace the sink faucet  ", language: "en-US" };
    const out = await ingestAudioCapture(a, fields, webm());
    expect(out.recordingId).toBeTruthy();
    expect(out.transcriptId).toBeTruthy();
    expect(out.processingError).toMatch(/processing failed/i);
    expect(out.needsText).toBeUndefined();
    const t = await getTranscript(a, out.transcriptId!);
    expect(t.originalText).toBe("Replace the sink faucet");
    expect(t.provider).toBe("browser_speech");
    expect(t.areaId).toBe(area.id);
    expect(t.processingStatus).toBe("failed");

    const again = await ingestAudioCapture(a, fields, webm());
    expect(again.duplicate).toBe(true);
    expect(again.recordingId).toBe(out.recordingId);
    expect(again.transcriptId).toBe(out.transcriptId);
    expect(await db.select().from(transcripts).where(eq(transcripts.recordingId, out.recordingId))).toHaveLength(1);

    // Retry after Lane G's engine works
    processMock.impl = async () => okResult;
    const retry = await processTranscriptSafe(a, t.id);
    expect(retry.ok).toBe(true);
    const feed = await listCaptureFeed(a, p.id);
    const entry = feed.find((e) => e.recording?.id === out.recordingId)!;
    expect(entry.transcript?.processingStatus).toBe("done");
    expect(entry.questions).toContain("Which wall?");
    expect(entry.areaName).toBe("Kitchen");
  });

  it("returns extraction when processing succeeds", async () => {
    processMock.impl = async () => okResult;
    const { a, p } = await setup();
    const out = await ingestAudioCapture(a, { projectId: p.id, clientId: randomUUID(), mode: "continuous", browserTranscript: "Paint the bedroom" }, webm());
    expect(out.extraction?.engine).toBe("test@1");
    expect(out.processingError).toBeUndefined();
  });

  it("asks for text when no browser transcript and no server provider", async () => {
    const { a, p } = await setup();
    const out = await ingestAudioCapture(a, { projectId: p.id, clientId: randomUUID(), mode: "push_to_talk", browserTranscript: "   " }, webm());
    expect(out.needsText).toBe(true);
    expect(out.transcriptId).toBeNull();
    processMock.impl = async () => okResult;
    const { transcript, outcome } = await provideRecordingText(a, out.recordingId, "Replace the bathroom fan");
    expect(transcript.provider).toBe("manual");
    expect(transcript.recordingId).toBe(out.recordingId);
    expect(outcome.ok).toBe(true);
  });

  it("rejects invalid fields and non-audio", async () => {
    const { a, p } = await setup();
    await expect(ingestAudioCapture(a, { projectId: p.id, clientId: "x", mode: "push_to_talk" }, webm())).rejects.toThrow();
    await expect(ingestAudioCapture(a, { projectId: p.id, clientId: randomUUID(), mode: "bogus" }, webm())).rejects.toThrow();
    await expect(ingestAudioCapture(a, { projectId: p.id, clientId: randomUUID(), mode: "upload" }, png())).rejects.toThrow(/audio format/i);
  });

  it("typed notes are idempotent and processed", async () => {
    processMock.impl = async () => okResult;
    const { a, p } = await setup();
    const clientId = randomUUID();
    const n1 = await captureTypedNote(a, { projectId: p.id, text: "Front door sticks, plane and adjust", clientId });
    const n2 = await captureTypedNote(a, { projectId: p.id, text: "Front door sticks, plane and adjust", clientId });
    expect(n1.extraction).toBeTruthy();
    expect(n2.duplicate).toBe(true);
    expect(n2.transcriptId).toBe(n1.transcriptId);
    const feed = await listCaptureFeed(a, p.id);
    expect(feed.filter((e) => e.transcript?.id === n1.transcriptId)).toHaveLength(1);
    expect(feed.find((e) => e.transcript?.id === n1.transcriptId)?.kind).toBe("note");
  });
});

describe("capture feed", () => {
  it("links extracted scope items to their transcript via trace", async () => {
    processMock.impl = async () => okResult;
    const { a, p } = await setup();
    const n = await captureTypedNote(a, { projectId: p.id, text: "Replace about 12 feet of baseboard in the hall" });
    const other = await captureTypedNote(a, { projectId: p.id, text: "Paint the garage door" });
    await db.insert(scopeItems).values({
      orgId: a.orgId,
      projectId: p.id,
      trade: "carpentry",
      proposedAction: "Replace baseboard",
      quantity: "12",
      unit: "lf",
      quantityStatus: "approximate",
      origin: "rules",
      needsReview: true,
      reviewFlags: [{ code: "quantity_uncertain", message: "Spoken as approximate", question: "Measure the baseboard length?" }],
      trace: [{ kind: "transcript", transcriptId: n.transcriptId, start: 0, end: 10, quote: "Replace ab" }],
    });
    const feed = await listCaptureFeed(a, p.id);
    const e = feed.find((x) => x.transcript?.id === n.transcriptId)!;
    expect(e.items).toHaveLength(1);
    expect(e.items[0].quantity).toBe("12.0000");
    expect(e.items[0].reviewFlags[0].code).toBe("quantity_uncertain");
    expect(e.questions).toEqual(expect.arrayContaining(["Which wall?", "Measure the baseboard length?"]));
    expect(feed.find((x) => x.transcript?.id === other.transcriptId)!.items).toHaveLength(0);
  });
});

function fakeProvider(text: string, paid = true): TranscriptionProvider & { transcribe: ReturnType<typeof vi.fn> } {
  return {
    id: paid ? "fake:paid" : "fake:free",
    paid,
    estimateCostMicros: () => 1000,
    transcribe: vi.fn(async () => ({ text, language: "en" })),
  };
}
