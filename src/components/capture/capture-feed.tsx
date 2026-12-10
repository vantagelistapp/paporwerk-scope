"use client";

import Link from "next/link";
import { useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  ArrowRight,
  CircleHelp,
  CloudOff,
  FileAudio,
  Keyboard,
  Loader2,
  MapPin,
  Mic,
  Pencil,
  RotateCcw,
  Sparkles,
  Trash2,
  Upload,
} from "lucide-react";
import { Badge, Button, Textarea } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import { TRADE_LABELS, UNIT_LABELS, isKnownUnit, type Trade } from "@/lib/contracts/domain";
import type { CaptureFeedEntry, FeedScopeItem } from "@/server/services/transcripts";
import type { QueueItemSummary } from "@/lib/offline/queue";
import { AudioPlayer } from "./audio-player";
import { useDraft } from "./drafts";
import {
  deleteCaptureAction,
  editTranscriptAction,
  provideRecordingTextAction,
  retryProcessingAction,
  transcribeRecordingAction,
} from "@/app/app/projects/[id]/capture/actions";

const timeFmt = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit" });
const dayFmt = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" });
function when(d: Date) {
  const now = new Date();
  return d.toDateString() === now.toDateString() ? timeFmt.format(d) : `${dayFmt.format(d)}, ${timeFmt.format(d)}`;
}

const PROVIDER_LABEL: Record<string, string> = {
  browser_speech: "Live transcript",
  manual: "Typed",
  openai: "Server transcript",
};

const QTY_TONE: Record<string, "success" | "warning" | "danger" | "neutral"> = {
  confirmed: "success",
  approximate: "warning",
  needs_verification: "warning",
  missing: "danger",
};
const QTY_LABEL: Record<string, string> = {
  confirmed: "Confirmed",
  approximate: "Approximate",
  needs_verification: "Verify",
  missing: "Qty missing",
};

function qtyText(it: FeedScopeItem) {
  if (!it.quantity) return null;
  const n = it.quantity.replace(/\.?0+$/, "");
  const unit = it.unit ? (isKnownUnit(it.unit) ? UNIT_LABELS[it.unit].short : it.unit) : "";
  return `${n} ${unit}`.trim();
}

export interface FeedProps {
  projectId: string;
  entries: CaptureFeedEntry[];
  queued: QueueItemSummary[];
  canEdit: boolean;
  serverTranscription: boolean;
  speechSupported: boolean;
  focusRecordingId: string | null;
  onRetryQueued: (id: string) => void;
  onDiscardQueued: (id: string) => void;
}

export function CaptureFeed({ projectId, entries, queued, canEdit, serverTranscription, speechSupported, focusRecordingId, onRetryQueued, onDiscardQueued }: FeedProps) {
  if (!entries.length && !queued.length) {
    return (
      <div className="rounded-2xl border border-dashed border-border-strong px-5 py-10 text-center">
        <Mic className="mx-auto mb-2 size-7 text-brand" />
        <p className="font-medium">Nothing captured yet</p>
        <p className="mx-auto mt-1 max-w-xs text-sm text-muted">Pick the area you’re in, then tap Dictate Work and describe what you see and what needs to be done.</p>
      </div>
    );
  }
  return (
    <ul className="space-y-3">
      {queued.map((q) => (
        <QueuedCard key={q.id} q={q} onRetry={() => onRetryQueued(q.id)} onDiscard={() => onDiscardQueued(q.id)} />
      ))}
      {entries.map((e) => (
        <EntryCard
          key={e.key}
          projectId={projectId}
          e={e}
          canEdit={canEdit}
          serverTranscription={serverTranscription}
          speechSupported={speechSupported}
          focus={!!focusRecordingId && e.recording?.id === focusRecordingId}
        />
      ))}
    </ul>
  );
}

function QueuedCard({ q, onRetry, onDiscard }: { q: QueueItemSummary; onRetry: () => void; onDiscard: () => void }) {
  const isNote = q.kind === "note";
  const rejected = q.status === "rejected";
  return (
    <li className={cn("rounded-2xl border bg-surface p-4 shadow-card", rejected ? "border-danger/40" : "border-border")}>
      <div className="flex items-start gap-3">
        <div className={cn("mt-0.5 inline-flex size-9 shrink-0 items-center justify-center rounded-full", rejected ? "bg-danger-soft text-danger" : "bg-warning-soft text-warning")}>
          {q.sending ? <Loader2 className="size-4 animate-spin" /> : rejected ? <AlertTriangle className="size-4" /> : <CloudOff className="size-4" />}
        </div>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium">
            {isNote ? "Typed note" : q.kind === "photo" ? "Photo" : q.kind === "measurement" ? "Measurement" : "Voice capture"} · {q.sending ? "uploading…" : rejected ? "couldn’t upload" : "waiting to sync"}
          </p>
          {isNote && q.fields.text ? <p className="mt-1 line-clamp-3 text-[15px] text-text">{q.fields.text}</p> : null}
          {q.kind === "measurement" && q.fields.preview ? <p className="mt-1 text-[15px] text-text tabular">{q.fields.preview}</p> : null}
          {!isNote && q.fields.browserTranscript ? <p className="mt-1 line-clamp-3 text-[15px] text-text">{q.fields.browserTranscript}</p> : null}
          <p className={cn("mt-1 text-xs", rejected ? "text-danger" : "text-muted")}>
            {q.lastError ?? "Saved on this device. It uploads automatically when you’re back online."}
          </p>
          {rejected ? (
            <div className="mt-2 flex gap-2">
              <Button size="sm" variant="secondary" onClick={onRetry}>
                <RotateCcw className="size-4" /> Retry
              </Button>
              <Button size="sm" variant="ghost" className="text-danger" onClick={onDiscard}>
                Discard
              </Button>
            </div>
          ) : null}
        </div>
      </div>
    </li>
  );
}

function EntryCard({ projectId, e, canEdit: canEditProject, serverTranscription, speechSupported, focus }: { projectId: string; e: CaptureFeedEntry; canEdit: boolean; serverTranscription: boolean; speechSupported: boolean; focus: boolean }) {
  // Field techs may only edit/delete their own captures (the server enforces it too).
  const canEdit = canEditProject && e.canModify;
  const router = useRouter();
  const [pending, start] = useTransition();
  const [err, setErr] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const Icon = e.kind === "note" ? Keyboard : e.kind === "upload" ? Upload : Mic;
  const t = e.transcript;

  const run = (fn: () => Promise<{ ok: boolean; error?: string; data?: unknown }>) =>
    start(async () => {
      setErr(null);
      const r = await fn();
      if (!r.ok) setErr(r.error ?? "Something went wrong");
      router.refresh();
    });

  return (
    <li className="rounded-2xl border border-border bg-surface shadow-card">
      <div className="flex items-center gap-2 px-4 pt-3">
        <span className="inline-flex size-8 items-center justify-center rounded-full bg-surface-2 text-muted">
          <Icon className="size-4" />
        </span>
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-0.5 text-sm">
          <span className="text-muted">{when(new Date(e.at))}</span>
          {e.areaName ? (
            <span className="inline-flex items-center gap-1 font-medium text-text">
              <MapPin className="size-3.5 text-subtle" />
              {e.areaName}
            </span>
          ) : null}
          {t ? <span className="text-xs text-subtle">{PROVIDER_LABEL[t.provider] ?? t.provider}</span> : null}
          {t?.edited ? <Badge tone="info">Edited</Badge> : null}
        </div>
        {canEdit ? (
          confirmDelete ? (
            <div className="flex items-center gap-1">
              <Button size="sm" variant="danger" disabled={pending} onClick={() => run(() => deleteCaptureAction(projectId, { recordingId: e.recording?.id, transcriptId: t?.id }))}>
                Delete
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setConfirmDelete(false)}>
                Keep
              </Button>
            </div>
          ) : (
            <button type="button" aria-label="Delete capture" onClick={() => setConfirmDelete(true)} className="inline-flex size-11 items-center justify-center rounded-xl text-subtle hover:bg-surface-2 hover:text-danger">
              <Trash2 className="size-4" />
            </button>
          )
        ) : null}
      </div>
      {confirmDelete ? <p className="px-4 pt-1 text-xs text-muted">Deletes the {e.recording ? "audio and transcript" : "note"}. Scope items already created stay in the Scope tab.</p> : null}

      <div className="space-y-3 px-4 pb-4 pt-3">
        {e.recording ? <AudioPlayer src={e.recording.playbackUrl} durationMs={e.recording.durationMs} /> : null}

        {t ? (
          <TranscriptBlock projectId={projectId} t={t} canEdit={canEdit} pending={pending} onSave={(text) => run(() => editTranscriptAction(projectId, t.id, text))} />
        ) : e.recording ? (
          <NeedsText
            projectId={projectId}
            recordingId={e.recording.id}
            status={e.recording.status}
            canEdit={canEdit}
            serverTranscription={serverTranscription}
            speechSupported={speechSupported}
            focus={focus}
            pending={pending}
            onSave={(text) => run(() => provideRecordingTextAction(projectId, e.recording!.id, text))}
            onTranscribe={() => run(() => transcribeRecordingAction(projectId, e.recording!.id))}
          />
        ) : null}

        {t ? <Processing projectId={projectId} e={e} canEdit={canEdit} pending={pending} onRetry={() => run(() => retryProcessingAction(projectId, t.id))} /> : null}
        {err ? (
          <p role="alert" className="text-sm text-danger">
            {err}
          </p>
        ) : null}
      </div>
    </li>
  );
}

function TranscriptBlock({ t, canEdit, pending, onSave }: { projectId: string; t: NonNullable<CaptureFeedEntry["transcript"]>; canEdit: boolean; pending: boolean; onSave: (text: string) => void }) {
  const [editing, setEditing] = useState(false);
  const [showOriginal, setShowOriginal] = useState(false);
  const [draft, setDraft, clearDraft] = useDraft(`transcript:${t.id}`, t.text);

  if (editing) {
    return (
      <form
        onSubmit={(ev) => {
          ev.preventDefault();
          if (!draft.trim()) return;
          onSave(draft);
          clearDraft();
          setEditing(false);
        }}
        className="space-y-2"
      >
        <Textarea value={draft} onChange={(ev) => setDraft(ev.target.value)} rows={5} autoFocus aria-label="Edit transcript" />
        <p className="text-xs text-muted">Saving keeps the original wording on record and re-runs scope processing for this capture.</p>
        <div className="flex gap-2">
          <Button type="submit" disabled={pending || !draft.trim()}>
            {pending ? <Loader2 className="size-4 animate-spin" /> : null} Save & reprocess
          </Button>
          <Button type="button" variant="ghost" onClick={() => setEditing(false)}>
            Cancel
          </Button>
        </div>
      </form>
    );
  }
  return (
    <div>
      <button
        type="button"
        disabled={!canEdit}
        onClick={() => setEditing(true)}
        className="group block w-full rounded-xl bg-surface-2/60 px-3 py-2.5 text-left text-[15px] leading-relaxed text-text enabled:hover:bg-surface-2"
      >
        {showOriginal ? t.originalText : t.text}
        {canEdit ? (
          <span className="ml-1.5 inline-flex translate-y-0.5 items-center text-subtle group-hover:text-muted">
            <Pencil className="size-3.5" />
            <span className="sr-only">Edit transcript</span>
          </span>
        ) : null}
      </button>
      {t.edited ? (
        <button type="button" onClick={() => setShowOriginal((v) => !v)} className="mt-1 h-8 text-xs font-medium text-muted underline-offset-2 hover:underline">
          {showOriginal ? "Show edited text" : "Show original wording"}
        </button>
      ) : null}
    </div>
  );
}

function NeedsText({
  recordingId,
  status,
  canEdit,
  serverTranscription,
  speechSupported,
  focus,
  pending,
  onSave,
  onTranscribe,
}: {
  projectId: string;
  recordingId: string;
  status: string;
  canEdit: boolean;
  serverTranscription: boolean;
  speechSupported: boolean;
  focus: boolean;
  pending: boolean;
  onSave: (text: string) => void;
  onTranscribe: () => void;
}) {
  const [text, setText, clear] = useDraft(`recording:${recordingId}`);
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (focus) {
      ref.current?.scrollIntoView({ behavior: "smooth", block: "center" });
      ref.current?.focus({ preventScroll: true });
    }
  }, [focus]);

  const why =
    status === "transcribing"
      ? "Transcribing on the server…"
      : status === "failed" && serverTranscription
        ? "Server transcription didn’t work for this recording. The audio is saved."
        : serverTranscription
          ? "This recording hasn’t been transcribed yet. The audio is saved."
          : speechSupported
            ? "No words were picked up by live transcription. The audio is saved — type what you said to turn it into scope items."
            : "This browser doesn’t offer live transcription and server transcription isn’t set up, so the audio is saved but not transcribed. Type what you said to turn it into scope items.";

  if (!canEdit) return <p className="text-sm text-muted">Not transcribed.</p>;
  return (
    <form
      className="space-y-2 rounded-xl border border-warning/30 bg-warning-soft/40 p-3"
      onSubmit={(ev) => {
        ev.preventDefault();
        if (!text.trim()) return;
        onSave(text);
        clear();
      }}
    >
      <p className="flex gap-2 text-sm text-text">
        <FileAudio className="mt-0.5 size-4 shrink-0 text-warning" />
        {why}
      </p>
      <Textarea ref={ref} value={text} onChange={(ev) => setText(ev.target.value)} rows={3} placeholder="Type or dictate (keyboard mic) what you said" aria-label="What you said in this recording" />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={pending || !text.trim()}>
          {pending ? <Loader2 className="size-4 animate-spin" /> : null} Save text
        </Button>
        {serverTranscription ? (
          <Button type="button" variant="secondary" disabled={pending || status === "transcribing"} onClick={onTranscribe}>
            <Sparkles className="size-4" /> Transcribe on server
          </Button>
        ) : null}
      </div>
    </form>
  );
}

function Processing({ projectId, e, canEdit, pending, onRetry }: { projectId: string; e: CaptureFeedEntry; canEdit: boolean; pending: boolean; onRetry: () => void }) {
  const t = e.transcript!;
  if (t.processingStatus === "failed") {
    return (
      <div className="flex flex-wrap items-center gap-3 rounded-xl border border-danger/30 bg-danger-soft/50 px-3 py-2.5">
        <AlertTriangle className="size-4 shrink-0 text-danger" />
        <p className="min-w-0 flex-1 text-sm text-text">{t.processingError ?? "Processing failed"} </p>
        {canEdit ? (
          <Button size="md" variant="secondary" onClick={onRetry} disabled={pending}>
            {pending ? <Loader2 className="size-4 animate-spin" /> : <RotateCcw className="size-4" />} Retry
          </Button>
        ) : null}
      </div>
    );
  }
  if (t.processingStatus !== "done") {
    return (
      <div className="flex flex-wrap items-center gap-3 text-sm text-muted">
        {pending ? <Loader2 className="size-4 animate-spin" /> : null}
        <span className="flex-1">Not processed into scope items yet.</span>
        {canEdit && !pending ? (
          <Button size="md" variant="secondary" onClick={onRetry}>
            Process now
          </Button>
        ) : null}
      </div>
    );
  }
  if (!e.items.length) {
    return (
      <p className="text-sm text-muted">
        {e.observationCount ? `Saved as ${e.observationCount} observation${e.observationCount === 1 ? "" : "s"} — no work items found.` : "No work items found in this capture."}
        {e.questions.length ? null : " Edit the transcript to add detail."}
      </p>
    );
  }
  return (
    <div className="space-y-2">
      <ul className="divide-y divide-border overflow-hidden rounded-xl border border-border">
        {e.items.map((it) => {
          const q = qtyText(it);
          return (
            <li key={it.id} className="px-3 py-2.5">
              <div className="flex flex-wrap items-center gap-1.5">
                <Badge tone="brand">{TRADE_LABELS[it.trade as Trade] ?? it.trade}</Badge>
                {it.locationLabel && it.locationLabel !== e.areaName ? <Badge>{it.locationLabel}</Badge> : null}
                {q ? (
                  <Badge tone={QTY_TONE[it.quantityStatus] ?? "neutral"}>
                    {q} · {QTY_LABEL[it.quantityStatus] ?? it.quantityStatus}
                  </Badge>
                ) : (
                  <Badge tone={QTY_TONE[it.quantityStatus] ?? "neutral"}>{QTY_LABEL[it.quantityStatus] ?? it.quantityStatus}</Badge>
                )}
                {it.needsReview ? <Badge tone="warning">Review</Badge> : null}
              </div>
              <p className="mt-1 text-[15px] text-text">{it.proposedAction}</p>
              {it.reviewFlags.length ? (
                <ul className="mt-1 space-y-0.5">
                  {it.reviewFlags.map((f, i) => (
                    <li key={i} className="flex gap-1.5 text-xs text-warning">
                      <AlertTriangle className="mt-px size-3.5 shrink-0" />
                      {f.message}
                    </li>
                  ))}
                </ul>
              ) : null}
            </li>
          );
        })}
      </ul>
      {e.questions.length ? (
        <div className="rounded-xl bg-info-soft px-3 py-2.5">
          <p className="mb-1 text-xs font-semibold tracking-wide text-info uppercase">To clarify</p>
          <ul className="space-y-1">
            {e.questions.map((q) => (
              <li key={q} className="flex gap-1.5 text-sm text-text">
                <CircleHelp className="mt-0.5 size-4 shrink-0 text-info" />
                {q}
              </li>
            ))}
          </ul>
          <p className="mt-1.5 text-xs text-muted">Answer by recording another note, or edit the transcript.</p>
        </div>
      ) : null}
      <Link href={`/app/projects/${projectId}/scope`} className="inline-flex h-11 items-center gap-1 text-sm font-medium text-brand">
        Review in Scope <ArrowRight className="size-4" />
      </Link>
    </div>
  );
}
