"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Check, FileAudio, Flag, Keyboard, Loader2, MapPin, Mic, Plus, Square, X } from "lucide-react";
import { Button, Input, Textarea } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import { PhotoCaptureButton } from "@/components/photos/photo-capture-button";
import { enqueueUpload, sendQueuedNow, useUploadQueue, type SendOutcome, type UploadResult } from "@/lib/offline/queue";
import type { CaptureFeedEntry } from "@/server/services/transcripts";
import type { AudioCaptureResponse } from "@/server/services/recordings";
import { addCaptureAreaAction, completeWalkthroughAction, startWalkthroughAction } from "@/app/app/projects/[id]/capture/actions";
import { useRecorder, type RecordedChunk } from "./use-recorder";
import { useSpeech } from "./use-speech";
import { useDraft } from "./drafts";
import { CaptureFeed } from "./capture-feed";
import { SyncPill } from "./sync-pill";

export const AUDIO_ENDPOINT = "/api/uploads/audio";
export const TEXT_ENDPOINT = "/api/capture/text";
/** Continuous mode starts a new file this often so uploads stay small and nothing is lost. */
const CHUNK_MS = 90_000;
/** Presses shorter than this toggle continuous mode; longer ones are push-to-talk. */
const TAP_MS = 350;
/** Push-to-talk recordings shorter than this are treated as accidental. */
const MIN_PTT_MS = 700;

interface AreaOpt {
  id: string;
  name: string;
}
interface WalkthroughOpt {
  id: string;
  title: string;
  status: string;
}
type Mode = "push_to_talk" | "continuous";
interface ChunkMeta {
  areaId: string | null;
  mode: Mode;
  text: Promise<string>;
}

export interface CaptureScreenProps {
  projectId: string;
  areas: AreaOpt[];
  walkthroughs: WalkthroughOpt[];
  walkthroughId: string | null;
  walkthroughRequired: boolean;
  entries: CaptureFeedEntry[];
  canEdit: boolean;
  serverTranscription: boolean;
  maxUploadMb: number;
}

function newClientId() {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) return crypto.randomUUID();
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}
function vibrate(p: number | number[]) {
  try {
    navigator.vibrate?.(p);
  } catch {
    /* unsupported */
  }
}
function fmtElapsed(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** POST without the queue (fallback when IndexedDB is unavailable, e.g. some private modes). */
async function postDirect(endpoint: string, fields: Record<string, string>, blob?: Blob, filename?: string): Promise<SendOutcome> {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.append(k, v);
  if (blob) form.append("file", blob, filename);
  try {
    const res = await fetch(endpoint, { method: "POST", body: form, credentials: "same-origin" });
    const body = await res.json().catch(() => null);
    if (res.ok || res.status === 409) return { state: "sent", status: res.status, body };
    return { state: "rejected", status: res.status, error: (body as { error?: string } | null)?.error ?? `Upload failed (${res.status})` };
  } catch {
    return { state: "rejected", status: 0, error: "No connection, and this browser can't store captures offline. Try again when connected." };
  }
}

export function CaptureScreen(props: CaptureScreenProps) {
  const { projectId, walkthroughId, canEdit, serverTranscription } = props;
  const router = useRouter();

  /* ─────────── areas ─────────── */
  const [addedAreas, setAddedAreas] = useState<AreaOpt[]>([]);
  const areas = useMemo(() => {
    const ids = new Set(props.areas.map((a) => a.id));
    return [...props.areas, ...addedAreas.filter((a) => !ids.has(a.id))];
  }, [props.areas, addedAreas]);
  const [areaId, setAreaIdState] = useState<string | null>(null);
  const areaKey = `scope:capture:area:${projectId}`;
  useEffect(() => {
    try {
      const saved = localStorage.getItem(areaKey);
      // eslint-disable-next-line react-hooks/set-state-in-effect
      if (saved && props.areas.some((a) => a.id === saved)) setAreaIdState(saved);
    } catch {
      /* ignore */
    }
    // Only on first mount for this project.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [areaKey]);

  /* ─────────── queue / sync ─────────── */
  const [notice, setNotice] = useState<{ tone: "ok" | "warn" | "err"; text: string } | null>(null);
  const [focusRecordingId, setFocusRecordingId] = useState<string | null>(null);
  const onQueueResult = useCallback(
    (r: UploadResult) => {
      if (r.fields.projectId === projectId) router.refresh();
    },
    [projectId, router],
  );
  const queue = useUploadQueue({ onResult: onQueueResult });
  const queuedHere = useMemo(() => queue.items.filter((i) => i.fields.projectId === projectId && (i.kind === "audio" || i.kind === "note")), [queue.items, projectId]);

  useEffect(() => {
    if (!notice) return;
    const t = window.setTimeout(() => setNotice(null), notice.tone === "ok" ? 5000 : 9000);
    return () => window.clearTimeout(t);
  }, [notice]);

  const handleOutcome = useCallback(
    (kind: "audio" | "note", out: SendOutcome) => {
      if (out.state === "sent") {
        const b = (out.body ?? {}) as AudioCaptureResponse & { extraction?: { scopeItemIds: string[] } };
        if (b.needsText) {
          setFocusRecordingId(b.recordingId);
          setNotice({ tone: "warn", text: b.transcriptionError ? `Audio saved. ${b.transcriptionError}` : "Audio saved. Type what you said below to turn it into scope items." });
        } else if (b.processingError) {
          setNotice({ tone: "warn", text: "Saved — processing failed. You can retry below." });
        } else {
          const n = b.extraction?.scopeItemIds.length ?? 0;
          setNotice({ tone: "ok", text: n ? `Saved · ${n} scope item${n === 1 ? "" : "s"} drafted` : kind === "note" ? "Note saved" : "Recording saved" });
        }
        router.refresh();
      } else if (out.state === "queued") {
        setNotice({ tone: "warn", text: "Saved on this device — it will sync when you’re back online." });
      } else {
        setNotice({ tone: "err", text: out.error });
      }
    },
    [router],
  );

  const submit = useCallback(
    async (kind: "audio" | "note", fields: Record<string, string>, blob?: Blob, filename?: string) => {
      const id = newClientId();
      const all: Record<string, string> = { ...fields, clientId: id, projectId };
      if (walkthroughId) all.walkthroughId = walkthroughId;
      let queued = false;
      try {
        await enqueueUpload({ id, kind, endpoint: kind === "audio" ? AUDIO_ENDPOINT : TEXT_ENDPOINT, fields: all, blob: blob ?? null, filename, createdAt: Date.now() });
        queued = true;
      } catch {
        queued = false;
      }
      const out = queued ? await sendQueuedNow(id) : await postDirect(kind === "audio" ? AUDIO_ENDPOINT : TEXT_ENDPOINT, all, blob, filename);
      handleOutcome(kind, out);
      return out;
    },
    [projectId, walkthroughId, handleOutcome],
  );

  /* ─────────── recording ─────────── */
  const speech = useSpeech();
  const metaQueue = useRef<ChunkMeta[]>([]);
  const onChunk = useCallback(
    async (c: RecordedChunk) => {
      const meta = metaQueue.current.shift() ?? { areaId: null, mode: "push_to_talk" as Mode, text: Promise.resolve("") };
      const text = (await meta.text).trim();
      const fields: Record<string, string> = {
        mode: meta.mode,
        durationMs: String(Math.round(c.durationMs)),
        recordedAt: c.startedAt.toISOString(),
        language: typeof navigator !== "undefined" ? navigator.language : "en-US",
      };
      if (meta.areaId) fields.areaId = meta.areaId;
      if (text) fields.browserTranscript = text;
      const stamp = c.startedAt.toISOString().replace(/[:.]/g, "-");
      await submit("audio", fields, c.blob, `capture-${stamp}.${c.extension}`);
    },
    [submit],
  );
  const rec = useRecorder(onChunk);

  const [mode, setMode] = useState<Mode | null>(null);
  const modeRef = useRef<Mode | null>(null);
  const chunkAreaRef = useRef<string | null>(null);
  const areaRef = useRef<string | null>(null);
  const pressRef = useRef<{ down: number; upAt: number | null } | null>(null);
  const [hint, setHint] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    areaRef.current = areaId;
  }, [areaId]);
  const setModeBoth = (m: Mode | null) => {
    modeRef.current = m;
    setMode(m);
  };

  const recording = rec.state === "recording";

  /** Finalise the current audio file with its area + transcript and keep recording. */
  const cutChunk = useCallback(() => {
    if (!modeRef.current || !rec.isActive()) return;
    metaQueue.current.push({ areaId: chunkAreaRef.current, mode: modeRef.current, text: Promise.resolve(speech.take()) });
    chunkAreaRef.current = areaRef.current;
    rec.cut();
  }, [rec, speech]);

  const begin = useCallback(async () => {
    setHint(null);
    rec.setError(null);
    chunkAreaRef.current = areaRef.current;
    const speechOn = speech.start(typeof navigator !== "undefined" ? navigator.language : undefined);
    const ok = await rec.start();
    if (!ok) {
      if (speechOn) void speech.stop();
      setModeBoth(null);
      return false;
    }
    vibrate(30);
    return true;
  }, [rec, speech]);

  const finish = useCallback(
    (discard = false) => {
      const m = modeRef.current;
      setModeBoth(null);
      if (discard || !m || !rec.isActive()) {
        void speech.stop();
        rec.stop({ discard: true });
        return;
      }
      metaQueue.current.push({ areaId: chunkAreaRef.current, mode: m, text: speech.stop() });
      rec.stop();
      vibrate([20, 40, 20]);
    },
    [rec, speech],
  );

  const onPointerDown = async (e: React.PointerEvent<HTMLButtonElement>) => {
    if (!canEdit || e.button !== 0) return;
    e.preventDefault();
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
    if (modeRef.current === "continuous") {
      pressRef.current = null;
      finish();
      return;
    }
    if (modeRef.current || rec.state !== "idle") return;
    const press = { down: Date.now(), upAt: null as number | null };
    pressRef.current = press;
    setModeBoth("push_to_talk");
    const ok = await begin();
    if (!ok || press.upAt === null) return;
    // Released before the microphone was ready.
    pressRef.current = null;
    if (press.upAt - press.down < TAP_MS) {
      setModeBoth("continuous"); // it was a tap → hands-free
    } else {
      // Probably released while the permission prompt was showing: no surprise recording.
      finish(true);
      setHint("Microphone ready. Tap to start recording, or hold while you talk.");
    }
  };
  const onPointerUp = () => {
    const p = pressRef.current;
    if (!p) return;
    p.upAt = Date.now();
    if (rec.state !== "recording" || modeRef.current !== "push_to_talk") return;
    const held = Date.now() - p.down;
    pressRef.current = null;
    if (held < TAP_MS) {
      setModeBoth("continuous"); // quick tap → keep recording hands-free
      return;
    }
    if (held < MIN_PTT_MS) {
      finish(true);
      setHint("Too short — hold the button while you talk, or tap once for hands-free.");
      return;
    }
    finish();
  };
  const onKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (e.key !== " " && e.key !== "Enter") return;
    e.preventDefault();
    if (e.repeat) return;
    if (modeRef.current) finish();
    else {
      setModeBoth("continuous");
      void begin();
    }
  };

  // Timer + auto-chunking every ~90 s in continuous mode.
  useEffect(() => {
    if (!recording) return;
    const t = window.setInterval(() => {
      setNow(Date.now());
      if (modeRef.current === "continuous" && rec.chunkElapsed() >= CHUNK_MS) cutChunk();
    }, 500);
    return () => window.clearInterval(t);
  }, [recording, rec, cutChunk]);

  // Warn before leaving mid-recording.
  useEffect(() => {
    if (!recording) return;
    const h = (e: BeforeUnloadEvent) => {
      e.preventDefault();
    };
    window.addEventListener("beforeunload", h);
    return () => window.removeEventListener("beforeunload", h);
  }, [recording]);

  const selectArea = (id: string | null) => {
    if (id === areaId) return;
    // Changing area mid-recording closes the current file so it keeps the area it was recorded in.
    if (recording && modeRef.current === "continuous") {
      areaRef.current = id;
      cutChunk();
    }
    setAreaIdState(id);
    areaRef.current = id;
    try {
      if (id) localStorage.setItem(areaKey, id);
      else localStorage.removeItem(areaKey);
    } catch {
      /* ignore */
    }
  };

  /* ─────────── add area ─────────── */
  const [addingArea, setAddingArea] = useState(false);
  const [newArea, setNewArea] = useState("");
  const [areaPending, startArea] = useTransition();
  const [areaErr, setAreaErr] = useState<string | null>(null);
  const addArea = () => {
    const name = newArea.trim();
    if (!name) return;
    startArea(async () => {
      setAreaErr(null);
      const r = await addCaptureAreaAction(projectId, name);
      if (!r.ok) {
        setAreaErr(r.error);
        return;
      }
      setAddedAreas((cur) => [...cur, r.data]);
      selectArea(r.data.id);
      setNewArea("");
      setAddingArea(false);
    });
  };

  /* ─────────── typed note ─────────── */
  const [noteOpen, setNoteOpen] = useState(false);
  const [note, setNote, clearNote] = useDraft(`note:${projectId}`);
  const [notePending, setNotePending] = useState(false);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (note) setNoteOpen(true);
    // Open the panel if a saved draft exists (only when the draft loads).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [note !== ""]);
  const saveNote = async () => {
    const text = note.trim();
    if (!text) return;
    setNotePending(true);
    const fields: Record<string, string> = { text };
    if (areaId) fields.areaId = areaId;
    const out = await submit("note", fields);
    setNotePending(false);
    if (out.state !== "rejected") {
      clearNote();
      setNoteOpen(false);
    }
  };

  /* ─────────── audio file upload ─────────── */
  const fileRef = useRef<HTMLInputElement>(null);
  const onFiles = async (files: FileList | null) => {
    for (const f of Array.from(files ?? [])) {
      if (f.size > props.maxUploadMb * 1024 * 1024) {
        setNotice({ tone: "err", text: `“${f.name}” is larger than ${props.maxUploadMb} MB.` });
        continue;
      }
      const fields: Record<string, string> = { mode: "upload", recordedAt: new Date(f.lastModified || Date.now()).toISOString() };
      if (areaId) fields.areaId = areaId;
      await submit("audio", fields, f, f.name || "audio");
    }
  };

  /* ─────────── walkthrough ─────────── */
  const [wPending, startW] = useTransition();
  const currentW = props.walkthroughs.find((w) => w.id === walkthroughId) ?? null;
  const switchWalkthrough = (v: string) => router.push(`/app/projects/${projectId}/capture?walkthrough=${encodeURIComponent(v)}`);

  const elapsed = recording && rec.startedAt ? now - rec.startedAt : 0;
  const liveText = [speech.finalText, speech.interim].filter(Boolean).join(" ");
  const micProblem = rec.error;

  return (
    <div className="space-y-5 pb-4">
      {/* Walkthrough bar */}
      {props.walkthroughs.length || props.walkthroughRequired ? (
        <div className="flex flex-wrap items-center gap-2">
          <label className="sr-only" htmlFor="walkthrough">
            Walkthrough
          </label>
          <select
            id="walkthrough"
            value={walkthroughId ?? "none"}
            onChange={(e) => switchWalkthrough(e.target.value)}
            disabled={recording}
            className="h-11 min-w-0 flex-1 rounded-xl border border-border bg-surface px-3 text-[16px] text-text shadow-card sm:flex-none"
          >
            {!props.walkthroughRequired || !walkthroughId ? <option value="none">All captures (no walkthrough)</option> : null}
            {props.walkthroughs.map((w) => (
              <option key={w.id} value={w.id}>
                {w.title}
                {w.status === "completed" ? " (finished)" : ""}
              </option>
            ))}
          </select>
          {canEdit ? (
            <>
              <Button
                variant="secondary"
                disabled={wPending || recording}
                onClick={() =>
                  startW(async () => {
                    const r = await startWalkthroughAction(projectId);
                    if (r.ok) switchWalkthrough(r.data.id);
                    else setNotice({ tone: "err", text: r.error });
                  })
                }
              >
                <Plus className="size-4" /> New
              </Button>
              {currentW && currentW.status !== "completed" ? (
                <Button
                  variant="ghost"
                  disabled={wPending || recording}
                  onClick={() =>
                    startW(async () => {
                      const r = await completeWalkthroughAction(projectId, currentW.id);
                      if (!r.ok) setNotice({ tone: "err", text: r.error });
                      router.refresh();
                    })
                  }
                >
                  <Flag className="size-4" /> Finish
                </Button>
              ) : null}
            </>
          ) : null}
        </div>
      ) : null}

      {/* Area chips */}
      <div>
        <div className="mb-2 flex items-center justify-between">
          <p className="text-xs font-semibold tracking-wide text-muted uppercase">You’re in</p>
          <SyncPill
            pending={queue.pending}
            rejected={queue.rejected}
            online={queue.online}
            flushing={queue.flushing}
            onFlush={() => void queue.flush()}
            onShowRejected={() => document.getElementById("capture-feed")?.scrollIntoView({ behavior: "smooth" })}
          />
        </div>
        <div className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-1 sm:mx-0 sm:flex-wrap sm:px-0" role="radiogroup" aria-label="Current area">
          <Chip active={areaId === null} onClick={() => selectArea(null)}>
            No specific area
          </Chip>
          {areas.map((a) => (
            <Chip key={a.id} active={areaId === a.id} onClick={() => selectArea(a.id)}>
              <MapPin className="size-3.5" /> {a.name}
            </Chip>
          ))}
          {canEdit ? (
            addingArea ? (
              <form
                className="flex shrink-0 items-center gap-1"
                onSubmit={(e) => {
                  e.preventDefault();
                  addArea();
                }}
              >
                <Input
                  autoFocus
                  value={newArea}
                  onChange={(e) => setNewArea(e.target.value)}
                  placeholder="e.g. Kitchen"
                  maxLength={120}
                  className="h-11 w-40"
                  aria-label="New area name"
                />
                <button type="submit" disabled={areaPending || !newArea.trim()} aria-label="Add area" className="inline-flex size-11 items-center justify-center rounded-xl bg-brand text-brand-fg disabled:opacity-50">
                  {areaPending ? <Loader2 className="size-4 animate-spin" /> : <Check className="size-4" />}
                </button>
                <button type="button" aria-label="Cancel" onClick={() => setAddingArea(false)} className="inline-flex size-11 items-center justify-center rounded-xl text-muted hover:bg-surface-2">
                  <X className="size-4" />
                </button>
              </form>
            ) : (
              <Chip onClick={() => setAddingArea(true)} dashed>
                <Plus className="size-4" /> Area
              </Chip>
            )
          ) : null}
        </div>
        {areaErr ? <p className="mt-1 text-sm text-danger">{areaErr}</p> : null}
      </div>

      {/* Record control */}
      {canEdit ? (
        <section aria-label="Record" className="rounded-3xl border border-border bg-surface px-4 pb-5 pt-4 shadow-card">
          <div className="min-h-[4.5rem] rounded-2xl bg-surface-2/60 px-3 py-2.5 text-[15px] leading-relaxed" aria-live="polite">
            {recording ? (
              speech.supported ? (
                liveText ? (
                  <p>
                    <span className="text-text">{speech.finalText}</span> <span className="text-muted">{speech.interim}</span>
                  </p>
                ) : (
                  <p className="text-muted">Listening… describe the condition and the work needed.</p>
                )
              ) : (
                <p className="text-muted">
                  Recording audio. Live transcription isn’t available in this browser
                  {serverTranscription ? " — the server will transcribe it." : " — you’ll be asked to type what you said."}
                </p>
              )
            ) : (
              <p className="text-muted">
                {hint ??
                  (speech.supported
                    ? "Tap to record hands-free, or hold while you talk. You’ll see your words here."
                    : serverTranscription
                      ? "Tap to record hands-free, or hold while you talk. Audio is transcribed on the server."
                      : "Tap or hold to record. This browser can’t transcribe live and server transcription isn’t set up, so after recording you’ll type (or keyboard-dictate) what you said — or use “Type a note”.")}
              </p>
            )}
            {speech.error && recording ? <p className="mt-1 text-xs text-warning">{speech.error}</p> : null}
          </div>

          <div className="mt-4 flex flex-col items-center">
            <div className="relative">
              {recording ? (
                <span
                  aria-hidden
                  className="pointer-events-none absolute inset-0 rounded-full bg-accent/25 transition-transform duration-100"
                  style={{ transform: `scale(${1 + rec.level * 0.45})` }}
                />
              ) : null}
              <button
                type="button"
                onPointerDown={onPointerDown}
                onPointerUp={onPointerUp}
                onPointerCancel={onPointerUp}
                onKeyDown={onKeyDown}
                onContextMenu={(e) => e.preventDefault()}
                aria-pressed={recording}
                aria-label={recording ? (mode === "continuous" ? "Stop recording" : "Release to stop recording") : "Record. Tap for hands-free, hold to talk"}
                className={cn(
                  "relative flex size-36 touch-none select-none flex-col items-center justify-center rounded-full text-white shadow-pop transition [-webkit-touch-callout:none] active:scale-95 sm:size-40",
                  recording ? "bg-danger" : "bg-accent",
                )}
              >
                {rec.state === "requesting" ? (
                  <Loader2 className="size-12 animate-spin" />
                ) : recording && mode === "continuous" ? (
                  <Square className="size-11 fill-current" />
                ) : (
                  <Mic className="size-14" strokeWidth={2.2} />
                )}
              </button>
            </div>
            <div className="mt-3 h-6 text-center text-sm font-medium tabular-nums" aria-live="polite">
              {recording ? (
                <span className="text-danger">
                  ● {fmtElapsed(elapsed)} · {mode === "continuous" ? "Hands-free — tap to stop" : "Release to stop"}
                </span>
              ) : (
                <span className="text-muted">Tap: hands-free · Hold: push-to-talk</span>
              )}
            </div>
            {recording && mode === "continuous" ? (
              <p className="mt-1 text-xs text-subtle">Saved in sections every 90 seconds and whenever you change area.</p>
            ) : null}
          </div>

          {micProblem ? (
            <div role="alert" className="mt-4 rounded-xl border border-danger/30 bg-danger-soft px-3 py-2.5 text-sm text-danger">
              {micProblem.message}
            </div>
          ) : null}

          {/* Secondary capture options */}
          <div className="mt-4 grid grid-cols-2 gap-2">
            <Button variant="secondary" size="lg" onClick={() => setNoteOpen((v) => !v)} disabled={recording}>
              <Keyboard className="size-5" /> Type a note
            </Button>
            <Button variant="secondary" size="lg" onClick={() => fileRef.current?.click()} disabled={recording}>
              <FileAudio className="size-5" /> Audio file
            </Button>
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

          {noteOpen ? (
            <form
              className="mt-3 space-y-2"
              onSubmit={(e) => {
                e.preventDefault();
                void saveNote();
              }}
            >
              <Textarea
                value={note}
                onChange={(e) => setNote(e.target.value)}
                rows={4}
                autoFocus
                placeholder="e.g. Hall bath: replace vanity faucet, re-caulk tub, about 12 feet of baseboard is water damaged"
                aria-label="Note"
              />
              <div className="flex items-center gap-2">
                <Button type="submit" size="lg" disabled={notePending || !note.trim()}>
                  {notePending ? <Loader2 className="size-4 animate-spin" /> : null} Save note
                </Button>
                <Button type="button" variant="ghost" size="lg" onClick={() => setNoteOpen(false)}>
                  Close
                </Button>
                <span className="ml-auto text-xs text-subtle">{note ? "Draft saved on this device" : ""}</span>
              </div>
            </form>
          ) : null}

          <div className="mt-3">
            <PhotoCaptureButton
              projectId={projectId}
              areaId={areaId}
              walkthroughId={walkthroughId}
              compact
              onUploaded={(ids) => setNotice({ tone: "ok", text: `${ids.length} photo${ids.length === 1 ? "" : "s"} added` })}
            />
          </div>
        </section>
      ) : (
        <p className="rounded-2xl border border-border bg-surface px-4 py-3 text-sm text-muted">You have view-only access to this project. Ask an admin for member access to capture.</p>
      )}

      {notice ? (
        <div
          role="status"
          className={cn(
            "rounded-xl px-4 py-3 text-sm font-medium",
            notice.tone === "ok" ? "bg-success-soft text-success" : notice.tone === "warn" ? "bg-warning-soft text-warning" : "bg-danger-soft text-danger",
          )}
        >
          {notice.text}
        </div>
      ) : null}

      {/* Session feed */}
      <section id="capture-feed" aria-label="Captures">
        <div className="mb-3 flex items-baseline justify-between">
          <h2 className="text-sm font-semibold tracking-wide text-muted uppercase">{currentW ? currentW.title : "Captures"}</h2>
          <span className="text-xs text-subtle">{props.entries.length ? `${props.entries.length} saved` : ""}</span>
        </div>
        <CaptureFeed
          projectId={projectId}
          entries={props.entries}
          queued={queuedHere}
          canEdit={canEdit}
          serverTranscription={serverTranscription}
          speechSupported={speech.supported}
          focusRecordingId={focusRecordingId}
          onRetryQueued={(id) => void queue.retry(id).then((o) => o && handleOutcome("audio", o))}
          onDiscardQueued={(id) => void queue.discard(id)}
        />
      </section>
    </div>
  );
}

function Chip({ active, dashed, onClick, children }: { active?: boolean; dashed?: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      role={dashed ? undefined : "radio"}
      aria-checked={dashed ? undefined : !!active}
      onClick={onClick}
      className={cn(
        "inline-flex h-11 shrink-0 items-center gap-1.5 rounded-full border px-4 text-[15px] font-medium whitespace-nowrap transition-colors",
        active ? "border-brand bg-brand text-brand-fg" : dashed ? "border-dashed border-border-strong text-muted hover:text-text" : "border-border bg-surface text-text hover:bg-surface-2",
      )}
    >
      {children}
    </button>
  );
}
