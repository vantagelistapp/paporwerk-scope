"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Camera, ChevronDown, ChevronLeft, ChevronRight, FileAudio, Keyboard, Loader2, MapPin, Mic, RotateCcw, Square, X } from "lucide-react";
import { Button } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import { TRADE_LABELS, UNIT_LABELS, isKnownUnit, type Trade } from "@/lib/contracts/domain";
import type { SendOutcome } from "@/lib/offline/queue";
import type { AudioCaptureResponse } from "@/server/services/recordings";
import {
  captureItemsSummaryAction, editTranscriptAction, provideRecordingTextAction, type CaptureItemSummary, type ProcessedSave,
} from "@/app/app/projects/[id]/capture/actions";
import { useRecorder, type RecordedChunk } from "./use-recorder";
import { useSpeech } from "./use-speech";
import { useDraft } from "./drafts";
import { Waveform } from "./waveform";
import { AreaChips, NoticeBar, captureHref, useCameraUpload, useCaptureArea, useCaptureSubmit, useNotice, vibrate, type AreaOpt } from "./capture-kit";

/** Continuous recording starts a new file this often so uploads stay small and nothing is lost. */
const CHUNK_MS = 90_000;
/** Cancelling a recording longer than this asks first. */
const CONFIRM_DISCARD_MS = 5_000;

type Phase = "ready" | "recording" | "typing" | "processing" | "done";
interface ChunkMeta {
  areaId: string | null;
  text: Promise<string>;
  final: boolean;
}
interface Results {
  itemIds: string[];
  transcriptIds: string[];
  needsText: string[]; // recording ids
  errors: string[];
  queued: number;
}
const emptyResults = (): Results => ({ itemIds: [], transcriptIds: [], needsText: [], errors: [], queued: 0 });

export interface DictateScreenProps {
  projectId: string;
  areas: AreaOpt[];
  walkthroughId: string | null;
  canEdit: boolean;
  serverTranscription: boolean;
  maxUploadMb: number;
}

function fmtClock(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}
const lang = () => (typeof navigator !== "undefined" ? navigator.language : "en-US") || "en-US";

export function DictateScreen(props: DictateScreenProps) {
  const { projectId, walkthroughId, canEdit, serverTranscription } = props;
  const router = useRouter();
  const hubHref = captureHref(projectId, "", walkthroughId);
  const [notice, setNotice] = useNotice();
  const { areas, areaId, setAreaId, addArea } = useCaptureArea(projectId, props.areas);
  const [areaOpen, setAreaOpen] = useState(false);
  const submit = useCaptureSubmit(projectId, walkthroughId);

  const [phase, setPhase] = useState<Phase>("ready");
  const [committed, setCommitted] = useState<string[]>([]); // text of sections already cut (this session)
  const [results, setResults] = useState<Results>(emptyResults);
  const [summary, setSummary] = useState<CaptureItemSummary[] | null>(null);
  const [startAt, setStartAt] = useState<number | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [finalMs, setFinalMs] = useState(0);

  /* ─────────── upload results ─────────── */
  const record = useCallback((out: SendOutcome) => {
    setResults((r) => {
      const n = { ...r, itemIds: [...r.itemIds], transcriptIds: [...r.transcriptIds], needsText: [...r.needsText], errors: [...r.errors] };
      if (out.state === "queued") n.queued++;
      else if (out.state === "rejected") n.errors.push(out.error);
      else {
        const b = (out.body ?? {}) as AudioCaptureResponse;
        n.itemIds.push(...(b.extraction?.scopeItemIds ?? []));
        if (b.transcriptId) n.transcriptIds.push(b.transcriptId);
        else if (b.needsText && b.recordingId) n.needsText.push(b.recordingId);
        if (b.transcriptionError) n.errors.push(b.transcriptionError);
        if (b.processingError) n.errors.push("Saved, but turning it into scope items failed. You can retry from the capture feed.");
      }
      return n;
    });
  }, []);

  /* ─────────── recording ─────────── */
  const speech = useSpeech();
  const metaQueue = useRef<ChunkMeta[]>([]);
  const inflight = useRef(new Set<Promise<unknown>>());
  const finalWaiter = useRef<(() => void) | null>(null);
  const chunkAreaRef = useRef<string | null>(null);
  const areaRef = useRef<string | null>(null);
  useEffect(() => {
    areaRef.current = areaId;
  }, [areaId]);

  const onChunk = useCallback(
    (c: RecordedChunk) => {
      const meta = metaQueue.current.shift() ?? { areaId: null, text: Promise.resolve(""), final: true };
      const p = (async () => {
        const text = (await meta.text).trim();
        const fields: Record<string, string> = {
          mode: "continuous",
          durationMs: String(Math.round(c.durationMs)),
          recordedAt: c.startedAt.toISOString(),
          language: lang(),
        };
        if (meta.areaId) fields.areaId = meta.areaId;
        if (text) fields.browserTranscript = text;
        const stamp = c.startedAt.toISOString().replace(/[:.]/g, "-");
        record(await submit("audio", fields, c.blob, `dictate-${stamp}.${c.extension}`));
      })();
      inflight.current.add(p);
      void p.finally(() => inflight.current.delete(p));
      if (meta.final) finalWaiter.current?.();
    },
    [record, submit],
  );
  const rec = useRecorder(onChunk);
  const recording = rec.state === "recording";

  const begin = useCallback(async () => {
    if (!canEdit || rec.isActive()) return;
    rec.setError(null);
    chunkAreaRef.current = areaRef.current;
    const speechOn = speech.start(lang());
    const ok = await rec.start();
    if (!ok) {
      if (speechOn) void speech.stop();
      return;
    }
    vibrate(30);
    setCommitted([]);
    setResults(emptyResults());
    setSummary(null);
    setStartAt(Date.now());
    setNow(Date.now());
    setPhase("recording");
  }, [canEdit, rec, speech]);

  /** Close the current file (keeps its area + transcript) and keep recording into a new one. */
  const cutChunk = useCallback(() => {
    if (!rec.isActive()) return;
    const text = speech.take();
    if (text) setCommitted((c) => [...c, text]);
    metaQueue.current.push({ areaId: chunkAreaRef.current, text: Promise.resolve(text), final: false });
    chunkAreaRef.current = areaRef.current;
    rec.cut();
  }, [rec, speech]);

  /** Wait for every pending section to upload, then show what was drafted. */
  const settle = useCallback(async (waitForFinal: Promise<void> | null) => {
    setPhase("processing");
    if (waitForFinal) await Promise.race([waitForFinal, new Promise((r) => window.setTimeout(r, 4000))]);
    while (inflight.current.size) await Promise.allSettled([...inflight.current]);
    setPhase("done");
    router.refresh();
  }, [router]);

  const stopAndSave = useCallback(() => {
    if (!rec.isActive()) return;
    setFinalMs(startAt ? Date.now() - startAt : 0);
    const textP = speech.stop().then((t) => {
      if (t.trim()) setCommitted((c) => [...c, t.trim()]);
      return t;
    });
    const gotFinal = new Promise<void>((resolve) => {
      finalWaiter.current = resolve;
    });
    metaQueue.current.push({ areaId: chunkAreaRef.current, text: textP, final: true });
    rec.stop();
    vibrate([20, 40, 20]);
    void settle(gotFinal);
  }, [rec, speech, settle, startAt]);

  const discard = useCallback(() => {
    void speech.stop();
    metaQueue.current = [];
    rec.stop({ discard: true });
  }, [rec, speech]);

  // Start automatically when the microphone permission is already granted.
  const autoTried = useRef(false);
  useEffect(() => {
    if (autoTried.current || !canEdit) return;
    autoTried.current = true;
    const perms = navigator.permissions;
    if (!perms?.query) return;
    perms
      .query({ name: "microphone" as PermissionName })
      .then((s) => {
        if (s.state === "granted") void begin();
      })
      .catch(() => undefined);
  }, [begin, canEdit]);

  // Timer + auto-chunking.
  useEffect(() => {
    if (!recording) return;
    const t = window.setInterval(() => {
      setNow(Date.now());
      if (rec.chunkElapsed() >= CHUNK_MS) cutChunk();
    }, 250);
    return () => window.clearInterval(t);
  }, [recording, rec, cutChunk]);

  // Warn before leaving mid-recording.
  useEffect(() => {
    if (!recording) return;
    const h = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", h);
    return () => window.removeEventListener("beforeunload", h);
  }, [recording]);

  const selectArea = (id: string | null) => {
    if (id === areaId) return;
    // Changing area mid-recording closes the current file so it keeps the area it was recorded in.
    areaRef.current = id;
    if (recording) cutChunk();
    setAreaId(id);
  };

  /* ─────────── drafted items summary ─────────── */
  const itemKey = results.itemIds.join(",");
  useEffect(() => {
    if (phase !== "done") return;
    if (!itemKey) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setSummary([]);
      return;
    }
    let live = true;
    void captureItemsSummaryAction(projectId, itemKey.split(",")).then((r) => {
      if (live) setSummary(r.ok ? r.data : []);
    });
    return () => {
      live = false;
    };
  }, [phase, itemKey, projectId]);

  /* ─────────── typed note / audio file (secondary) ─────────── */
  const [note, setNote, clearNote] = useDraft(`note:${projectId}`);
  const saveNote = async () => {
    const text = note.trim();
    if (!text) return;
    setCommitted([text]);
    setResults(emptyResults());
    setSummary(null);
    setFinalMs(0);
    setPhase("processing");
    const fields: Record<string, string> = { text };
    if (areaId) fields.areaId = areaId;
    const out = await submit("note", fields);
    record(out);
    if (out.state !== "rejected") clearNote();
    setPhase("done");
    router.refresh();
  };
  const fileRef = useRef<HTMLInputElement>(null);
  const onFiles = async (files: FileList | null) => {
    const list = Array.from(files ?? []);
    if (!list.length) return;
    setCommitted([]);
    setResults(emptyResults());
    setSummary(null);
    setFinalMs(0);
    setPhase("processing");
    for (const f of list) {
      if (f.size > props.maxUploadMb * 1024 * 1024) {
        setResults((r) => ({ ...r, errors: [...r.errors, `“${f.name}” is larger than ${props.maxUploadMb} MB.`] }));
        continue;
      }
      const fields: Record<string, string> = { mode: "upload", recordedAt: new Date(f.lastModified || Date.now()).toISOString() };
      if (areaId) fields.areaId = areaId;
      record(await submit("audio", fields, f, f.name || "audio"));
    }
    setPhase("done");
    router.refresh();
  };

  /* ─────────── after-stop transcript editing / typed fallback ─────────── */
  const fullText = committed.join(" ");
  const [edited, setEdited] = useState<string | null>(null);
  const [savingEdit, setSavingEdit] = useState(false);
  const editable = phase === "done" && ((results.transcriptIds.length === 1 && !!fullText) || (results.transcriptIds.length === 0 && results.needsText.length === 1));
  const editText = edited ?? fullText;
  const applySave = (r: { ok: true; data: ProcessedSave } | { ok: false; error: string }) => {
    if (!r.ok) {
      setNotice({ tone: "err", text: r.error });
      return;
    }
    setCommitted([editText.trim()]);
    setEdited(null);
    setResults((cur) => ({
      ...cur,
      itemIds: r.data.scopeItemIds,
      transcriptIds: [r.data.transcriptId],
      needsText: [],
      errors: r.data.processingError ? ["Saved, but turning it into scope items failed. You can retry from the capture feed."] : [],
    }));
    setSummary(null);
    router.refresh();
  };
  const saveEdit = async () => {
    const text = editText.trim();
    if (!text) return;
    setSavingEdit(true);
    const r = results.transcriptIds.length === 1
      ? await editTranscriptAction(projectId, results.transcriptIds[0], text)
      : await provideRecordingTextAction(projectId, results.needsText[0], text);
    setSavingEdit(false);
    applySave(r);
  };

  /* ─────────── controls ─────────── */
  const camera = useCameraUpload({ projectId, areaId, walkthroughId, onNotice: setNotice });
  const elapsed = recording && startAt ? now - startAt : finalMs;

  const onMainButton = () => {
    if (phase === "recording") stopAndSave();
    else if (phase === "ready" || phase === "done") void begin();
  };
  const onCancel = () => {
    if (phase === "recording") {
      const long = startAt ? Date.now() - startAt > CONFIRM_DISCARD_MS : false;
      if (long && !window.confirm(committed.length ? "Discard the rest of this recording? Sections already saved stay in the capture feed." : "Discard this recording?")) return;
      discard();
      setPhase("ready");
    }
    router.push(hubHref);
  };
  const recordMore = () => {
    setEdited(null);
    void begin();
  };

  const liveText = [...committed, speech.finalText].filter(Boolean).join(" ");
  const areaName = areas.find((a) => a.id === areaId)?.name ?? null;
  const status =
    phase === "recording" ? "Listening…" : phase === "processing" ? "Processing…" : phase === "done" ? "Saved" : phase === "typing" ? "Type your notes" : rec.state === "requesting" ? "Starting microphone…" : "Tap to start";

  return (
    <div className="fixed inset-0 z-50 flex flex-col overflow-y-auto bg-bg text-text">
      <div className="mx-auto flex w-full max-w-xl flex-1 flex-col px-4 pt-[max(0.5rem,env(safe-area-inset-top))]">
        {/* Top bar */}
        <header className="relative flex h-12 items-center justify-center">
          <button type="button" onClick={onCancel} aria-label="Back" className="absolute top-1/2 left-0 -ml-2 flex size-11 -translate-y-1/2 items-center justify-center rounded-xl hover:bg-surface-2">
            <ChevronLeft className="size-6" />
          </button>
          <h1 className="text-[17px] font-semibold tracking-tight">Dictate Work</h1>
        </header>

        {/* Area */}
        <div className="mt-1 flex justify-center">
          <button
            type="button"
            onClick={() => setAreaOpen((v) => !v)}
            aria-expanded={areaOpen}
            className="inline-flex h-9 items-center gap-1.5 rounded-full border border-border bg-surface px-3 text-sm text-muted hover:text-text"
          >
            <MapPin className="size-3.5 text-brand" />
            <span className="max-w-[14rem] truncate">{areaName ? `You’re in: ${areaName}` : "No specific area"}</span>
            <ChevronDown className={cn("size-4 transition-transform", areaOpen && "rotate-180")} />
          </button>
        </div>
        {areaOpen ? (
          <div className="mt-3">
            <AreaChips projectId={projectId} areas={areas} areaId={areaId} onSelect={(id) => { selectArea(id); setAreaOpen(false); }} onAdded={addArea} canEdit={canEdit} />
          </div>
        ) : null}

        {/* Waveform + timer */}
        <div className="mt-6 flex flex-col items-center">
          <Waveform getAnalyser={rec.getAnalyser} active={recording} className="h-36 w-full text-brand sm:h-44" />
          <p className="mt-6 text-6xl font-semibold tracking-tight tabular-nums" aria-live="off">{fmtClock(elapsed)}</p>
          <p className="mt-2 flex items-center gap-2 text-lg text-muted" aria-live="polite">
            {phase === "processing" ? <Loader2 className="size-4 animate-spin" /> : null}
            {status}
          </p>
        </div>

        {rec.error ? (
          <div role="alert" className="mt-4 rounded-xl border border-danger/30 bg-danger-soft px-3 py-2.5 text-sm text-danger">
            {rec.error.message}
          </div>
        ) : null}

        {/* Transcript card */}
        <section aria-label="Transcript" className="mt-6 rounded-2xl border border-border bg-surface p-4 shadow-card">
          {phase === "typing" ? (
            <textarea
              value={note}
              onChange={(e) => setNote(e.target.value)}
              rows={5}
              autoFocus
              aria-label="Note"
              placeholder="e.g. Living room: replace damaged drywall, approximately 32 square feet. Include texture and paint to match existing."
              className="w-full resize-none bg-transparent text-[17px] leading-relaxed text-text placeholder:text-subtle focus:outline-none"
            />
          ) : editable ? (
            <>
              <textarea
                value={editText}
                onChange={(e) => setEdited(e.target.value)}
                rows={4}
                aria-label="Transcript"
                placeholder={results.needsText.length ? "This browser couldn’t transcribe — type (or keyboard-dictate) what you said." : undefined}
                className="w-full resize-none bg-transparent text-[17px] leading-relaxed text-text placeholder:text-subtle focus:outline-none"
              />
              {edited !== null && edited.trim() && edited.trim() !== fullText ? (
                <div className="mt-2 flex justify-end">
                  <Button size="md" onClick={() => void saveEdit()} disabled={savingEdit}>
                    {savingEdit ? <Loader2 className="size-4 animate-spin" /> : null}
                    {results.needsText.length ? "Save & draft items" : "Save changes"}
                  </Button>
                </div>
              ) : (
                <p className="mt-1 text-xs text-subtle">Tap the text to correct it — scope items are re-drafted when you save.</p>
              )}
            </>
          ) : (
            <p className="min-h-[4.5rem] text-[17px] leading-relaxed" aria-live="polite">
              {liveText || speech.interim ? (
                <>
                  <span className="text-text">{liveText}</span> <span className="text-muted">{speech.interim}</span>
                </>
              ) : (
                <span className="text-muted">
                  {phase === "recording"
                    ? speech.supported
                      ? "Describe the condition and the work needed…"
                      : serverTranscription
                        ? "Recording. Live text isn’t available in this browser — the audio is transcribed after you stop."
                        : "Recording. This browser can’t transcribe — you’ll type what you said after you stop."
                    : phase === "done"
                      ? serverTranscription && results.transcriptIds.length
                        ? "Transcribed on the server — open it in the capture feed to read or edit."
                        : "Saved."
                      : "Your words appear here as you speak."}
                </span>
              )}
            </p>
          )}
          {speech.error && recording ? <p className="mt-2 text-xs text-warning">{speech.error}</p> : null}
        </section>

        <div className="mt-3 space-y-3">
          <NoticeBar notice={notice} />
          {phase === "done" ? <DoneSummary projectId={projectId} results={results} summary={summary} /> : null}
        </div>

        <div className="flex-1" />

        {/* Bottom controls */}
        {phase === "done" ? (
          <div className="sticky bottom-0 grid grid-cols-2 gap-3 bg-bg pt-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
            <Button variant="secondary" size="xl" onClick={recordMore} disabled={!canEdit}>
              <RotateCcw className="size-5" /> Record more
            </Button>
            <Button size="xl" onClick={() => router.push(hubHref)}>
              Done
            </Button>
          </div>
        ) : phase === "typing" ? (
          <div className="sticky bottom-0 grid grid-cols-2 gap-3 bg-bg pt-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
            <Button variant="secondary" size="xl" onClick={() => setPhase("ready")}>
              Back to voice
            </Button>
            <Button size="xl" onClick={() => void saveNote()} disabled={!note.trim()}>
              Save note
            </Button>
          </div>
        ) : (
          <div className="sticky bottom-0 bg-bg pt-6 pb-[max(1rem,env(safe-area-inset-bottom))]">
            <div className="grid grid-cols-3 items-center">
              <button type="button" onClick={onCancel} className="flex flex-col items-center gap-1.5 justify-self-start text-sm text-muted hover:text-text">
                <span className="flex size-12 items-center justify-center rounded-full border border-border bg-surface">
                  <X className="size-5" />
                </span>
                Cancel
              </button>
              <div className="relative flex justify-self-center">
                {recording ? (
                  <span aria-hidden className="pointer-events-none absolute inset-0 rounded-full bg-brand/25 transition-transform duration-100" style={{ transform: `scale(${1 + rec.level * 0.35})` }} />
                ) : null}
                <button
                  type="button"
                  onClick={onMainButton}
                  disabled={!canEdit || phase === "processing" || rec.state === "requesting"}
                  aria-pressed={recording}
                  aria-label={recording ? "Stop and save" : "Start recording"}
                  className={cn(
                    "relative flex size-24 items-center justify-center rounded-full border-4 border-brand bg-surface text-text shadow-glow transition active:scale-95 disabled:opacity-60",
                    "ring-8 ring-brand/15",
                  )}
                >
                  {phase === "processing" || rec.state === "requesting" ? (
                    <Loader2 className="size-9 animate-spin text-brand" />
                  ) : recording ? (
                    <Square className="size-8 fill-current" />
                  ) : (
                    <Mic className="size-10 text-brand" />
                  )}
                </button>
              </div>
              <button
                type="button"
                onClick={camera.open}
                disabled={!canEdit}
                className="flex flex-col items-center gap-1.5 justify-self-end text-sm text-muted hover:text-text disabled:opacity-50"
              >
                <span className="flex size-12 items-center justify-center rounded-full border border-border bg-surface">
                  {camera.uploading ? <Loader2 className="size-5 animate-spin" /> : <Camera className="size-5" />}
                </span>
                Add Photo
              </button>
              {camera.input}
            </div>
            {phase === "ready" && canEdit ? (
              <div className="mt-5 flex justify-center gap-2 text-sm">
                <button type="button" onClick={() => setPhase("typing")} className="inline-flex h-11 items-center gap-1.5 rounded-xl px-3 text-muted hover:bg-surface-2 hover:text-text">
                  <Keyboard className="size-4" /> Type instead
                </button>
                <button type="button" onClick={() => fileRef.current?.click()} className="inline-flex h-11 items-center gap-1.5 rounded-xl px-3 text-muted hover:bg-surface-2 hover:text-text">
                  <FileAudio className="size-4" /> Upload audio file
                </button>
                <input
                  ref={fileRef}
                  type="file"
                  accept="audio/*,.m4a,.mp3,.wav,.webm,.ogg"
                  multiple
                  className="sr-only"
                  tabIndex={-1}
                  aria-hidden
                  onChange={(e) => {
                    void onFiles(e.currentTarget.files);
                    e.currentTarget.value = "";
                  }}
                />
              </div>
            ) : null}
            {!canEdit ? <p className="mt-4 text-center text-sm text-muted">You have view-only access to this project.</p> : null}
          </div>
        )}
      </div>
    </div>
  );
}

function qty(i: CaptureItemSummary) {
  if (!i.quantity) return null;
  const n = i.quantity.replace(/\.?0+$/, "");
  const unit = i.unit ? (isKnownUnit(i.unit) ? UNIT_LABELS[i.unit].short : i.unit) : "";
  return `${n} ${unit}`.trim();
}

function DoneSummary({ projectId, results, summary }: { projectId: string; results: Results; summary: CaptureItemSummary[] | null }) {
  const n = results.itemIds.length;
  return (
    <div className="space-y-3">
      {results.errors.map((e, i) => (
        <p key={i} role="alert" className="rounded-xl bg-warning-soft px-3 py-2.5 text-sm text-warning">
          {e}
        </p>
      ))}
      {results.queued ? (
        <p className="rounded-xl bg-warning-soft px-3 py-2.5 text-sm text-warning">Saved on this device — it uploads and drafts scope items when you’re back online.</p>
      ) : null}
      {results.needsText.length && !results.transcriptIds.length ? (
        <p className="text-sm text-muted">Type what you said in the box above to draft scope items from it.</p>
      ) : null}
      <div className="flex items-baseline justify-between">
        <h2 className="text-sm font-semibold tracking-wide text-muted uppercase">{n ? `${n} scope item${n === 1 ? "" : "s"} drafted` : "No scope items drafted"}</h2>
        {n ? (
          <Link href={`/app/projects/${projectId}/scope`} className="text-sm font-medium text-brand">
            Review all
          </Link>
        ) : null}
      </div>
      {summary === null && n ? (
        <p className="flex items-center gap-2 text-sm text-muted">
          <Loader2 className="size-4 animate-spin" /> Loading items…
        </p>
      ) : summary?.length ? (
        <ul className="space-y-2">
          {summary.map((i) => (
            <li key={i.id}>
              <Link href={`/app/projects/${projectId}/scope/${i.id}`} className="flex items-center gap-3 rounded-2xl border border-border bg-surface px-4 py-3 shadow-card hover:border-border-strong">
                <span className="min-w-0 flex-1">
                  <span className="inline-block rounded-md border border-brand/60 px-1.5 py-0.5 text-[10px] font-bold tracking-wider text-brand uppercase">
                    {TRADE_LABELS[i.trade as Trade] ?? i.trade}
                  </span>
                  <span className="mt-1 block truncate font-semibold text-text">{i.proposedAction}</span>
                  <span className="block truncate text-sm text-muted">
                    {[qty(i) ? `~ ${qty(i)}` : null, i.location, i.needsReview ? "Needs review" : null].filter(Boolean).join(" • ") || "Quantity to confirm"}
                  </span>
                </span>
                <ChevronRight className="size-5 shrink-0 text-subtle" />
              </Link>
            </li>
          ))}
        </ul>
      ) : n === 0 && !results.errors.length && !results.queued ? (
        <p className="text-sm text-muted">Nothing actionable was found. Try describing the condition and the work needed, e.g. “Kitchen: replace 3 outlets.”</p>
      ) : null}
    </div>
  );
}
