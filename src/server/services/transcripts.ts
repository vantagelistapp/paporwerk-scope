import "server-only";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/server/db";
import { areas, observations, projects, recordings, scopeItems, transcripts, walkthroughs } from "@/server/db/schema";
import type { OrgContext } from "@/server/context";
import { assertOwnCapture, assertRole, effectiveRole } from "@/server/context";
import { inOrg, owned, ownedOrNull } from "@/server/tenancy";
import { audit } from "@/server/audit";
import { env } from "@/server/env";
import { AppError, invalid } from "@/server/errors";
import { metered, paidAiAllowed } from "@/server/ai/metering";
import { signedMediaUrl, storage } from "@/server/storage";
import { OpenAITranscriptionProvider } from "@/server/ai/providers/openai-transcribe";
import { processTranscript, type ProcessTranscriptResult } from "@/server/services/scope-extraction";
import type { TranscriptionProvider, TranscriptSegment } from "@/lib/contracts/ai";
import type { ReviewFlag } from "@/lib/contracts/trace";

export type Transcript = typeof transcripts.$inferSelect;

export const TRANSCRIPT_PROVIDERS = ["browser_speech", "manual", "openai"] as const;
export type TranscriptProviderId = (typeof TRANSCRIPT_PROVIDERS)[number];

const MAX_TEXT = 50_000;

const optId = z
  .string()
  .uuid()
  .optional()
  .nullable()
  .or(z.literal(""))
  .transform((v) => v || null);

/** Client idempotency keys: UUIDs or other short url-safe tokens from the offline queue. */
export const ClientIdSchema = z
  .string()
  .trim()
  .min(8, "Invalid client id")
  .max(100, "Invalid client id")
  .regex(/^[A-Za-z0-9_-]+$/, "Invalid client id");

const SegmentSchema = z.object({ start: z.number().nonnegative(), end: z.number().nonnegative(), text: z.string().max(10_000) });

export const CreateTranscriptInput = z.object({
  projectId: z.string().uuid(),
  recordingId: optId,
  provider: z.enum(TRANSCRIPT_PROVIDERS),
  text: z.string().trim().min(1, "Transcript text is empty").max(MAX_TEXT, "Transcript is too long"),
  language: z.string().trim().max(20).optional().nullable().transform((v) => v || "en"),
  segments: z.array(SegmentSchema).max(5000).optional().nullable(),
  walkthroughId: optId,
  areaId: optId,
  clientId: ClientIdSchema.optional().nullable(),
});

/** Validates that walkthrough/area ids belong to this org AND this project. */
export async function assertCaptureContext(ctx: OrgContext, projectId: string, walkthroughId: string | null, areaId: string | null) {
  const [w, a] = await Promise.all([ownedOrNull(ctx, walkthroughs, walkthroughId, "Walkthrough"), ownedOrNull(ctx, areas, areaId, "Area")]);
  if (w && w.projectId !== projectId) throw invalid("That walkthrough belongs to a different project.");
  if (a && a.projectId !== projectId) throw invalid("That area belongs to a different project.");
}

/** Current text for processing/display: user edit wins, original is never modified. */
export const transcriptText = (t: Pick<Transcript, "editedText" | "originalText">) => t.editedText ?? t.originalText;

/**
 * Create a transcript. `originalText` is written once and never updated afterwards.
 * Walkthrough/area default to the linked recording's. Idempotent on (orgId, clientId) when given.
 */
export async function createTranscript(ctx: OrgContext, input: z.input<typeof CreateTranscriptInput>): Promise<Transcript> {
  assertRole(ctx, "member");
  const d = CreateTranscriptInput.parse(input);
  await owned(ctx, projects, d.projectId, "Project");
  if (d.clientId) {
    const [hit] = await db.select().from(transcripts).where(inOrg(ctx, transcripts, eq(transcripts.clientId, d.clientId))).limit(1);
    if (hit) {
      if (hit.projectId !== d.projectId) throw invalid("This note id was already used for a different project.");
      return hit;
    }
  }
  let walkthroughId = d.walkthroughId;
  let areaId = d.areaId;
  // A transcript of a recording belongs to whoever recorded it; a typed note to its author.
  let createdBy: string | null = ctx.userId;
  if (d.recordingId) {
    const rec = await owned(ctx, recordings, d.recordingId, "Recording");
    if (rec.projectId !== d.projectId) throw invalid("That recording belongs to a different project.");
    walkthroughId ??= rec.walkthroughId;
    areaId ??= rec.areaId;
    createdBy = rec.createdBy;
  }
  await assertCaptureContext(ctx, d.projectId, walkthroughId, areaId);
  let t: Transcript;
  try {
    [t] = await db
      .insert(transcripts)
      .values({
        orgId: ctx.orgId,
        projectId: d.projectId,
        recordingId: d.recordingId,
        provider: d.provider,
        language: d.language,
        originalText: d.text,
        segments: (d.segments as TranscriptSegment[] | null | undefined) ?? null,
        status: "ready",
        walkthroughId,
        areaId,
        clientId: d.clientId ?? null,
        processingStatus: "pending",
        createdBy,
      })
      .returning();
  } catch (e) {
    if (d.clientId && isUniqueViolation(e)) {
      const [hit] = await db.select().from(transcripts).where(inOrg(ctx, transcripts, eq(transcripts.clientId, d.clientId))).limit(1);
      if (hit) return hit;
    }
    throw e;
  }
  await audit(ctx, "transcript.create", { type: "transcript", id: t.id }, { projectId: d.projectId, provider: d.provider, recordingId: d.recordingId, chars: d.text.length });
  return t;
}

function isUniqueViolation(e: unknown): boolean {
  for (let cur: unknown = e, i = 0; cur && i < 4; i++) {
    if (typeof cur === "object" && cur !== null && (cur as { code?: unknown }).code === "23505") return true;
    cur = (cur as { cause?: unknown }).cause;
  }
  return false;
}

/** Store a user correction. Sets editedText/editedBy/editedAt; NEVER touches originalText. */
export async function editTranscript(ctx: OrgContext, id: string, editedText: string): Promise<Transcript> {
  assertRole(ctx, "member");
  const cur = await owned(ctx, transcripts, id, "Transcript");
  assertOwnCapture(ctx, cur.createdBy, "notes and transcripts");
  const text = z.string().trim().min(1, "Transcript can't be empty").max(MAX_TEXT, "Transcript is too long").parse(editedText);
  // Editing back to the exact original clears the edit (original is shown again, unmodified).
  const next = text === cur.originalText ? null : text;
  const [t] = await db
    .update(transcripts)
    .set({ editedText: next, editedBy: ctx.userId, editedAt: new Date(), processingStatus: "pending", processingError: null })
    .where(inOrg(ctx, transcripts, eq(transcripts.id, id)))
    .returning();
  await audit(ctx, "transcript.edit", { type: "transcript", id }, { projectId: cur.projectId, chars: text.length, reverted: next === null });
  return t;
}

export async function getTranscript(ctx: OrgContext, id: string): Promise<Transcript> {
  return owned(ctx, transcripts, id, "Transcript");
}

export async function listTranscripts(ctx: OrgContext, projectId: string, opts: { walkthroughId?: string | null; limit?: number } = {}): Promise<Transcript[]> {
  await owned(ctx, projects, projectId, "Project");
  return db
    .select()
    .from(transcripts)
    .where(inOrg(ctx, transcripts, eq(transcripts.projectId, projectId), opts.walkthroughId ? eq(transcripts.walkthroughId, opts.walkthroughId) : undefined))
    .orderBy(desc(transcripts.createdAt))
    .limit(Math.min(opts.limit ?? 200, 1000));
}

/** Delete a transcript (e.g. a mistaken typed note). Extracted scope items are kept (their trace remains). */
export async function deleteTranscript(ctx: OrgContext, id: string) {
  assertRole(ctx, "member");
  const t = await owned(ctx, transcripts, id, "Transcript");
  assertOwnCapture(ctx, t.createdBy, "notes and transcripts");
  await db.delete(transcripts).where(inOrg(ctx, transcripts, eq(transcripts.id, id)));
  await audit(ctx, "transcript.delete", { type: "transcript", id }, { projectId: t.projectId, provider: t.provider });
  return { id, projectId: t.projectId };
}

/* ─────────── Server transcription (paid, opt-in) ─────────── */

/** Returns the configured server transcription provider, or null (default: none, zero cost). */
export function serverTranscriptionProvider(): TranscriptionProvider | null {
  const e = env();
  if (e.AI_TRANSCRIPTION_PROVIDER === "openai" && e.OPENAI_API_KEY) return new OpenAITranscriptionProvider(e.OPENAI_API_KEY, e.OPENAI_TRANSCRIBE_MODEL);
  return null;
}
export const serverTranscriptionAvailable = () => serverTranscriptionProvider() !== null;

export type TranscribeOutcome =
  | { status: "unavailable" }
  | { status: "ok"; transcript: Transcript }
  | { status: "empty"; error: string }
  | { status: "failed"; error: string };

/**
 * Transcribe a stored recording with the server provider (only if configured), through `metered()`.
 * If the recording already has a transcript, returns it without calling the provider again.
 * `opts.provider` is a test seam; production uses env configuration.
 */
export async function transcribeRecording(
  ctx: OrgContext,
  recordingId: string,
  opts: { language?: string | null; provider?: TranscriptionProvider | null } = {},
): Promise<TranscribeOutcome> {
  const provider = opts.provider === undefined ? serverTranscriptionProvider() : opts.provider;
  if (!provider) return { status: "unavailable" };
  assertRole(ctx, "member");
  const rec = await owned(ctx, recordings, recordingId, "Recording");
  const [existing] = await db.select().from(transcripts).where(inOrg(ctx, transcripts, eq(transcripts.recordingId, rec.id))).orderBy(desc(transcripts.createdAt)).limit(1);
  if (existing) return { status: "ok", transcript: existing };
  if (provider.paid) {
    // shared paid-AI gate (kill switch, org opt-in, caps); metered() re-checks it under a lock
    const gate = await paidAiAllowed(ctx, { estimateMicros: provider.estimateCostMicros(rec.durationMs ? Math.ceil(rec.durationMs / 1000) : 0) });
    if (!gate.allowed) {
      await db.update(recordings).set({ status: "failed" }).where(inOrg(ctx, recordings, eq(recordings.id, rec.id)));
      return { status: "failed", error: `${gate.reason ?? "Server transcription is not available."} Your recording is saved — type what you said instead.` };
    }
  }

  const setStatus = (status: string) => db.update(recordings).set({ status }).where(inOrg(ctx, recordings, eq(recordings.id, rec.id)));
  await setStatus("transcribing");
  const durationSec = rec.durationMs ? Math.ceil(rec.durationMs / 1000) : 0;
  try {
    const audio = await storage().get(rec.storageKey);
    const result = await metered(
      ctx,
      { provider, operation: "transcribe", estimateMicros: provider.estimateCostMicros(durationSec), units: String(durationSec || 1) },
      () => provider.transcribe(audio, rec.mimeType, { language: opts.language ?? undefined }),
    );
    if (!result.text.trim()) {
      await setStatus("failed");
      return { status: "empty", error: "No speech was detected in this recording." };
    }
    const t = await createTranscript(ctx, {
      projectId: rec.projectId,
      recordingId: rec.id,
      provider: "openai",
      text: result.text,
      language: result.language ?? opts.language ?? "en",
      segments: result.segments ?? null,
    });
    await setStatus("transcribed");
    return { status: "ok", transcript: t };
  } catch (e) {
    await setStatus("failed");
    if (e instanceof AppError) return { status: "failed", error: e.message };
    console.error("transcription failed", e);
    return { status: "failed", error: "Server transcription failed. Your recording is saved — try again, or type what you said." };
  }
}

/* ─────────── Scope processing (Lane G's processTranscript), never fatal to capture ─────────── */

export type ProcessOutcome = { ok: true; result: ProcessTranscriptResult } | { ok: false; error: string };

/**
 * Runs scope extraction for a transcript using its stored walkthrough/area context and records the
 * outcome on the transcript (processingStatus/processingError/processingMeta). Never throws for
 * extraction failures — the capture is already saved and the UI offers "retry".
 */
export async function processTranscriptSafe(ctx: OrgContext, transcriptId: string): Promise<ProcessOutcome> {
  assertRole(ctx, "member");
  const t = await owned(ctx, transcripts, transcriptId, "Transcript");
  try {
    const result = await processTranscript(ctx, t.id, { walkthroughId: t.walkthroughId, areaId: t.areaId });
    await db
      .update(transcripts)
      .set({
        processingStatus: "done",
        processingError: null,
        processedAt: new Date(),
        processingMeta: { engine: result.engine, clarifications: result.clarifications, createdAreaIds: result.createdAreaIds },
      })
      .where(inOrg(ctx, transcripts, eq(transcripts.id, t.id)));
    return { ok: true, result };
  } catch (e) {
    const error = e instanceof AppError ? e.message : "Processing failed — your capture is saved. Retry when ready.";
    if (!(e instanceof AppError)) console.error("processTranscript failed", e);
    await db
      .update(transcripts)
      .set({ processingStatus: "failed", processingError: error, processedAt: new Date() })
      .where(inOrg(ctx, transcripts, eq(transcripts.id, t.id)));
    return { ok: false, error };
  }
}

/** Typed note → manual transcript → processing. Idempotent on clientId. */
export const TypedNoteInput = z.object({
  projectId: z.string().uuid(),
  walkthroughId: optId,
  areaId: optId,
  text: z.string().trim().min(1, "Type a note first").max(MAX_TEXT),
  clientId: ClientIdSchema.optional().nullable(),
});
export interface TypedNoteResponse {
  transcriptId: string;
  extraction?: ProcessTranscriptResult;
  processingError?: string;
  duplicate?: boolean;
}
export async function captureTypedNote(ctx: OrgContext, input: z.input<typeof TypedNoteInput>): Promise<TypedNoteResponse> {
  const d = TypedNoteInput.parse(input);
  let before: Transcript | undefined;
  if (d.clientId) [before] = await db.select().from(transcripts).where(inOrg(ctx, transcripts, eq(transcripts.clientId, d.clientId))).limit(1);
  const t = await createTranscript(ctx, { ...d, provider: "manual" });
  if (before) return { transcriptId: t.id, duplicate: true, ...(t.processingStatus === "failed" ? { processingError: t.processingError ?? "Processing failed" } : {}) };
  const p = await processTranscriptSafe(ctx, t.id);
  return p.ok ? { transcriptId: t.id, extraction: p.result } : { transcriptId: t.id, processingError: p.error };
}

/**
 * The user typed (or keyboard-dictated) what they said in a recording that has no transcript.
 * Creates a manual transcript linked to the recording, or edits the existing one.
 */
export async function provideRecordingText(ctx: OrgContext, recordingId: string, text: string): Promise<{ transcript: Transcript; outcome: ProcessOutcome }> {
  assertRole(ctx, "member");
  const rec = await owned(ctx, recordings, recordingId, "Recording");
  assertOwnCapture(ctx, rec.createdBy, "recordings");
  const [existing] = await db.select().from(transcripts).where(inOrg(ctx, transcripts, eq(transcripts.recordingId, rec.id))).orderBy(desc(transcripts.createdAt)).limit(1);
  const t = existing ? await editTranscript(ctx, existing.id, text) : await createTranscript(ctx, { projectId: rec.projectId, recordingId: rec.id, provider: "manual", text });
  if (!existing) await db.update(recordings).set({ status: "transcribed" }).where(inOrg(ctx, recordings, eq(recordings.id, rec.id)));
  return { transcript: t, outcome: await processTranscriptSafe(ctx, t.id) };
}

/* ─────────── Capture session feed ─────────── */

export interface FeedScopeItem {
  id: string;
  trade: string;
  category: string | null;
  proposedAction: string;
  locationLabel: string | null;
  quantity: string | null;
  unit: string | null;
  quantityStatus: string;
  needsReview: boolean;
  reviewFlags: ReviewFlag[];
  status: string;
}
export interface CaptureFeedEntry {
  key: string;
  at: Date;
  kind: "voice" | "note" | "upload";
  areaId: string | null;
  areaName: string | null;
  walkthroughId: string | null;
  recording: { id: string; playbackUrl: string; durationMs: number | null; mimeType: string; mode: string; status: string } | null;
  transcript: {
    id: string;
    provider: string;
    text: string;
    originalText: string;
    edited: boolean;
    editedAt: Date | null;
    processingStatus: string;
    processingError: string | null;
    processedAt: Date | null;
    engine: string | null;
  } | null;
  items: FeedScopeItem[];
  /** False when the viewer is a field tech and someone else captured it (no edit/delete). */
  canModify: boolean;
  observationCount: number;
  /** Unattached clarification questions from extraction + per-item review questions. */
  questions: string[];
}

/** Captures (recordings and/or transcripts) for the capture screen, newest first, with extracted items. */
export async function listCaptureFeed(ctx: OrgContext, projectId: string, opts: { walkthroughId?: string | null; limit?: number } = {}): Promise<CaptureFeedEntry[]> {
  await owned(ctx, projects, projectId, "Project");
  const limit = Math.min(opts.limit ?? 50, 200);
  const wFilterR = opts.walkthroughId ? eq(recordings.walkthroughId, opts.walkthroughId) : undefined;
  const wFilterT = opts.walkthroughId ? eq(transcripts.walkthroughId, opts.walkthroughId) : undefined;

  const [recs, trs, areaRows] = await Promise.all([
    db.select().from(recordings).where(inOrg(ctx, recordings, eq(recordings.projectId, projectId), wFilterR)).orderBy(desc(recordings.recordedAt)).limit(limit),
    db.select().from(transcripts).where(inOrg(ctx, transcripts, eq(transcripts.projectId, projectId), wFilterT)).orderBy(desc(transcripts.createdAt)).limit(limit * 2),
    db.select({ id: areas.id, name: areas.name }).from(areas).where(inOrg(ctx, areas, eq(areas.projectId, projectId))),
  ]);
  const areaName = new Map(areaRows.map((a) => [a.id, a.name]));

  // Latest transcript per recording; standalone (typed) transcripts.
  const byRecording = new Map<string, Transcript>();
  const standalone: Transcript[] = [];
  for (const t of trs) {
    if (t.recordingId) {
      if (!byRecording.has(t.recordingId)) byRecording.set(t.recordingId, t);
    } else standalone.push(t);
  }
  // Recordings outside the limit window whose transcript is in range.
  const recIds = new Set(recs.map((r) => r.id));
  const missingRecIds = [...byRecording.keys()].filter((id) => !recIds.has(id));
  if (missingRecIds.length) recs.push(...(await db.select().from(recordings).where(inOrg(ctx, recordings, inArray(recordings.id, missingRecIds)))));

  const transcriptIds = [...byRecording.values(), ...standalone].map((t) => t.id);
  const itemsByTranscript = new Map<string, FeedScopeItem[]>();
  const obsCount = new Map<string, number>();
  if (transcriptIds.length) {
    const idsJson = JSON.stringify(transcriptIds);
    const [items, obs] = await Promise.all([
      db
        .select({
          id: scopeItems.id,
          trade: scopeItems.trade,
          category: scopeItems.category,
          proposedAction: scopeItems.proposedAction,
          locationLabel: scopeItems.locationLabel,
          quantity: scopeItems.quantity,
          unit: scopeItems.unit,
          quantityStatus: scopeItems.quantityStatus,
          needsReview: scopeItems.needsReview,
          reviewFlags: scopeItems.reviewFlags,
          status: scopeItems.status,
          trace: scopeItems.trace,
        })
        .from(scopeItems)
        .where(
          inOrg(
            ctx,
            scopeItems,
            eq(scopeItems.projectId, projectId),
            sql`jsonb_typeof(${scopeItems.trace}) = 'array' and exists (
              select 1 from jsonb_array_elements(${scopeItems.trace}) e
              where e->>'kind' = 'transcript' and (e->>'transcriptId') in (select jsonb_array_elements_text(${idsJson}::jsonb))
            )`,
          ),
        )
        .orderBy(scopeItems.sortOrder, scopeItems.createdAt),
      db
        .select({ transcriptId: observations.transcriptId, n: sql<number>`count(*)`.mapWith(Number) })
        .from(observations)
        .where(and(inOrg(ctx, observations, inArray(observations.transcriptId, transcriptIds))))
        .groupBy(observations.transcriptId),
    ]);
    const wanted = new Set(transcriptIds);
    for (const it of items) {
      const refs = Array.isArray(it.trace) ? (it.trace as { kind?: string; transcriptId?: string }[]) : [];
      const tids = new Set(refs.filter((r) => r.kind === "transcript" && r.transcriptId && wanted.has(r.transcriptId)).map((r) => r.transcriptId!));
      const { trace: _trace, ...rest } = it;
      void _trace;
      const fi: FeedScopeItem = { ...rest, reviewFlags: Array.isArray(rest.reviewFlags) ? (rest.reviewFlags as ReviewFlag[]) : [] };
      for (const tid of tids) itemsByTranscript.set(tid, [...(itemsByTranscript.get(tid) ?? []), fi]);
    }
    for (const o of obs) if (o.transcriptId) obsCount.set(o.transcriptId, o.n);
  }

  const shapeT = (t: Transcript): CaptureFeedEntry["transcript"] => {
    const meta = (t.processingMeta ?? null) as { engine?: string } | null;
    return {
      id: t.id,
      provider: t.provider,
      text: transcriptText(t),
      originalText: t.originalText,
      edited: t.editedText !== null,
      editedAt: t.editedAt,
      processingStatus: t.processingStatus,
      processingError: t.processingError,
      processedAt: t.processedAt,
      engine: meta?.engine ?? null,
    };
  };
  const questionsFor = (t: Transcript | undefined, items: FeedScopeItem[]) => {
    const qs: string[] = [];
    const meta = (t?.processingMeta ?? null) as { clarifications?: { question: string }[] } | null;
    for (const c of meta?.clarifications ?? []) if (c?.question) qs.push(c.question);
    for (const it of items) for (const f of it.reviewFlags) if (f.question) qs.push(f.question);
    return [...new Set(qs)];
  };

  const fieldTech = effectiveRole(ctx) === "field_tech";
  const mayModify = (createdBy: string | null) => !fieldTech || createdBy === ctx.userId;
  const entries: CaptureFeedEntry[] = [];
  for (const r of recs) {
    const t = byRecording.get(r.id);
    const items = t ? itemsByTranscript.get(t.id) ?? [] : [];
    const areaId = t?.areaId ?? r.areaId;
    entries.push({
      key: `r:${r.id}`,
      at: r.recordedAt,
      kind: r.mode === "upload" ? "upload" : "voice",
      areaId,
      areaName: areaId ? areaName.get(areaId) ?? null : null,
      walkthroughId: r.walkthroughId,
      recording: { id: r.id, playbackUrl: signedMediaUrl(r.storageKey, { ttlSec: 4 * 3600 }), durationMs: r.durationMs, mimeType: r.mimeType, mode: r.mode, status: r.status },
      transcript: t ? shapeT(t) : null,
      items,
      canModify: mayModify(r.createdBy),
      observationCount: t ? obsCount.get(t.id) ?? 0 : 0,
      questions: questionsFor(t, items),
    });
  }
  for (const t of standalone) {
    const items = itemsByTranscript.get(t.id) ?? [];
    entries.push({
      key: `t:${t.id}`,
      at: t.createdAt,
      kind: "note",
      areaId: t.areaId,
      areaName: t.areaId ? areaName.get(t.areaId) ?? null : null,
      walkthroughId: t.walkthroughId,
      recording: null,
      transcript: shapeT(t),
      items,
      canModify: mayModify(t.createdBy),
      observationCount: obsCount.get(t.id) ?? 0,
      questions: questionsFor(t, items),
    });
  }
  entries.sort((a, b) => b.at.getTime() - a.at.getTime());
  return entries.slice(0, limit);
}
