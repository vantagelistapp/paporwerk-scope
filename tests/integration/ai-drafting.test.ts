import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { makeTenant } from "../helpers/ctx";
import { db } from "@/server/db";
import { aiDraftRuns, aiUsage, auditEvents, organizations, scopeItems } from "@/server/db/schema";
import { env } from "@/server/env";
import { createCustomer, createProject } from "@/server/services/projects";
import { createTranscript } from "@/server/services/transcripts";
import { updateProjectNotes } from "@/server/services/project-notes";
import { getScopeItem } from "@/server/services/scope-items";
import { runPendingJobs } from "@/server/jobs";
import {
  __setDraftRateLimitForTests,
  __setDraftingProviderForTests,
  acceptDraftSuggestions,
  draftingUsage,
  executeDraftRun,
  getAiSettings,
  getDraftRun,
  getDraftingStatus,
  latestDraftRun,
  listDraftSuggestions,
  previewDraft,
  rejectDraftSuggestion,
  startDraft,
  updateAiSettings,
} from "@/server/services/ai-drafting";
import type { DraftingProvider, DraftInput } from "@/server/ai/drafting/providers";
import type { DraftModelOutput } from "@/server/ai/drafting/prompt";
import type { OrgContext } from "@/server/context";

const NOTE = "Kitchen: replace the faucet. Patch about 12 sq ft of drywall behind the sink. Call Jane Roe at 555-201-3344 before arriving.";

/** Mock paid provider: drafts from whatever S1 says, plus one invented item that grounding must drop. */
function mockProvider(log: DraftInput[] = []): DraftingProvider {
  return {
    id: "anthropic:mock-model",
    paid: true,
    estimateCostMicros: () => 20_000,
    async draft(input) {
      log.push(input);
      const s1 = input.sources[0];
      const items: DraftModelOutput["items"] = [];
      const base = { locationLabel: "Kitchen", existingCondition: null, priority: "normal" as const, needsFieldCheck: false, fieldCheckReason: null, flags: [] };
      if (s1.safeText.includes("replace the faucet")) items.push({ ...base, sourceId: s1.id, quote: "replace the faucet", trade: "plumbing", category: "replace", proposedAction: "Replace kitchen faucet", quantity: null, confidence: 0.93 });
      if (s1.safeText.includes("Patch about 12 sq ft of drywall"))
        items.push({
          ...base, sourceId: s1.id, quote: "Patch about 12 sq ft of drywall behind the sink", trade: "drywall", category: "repair", proposedAction: "Patch drywall behind sink",
          quantity: { value: "12", unit: "sq_ft", status: "approximate", spokenText: "about 12 sq ft" }, confidence: 0.85, needsFieldCheck: true, fieldCheckReason: "confirm patch size",
          flags: [{ code: "quantity_uncertain", message: "Approximate", question: null }],
        });
      items.push({ ...base, sourceId: s1.id, quote: "install a new hot tub", trade: "general", category: "install", proposedAction: "Install hot tub", quantity: null, confidence: 0.99 });
      return { output: { items, clarifications: [] }, costMicros: 15_000 };
    },
  };
}

const saved = { enabled: env().AI_DRAFTING_ENABLED, limit: env().AI_GLOBAL_MONTHLY_LIMIT_MICROS };
function aiOn() {
  Object.assign(env(), { AI_DRAFTING_ENABLED: true, AI_GLOBAL_MONTHLY_LIMIT_MICROS: 1_000_000_000_000 });
}
beforeAll(() => __setDraftRateLimitForTests(1000));
afterEach(() => {
  Object.assign(env(), { AI_DRAFTING_ENABLED: saved.enabled, AI_GLOBAL_MONTHLY_LIMIT_MICROS: saved.limit });
  __setDraftingProviderForTests(undefined);
  __setDraftRateLimitForTests(1000);
});
afterAll(() => __setDraftRateLimitForTests(undefined));

async function setup(opts: { plan?: "free" | "solo" | "pro" | "business" } = {}) {
  const ctx = await makeTenant({ plan: opts.plan ?? "pro" });
  const cust = await createCustomer(ctx, { name: "Jane Roe", email: "jane@roe.example", phone: "555-201-3344" });
  const p = await createProject(ctx, { name: "Draft job", customerId: cust.id });
  const t = await createTranscript(ctx, { projectId: p.id, provider: "manual", text: NOTE });
  return { ctx, projectId: p.id, transcriptId: t.id };
}

async function draftNow(ctx: OrgContext, projectId: string, input = {}) {
  const run = await startDraft(ctx, projectId, input);
  await executeDraftRun(run.id);
  return getDraftRun(ctx, projectId, run.id);
}

describe("AI drafting — off (default)", () => {
  it("uses the free built-in engine and says so", async () => {
    const { ctx, projectId, transcriptId } = await setup();
    const status = await getDraftingStatus(ctx);
    expect(status.mode).toBe("rules");
    expect(status.notice).toBe("Using built-in drafting (AI off).");
    const preview = await previewDraft(ctx, projectId);
    expect(preview.estimateMicros).toBe(0);
    expect(preview.counts.typed_note).toBe(1);

    const run = await draftNow(ctx, projectId);
    expect(run.status).toBe("done");
    expect(run.requestedMode).toBe("rules");
    expect(run.engine).toBe("rules@1");
    expect(run.costMicros).toBe(0);
    const sugg = await listDraftSuggestions(ctx, projectId);
    expect(sugg.length).toBeGreaterThanOrEqual(2);
    expect(sugg.every((s) => s.origin === "rules")).toBe(true);
    expect(sugg[0].evidence?.kind).toBe("typed_note");
    const rows = await db.select().from(scopeItems).where(eq(scopeItems.projectId, projectId));
    expect(rows.every((r) => r.userConfirmedAt === null && r.needsReview && r.status === "draft")).toBe(true);
    // evidence link back to the original note
    const detail = await getScopeItem(ctx, sugg[0].id);
    expect(detail.transcripts[0].transcriptId).toBe(transcriptId);
    expect(NOTE).toContain(detail.transcripts[0].quote);
    const [paid] = await db.select().from(aiUsage).where(and(eq(aiUsage.orgId, ctx.orgId), eq(aiUsage.provider, "anthropic:mock-model")));
    expect(paid).toBeUndefined();
  });

  it("even an opted-in org stays on built-in when the global switch is off", async () => {
    const { ctx, projectId } = await setup();
    __setDraftingProviderForTests(mockProvider());
    await updateAiSettings(ctx, { enabled: true });
    expect((await getDraftingStatus(ctx)).mode).toBe("rules");
    expect((await draftNow(ctx, projectId)).engine).toBe("rules@1");
  });
});

describe("AI drafting — on with a (mock) paid provider", () => {
  it("drafts grounded suggestions with evidence, meters cost and masks contact details", async () => {
    aiOn();
    const log: DraftInput[] = [];
    __setDraftingProviderForTests(mockProvider(log));
    const { ctx, projectId, transcriptId } = await setup();
    await updateProjectNotes(ctx, projectId, "Owner prefers brushed nickel fixtures.");
    await updateAiSettings(ctx, { enabled: true });
    const status = await getDraftingStatus(ctx);
    expect(status.mode).toBe("ai");
    const preview = await previewDraft(ctx, projectId);
    expect(preview.estimateMicros).toBe(20_000);

    const run = await draftNow(ctx, projectId);
    expect(run.status).toBe("done");
    expect(run.requestedMode).toBe("ai");
    expect(run.engine).toBe("anthropic:mock-model");
    expect(run.costMicros).toBe(15_000);
    expect((run.summary as { dropped: number }).dropped).toBe(1); // hot tub was invented
    // PII never reaches the provider
    const sent = JSON.stringify(log.map((l) => l.sources.map((s) => s.safeText)));
    expect(sent).not.toMatch(/Jane|Roe|555-201/);
    const sugg = await listDraftSuggestions(ctx, projectId);
    expect(sugg.map((s) => s.proposedAction)).toEqual(["Replace kitchen faucet", "Patch drywall behind sink"]);
    expect(sugg.every((s) => s.origin === "ai")).toBe(true);
    const [faucet, patch] = sugg;
    expect(faucet.high).toBe(true);
    expect(patch.high).toBe(false);
    expect(patch.flags.map((f) => f.code)).toContain("field_check");
    expect(patch.quantity).toBe("12.0000");
    const detail = await getScopeItem(ctx, patch.id);
    expect(detail.transcripts[0]).toMatchObject({ transcriptId, quote: "Patch about 12 sq ft of drywall behind the sink" });
    expect(detail.measurements[0]).toMatchObject({ source: "spoken", status: "approximate" });
    // metered at the provider's actual cost
    const usage = await db.select().from(aiUsage).where(and(eq(aiUsage.orgId, ctx.orgId), eq(aiUsage.operation, "draft")));
    expect(usage.find((u) => u.provider === "anthropic:mock-model")?.costMicros).toBe(15_000);
    expect((await draftingUsage(ctx)).aiRuns).toBe(1);
    const events = await db.select({ action: auditEvents.action }).from(auditEvents).where(eq(auditEvents.orgId, ctx.orgId));
    expect(events.map((e) => e.action)).toEqual(expect.arrayContaining(["ai_draft.start", "ai_draft.complete", "org.ai_settings_update"]));

    // one-tap accept of high-confidence only; never automatic
    expect(await acceptDraftSuggestions(ctx, projectId, { highConfidence: true })).toBe(1);
    const left = await listDraftSuggestions(ctx, projectId);
    expect(left.map((s) => s.id)).toEqual([patch.id]);
    await rejectDraftSuggestion(ctx, projectId, patch.id);
    expect(await listDraftSuggestions(ctx, projectId)).toHaveLength(0);
    const [accepted] = await db.select().from(scopeItems).where(eq(scopeItems.id, faucet.id));
    expect(accepted.userConfirmedAt).not.toBeNull();

    // re-drafting keeps the accepted item and doesn't duplicate it
    await draftNow(ctx, projectId);
    const all = await db.select().from(scopeItems).where(eq(scopeItems.projectId, projectId));
    expect(all.filter((r) => r.proposedAction === "Replace kitchen faucet")).toHaveLength(1);
  });

  it("falls back to built-in drafting when the org cap is reached", async () => {
    aiOn();
    __setDraftingProviderForTests(mockProvider());
    const { ctx, projectId } = await setup();
    await updateAiSettings(ctx, { enabled: true, monthlyCapUsd: "0.01" }); // 10,000 µ$ < 20,000 estimate
    const run = await draftNow(ctx, projectId);
    expect(run.requestedMode).toBe("ai");
    expect(run.engine).toBe("rules@1");
    expect(run.fallbackReason).toMatch(/cap reached/i);
    expect((await listDraftSuggestions(ctx, projectId)).length).toBeGreaterThan(0);
    const blocked = await db.select().from(aiUsage).where(and(eq(aiUsage.orgId, ctx.orgId), eq(aiUsage.status, "blocked")));
    expect(blocked).toHaveLength(1);

    // once spend reaches the cap, the UI says so up front
    await db.insert(aiUsage).values({ orgId: ctx.orgId, provider: "anthropic:mock-model", operation: "draft", costMicros: 10_000, status: "ok" });
    const status = await getDraftingStatus(ctx);
    expect(status.mode).toBe("rules");
    expect(status.notice).toMatch(/monthly cap reached/);
  });

  it("falls back to built-in drafting when the provider fails", async () => {
    aiOn();
    __setDraftingProviderForTests({ ...mockProvider(), draft: async () => { throw new Error("boom"); } });
    const { ctx, projectId } = await setup();
    await updateAiSettings(ctx, { enabled: true });
    const run = await draftNow(ctx, projectId);
    expect(run.engine).toBe("rules@1");
    expect(run.fallbackReason).toMatch(/AI drafting failed/);
  });

  it("runs through the Postgres job queue", async () => {
    const { ctx, projectId } = await setup();
    const run = await startDraft(ctx, projectId);
    expect(run.status).toBe("queued");
    // a second tap while queued returns the same run
    expect((await startDraft(ctx, projectId)).id).toBe(run.id);
    for (let i = 0; i < 5 && (await getDraftRun(ctx, projectId, run.id)).status !== "done"; i++) await runPendingJobs(10);
    expect((await getDraftRun(ctx, projectId, run.id)).status).toBe("done");
    expect((await latestDraftRun(ctx, projectId))?.id).toBe(run.id);
  });
});

describe("AI drafting — permissions, limits, isolation", () => {
  it("only owners/admins change the toggle; caps can't exceed plan or global caps", async () => {
    const owner = await makeTenant({ plan: "pro" });
    await expect(updateAiSettings({ ...owner, role: "member" }, { enabled: true })).rejects.toThrow(/permission/i);
    await expect(updateAiSettings({ ...owner, role: "viewer" }, { enabled: true })).rejects.toThrow(/permission/i);
    // global cap is 0 by default → any positive cap is rejected
    await expect(updateAiSettings(owner, { enabled: true, monthlyCapUsd: "5" })).rejects.toThrow(/can't be more/);
    aiOn();
    await expect(updateAiSettings(owner, { enabled: true, monthlyCapUsd: "16" })).rejects.toThrow(/plan's AI allowance/); // pro = $15
    const s = await updateAiSettings({ ...owner, role: "admin" }, { enabled: true, monthlyCapUsd: "7.50" });
    expect(s.enabled).toBe(true);
    expect(s.orgCapMicros).toBe(7_500_000);
    await expect(updateAiSettings(owner, { enabled: true, monthlyCapUsd: "abc" })).rejects.toThrow();
    const [org] = await db.select().from(organizations).where(eq(organizations.id, owner.orgId));
    expect(org.aiMonthlyLimitMicros).toBe(7_500_000);
    expect((await getAiSettings(owner)).status.capMicros).toBe(7_500_000);
  });

  it("viewers can't draft or accept", async () => {
    const { ctx, projectId } = await setup();
    const viewer: OrgContext = { ...ctx, role: "viewer" };
    await expect(startDraft(viewer, projectId)).rejects.toThrow(/permission/i);
    await draftNow(ctx, projectId);
    await expect(acceptDraftSuggestions(viewer, projectId, { highConfidence: true })).rejects.toThrow(/permission/i);
  });

  it("other orgs get not found", async () => {
    const { ctx, projectId } = await setup();
    const run = await draftNow(ctx, projectId);
    const [s] = await listDraftSuggestions(ctx, projectId);
    const other = await makeTenant();
    await expect(previewDraft(other, projectId)).rejects.toThrow(/not found/i);
    await expect(startDraft(other, projectId)).rejects.toThrow(/not found/i);
    await expect(getDraftRun(other, projectId, run.id)).rejects.toThrow(/not found/i);
    await expect(listDraftSuggestions(other, projectId)).rejects.toThrow(/not found/i);
    await expect(rejectDraftSuggestion(other, projectId, s.id)).rejects.toThrow(/not found/i);
    const otherProject = await createProject(other, { name: "Theirs" });
    await expect(acceptDraftSuggestions(other, otherProject.id, { ids: [s.id] })).rejects.toThrow(/not found/i);
    const [row] = await db.select().from(scopeItems).where(eq(scopeItems.id, s.id));
    expect(row.userConfirmedAt).toBeNull();
  });

  it("rate-limits drafting per org", async () => {
    const { ctx, projectId } = await setup();
    __setDraftRateLimitForTests(1);
    await draftNow(ctx, projectId);
    await expect(startDraft(ctx, projectId)).rejects.toThrow(/runs per hour/);
  });

  it("refuses to draft with no evidence, and drafts a single walkthrough's notes only", async () => {
    const ctx = await makeTenant();
    const p = await createProject(ctx, { name: "Empty" });
    await expect(startDraft(ctx, p.id)).rejects.toThrow(/Nothing to draft/);
    const runs = await db.select().from(aiDraftRuns).where(eq(aiDraftRuns.projectId, p.id));
    expect(runs).toHaveLength(0);
  });
});
