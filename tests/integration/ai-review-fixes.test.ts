import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import { and, eq } from "drizzle-orm";
import { makeTenant } from "../helpers/ctx";
import { db } from "@/server/db";
import { aiDraftRuns, aiUsage, recordings, scopeItems } from "@/server/db/schema";
import { env } from "@/server/env";
import { createProject } from "@/server/services/projects";
import { createTranscript, transcribeRecording } from "@/server/services/transcripts";
import { processTranscript } from "@/server/services/scope-extraction";
import { buildSnapshot } from "@/server/services/documents";
import { globalSpendThisMonth, metered, paidAiAllowed, usageThisMonth } from "@/server/ai/metering";
import { PaidCallError } from "@/server/ai/paid-error";
import { __setVisionProviderForTests, suggestPhotoDescription, uploadPhoto } from "@/server/services/photos";
import {
  __setDraftRateLimitForTests,
  __setDraftingProviderForTests,
  acceptDraftSuggestions,
  executeDraftRun,
  getDraftRun,
  listDraftSuggestions,
  startDraft,
  updateAiSettings,
} from "@/server/services/ai-drafting";
import type { DraftingProvider } from "@/server/ai/drafting/providers";
import type { DraftModelOutput } from "@/server/ai/drafting/prompt";
import type { OrgContext } from "@/server/context";
import type { TranscriptionProvider } from "@/lib/contracts/ai";

process.env.STORAGE_LOCAL_DIR = path.join(os.tmpdir(), "scope-test-storage-ai-fixes");

const saved = { enabled: env().AI_DRAFTING_ENABLED, limit: env().AI_GLOBAL_MONTHLY_LIMIT_MICROS };
const aiOn = (limit = 1_000_000_000_000) => Object.assign(env(), { AI_DRAFTING_ENABLED: true, AI_GLOBAL_MONTHLY_LIMIT_MICROS: limit });
beforeAll(() => __setDraftRateLimitForTests(1000));
afterEach(() => {
  Object.assign(env(), { AI_DRAFTING_ENABLED: saved.enabled, AI_GLOBAL_MONTHLY_LIMIT_MICROS: saved.limit });
  __setDraftingProviderForTests(undefined);
  __setVisionProviderForTests(undefined);
});
afterAll(() => __setDraftRateLimitForTests(undefined));

const base = { locationLabel: "Kitchen", existingCondition: null, priority: "normal" as const, needsFieldCheck: false, fieldCheckReason: null, flags: [], quantity: null };
function provider(draft: DraftingProvider["draft"], estimate = 20_000): DraftingProvider {
  return { id: "anthropic:mock-model", paid: true, estimateCostMicros: () => estimate, draft };
}

async function setup(text = "Kitchen: replace the faucet with a new one.") {
  const ctx = await makeTenant({ plan: "pro" });
  const p = await createProject(ctx, { name: "Fixes" });
  const t = await createTranscript(ctx, { projectId: p.id, provider: "manual", text });
  return { ctx, projectId: p.id, transcriptId: t.id };
}

describe("1. billed failures are metered at their cost", () => {
  it("a paid call that fails after billing is recorded at its cost and counts against the caps", async () => {
    aiOn();
    const { ctx, projectId } = await setup();
    await updateAiSettings(ctx, { enabled: true });
    __setDraftingProviderForTests(provider(async () => { throw new PaidCallError("Anthropic output was truncated (max_tokens)", 12_345); }));
    const globalBefore = await globalSpendThisMonth();
    const run = await startDraft(ctx, projectId);
    await executeDraftRun(run.id);
    const done = await getDraftRun(ctx, projectId, run.id);
    expect(done.engine).toBe("rules@1");
    expect(done.costMicros).toBe(12_345);
    const rows = await db.select().from(aiUsage).where(and(eq(aiUsage.orgId, ctx.orgId), eq(aiUsage.provider, "anthropic:mock-model")));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: "failed", costMicros: 12_345 });
    expect((await usageThisMonth(ctx.orgId)).micros).toBe(12_345);
    expect((await globalSpendThisMonth()) - globalBefore).toBeGreaterThanOrEqual(12_345);
  });
});

describe("2. draft runs are claimed once", () => {
  it("a reclaimed job whose run is already running is failed, not re-executed", async () => {
    aiOn();
    const { ctx, projectId } = await setup();
    await updateAiSettings(ctx, { enabled: true });
    const draft = vi.fn(async () => ({ output: { items: [], clarifications: [] }, costMicros: 1 }));
    __setDraftingProviderForTests(provider(draft));
    const run = await startDraft(ctx, projectId);
    // simulate a worker that claimed the run and died
    await db.update(aiDraftRuns).set({ status: "running", startedAt: new Date() }).where(eq(aiDraftRuns.id, run.id));
    await executeDraftRun(run.id);
    expect(draft).not.toHaveBeenCalled();
    const r = await getDraftRun(ctx, projectId, run.id);
    expect(r.status).toBe("failed");
    expect(r.error).toMatch(/interrupted/i);
    // a second delivery of the same job does nothing
    await executeDraftRun(run.id);
    expect(draft).not.toHaveBeenCalled();
  });

  it("only one queued/running run per project, even for concurrent starts", async () => {
    const { ctx, projectId } = await setup();
    const [a, b] = await Promise.all([startDraft(ctx, projectId), startDraft(ctx, projectId)]);
    expect(a.id).toBe(b.id);
    await expect(
      db.insert(aiDraftRuns).values({ orgId: ctx.orgId, projectId, status: "queued", createdBy: ctx.userId }),
    ).rejects.toThrow();
    const active = await db.select().from(aiDraftRuns).where(eq(aiDraftRuns.projectId, projectId));
    expect(active).toHaveLength(1);
  });
});

describe("3. spend caps are serialized", () => {
  it("concurrent paid calls can't overshoot the org cap", async () => {
    aiOn();
    const ctx = await makeTenant({ plan: "pro" });
    await updateAiSettings(ctx, { enabled: true, monthlyCapUsd: "0.03" }); // 30,000 µ$
    const p = { id: "anthropic:mock-model", paid: true };
    const slow = () => new Promise<string>((r) => setTimeout(() => r("ok"), 150));
    const results = await Promise.allSettled([1, 2, 3].map(() => metered(ctx, { provider: p, operation: "draft", estimateMicros: 20_000 }, slow)));
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((r) => r.status === "rejected").every((r) => /limit/i.test(String((r as PromiseRejectedResult).reason)))).toBe(true);
    expect((await usageThisMonth(ctx.orgId)).micros).toBeLessThanOrEqual(30_000);
  });
});

describe("4. one paid-AI gate for every paid provider", () => {
  const img = () => sharp({ create: { width: 64, height: 48, channels: 3, background: { r: 120, g: 90, b: 60 } } }).jpeg().toBuffer();

  it("standalone paid photo description respects the kill switch and the org opt-in", async () => {
    const describe = vi.fn(async () => ({ description: "Drywall below the window.", tags: [], caveats: [] }));
    __setVisionProviderForTests({ id: "anthropic:vision-mock", paid: true, estimateCostMicros: () => 1000, describe });
    const ctx = await makeTenant({ plan: "pro" });
    const project = await createProject(ctx, { name: "P" });
    const photo = (await uploadPhoto(ctx, { projectId: project.id }, { buffer: await img() })).photo;
    // global cap set but kill switch off
    Object.assign(env(), { AI_DRAFTING_ENABLED: false, AI_GLOBAL_MONTHLY_LIMIT_MICROS: 1_000_000_000 });
    await expect(suggestPhotoDescription(ctx, photo.id)).rejects.toThrow(/turned off for this installation/);
    aiOn();
    // switch on, org not opted in
    await expect(suggestPhotoDescription(ctx, photo.id)).rejects.toThrow(/turned off for your organization/);
    expect(describe).not.toHaveBeenCalled();
    await updateAiSettings(ctx, { enabled: true });
    await suggestPhotoDescription(ctx, photo.id);
    expect(describe).toHaveBeenCalledTimes(1);
    expect((await paidAiAllowed(ctx)).allowed).toBe(true);
  });

  it("standalone paid transcription respects the org opt-in", async () => {
    aiOn();
    const ctx = await makeTenant({ plan: "pro" });
    const project = await createProject(ctx, { name: "P" });
    const [rec] = await db
      .insert(recordings)
      .values({ orgId: ctx.orgId, projectId: project.id, clientId: randomUUID(), storageKey: `org/${ctx.orgId}/audio/x.webm`, mimeType: "audio/webm", sizeBytes: 10, sha256: "0".repeat(64), durationMs: 5000, createdBy: ctx.userId })
      .returning();
    const transcribe = vi.fn();
    const prov: TranscriptionProvider = { id: "openai:whisper-1", paid: true, estimateCostMicros: () => 500, transcribe };
    const out = await transcribeRecording(ctx, rec.id, { provider: prov });
    expect(out.status).toBe("failed");
    if (out.status === "failed") expect(out.error).toMatch(/turned off for your organization/);
    expect(transcribe).not.toHaveBeenCalled();
  });
});

describe("5. project-wide drafting keeps captured items until replacements are accepted", () => {
  it("per-capture items stay in documents; accepting the suggestion replaces them", async () => {
    aiOn();
    const { ctx, projectId, transcriptId } = await setup();
    await processTranscript(ctx, transcriptId);
    const captured = await db.select().from(scopeItems).where(eq(scopeItems.projectId, projectId));
    expect(captured.length).toBeGreaterThan(0);
    expect(captured.every((c) => c.draftRunId === null)).toBe(true);

    await updateAiSettings(ctx, { enabled: true });
    const items: DraftModelOutput["items"] = [
      { ...base, sourceId: "S1", quote: "replace the faucet with a new one", trade: "plumbing", category: "replace", proposedAction: "Replace kitchen faucet with new faucet", confidence: 0.9 },
    ];
    __setDraftingProviderForTests(provider(async () => ({ output: { items, clarifications: [] }, costMicros: 1000 })));
    const run = await startDraft(ctx, projectId);
    await executeDraftRun(run.id);
    expect((await getDraftRun(ctx, projectId, run.id)).status).toBe("done");

    // the captured items are still there and still in a document snapshot
    const after = await db.select().from(scopeItems).where(eq(scopeItems.projectId, projectId));
    for (const c of captured) expect(after.map((a) => a.id)).toContain(c.id);
    const snap = await buildSnapshot(ctx, projectId, "scope_of_work", {}, { number: "SOW-T", revision: 1, title: "T", generatedAt: new Date() });
    const inDoc = snap.sections.flatMap((s) => s.blocks).flatMap((b) => (b.type === "scope" ? b.groups.flatMap((g) => g.items.map((i) => i.id)) : []));
    for (const c of captured) expect(inDoc).toContain(c.id);

    const [sugg] = await listDraftSuggestions(ctx, projectId);
    expect(sugg.proposedAction).toBe("Replace kitchen faucet with new faucet");
    expect(sugg.high).toBe(true); // rules engine corroborates it
    await acceptDraftSuggestions(ctx, projectId, { ids: [sugg.id] });
    const final = await db.select().from(scopeItems).where(eq(scopeItems.projectId, projectId));
    expect(final.map((f) => f.id)).toContain(sugg.id);
    for (const c of captured) expect(final.map((f) => f.id)).not.toContain(c.id);
  });

  it("one-tap accept skips AI-only items the rules engine didn't find", async () => {
    aiOn();
    const { ctx, projectId } = await setup("Kitchen: the owner wants a warmer, more inviting feel overall.");
    await updateAiSettings(ctx, { enabled: true });
    const items: DraftModelOutput["items"] = [
      { ...base, sourceId: "S1", quote: "wants a warmer, more inviting feel overall", trade: "general", category: "other", proposedAction: "Provide warmer inviting feel", confidence: 0.99 },
    ];
    __setDraftingProviderForTests(provider(async () => ({ output: { items, clarifications: [] }, costMicros: 1000 })));
    const run = await startDraft(ctx, projectId);
    await executeDraftRun(run.id);
    const sugg = (await listDraftSuggestions(ctx, projectId)).filter((s) => s.origin === "ai");
    expect(sugg).toHaveLength(1);
    expect(sugg[0].high).toBe(false);
    expect(await acceptDraftSuggestions(ctx, projectId, { highConfidence: true })).toBe(0);
  });
});

void ({} as OrgContext);
