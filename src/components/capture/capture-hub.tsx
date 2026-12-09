"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Camera, ChevronRight, ClipboardPlus, FileAudio, Keyboard, Loader2, Mic, Ruler, type LucideIcon } from "lucide-react";
import { Button, Textarea } from "@/components/ui";
import { useUploadQueue, type SendOutcome, type UploadResult } from "@/lib/offline/queue";
import type { CaptureFeedEntry } from "@/server/services/transcripts";
import type { AudioCaptureResponse } from "@/server/services/recordings";
import { speechRecognitionSupported } from "./use-speech";
import { useDraft } from "./drafts";
import { CaptureFeed } from "./capture-feed";
import { SyncPill } from "./sync-pill";
import {
  AreaChips, NoticeBar, WalkthroughSelect, captureHref, useCameraUpload, useCaptureArea, useCaptureSubmit, useNotice, type AreaOpt, type Notice, type WalkthroughOpt,
} from "./capture-kit";

export interface CaptureHubProps {
  projectId: string;
  areas: AreaOpt[];
  walkthroughs: WalkthroughOpt[];
  walkthroughId: string | null;
  walkthroughRequired: boolean;
  entries: CaptureFeedEntry[];
  canEdit: boolean;
  serverTranscription: boolean;
  maxUploadMb: number;
  /** Where "Add Item Manually" goes. */
  manualItemHref: string;
}

/** Human summary of an audio/note upload outcome. */
export function outcomeNotice(kind: "audio" | "note", out: SendOutcome): Notice {
  if (out.state === "queued") return { tone: "warn", text: "Saved on this device — it will sync when you’re back online." };
  if (out.state !== "sent") return { tone: "err", text: out.error };
  const b = (out.body ?? {}) as AudioCaptureResponse;
  if (b.needsText) return { tone: "warn", text: b.transcriptionError ? `Audio saved. ${b.transcriptionError}` : "Audio saved. Type what you said in the capture below to turn it into scope items." };
  if (b.processingError) return { tone: "warn", text: "Saved — processing failed. You can retry below." };
  const n = b.extraction?.scopeItemIds.length ?? 0;
  return { tone: "ok", text: n ? `Saved · ${n} scope item${n === 1 ? "" : "s"} drafted` : kind === "note" ? "Note saved" : "Recording saved" };
}

export function CaptureHub(props: CaptureHubProps) {
  const { projectId, walkthroughId, canEdit, serverTranscription } = props;
  const router = useRouter();
  const [notice, setNotice] = useNotice();
  const { areas, areaId, setAreaId, addArea } = useCaptureArea(projectId, props.areas);
  const [focusRecordingId, setFocusRecordingId] = useState<string | null>(null);
  const [speechSupported, setSpeechSupported] = useState(false);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setSpeechSupported(speechRecognitionSupported());
  }, []);

  const onQueueResult = useCallback((r: UploadResult) => { if (r.fields.projectId === projectId) router.refresh(); }, [projectId, router]);
  const queue = useUploadQueue({ onResult: onQueueResult });
  const queuedHere = useMemo(() => queue.items.filter((i) => i.fields.projectId === projectId && !i.held), [queue.items, projectId]);

  const submit = useCaptureSubmit(projectId, walkthroughId);
  const handleOutcome = useCallback(
    (kind: "audio" | "note", out: SendOutcome) => {
      setNotice(outcomeNotice(kind, out));
      if (out.state === "sent") {
        const b = (out.body ?? {}) as AudioCaptureResponse;
        if (b.needsText) setFocusRecordingId(b.recordingId);
        router.refresh();
      }
    },
    [router, setNotice],
  );

  const camera = useCameraUpload({ projectId, areaId, walkthroughId, onNotice: setNotice, onUploaded: () => router.refresh() });

  /* typed note */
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
    handleOutcome("note", out);
    if (out.state !== "rejected") {
      clearNote();
      setNoteOpen(false);
    }
  };

  /* audio file upload */
  const fileRef = useRef<HTMLInputElement>(null);
  const onFiles = async (files: FileList | null) => {
    for (const f of Array.from(files ?? [])) {
      if (f.size > props.maxUploadMb * 1024 * 1024) {
        setNotice({ tone: "err", text: `“${f.name}” is larger than ${props.maxUploadMb} MB.` });
        continue;
      }
      const fields: Record<string, string> = { mode: "upload", recordedAt: new Date(f.lastModified || Date.now()).toISOString() };
      if (areaId) fields.areaId = areaId;
      setNotice({ tone: "ok", text: `Uploading “${f.name}”…` });
      handleOutcome("audio", await submit("audio", fields, f, f.name || "audio"));
    }
  };

  const currentW = props.walkthroughs.find((w) => w.id === walkthroughId) ?? null;

  return (
    <div className="space-y-5 pb-4">
      {canEdit ? (
        <div className="space-y-3">
          <CaptureCard href={captureHref(projectId, "dictate", walkthroughId)} icon={Mic} title="Dictate Work" body="Speak your observations and required work" image="/photos/worker-tablet.jpg" />
          <CaptureCard
            onClick={camera.open}
            icon={camera.uploading ? Loader2 : Camera}
            spin={camera.uploading}
            title="Take Photos"
            image="/photos/drywall-room.jpg"
            body={camera.uploading ? "Uploading…" : "Capture conditions, issues and progress"}
          />
          {camera.input}
          <CaptureCard href={captureHref(projectId, "measure", walkthroughId)} icon={Ruler} title="Add Measurements" body="Record dimensions, areas and quantities" image="/photos/tape-measure.jpg" />
          <CaptureCard href={props.manualItemHref} icon={ClipboardPlus} title="Add Item Manually" body="Enter details, notes and specifications" image="/photos/pipes.jpg" />

          <div className="grid grid-cols-2 gap-2 pt-1">
            <Button variant="secondary" size="lg" onClick={() => setNoteOpen((v) => !v)}>
              <Keyboard className="size-5" /> Type a note
            </Button>
            <Button variant="secondary" size="lg" onClick={() => fileRef.current?.click()}>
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
              className="space-y-2 rounded-2xl border border-border bg-surface p-3"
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
        </div>
      ) : (
        <p className="rounded-2xl border border-border bg-surface px-4 py-3 text-sm text-muted">You have view-only access to this project. Ask an admin for member access to capture.</p>
      )}

      {/* Context: walkthrough + area */}
      <div className="space-y-3">
        <WalkthroughSelect
          projectId={projectId}
          walkthroughs={props.walkthroughs}
          walkthroughId={walkthroughId}
          required={props.walkthroughRequired}
          canEdit={canEdit}
          onError={(m) => setNotice({ tone: "err", text: m })}
        />
        <div>
          <div className="mb-2 flex items-center justify-between">
            <p className="text-xs font-semibold tracking-wide text-muted uppercase">You’re in</p>
            <SyncPill
              pending={queue.pending}
              rejected={queue.rejected}
              held={queue.held}
              ready={queue.ready}
              online={queue.online}
              flushing={queue.flushing}
              onFlush={() => void queue.flush()}
              onShowRejected={() => document.getElementById("capture-feed")?.scrollIntoView({ behavior: "smooth" })}
            />
          </div>
          <AreaChips projectId={projectId} areas={areas} areaId={areaId} onSelect={setAreaId} onAdded={addArea} canEdit={canEdit} />
        </div>
      </div>

      <NoticeBar notice={notice} />

      <section id="capture-feed" aria-label="Recent captures">
        <div className="mb-3 flex items-baseline justify-between">
          <h2 className="text-sm font-semibold tracking-wide text-muted uppercase">{currentW ? currentW.title : "Recent captures"}</h2>
          <span className="text-xs text-subtle">{props.entries.length ? `${props.entries.length} saved` : ""}</span>
        </div>
        <CaptureFeed
          projectId={projectId}
          entries={props.entries}
          queued={queuedHere}
          canEdit={canEdit}
          serverTranscription={serverTranscription}
          speechSupported={speechSupported}
          focusRecordingId={focusRecordingId}
          onRetryQueued={(id) => void queue.retry(id).then((o) => o && handleOutcome("audio", o))}
          onDiscardQueued={(id) => void queue.discard(id)}
        />
      </section>
    </div>
  );
}

/** Large mockup-style capture card: cyan outline icon, bold title, two-line description, chevron. */
function CaptureCard({ href, onClick, icon: Icon, spin, title, body, image }: { href?: string; onClick?: () => void; icon: LucideIcon; spin?: boolean; title: string; body: string; image?: string }) {
  const inner = (
    <>
      {image ? (
        <span aria-hidden className="absolute inset-y-0 right-0 w-[62%]">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={image} alt="" className="size-full object-cover" />
          <span className="absolute inset-0 bg-gradient-to-r from-surface via-surface/60 to-surface/0" />
        </span>
      ) : null}
      <span className="relative flex min-w-0 flex-1 flex-col gap-2">
        <Icon className={spin ? "size-9 animate-spin text-brand" : "size-9 text-brand"} strokeWidth={1.75} aria-hidden />
        <span className="text-xl font-bold tracking-tight text-text">{title}</span>
        <span className="line-clamp-2 max-w-[11rem] text-sm leading-snug text-text/80">{body}</span>
      </span>
      <ChevronRight className="relative size-6 shrink-0 self-end text-white drop-shadow" aria-hidden />
    </>
  );
  const cls =
    "relative flex min-h-32 w-full items-stretch bg-surface gap-3 overflow-hidden rounded-2xl border border-border p-4 text-left shadow-card transition-colors hover:border-brand/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none active:scale-[0.99]";
  return href ? (
    <Link href={href} className={cls}>
      {inner}
    </Link>
  ) : (
    <button type="button" onClick={onClick} className={cls}>
      {inner}
    </button>
  );
}
