import "server-only";
import { randomBytes } from "node:crypto";
import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, lt, max, or, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import Decimal from "decimal.js";
import { db } from "@/server/db";
import { aiDraftRuns, areas, customers, measurements, memberships, organizations, photos, projects, properties, scopeItemPhotos, scopeItems, transcripts, walkthroughs } from "@/server/db/schema";
import type { OrgContext } from "@/server/context";
import { assertRole } from "@/server/context";
import { inOrg, owned, ownedOrNull } from "@/server/tenancy";
import { AppError, invalid, limitReached, notFound } from "@/server/errors";
import { audit } from "@/server/audit";
import { env } from "@/server/env";
import { metered, orgSpendCap, paidAiAllowed, usageThisMonth } from "@/server/ai/metering";
import { PaidCallError, rootCause } from "@/server/ai/paid-error";
import { rulesProvider } from "@/server/ai/rules";
import { rateLimit } from "@/server/auth/rate-limit";
import { enqueue, registerJob, runPendingJobs } from "@/server/jobs";
import { findOrCreateArea, touchProject } from "@/server/services/projects";
import { confirmScopeItem, deleteScopeItem } from "@/server/services/scope-items";
import { getVisionProvider, suggestPhotoDescription } from "@/server/services/photos";
import { configuredDraftingProvider, type DraftingProvider } from "@/server/ai/drafting/providers";
import { chunkSources, makeSource, type DraftSource, type DraftSourceKind } from "@/server/ai/drafting/sources";
import { corroborate, dedupeCandidates, isHighConfidence, modelOutputToCandidates, rulesCandidates, type DraftCandidate } from "@/server/ai/drafting/assemble";
import { asFlags } from "@/lib/scope/review";
import { planFor, type PlanId } from "@/lib/plans";
import { ROLE_RANK, type Role } from "@/lib/contracts/domain";
import type { ReviewFlag, TraceRef } from "@/lib/contracts/trace";

/**
 * "Draft scope with AI" (Feature 4).
 *
 * Gathers a project's (or one walkthrough's) own evidence — voice transcripts, typed notes, project
 * notes, photo captions and photo descriptions — and produces DRAFT scope items: unapproved
 * suggestions (status "draft", userConfirmedAt null) with evidence links, a confidence and flags.
 * Nothing is ever auto-approved; accepting is confirmScopeItem().
 *
 * Engine choice per run:
 *   paid model  ⇐ AI_DRAFTING_ENABLED && AI_GLOBAL_MONTHLY_LIMIT_MICROS > 0 && provider key set
 *                 && org opted in && estimate fits under org cap AND global cap (metered() re-checks)
 *   otherwise   ⇒ the free deterministic rules engine, with an honest notice in the UI.
 *
 * Execution: a row in ai_draft_runs + a job on the Postgres queue ("ai.draft"). The queue is drained
 * right after the response (next/server after()), by the poll endpoint if a job is left waiting, and
 * by `npm run worker` when deployed. A run never retries a paid call: failures end the run.
 */

export const DRAFT_JOB = "ai.draft";
/** Same window as the job queue's reclaim of "running" jobs (src/server/jobs). */
const STALE_RUN_MS = 10 * 60_000;
const MAX_PHOTOS_TO_DESCRIBE = 10;

export type DraftRun = typeof aiDraftRuns.$inferSelect;
export interface DraftProgress {
  step: number;
  total: number;
  label: string;
}
export interface DraftSummary {
  sources: number;
  items: number;
  highConfidence: number;
  fieldChecks: number;
  dropped: number;
  kept: number;
  /** Suggestions skipped because the same item is already in the scope. */
  unchanged?: number;
  replaced: number;
  clarifications: string[];
  engines: string[];
}

/* ───────────────────────── provider / test hooks ───────────────────────── */

let providerOverride: DraftingProvider | null | undefined;
/** Test hook: inject a (mock) paid provider, or null. undefined restores env-based selection. */
export function __setDraftingProviderForTests(p: DraftingProvider | null | undefined) {
  providerOverride = p;
}
let rateOverride: number | undefined;
export function __setDraftRateLimitForTests(n: number | undefined) {
  rateOverride = n;
}
function paidProvider(): { provider: DraftingProvider | null; reason: string | null } {
  if (providerOverride !== undefined) return { provider: providerOverride, reason: providerOverride ? null : "No AI provider is configured" };
  return configuredDraftingProvider();
}

/* ───────────────────────── status ───────────────────────── */

export interface DraftingStatus {
  mode: "ai" | "rules";
  /** One-line, user-facing explanation of which engine "Draft scope" will use. */
  notice: string;
  globalEnabled: boolean;
  orgEnabled: boolean;
  providerConfigured: boolean;
  providerId: string | null;
  capMicros: number;
  planCapMicros: number;
  globalCapMicros: number;
  spentMicros: number;
  capReached: boolean;
}

const nextMonth = () => new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth() + 1, 1)).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

export async function getDraftingStatus(ctx: OrgContext): Promise<DraftingStatus> {
  const { provider } = paidProvider();
  // the same gate every paid call goes through (metered() re-checks it under a lock)
  const gate = await paidAiAllowed(ctx);
  const [org] = await db.select({ on: organizations.aiDraftingEnabled }).from(organizations).where(eq(organizations.id, ctx.orgId));
  const globalEnabled = gate.block !== "installation_off";
  const orgEnabled = !!org?.on;
  const capReached = gate.spentMicros >= gate.orgCap || gate.globalSpentMicros >= gate.globalCap;
  const base = { globalEnabled, orgEnabled, providerConfigured: !!provider, providerId: provider?.id ?? null, capMicros: gate.orgCap, planCapMicros: gate.planCap, globalCapMicros: gate.globalCap, spentMicros: gate.spentMicros, capReached };
  if (!globalEnabled || !provider) return { ...base, mode: "rules", notice: "Using built-in drafting (AI off)." };
  if (gate.block === "org_off") return { ...base, mode: "rules", notice: "Using built-in drafting (AI off). An owner or admin can turn on AI drafting in Settings." };
  if (gate.block === "no_allowance") return { ...base, mode: "rules", notice: "Using built-in drafting: your plan has no AI spending allowance." };
  if (gate.block === "cap_reached") return { ...base, mode: "rules", notice: `AI drafting monthly cap reached — using built-in drafting until ${nextMonth()}.` };
  return { ...base, mode: "ai", notice: `AI drafting is on (${provider.id.replace(/^\w+:/, "")}). Every suggestion needs your approval.` };
}

/* ───────────────────────── sources ───────────────────────── */

const DraftScopeInput = z.object({
  walkthroughId: z.string().uuid().nullable().optional().or(z.literal("").transform(() => null)),
  includePhotos: z.boolean().optional().default(false),
});
export type DraftScopeInput = z.input<typeof DraftScopeInput>;

interface Gathered {
  sources: DraftSource[];
  knownLocations: string[];
  /** Photos in scope with no caption and no AI description (candidates for vision). */
  undescribedPhotoIds: string[];
}

async function gatherSources(ctx: OrgContext, projectId: string, walkthroughId: string | null): Promise<Gathered> {
  const [project] = await db.select().from(projects).where(inOrg(ctx, projects, eq(projects.id, projectId)));
  if (!project) throw notFound("Project");
  const [areaRows, trs, phs, cust, prop] = await Promise.all([
    db.select({ id: areas.id, name: areas.name }).from(areas).where(inOrg(ctx, areas, eq(areas.projectId, projectId))).orderBy(asc(areas.sortOrder)),
    db.select().from(transcripts).where(inOrg(ctx, transcripts, eq(transcripts.projectId, projectId), eq(transcripts.status, "ready"), walkthroughId ? eq(transcripts.walkthroughId, walkthroughId) : undefined)).orderBy(asc(transcripts.createdAt)),
    db.select().from(photos).where(inOrg(ctx, photos, eq(photos.projectId, projectId), walkthroughId ? eq(photos.walkthroughId, walkthroughId) : undefined)).orderBy(asc(photos.capturedAt)),
    project.customerId ? db.select().from(customers).where(inOrg(ctx, customers, eq(customers.id, project.customerId))) : Promise.resolve([]),
    project.propertyId ? db.select().from(properties).where(inOrg(ctx, properties, eq(properties.id, project.propertyId))) : Promise.resolve([]),
  ]);
  const c = cust[0];
  const p = prop[0];
  // PII minimisation: customer contact details are masked before anything is sent to a model.
  const contacts = [c?.name, c?.company, c?.email, c?.phone, c?.addressLine1, p?.addressLine1, p?.addressLine2];
  const areaName = new Map(areaRows.map((a) => [a.id, a.name]));
  const sources: DraftSource[] = [];
  const add = (s: { kind: DraftSourceKind; refId: string; areaId: string | null; text: string; aiDerived: boolean }) => {
    if (!s.text.trim()) return;
    sources.push(makeSource(sources.length + 1, { kind: s.kind, refId: s.refId, areaName: s.areaId ? (areaName.get(s.areaId) ?? null) : null, text: s.text, aiDerived: s.aiDerived }, contacts));
  };
  for (const t of trs) add({ kind: t.recordingId ? "voice_note" : "typed_note", refId: t.id, areaId: t.areaId, text: t.editedText ?? t.originalText, aiDerived: false });
  if (!walkthroughId && project.notes) add({ kind: "project_notes", refId: project.id, areaId: null, text: project.notes, aiDerived: false });
  const undescribed: string[] = [];
  for (const ph of phs) {
    if (ph.caption) add({ kind: "photo_caption", refId: ph.id, areaId: ph.areaId, text: ph.caption, aiDerived: false });
    if (ph.aiDescription && (ph.aiDescriptionStatus === "confirmed" || ph.aiDescriptionStatus === "suggested") && ph.aiDescription !== ph.caption) {
      add({ kind: "photo_description", refId: ph.id, areaId: ph.areaId, text: ph.aiDescription, aiDerived: ph.aiDescriptionStatus !== "confirmed" });
    }
    if (!ph.caption && !ph.aiDescription && ph.aiDescriptionStatus !== "rejected") undescribed.push(ph.id);
  }
  return { sources, knownLocations: areaRows.map((a) => a.name), undescribedPhotoIds: undescribed };
}

async function projectAndWalkthrough(ctx: OrgContext, projectId: string, walkthroughId: string | null) {
  const project = await owned(ctx, projects, projectId, "Project");
  const w = await ownedOrNull(ctx, walkthroughs, walkthroughId, "Walkthrough");
  if (w && w.projectId !== projectId) throw notFound("Walkthrough");
  return { project, walkthrough: w };
}

/* ───────────────────────── preview (estimate) ───────────────────────── */

export interface DraftPreview {
  status: DraftingStatus;
  counts: Record<DraftSourceKind, number>;
  totalChars: number;
  /** Upper-bound cost of a paid run in micro-USD (0 for built-in drafting). */
  estimateMicros: number;
  visionAvailable: boolean;
  photosToDescribe: number;
}

function newNonce() {
  return randomBytes(6).toString("hex");
}

export async function previewDraft(ctx: OrgContext, projectId: string, input: DraftScopeInput = {}): Promise<DraftPreview> {
  const d = DraftScopeInput.parse(input);
  await projectAndWalkthrough(ctx, projectId, d.walkthroughId ?? null);
  const [g, status] = await Promise.all([gatherSources(ctx, projectId, d.walkthroughId ?? null), getDraftingStatus(ctx)]);
  const counts: Record<DraftSourceKind, number> = { voice_note: 0, typed_note: 0, project_notes: 0, photo_caption: 0, photo_description: 0 };
  for (const s of g.sources) counts[s.kind]++;
  const vision = status.mode === "ai" ? getVisionProvider() : null;
  const photosToDescribe = d.includePhotos && vision ? Math.min(MAX_PHOTOS_TO_DESCRIBE, g.undescribedPhotoIds.length) : 0;
  let estimateMicros = 0;
  if (status.mode === "ai") {
    const { provider } = paidProvider();
    const nonce = newNonce();
    for (const chunk of chunkSources(g.sources)) estimateMicros += provider!.estimateCostMicros({ sources: chunk, knownLocations: g.knownLocations, nonce });
    // photos described by vision become extra text (~300 chars each) plus the vision call itself
    if (photosToDescribe && vision) estimateMicros += photosToDescribe * vision.estimateCostMicros() + Math.ceil(photosToDescribe * 0.1 * (estimateMicros / Math.max(1, g.sources.length)));
  }
  return { status, counts, totalChars: g.sources.reduce((n, s) => n + s.text.length, 0), estimateMicros, visionAvailable: !!vision, photosToDescribe };
}

/* ───────────────────────── start ───────────────────────── */

export async function startDraft(ctx: OrgContext, projectId: string, input: DraftScopeInput = {}): Promise<DraftRun> {
  assertRole(ctx, "member");
  const d = DraftScopeInput.parse(input);
  const walkthroughId = d.walkthroughId ?? null;
  await projectAndWalkthrough(ctx, projectId, walkthroughId);
  // One active run per project (a double tap returns the run already in progress; the partial
  // unique index ai_draft_runs_active_uq enforces it under races). A run stuck for longer than the
  // job queue's reclaim window is failed first — it is never re-executed (no repeat paid calls).
  await db
    .update(aiDraftRuns)
    .set({ status: "failed", error: "Drafting was interrupted. Nothing was charged twice — start a new draft.", finishedAt: new Date() })
    .where(inOrg(ctx, aiDraftRuns, eq(aiDraftRuns.projectId, projectId), inArray(aiDraftRuns.status, ["queued", "running"]), lt(aiDraftRuns.createdAt, new Date(Date.now() - STALE_RUN_MS))));
  const active = await activeRun(ctx, projectId);
  if (active) return active;
  const limit = rateOverride ?? env().AI_DRAFT_RATE_LIMIT_PER_HOUR;
  if (!(await rateLimit(`ai-draft:${ctx.orgId}`, limit, 3600_000))) throw limitReached(`Drafting is limited to ${limit} runs per hour for your organization. Try again later.`);
  const preview = await previewDraft(ctx, projectId, d);
  if (!Object.values(preview.counts).some((n) => n > 0) && !preview.photosToDescribe) {
    throw invalid("Nothing to draft from yet. Add a voice note, a typed note, project notes or a photo caption first.");
  }
  let run: DraftRun;
  try {
    [run] = await db
      .insert(aiDraftRuns)
      .values({
        orgId: ctx.orgId, projectId, walkthroughId, status: "queued", requestedMode: preview.status.mode, includePhotos: d.includePhotos,
        estimateMicros: preview.estimateMicros, progress: { step: 0, total: 4, label: "Queued" } satisfies DraftProgress, createdBy: ctx.userId,
      })
      .returning();
  } catch (e) {
    // lost a double-tap race against another start: return the winner's run
    const winner = isUniqueViolation(e) ? await activeRun(ctx, projectId) : null;
    if (winner) return winner;
    throw e;
  }
  await enqueue(DRAFT_JOB, { runId: run.id }, ctx.orgId);
  await audit(ctx, "ai_draft.start", { type: "ai_draft_run", id: run.id }, { projectId, walkthroughId, mode: preview.status.mode, estimateMicros: preview.estimateMicros, sources: preview.counts });
  return run;
}

async function activeRun(ctx: OrgContext, projectId: string): Promise<DraftRun | null> {
  const [r] = await db.select().from(aiDraftRuns).where(inOrg(ctx, aiDraftRuns, eq(aiDraftRuns.projectId, projectId), inArray(aiDraftRuns.status, ["queued", "running"]))).limit(1);
  return r ?? null;
}

function isUniqueViolation(e: unknown): boolean {
  for (let cur: unknown = e, i = 0; cur && i < 4; i++) {
    if (typeof cur === "object" && (cur as { code?: unknown }).code === "23505") return true;
    cur = (cur as { cause?: unknown }).cause;
  }
  return false;
}

/** Drains queued jobs now (called via after() and by the status poll so a run never waits on a worker). */
export async function kickDraftQueue() {
  await runPendingJobs(3).catch((e) => console.error("draft queue", e));
}

/* ───────────────────────── execute (job handler) ───────────────────────── */

async function contextForRun(run: DraftRun): Promise<OrgContext | null> {
  if (!run.createdBy) return null;
  const [m] = await db
    .select({ role: memberships.role, plan: organizations.plan })
    .from(memberships)
    .innerJoin(organizations, eq(organizations.id, memberships.orgId))
    .where(and(eq(memberships.orgId, run.orgId), eq(memberships.userId, run.createdBy)));
  if (!m) return null;
  return { orgId: run.orgId, userId: run.createdBy, role: m.role as Role, plan: planFor(m.plan).id as PlanId };
}

async function setProgress(ctx: OrgContext, runId: string, p: DraftProgress) {
  await db.update(aiDraftRuns).set({ progress: p }).where(inOrg(ctx, aiDraftRuns, eq(aiDraftRuns.id, runId)));
}

const sourceKey = (s: Pick<DraftSource, "kind" | "refId">) => (s.kind === "voice_note" || s.kind === "typed_note" ? `t:${s.refId}` : s.kind === "project_notes" ? `n:${s.refId}` : `p:${s.refId}`);
function traceKeys(trace: unknown): { key: string; quote: string | undefined; start?: number; end?: number }[] {
  if (!Array.isArray(trace)) return [];
  return (trace as TraceRef[]).flatMap((t) => {
    if (t?.kind === "transcript") return [{ key: `t:${t.transcriptId}`, quote: t.quote, start: t.start, end: t.end }];
    if (t?.kind === "project_notes") return [{ key: `n:${t.projectId}`, quote: t.quote, start: t.start, end: t.end }];
    if (t?.kind === "photo") return [{ key: `p:${t.photoId}`, quote: t.quote }];
    return [];
  });
}

/** Job handler. Never throws for drafting failures (the run row records them); never retries paid calls. */
export async function executeDraftRun(runId: string): Promise<void> {
  // Atomic claim: only a "queued" run is executed, exactly once. A job the queue reclaims after a
  // crash / timeout finds its run already "running": that run is failed, never re-executed (a
  // re-run would repeat paid calls).
  const [run] = await db
    .update(aiDraftRuns)
    .set({ status: "running", startedAt: new Date(), progress: { step: 1, total: 4, label: "Gathering notes and photos" } satisfies DraftProgress })
    .where(and(eq(aiDraftRuns.id, runId), eq(aiDraftRuns.status, "queued")))
    .returning();
  if (!run) {
    const [cur] = await db
      .update(aiDraftRuns)
      .set({ status: "failed", error: "Drafting was interrupted before it finished. Start a new draft — it won't be re-run automatically.", finishedAt: new Date() })
      .where(and(eq(aiDraftRuns.id, runId), eq(aiDraftRuns.status, "running")))
      .returning();
    if (cur) {
      const c = await contextForRun(cur);
      if (c) await audit(c, "ai_draft.fail", { type: "ai_draft_run", id: cur.id }, { projectId: cur.projectId, error: "interrupted (reclaimed job not re-executed)" });
    }
    return;
  }
  const ctx = await contextForRun(run);
  const fail = async (message: string) => {
    await db.update(aiDraftRuns).set({ status: "failed", error: message, finishedAt: new Date() }).where(and(eq(aiDraftRuns.id, run.id), eq(aiDraftRuns.status, "running")));
    if (ctx) await audit(ctx, "ai_draft.fail", { type: "ai_draft_run", id: run.id }, { projectId: run.projectId, error: message });
  };
  if (!ctx || ROLE_RANK[ctx.role] < ROLE_RANK.member) return fail("The person who started this draft no longer has edit access.");
  try {
    let g = await gatherSources(ctx, run.projectId, run.walkthroughId);
    const status = await getDraftingStatus(ctx);
    let fallbackReason: string | null = run.requestedMode === "ai" && status.mode === "rules" ? status.notice : null;
    let costMicros = 0;

    // optional: describe un-captioned photos with vision (paid, metered, results stay "suggested")
    const vision = run.includePhotos && status.mode === "ai" ? getVisionProvider() : null;
    if (vision && g.undescribedPhotoIds.length) {
      const ids = g.undescribedPhotoIds.slice(0, MAX_PHOTOS_TO_DESCRIBE);
      for (let i = 0; i < ids.length; i++) {
        await setProgress(ctx, run.id, { step: 2, total: 4, label: `Describing photos (${i + 1} of ${ids.length})` });
        try {
          await suggestPhotoDescription(ctx, ids[i]);
          costMicros += vision.estimateCostMicros();
        } catch (e) {
          if (e instanceof PaidCallError) costMicros += e.costMicros;
          fallbackReason ??= e instanceof AppError && e.code === "limit" ? e.message : "Some photos could not be described.";
          if (e instanceof AppError && e.code === "limit") break;
        }
      }
      g = await gatherSources(ctx, run.projectId, run.walkthroughId);
    }

    // drafting, batch by batch
    const chunks = chunkSources(g.sources);
    const candidates: DraftCandidate[] = [];
    const engines = new Set<string>();
    let dropped = 0;
    const clarifications: string[] = [];
    let { provider } = paidProvider();
    if (status.mode !== "ai") provider = null;
    const rulesChunks: DraftSource[][] = [];
    for (let i = 0; i < chunks.length; i++) {
      await setProgress(ctx, run.id, { step: 3, total: 4, label: chunks.length > 1 ? `Drafting suggestions (batch ${i + 1} of ${chunks.length})` : "Drafting suggestions" });
      const chunk = chunks[i];
      if (provider) {
        const p = provider;
        const input = { sources: chunk, knownLocations: g.knownLocations, nonce: newNonce() };
        try {
          const reply = await metered(
            ctx,
            { provider: p, operation: "draft", estimateMicros: p.estimateCostMicros(input), units: String(chunk.reduce((n, s) => n + s.safeText.length, 0)), actualMicros: (r) => r.costMicros },
            () => p.draft(input),
          );
          costMicros += reply.costMicros ?? p.estimateCostMicros(input);
          const out = modelOutputToCandidates(chunk, reply.output, p.id);
          // one-tap "accept high confidence" only for model items the rules engine found independently
          candidates.push(...corroborate(out.candidates, rulesCandidates(chunk, g.knownLocations).candidates));
          dropped += out.report.droppedItems.length;
          clarifications.push(...out.report.clarifications.map((c) => c.question));
          engines.add(p.id);
          continue;
        } catch (e) {
          if (e instanceof PaidCallError) costMicros += e.costMicros; // billed even though it failed
          if (e instanceof AppError && e.code === "limit") {
            fallbackReason = "AI spending cap reached during this run — the rest was drafted with the built-in engine.";
            provider = null; // stop paid calls for the remaining batches
          } else {
            const cause = rootCause(e);
            const msg = cause instanceof z.ZodError ? "AI reply failed schema validation" : e instanceof Error ? e.message : String(e);
            fallbackReason = `AI drafting failed (${msg.slice(0, 160)}) — used the built-in engine instead.`;
            console.error("ai draft provider failed", e);
          }
        }
      }
      rulesChunks.push(chunk);
    }
    if (rulesChunks.length) {
      const all = rulesChunks.flat();
      const out = await metered(ctx, { provider: rulesProvider, operation: "draft", estimateMicros: 0, units: String(all.reduce((n, s) => n + s.text.length, 0)) }, async () => rulesCandidates(all, g.knownLocations));
      candidates.push(...out.candidates);
      clarifications.push(...out.report.clarifications.map((c) => c.question));
      engines.add(rulesProvider.id);
    }

    await setProgress(ctx, run.id, { step: 4, total: 4, label: "Saving suggestions" });
    const saved = await persistCandidates(ctx, run, g.sources, dedupeCandidates(candidates));
    const summary: DraftSummary = {
      sources: g.sources.length, items: saved.items, highConfidence: saved.high, fieldChecks: saved.fieldChecks, dropped, kept: saved.kept, replaced: saved.replaced, unchanged: saved.unchanged,
      clarifications: [...new Set(clarifications)].slice(0, 20), engines: [...engines],
    };
    const engine = [...engines].join("+") || rulesProvider.id;
    await db
      .update(aiDraftRuns)
      .set({ status: "done", engine, fallbackReason, costMicros, summary, progress: { step: 4, total: 4, label: "Done" }, finishedAt: new Date() })
      .where(and(eq(aiDraftRuns.id, run.id), eq(aiDraftRuns.status, "running")));
    await audit(ctx, "ai_draft.complete", { type: "ai_draft_run", id: run.id }, { projectId: run.projectId, engine, fallbackReason, costMicros, ...summary, clarifications: summary.clarifications.length });
  } catch (e) {
    const msg = e instanceof AppError ? e.message : "Drafting failed. Your notes are unchanged — try again.";
    if (!(e instanceof AppError)) console.error("draft run failed", e);
    await fail(msg);
  }
}

async function persistCandidates(ctx: OrgContext, run: DraftRun, sources: DraftSource[], cands: DraftCandidate[]) {
  const projectId = run.projectId;
  // areas for stated locations (shared helper; outside the tx like processTranscript)
  const projectAreas = await db.select({ id: areas.id, name: areas.name }).from(areas).where(inOrg(ctx, areas, eq(areas.projectId, projectId)));
  const areaByLabel = new Map(projectAreas.map((a) => [a.name.toLowerCase(), a.id]));
  for (const label of new Set(cands.map((c) => c.item.locationLabel?.trim()).filter((l): l is string => !!l))) {
    if (areaByLabel.has(label.toLowerCase())) continue;
    const a = await findOrCreateArea(ctx, projectId, label);
    areaByLabel.set(label.toLowerCase(), a.id);
    areaByLabel.set(a.name.toLowerCase(), a.id);
  }

  return db.transaction(async (tx) => {
    // previous generated, untouched suggestions for the same evidence are replaced; confirmed/edited ones are kept
    const conds: SQL[] = [];
    for (const s of sources) {
      const ref = s.kind === "voice_note" || s.kind === "typed_note" ? { kind: "transcript", transcriptId: s.refId } : s.kind === "project_notes" ? { kind: "project_notes", projectId: s.refId } : { kind: "photo", photoId: s.refId };
      conds.push(sql`${scopeItems.trace} @> ${JSON.stringify([ref])}::jsonb`);
    }
    if (!run.walkthroughId) conds.push(isNotNull(scopeItems.draftRunId));
    const prior = conds.length
      ? await tx.select().from(scopeItems).where(inOrg(ctx, scopeItems, eq(scopeItems.projectId, projectId), isNull(scopeItems.changeOrderId), inArray(scopeItems.origin, ["rules", "ai"]), or(...conds)))
      : [];
    const kept = prior.filter((p) => p.userConfirmedAt || p.updatedBy);
    // Earlier unaccepted SUGGESTIONS (already hidden from documents) are replaced outright.
    const replaced = prior.filter((p) => !p.userConfirmedAt && !p.updatedBy && p.draftRunId);
    // Untouched items from per-capture processing are in documents today: they stay until the user
    // accepts a suggestion that replaces them (scope_items.draft_replaces → confirmScopeItem).
    const captured = prior.filter((p) => !p.userConfirmedAt && !p.updatedBy && !p.draftRunId);
    const capturedRefs = captured.map((p) => ({ id: p.id, action: p.proposedAction.trim().toLowerCase(), refs: traceKeys(p.trace) }));
    if (replaced.length) {
      const ids = replaced.map((p) => p.id);
      await tx.delete(measurements).where(inOrg(ctx, measurements, inArray(measurements.scopeItemId, ids), eq(measurements.source, "spoken")));
      await tx.delete(scopeItems).where(inOrg(ctx, scopeItems, inArray(scopeItems.id, ids)));
    }
    const keptRefs = kept.flatMap((k) => traceKeys(k.trace));
    const overlaps = (c: DraftCandidate) => {
      const key = sourceKey(c.source);
      const quote = c.source.text.slice(c.item.span.start, c.item.span.end);
      return (r: ReturnType<typeof traceKeys>[number]) => r.key === key && (r.quote === quote || (r.start !== undefined && r.end !== undefined && r.start < c.item.span.end && c.item.span.start < r.end));
    };
    const covered = (c: DraftCandidate) => keptRefs.some(overlaps(c));
    /** Same evidence, same wording as an existing captured item: nothing new to suggest. */
    const duplicateOfCaptured = (c: DraftCandidate) => {
      const quote = c.source.text.slice(c.item.span.start, c.item.span.end);
      const action = c.item.proposedAction.trim().toLowerCase();
      return capturedRefs.some((p) => p.action === action && p.refs.some((r) => r.key === sourceKey(c.source) && r.quote === quote));
    };
    let unchanged = 0;

    const [{ m }] = await tx.select({ m: max(scopeItems.sortOrder) }).from(scopeItems).where(inOrg(ctx, scopeItems, eq(scopeItems.projectId, projectId)));
    let order = (m ?? -1) + 1;
    let items = 0;
    let high = 0;
    let fieldChecks = 0;
    for (const c of cands) {
      if (covered(c)) continue;
      if (duplicateOfCaptured(c)) {
        unchanged++;
        continue;
      }
      const replaces = capturedRefs.filter((p) => p.refs.some(overlaps(c))).map((p) => p.id);
      const it = c.item;
      const s = c.source;
      // stored quote = the user's ORIGINAL words (masking preserves offsets)
      const quote = s.text.slice(it.span.start, it.span.end);
      const trace: TraceRef[] =
        s.kind === "voice_note" || s.kind === "typed_note"
          ? [{ kind: "transcript", transcriptId: s.refId, start: it.span.start, end: it.span.end, quote }]
          : s.kind === "project_notes"
            ? [{ kind: "project_notes", projectId: s.refId, start: it.span.start, end: it.span.end, quote }]
            : [{ kind: "photo", photoId: s.refId, quote, field: s.kind === "photo_caption" ? "caption" : "ai_description" }];
      const flags = it.flags as ReviewFlag[];
      const areaId = it.locationLabel ? (areaByLabel.get(it.locationLabel.trim().toLowerCase()) ?? null) : null;
      const origin = c.engine;
      const [row] = await tx
        .insert(scopeItems)
        .values({
          orgId: ctx.orgId, projectId, areaId, locationLabel: it.locationLabel, trade: it.trade, category: it.category, existingCondition: it.existingCondition,
          requestedWork: quote, proposedAction: it.proposedAction, quantity: it.quantity?.value ?? null, unit: it.quantity?.unit ?? null,
          quantityStatus: it.quantity ? it.quantity.status : "missing", quantityNote: it.quantity?.spokenText ?? null, priority: it.priority, status: "draft",
          sequence: order, sortOrder: order, origin, needsReview: true, reviewFlags: flags, trace, draftRunId: run.id,
          draftConfidence: new Decimal(Math.max(0, Math.min(1, c.confidence))).toDecimalPlaces(3).toString(), draftReplaces: replaces.length ? replaces : null, createdBy: ctx.userId,
        })
        .returning({ id: scopeItems.id });
      order++;
      items++;
      if (isHighConfidence(c.confidence, flags)) high++;
      if (flags.some((f) => f.code === "field_check")) fieldChecks++;
      if (it.quantity && (s.kind === "voice_note" || s.kind === "typed_note")) {
        const [ms] = await tx
          .insert(measurements)
          .values({
            orgId: ctx.orgId, projectId, areaId, scopeItemId: row.id, label: it.proposedAction.slice(0, 200), value: it.quantity.value, unit: it.quantity.unit,
            inputs: { spokenText: it.quantity.spokenText, transcriptId: s.refId, start: it.span.start, end: it.span.end }, source: "spoken",
            status: it.quantity.status === "confirmed" ? "confirmed" : it.quantity.status === "approximate" ? "approximate" : "needs_verification",
            rawText: it.quantity.spokenText, createdBy: ctx.userId,
          })
          .returning({ id: measurements.id });
        trace.push({ kind: "measurement", measurementId: ms.id });
        await tx.update(scopeItems).set({ trace }).where(inOrg(ctx, scopeItems, eq(scopeItems.id, row.id)));
      }
      if (s.kind === "photo_caption" || s.kind === "photo_description") {
        await tx.insert(scopeItemPhotos).values({ scopeItemId: row.id, photoId: s.refId, orgId: ctx.orgId }).onConflictDoNothing();
      }
    }
    await touchProject(ctx, projectId);
    return { items, high, fieldChecks, kept: kept.length, replaced: replaced.length, unchanged };
  });
}

/* ───────────────────────── read ───────────────────────── */

export async function getDraftRun(ctx: OrgContext, projectId: string, runId: string): Promise<DraftRun> {
  const run = await owned(ctx, aiDraftRuns, runId, "Draft run");
  if (run.projectId !== projectId) throw notFound("Draft run");
  return run;
}

export async function latestDraftRun(ctx: OrgContext, projectId: string): Promise<DraftRun | null> {
  await owned(ctx, projects, projectId, "Project");
  const [r] = await db.select().from(aiDraftRuns).where(inOrg(ctx, aiDraftRuns, eq(aiDraftRuns.projectId, projectId))).orderBy(desc(aiDraftRuns.createdAt)).limit(1);
  return r ?? null;
}

export interface DraftSuggestion {
  id: string;
  proposedAction: string;
  locationLabel: string | null;
  trade: string;
  quantity: string | null;
  unit: string | null;
  quantityStatus: string;
  origin: string;
  confidence: number | null;
  flags: ReviewFlag[];
  high: boolean;
  evidence: { kind: DraftSourceKind | "unknown"; quote: string } | null;
}

/** Unapproved drafted items for a project (the suggestions review list). */
export async function listDraftSuggestions(ctx: OrgContext, projectId: string): Promise<DraftSuggestion[]> {
  await owned(ctx, projects, projectId, "Project");
  const rows = await db
    .select()
    .from(scopeItems)
    .where(inOrg(ctx, scopeItems, eq(scopeItems.projectId, projectId), isNotNull(scopeItems.draftRunId), isNull(scopeItems.userConfirmedAt)))
    .orderBy(asc(scopeItems.sortOrder));
  const tIds = [...new Set(rows.flatMap((r) => (Array.isArray(r.trace) ? (r.trace as TraceRef[]) : []).flatMap((t) => (t.kind === "transcript" ? [t.transcriptId] : []))))];
  const trs = tIds.length ? await db.select({ id: transcripts.id, rec: transcripts.recordingId }).from(transcripts).where(inOrg(ctx, transcripts, inArray(transcripts.id, tIds))) : [];
  const voice = new Set(trs.filter((t) => t.rec).map((t) => t.id));
  return rows.map((r) => {
    const flags = asFlags(r.reviewFlags);
    const conf = r.draftConfidence === null ? null : Number(r.draftConfidence);
    const ref = (Array.isArray(r.trace) ? (r.trace as TraceRef[]) : []).find((t) => t.kind === "transcript" || t.kind === "project_notes" || t.kind === "photo");
    let evidence: DraftSuggestion["evidence"] = null;
    if (ref?.kind === "transcript") evidence = { kind: voice.has(ref.transcriptId) ? "voice_note" : "typed_note", quote: ref.quote };
    else if (ref?.kind === "project_notes") evidence = { kind: "project_notes", quote: ref.quote };
    else if (ref?.kind === "photo") evidence = { kind: ref.field === "ai_description" ? "photo_description" : "photo_caption", quote: ref.quote ?? "" };
    return {
      id: r.id, proposedAction: r.proposedAction, locationLabel: r.locationLabel, trade: r.trade, quantity: r.quantity, unit: r.unit, quantityStatus: r.quantityStatus,
      origin: r.origin, confidence: conf, flags, high: isHighConfidence(conf, flags), evidence,
    };
  });
}

/* ───────────────────────── accept / reject ───────────────────────── */

const AcceptInput = z.union([z.object({ ids: z.array(z.string().uuid()).min(1).max(500) }), z.object({ highConfidence: z.literal(true) })]);

/** Accepts suggestions (never automatic). `{highConfidence:true}` accepts only high-confidence items with no open flags. */
export async function acceptDraftSuggestions(ctx: OrgContext, projectId: string, input: z.input<typeof AcceptInput>): Promise<number> {
  assertRole(ctx, "member");
  const d = AcceptInput.parse(input);
  const pending = await listDraftSuggestions(ctx, projectId);
  const byId = new Map(pending.map((p) => [p.id, p]));
  let ids: string[];
  if ("ids" in d) {
    ids = [...new Set(d.ids)];
    if (ids.some((id) => !byId.has(id))) throw notFound("Suggestion");
  } else ids = pending.filter((p) => p.high).map((p) => p.id);
  for (const id of ids) await confirmScopeItem(ctx, id);
  if (ids.length) await audit(ctx, "ai_draft.accept", { type: "project", id: projectId }, { projectId, count: ids.length, mode: "ids" in d ? "selected" : "high_confidence" });
  return ids.length;
}

export async function rejectDraftSuggestion(ctx: OrgContext, projectId: string, id: string): Promise<void> {
  assertRole(ctx, "member");
  const it = await owned(ctx, scopeItems, id, "Suggestion");
  if (it.projectId !== projectId || !it.draftRunId || it.userConfirmedAt) throw notFound("Suggestion");
  await deleteScopeItem(ctx, id);
  await audit(ctx, "ai_draft.reject", { type: "scope_item", id }, { projectId, proposedAction: it.proposedAction, origin: it.origin });
}

/* ───────────────────────── org settings + usage ───────────────────────── */

export const AiSettingsInput = z.object({
  enabled: z.boolean(),
  /** Monthly cap in USD as a decimal string; "" = plan default. */
  monthlyCapUsd: z
    .string()
    .trim()
    .max(12)
    .regex(/^(\d+(\.\d{1,2})?)?$/, "Enter an amount like 10 or 12.50")
    .optional()
    .default(""),
});

export interface AiSettings {
  enabled: boolean;
  /** The org's own cap override (null = plan default). */
  orgCapMicros: number | null;
  maxCapMicros: number;
  status: DraftingStatus;
}

export async function getAiSettings(ctx: OrgContext): Promise<AiSettings> {
  const [org] = await db.select({ on: organizations.aiDraftingEnabled, lim: organizations.aiMonthlyLimitMicros }).from(organizations).where(eq(organizations.id, ctx.orgId));
  const status = await getDraftingStatus(ctx);
  return { enabled: !!org?.on, orgCapMicros: org?.lim ?? null, maxCapMicros: Math.min(status.planCapMicros, status.globalCapMicros), status };
}

/** Owner/admin only. The cap may not exceed the plan's cap or the installation's global cap. */
export async function updateAiSettings(ctx: OrgContext, input: z.input<typeof AiSettingsInput>): Promise<AiSettings> {
  assertRole(ctx, "admin");
  const d = AiSettingsInput.parse(input);
  const caps = await orgSpendCap(ctx);
  const maxCap = Math.min(caps.planCap, caps.globalCap);
  let lim: number | null = null;
  if (d.monthlyCapUsd) {
    lim = new Decimal(d.monthlyCapUsd).mul(1_000_000).toDecimalPlaces(0).toNumber();
    if (lim > maxCap) {
      throw invalid(
        caps.globalCap < caps.planCap
          ? `The cap can't be more than $${(caps.globalCap / 1e6).toFixed(2)} (this installation's AI limit).`
          : `The cap can't be more than $${(caps.planCap / 1e6).toFixed(2)} (your plan's AI allowance).`,
      );
    }
  }
  await db.update(organizations).set({ aiDraftingEnabled: d.enabled, aiMonthlyLimitMicros: lim, updatedAt: new Date() }).where(eq(organizations.id, ctx.orgId));
  await audit(ctx, "org.ai_settings_update", { type: "organization", id: ctx.orgId }, { enabled: d.enabled, monthlyCapMicros: lim });
  return getAiSettings(ctx);
}

export interface DraftingUsage {
  runs: number;
  aiRuns: number;
  spentMicros: number;
  capMicros: number;
}

export async function draftingUsage(ctx: OrgContext): Promise<DraftingUsage> {
  const since = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), 1));
  const [r] = await db
    .select({
      runs: sql<number>`count(*) filter (where ${aiDraftRuns.status} = 'done')`.mapWith(Number),
      aiRuns: sql<number>`count(*) filter (where ${aiDraftRuns.status} = 'done' and ${aiDraftRuns.engine} not like 'rules%')`.mapWith(Number),
    })
    .from(aiDraftRuns)
    .where(inOrg(ctx, aiDraftRuns, gte(aiDraftRuns.createdAt, since)));
  const [used, caps] = await Promise.all([usageThisMonth(ctx.orgId), orgSpendCap(ctx)]);
  return { runs: r?.runs ?? 0, aiRuns: r?.aiRuns ?? 0, spentMicros: used.micros, capMicros: caps.orgCap };
}

/** Everything the scope screen's draft panel needs, in one call. */
export async function draftPanelData(ctx: OrgContext, projectId: string) {
  await owned(ctx, projects, projectId, "Project");
  const [status, wts, latest, suggestions] = await Promise.all([
    getDraftingStatus(ctx),
    db.select({ id: walkthroughs.id, title: walkthroughs.title, startedAt: walkthroughs.startedAt }).from(walkthroughs).where(inOrg(ctx, walkthroughs, eq(walkthroughs.projectId, projectId))).orderBy(desc(walkthroughs.startedAt)).limit(30),
    latestDraftRun(ctx, projectId),
    listDraftSuggestions(ctx, projectId),
  ]);
  return { status, walkthroughs: wts, latestRun: latest, suggestions, visionAvailable: status.mode === "ai" && !!getVisionProvider() };
}

registerJob(DRAFT_JOB, async (payload) => executeDraftRun(String(payload.runId)));
