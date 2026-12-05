import "server-only";
import { and, asc, eq, inArray, isNotNull, max, sql } from "drizzle-orm";
import { db } from "@/server/db";
import { areas, measurements, observations, photos, recordings, scopeItems, transcripts, walkthroughs } from "@/server/db/schema";
import type { OrgContext } from "@/server/context";
import { assertRole } from "@/server/context";
import { inOrg, owned } from "@/server/tenancy";
import { notFound } from "@/server/errors";
import { audit } from "@/server/audit";
import { findOrCreateArea, touchProject } from "@/server/services/projects";
import { runExtraction } from "@/server/ai/extraction";
import { spanTrace } from "@/lib/contracts/extraction";
import type { ReviewFlag, TraceRef } from "@/lib/contracts/trace";

/**
 * CONTRACT (Lane G implements; Lane D/E calls).
 * Turns a stored transcript (uses editedText ?? originalText) into observations + draft scope items,
 * persisting them with TraceRefs. Idempotent per transcript: re-running replaces items that are
 * still `origin in (rules, ai)` AND not user-confirmed; user-confirmed/edited items are kept.
 */
export interface ProcessTranscriptOptions {
  walkthroughId?: string | null;
  /** Area the user was "standing in" when recording; used when no location is spoken. */
  areaId?: string | null;
}
export interface ProcessTranscriptResult {
  observationIds: string[];
  scopeItemIds: string[];
  createdAreaIds: string[];
  clarifications: { scopeItemId: string | null; question: string }[];
  flags: { scopeItemId: string; flags: ReviewFlag[] }[];
  engine: string;
}

type TranscriptTrace = Extract<TraceRef, { kind: "transcript" }>;

function transcriptRefs(trace: unknown, transcriptId: string): TranscriptTrace[] {
  return Array.isArray(trace) ? (trace as TraceRef[]).filter((t): t is TranscriptTrace => t?.kind === "transcript" && t.transcriptId === transcriptId) : [];
}

export async function processTranscript(ctx: OrgContext, transcriptId: string, opts: ProcessTranscriptOptions = {}): Promise<ProcessTranscriptResult> {
  assertRole(ctx, "member");
  const t = await owned(ctx, transcripts, transcriptId, "Transcript");
  const text = t.editedText ?? t.originalText ?? "";
  const projectId = t.projectId;

  // capture context: explicit options, else what the transcript / recording recorded
  let walkthroughId = opts.walkthroughId ?? t.walkthroughId ?? null;
  let areaId = opts.areaId ?? t.areaId ?? null;
  if (t.recordingId && (!walkthroughId || !areaId)) {
    const [rec] = await db.select({ w: recordings.walkthroughId, a: recordings.areaId }).from(recordings).where(inOrg(ctx, recordings, eq(recordings.id, t.recordingId))).limit(1);
    walkthroughId ??= rec?.w ?? null;
    areaId ??= rec?.a ?? null;
  }
  if (walkthroughId) {
    const w = await owned(ctx, walkthroughs, walkthroughId, "Walkthrough");
    if (w.projectId !== projectId) throw notFound("Walkthrough");
  }
  let defaultLocation: string | null = null;
  if (areaId) {
    const a = await owned(ctx, areas, areaId, "Area");
    if (a.projectId !== projectId) throw notFound("Area");
    defaultLocation = a.name;
  }
  const projectAreas = await db.select().from(areas).where(inOrg(ctx, areas, eq(areas.projectId, projectId))).orderBy(asc(areas.sortOrder));

  const run = await runExtraction(ctx, { text, knownLocations: projectAreas.map((a) => a.name), defaultLocation });
  const origin = run.engine.startsWith("rules") ? "rules" : "ai";

  // areas for spoken locations (outside the tx: findOrCreateArea is the shared project helper)
  const existingIds = new Set(projectAreas.map((a) => a.id));
  const areaByLabel = new Map<string, string>(projectAreas.map((a) => [a.name.toLowerCase(), a.id]));
  const createdAreaIds: string[] = [];
  const labels = [...new Set([...run.items.map((i) => i.locationLabel), ...run.observations.map((o) => o.locationLabel)].filter((l): l is string => !!l?.trim()))];
  for (const label of labels) {
    if (areaByLabel.has(label.toLowerCase())) continue;
    const a = await findOrCreateArea(ctx, projectId, label);
    areaByLabel.set(label.toLowerCase(), a.id);
    areaByLabel.set(a.name.toLowerCase(), a.id);
    if (!existingIds.has(a.id) && !createdAreaIds.includes(a.id)) createdAreaIds.push(a.id);
  }
  const areaFor = (label: string | null) => (label ? (areaByLabel.get(label.toLowerCase()) ?? null) : areaId);

  return db.transaction(async (tx) => {
    // ── idempotency: previous generated items from this transcript ──
    const prior = await tx
      .select()
      .from(scopeItems)
      .where(
        inOrg(ctx, scopeItems, eq(scopeItems.projectId, projectId), inArray(scopeItems.origin, ["rules", "ai"]), sql`${scopeItems.trace} @> ${JSON.stringify([{ kind: "transcript", transcriptId: t.id }])}::jsonb`),
      );
    const kept = prior.filter((p) => p.userConfirmedAt || p.updatedBy);
    const replaced = prior.filter((p) => !p.userConfirmedAt && !p.updatedBy);
    const replacedIds = replaced.map((p) => p.id);
    if (replacedIds.length) {
      await tx.delete(measurements).where(inOrg(ctx, measurements, inArray(measurements.scopeItemId, replacedIds), eq(measurements.source, "spoken")));
      await tx.delete(scopeItems).where(inOrg(ctx, scopeItems, inArray(scopeItems.id, replacedIds)));
    }
    // observations from this transcript not backing a kept item and not linked to a photo
    const keepObs = new Set(kept.map((k) => k.observationId).filter((x): x is string => !!x));
    const photoObs = await tx
      .select({ id: photos.observationId })
      .from(photos)
      .innerJoin(observations, eq(observations.id, photos.observationId))
      .where(and(eq(photos.orgId, ctx.orgId), eq(observations.transcriptId, t.id), isNotNull(photos.observationId)));
    for (const p of photoObs) if (p.id) keepObs.add(p.id);
    const oldObs = await tx.select({ id: observations.id }).from(observations).where(inOrg(ctx, observations, eq(observations.transcriptId, t.id)));
    const delObs = oldObs.map((o) => o.id).filter((id) => !keepObs.has(id));
    if (delObs.length) await tx.delete(observations).where(inOrg(ctx, observations, inArray(observations.id, delObs)));

    // skip new items that a kept (user-confirmed/edited) item already covers
    const keptRefs = kept.flatMap((k) => transcriptRefs(k.trace, t.id));
    const covered = (s: number, e: number) =>
      keptRefs.some((r) => r.quote === text.slice(s, e) || (r.start < e && s < r.end && text.slice(r.start, r.end) === r.quote));
    const skipIdx = new Set<number>();
    run.items.forEach((it, i) => {
      if (covered(it.span.start, it.span.end)) skipIdx.add(i);
    });

    // ── observations ──
    const source = t.recordingId ? "voice" : "text";
    const obsIdForItem = new Map<number, string>();
    const observationIds: string[] = [];
    for (const o of run.observations) {
      if (o.itemIndexes.length && o.itemIndexes.every((i) => skipIdx.has(i))) continue;
      const [row] = await tx
        .insert(observations)
        .values({
          orgId: ctx.orgId, projectId, walkthroughId, areaId: areaFor(o.locationLabel), transcriptId: t.id, source, text: o.text,
          sourceSpan: { start: o.span.start, end: o.span.end }, kind: o.kind, trade: o.trade, createdBy: ctx.userId,
        })
        .returning({ id: observations.id });
      observationIds.push(row.id);
      for (const i of o.itemIndexes) if (!obsIdForItem.has(i)) obsIdForItem.set(i, row.id);
    }

    // ── scope items ──
    const [{ m }] = await tx.select({ m: max(scopeItems.sortOrder) }).from(scopeItems).where(inOrg(ctx, scopeItems, eq(scopeItems.projectId, projectId)));
    let order = (m ?? -1) + 1;
    const scopeItemIds: string[] = [];
    const idForIndex = new Map<number, string>();
    const flagsOut: ProcessTranscriptResult["flags"] = [];
    for (let i = 0; i < run.items.length; i++) {
      if (skipIdx.has(i)) continue;
      const it = run.items[i];
      const obsId = obsIdForItem.get(i) ?? null;
      const trace: TraceRef[] = [spanTrace(t.id, text, it.span)];
      if (obsId) trace.push({ kind: "observation", observationId: obsId, quote: text.slice(it.span.start, it.span.end) });
      const itemArea = areaFor(it.locationLabel);
      const [row] = await tx
        .insert(scopeItems)
        .values({
          orgId: ctx.orgId, projectId, areaId: itemArea, observationId: obsId, locationLabel: it.locationLabel, trade: it.trade, category: it.category,
          existingCondition: it.existingCondition, requestedWork: it.requestedWork, proposedAction: it.proposedAction,
          quantity: it.quantity?.value ?? null, unit: it.quantity?.unit ?? null, quantityStatus: it.quantity ? it.quantity.status : "missing",
          quantityNote: it.quantity?.spokenText ?? null, priority: it.priority, status: "draft", sequence: order, sortOrder: order, origin,
          needsReview: it.flags.length > 0, reviewFlags: it.flags, trace, createdBy: ctx.userId,
        })
        .returning({ id: scopeItems.id });
      order++;
      if (it.quantity) {
        const [ms] = await tx
          .insert(measurements)
          .values({
            orgId: ctx.orgId, projectId, areaId: itemArea, scopeItemId: row.id, observationId: obsId, label: it.proposedAction.slice(0, 200), value: it.quantity.value,
            unit: it.quantity.unit, inputs: { spokenText: it.quantity.spokenText, transcriptId: t.id, start: it.span.start, end: it.span.end },
            source: "spoken", status: it.quantity.status === "confirmed" ? "confirmed" : it.quantity.status === "approximate" ? "approximate" : "needs_verification",
            rawText: it.quantity.spokenText, createdBy: ctx.userId,
          })
          .returning({ id: measurements.id });
        trace.push({ kind: "measurement", measurementId: ms.id });
        await tx.update(scopeItems).set({ trace }).where(inOrg(ctx, scopeItems, eq(scopeItems.id, row.id)));
      }
      scopeItemIds.push(row.id);
      idForIndex.set(i, row.id);
      if (it.flags.length) flagsOut.push({ scopeItemId: row.id, flags: it.flags });
    }

    const clarifications = run.clarifications
      .filter((c) => c.itemIndex === null || idForIndex.has(c.itemIndex))
      .map((c) => ({ scopeItemId: c.itemIndex === null ? null : idForIndex.get(c.itemIndex)!, question: c.question }));

    await audit(
      ctx,
      "transcript.process",
      { type: "transcript", id: t.id },
      { projectId, engine: run.engine, fallbackReason: run.fallbackReason, items: scopeItemIds.length, observations: observationIds.length, kept: kept.length, replaced: replaced.length, createdAreas: createdAreaIds.length, grounding: run.grounding },
      tx,
    );
    await touchProject(ctx, projectId);
    return { observationIds, scopeItemIds, createdAreaIds, clarifications, flags: flagsOut, engine: run.engine };
  });
}
