import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { desc, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/server/db";
import { projects, recordings, transcripts } from "@/server/db/schema";
import type { OrgContext } from "@/server/context";
import { assertOwnCapture, assertRole } from "@/server/context";
import { inOrg, owned } from "@/server/tenancy";
import { audit } from "@/server/audit";
import { env } from "@/server/env";
import { invalid } from "@/server/errors";
import { sniffMime } from "@/server/auth/api";
import { orgKey, signedMediaUrl, storage } from "@/server/storage";
import { touchProject } from "@/server/services/projects";
import {
  assertCaptureContext,
  ClientIdSchema,
  createTranscript,
  processTranscriptSafe,
  serverTranscriptionAvailable,
  transcribeRecording,
  type ProcessOutcome,
} from "@/server/services/transcripts";
import type { ProcessTranscriptResult } from "@/server/services/scope-extraction";

export type Recording = typeof recordings.$inferSelect;
export type RecordingWithUrl = Recording & { playbackUrl: string };

export const RECORDING_MODES = ["push_to_talk", "continuous", "upload"] as const;
export type RecordingMode = (typeof RECORDING_MODES)[number];

/** Audio container → file extension for the stored original. */
const AUDIO_EXT: Record<string, string> = {
  "audio/webm": "webm",
  "audio/mp4": "m4a",
  "audio/ogg": "ogg",
  "audio/wav": "wav",
  "audio/mpeg": "mp3",
};

const optId = z
  .string()
  .uuid()
  .optional()
  .nullable()
  .or(z.literal(""))
  .transform((v) => v || null);

export const SaveRecordingInput = z.object({
  projectId: z.string().uuid(),
  walkthroughId: optId,
  areaId: optId,
  clientId: ClientIdSchema,
  durationMs: z.coerce.number().int().nonnegative().max(6 * 3600_000).optional().nullable(),
  mode: z.enum(RECORDING_MODES).default("push_to_talk"),
  recordedAt: z.coerce.date().optional().nullable(),
});
export type SaveRecordingInputT = z.input<typeof SaveRecordingInput> & { data: Buffer };

function isUniqueViolation(e: unknown): boolean {
  for (let cur: unknown = e, i = 0; cur && i < 4; i++) {
    if (typeof cur === "object" && cur !== null && (cur as { code?: unknown }).code === "23505") return true;
    cur = (cur as { cause?: unknown }).cause;
  }
  return false;
}

async function findByClientId(ctx: OrgContext, clientId: string) {
  const [r] = await db.select().from(recordings).where(inOrg(ctx, recordings, eq(recordings.clientId, clientId))).limit(1);
  return r ?? null;
}

/**
 * Store an ORIGINAL audio recording. Idempotent on (orgId, clientId): a repeated upload from the
 * offline queue returns the already-stored row and stores nothing new.
 */
export async function saveRecording(ctx: OrgContext, input: SaveRecordingInputT): Promise<Recording> {
  assertRole(ctx, "member");
  const { data, ...rest } = input;
  const d = SaveRecordingInput.parse(rest);
  await owned(ctx, projects, d.projectId, "Project");

  const existing = await findByClientId(ctx, d.clientId);
  if (existing) {
    if (existing.projectId !== d.projectId) throw invalid("This upload id was already used for a different project.");
    return existing;
  }

  await assertCaptureContext(ctx, d.projectId, d.walkthroughId, d.areaId);
  if (!Buffer.isBuffer(data) || data.length === 0) throw invalid("The recording is empty.");
  const maxBytes = env().MAX_UPLOAD_MB * 1024 * 1024;
  if (data.length > maxBytes) throw invalid(`Recording is larger than ${env().MAX_UPLOAD_MB} MB.`);
  const mime = sniffMime(data);
  if (!mime || !mime.startsWith("audio/") || !AUDIO_EXT[mime]) throw invalid("That file isn't a supported audio format (WebM, M4A/MP4, Ogg, WAV or MP3).");

  const sha = createHash("sha256").update(data).digest("hex");
  const key = orgKey(ctx.orgId, "audio", `${randomUUID()}.${AUDIO_EXT[mime]}`);
  await storage().put(key, data, mime);

  // Never trust a client clock that claims the future.
  const now = new Date();
  const recordedAt = d.recordedAt && d.recordedAt.getTime() <= now.getTime() + 5 * 60_000 ? d.recordedAt : now;

  let row: Recording;
  try {
    [row] = await db
      .insert(recordings)
      .values({
        orgId: ctx.orgId,
        projectId: d.projectId,
        walkthroughId: d.walkthroughId,
        areaId: d.areaId,
        clientId: d.clientId,
        storageKey: key,
        mimeType: mime,
        sizeBytes: data.length,
        durationMs: d.durationMs ?? null,
        sha256: sha,
        mode: d.mode,
        status: "uploaded",
        recordedAt,
        createdBy: ctx.userId,
      })
      .returning();
  } catch (e) {
    // Concurrent duplicate (two tabs flushing the same queue item): keep the winner, drop our object.
    await storage().delete(key).catch(() => undefined);
    if (isUniqueViolation(e)) {
      const winner = await findByClientId(ctx, d.clientId);
      if (winner) return winner;
    }
    throw e;
  }
  await audit(ctx, "recording.create", { type: "recording", id: row.id }, { projectId: d.projectId, mode: d.mode, bytes: data.length, mime });
  await touchProject(ctx, d.projectId);
  return row;
}

function withUrl(r: Recording): RecordingWithUrl {
  return { ...r, playbackUrl: signedMediaUrl(r.storageKey, { ttlSec: 4 * 3600 }) };
}

export async function listRecordings(ctx: OrgContext, projectId: string, opts: { walkthroughId?: string | null; limit?: number } = {}): Promise<RecordingWithUrl[]> {
  await owned(ctx, projects, projectId, "Project");
  const rows = await db
    .select()
    .from(recordings)
    .where(inOrg(ctx, recordings, eq(recordings.projectId, projectId), opts.walkthroughId ? eq(recordings.walkthroughId, opts.walkthroughId) : undefined))
    .orderBy(desc(recordings.recordedAt))
    .limit(Math.min(opts.limit ?? 100, 500));
  return rows.map(withUrl);
}

export async function getRecording(ctx: OrgContext, id: string): Promise<RecordingWithUrl> {
  return withUrl(await owned(ctx, recordings, id, "Recording"));
}

/** Deletes the recording, its stored audio and (via FK cascade) its transcripts. Extracted scope items are kept. */
export async function deleteRecording(ctx: OrgContext, id: string) {
  assertRole(ctx, "member");
  const r = await owned(ctx, recordings, id, "Recording");
  assertOwnCapture(ctx, r.createdBy, "recordings");
  await db.delete(recordings).where(inOrg(ctx, recordings, eq(recordings.id, id)));
  await storage().delete(r.storageKey).catch((e) => console.error("recording object delete failed", e));
  await audit(ctx, "recording.delete", { type: "recording", id }, { projectId: r.projectId, sha256: r.sha256 });
  return { id, projectId: r.projectId };
}

/* ─────────── Audio capture ingest (used by POST /api/uploads/audio) ─────────── */

export const AudioCaptureFields = z.object({
  projectId: z.string().uuid("Missing project"),
  walkthroughId: optId,
  areaId: optId,
  clientId: ClientIdSchema,
  durationMs: z.coerce.number().int().nonnegative().max(6 * 3600_000).optional().nullable(),
  mode: z.enum(RECORDING_MODES).default("push_to_talk"),
  recordedAt: z.coerce.date().optional().nullable(),
  browserTranscript: z.string().max(50_000).optional().nullable().transform((v) => v?.trim() || null),
  language: z.string().trim().max(20).optional().nullable().transform((v) => v || null),
});

export interface AudioCaptureResponse {
  recordingId: string;
  transcriptId: string | null;
  extraction?: ProcessTranscriptResult;
  /** No transcript could be produced: ask the user to type (or keyboard-dictate) what they said. */
  needsText?: boolean;
  /** Server transcription ran and failed / was blocked; user-safe message. */
  transcriptionError?: string;
  processingError?: string;
  /** This clientId was already uploaded; nothing new was stored. */
  duplicate?: boolean;
}

/**
 * Full audio capture pipeline: save original → transcript (browser text, else server provider if
 * configured, else ask for text) → scope extraction. Capture succeeds even if extraction fails.
 * Safe to call repeatedly with the same clientId.
 */
export async function ingestAudioCapture(ctx: OrgContext, fields: Record<string, unknown>, data: Buffer): Promise<AudioCaptureResponse> {
  const f = AudioCaptureFields.parse(fields);
  const before = await findByClientId(ctx, f.clientId);
  const rec = await saveRecording(ctx, { ...f, data });
  const duplicate = !!before;

  // A transcript may already exist if this is a replay of an upload that got that far.
  const [existingT] = await db
    .select()
    .from(transcripts)
    .where(inOrg(ctx, transcripts, eq(transcripts.recordingId, rec.id)))
    .orderBy(desc(transcripts.createdAt))
    .limit(1);
  if (existingT) {
    const out: AudioCaptureResponse = { recordingId: rec.id, transcriptId: existingT.id, duplicate };
    if (existingT.processingStatus === "failed") out.processingError = existingT.processingError ?? "Processing failed";
    return out;
  }

  let transcriptId: string | null = null;
  let transcriptionError: string | undefined;
  if (f.browserTranscript) {
    const t = await createTranscript(ctx, {
      projectId: rec.projectId,
      recordingId: rec.id,
      provider: "browser_speech",
      text: f.browserTranscript,
      language: f.language,
    });
    transcriptId = t.id;
    await db.update(recordings).set({ status: "transcribed" }).where(inOrg(ctx, recordings, eq(recordings.id, rec.id)));
  } else if (serverTranscriptionAvailable()) {
    const r = await transcribeRecording(ctx, rec.id, { language: f.language });
    if (r.status === "ok") transcriptId = r.transcript.id;
    else if (r.status === "failed" || r.status === "empty") transcriptionError = r.error;
  }

  if (!transcriptId) return { recordingId: rec.id, transcriptId: null, needsText: true, transcriptionError, duplicate };

  const p: ProcessOutcome = await processTranscriptSafe(ctx, transcriptId);
  return p.ok
    ? { recordingId: rec.id, transcriptId, extraction: p.result, duplicate }
    : { recordingId: rec.id, transcriptId, processingError: p.error, duplicate };
}
