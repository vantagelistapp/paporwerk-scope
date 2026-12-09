"use client";

import { Camera, CircleCheck, CloudOff, Keyboard, Loader2, Mic, RotateCcw, Ruler, TriangleAlert, UserRound, X, type LucideIcon } from "lucide-react";
import { Button } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import type { QueueItemSummary } from "@/lib/offline/queue";
import { KIND_LABEL, type UploadKind } from "@/lib/offline/queue-logic";

const ICON: Record<UploadKind, LucideIcon> = { audio: Mic, photo: Camera, note: Keyboard, measurement: Ruler };

export interface SyncedEntry {
  id: string;
  kind: UploadKind;
  detail: string;
}

/** Short description of a queued capture from its form fields (no blob access needed). */
export function queuedDetail(q: Pick<QueueItemSummary, "kind" | "fields" | "filename" | "size">): string {
  if (q.kind === "note") return q.fields.text ?? "";
  if (q.kind === "measurement") return q.fields.preview ?? "";
  if (q.kind === "audio") {
    const secs = Math.round(Number(q.fields.durationMs ?? 0) / 1000);
    const len = secs ? `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, "0")}` : "";
    return [len, q.fields.browserTranscript].filter(Boolean).join(" · ") || "Recording";
  }
  const kb = q.size ? `${Math.max(1, Math.round(q.size / 1024))} KB` : "";
  return [q.filename, kb].filter(Boolean).join(" · ");
}

/**
 * Per-item sync status list for this device's queue: waiting / uploading / couldn't upload (retry,
 * discard) / held for another account, plus items that synced during this visit.
 */
export function QueuedItemsList({
  items,
  synced = [],
  onRetry,
  onDiscard,
  allowDiscardPending = false,
  id = "queued-items",
  title = "On this device",
}: {
  items: QueueItemSummary[];
  synced?: SyncedEntry[];
  onRetry: (id: string) => void;
  onDiscard: (id: string) => void;
  allowDiscardPending?: boolean;
  id?: string;
  title?: string;
}) {
  if (!items.length && !synced.length) return null;
  return (
    <section id={id} aria-label={title}>
      <h2 className="mb-3 text-sm font-semibold tracking-wide text-muted uppercase">{title}</h2>
      <ul className="divide-y divide-border overflow-hidden rounded-2xl border border-border bg-surface shadow-card">
        {items.map((q) => {
          const Icon = ICON[q.kind] ?? CloudOff;
          const rejected = q.status === "rejected" && !q.held;
          const status = q.held
            ? "Saved by another account — syncs when they sign in here"
            : q.sending
              ? "Uploading…"
              : rejected
                ? (q.lastError ?? "Couldn’t upload")
                : q.lastError && q.lastError !== "No connection"
                  ? `Waiting to sync · ${q.lastError}`
                  : "Waiting to sync";
          return (
            <li key={q.id} className="flex items-start gap-3 px-4 py-3" data-queue-status={q.held ? "held" : q.sending ? "sending" : q.status}>
              <span className={cn("mt-0.5 inline-flex size-9 shrink-0 items-center justify-center rounded-full", rejected ? "bg-danger-soft text-danger" : q.held ? "bg-surface-2 text-muted" : "bg-warning-soft text-warning")}>
                {q.sending ? <Loader2 className="size-4 animate-spin" /> : rejected ? <TriangleAlert className="size-4" /> : q.held ? <UserRound className="size-4" /> : <Icon className="size-4" />}
              </span>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium text-text">{KIND_LABEL[q.kind] ?? "Capture"}</p>
                {q.held ? null : <p className="line-clamp-2 text-[15px] text-text/90 tabular">{queuedDetail(q)}</p>}
                <p className={cn("mt-0.5 text-xs", rejected ? "text-danger" : "text-muted")}>{status}</p>
                {rejected ? (
                  <div className="mt-2 flex gap-2">
                    <Button size="md" variant="secondary" onClick={() => onRetry(q.id)}>
                      <RotateCcw className="size-4" /> Retry
                    </Button>
                    <Button size="md" variant="ghost" className="text-danger" onClick={() => onDiscard(q.id)}>
                      Discard
                    </Button>
                  </div>
                ) : null}
              </div>
              {allowDiscardPending && !rejected && !q.held && !q.sending ? (
                <button
                  type="button"
                  aria-label="Remove from this device"
                  onClick={() => {
                    if (window.confirm("Remove this capture? It hasn’t synced yet and will be lost.")) onDiscard(q.id);
                  }}
                  className="-mr-2 flex size-11 shrink-0 items-center justify-center rounded-xl text-muted hover:bg-surface-2 hover:text-danger"
                >
                  <X className="size-4" />
                </button>
              ) : null}
            </li>
          );
        })}
        {synced.map((s) => {
          const Icon = ICON[s.kind] ?? CircleCheck;
          return (
            <li key={s.id} className="flex items-start gap-3 px-4 py-3" data-queue-status="synced">
              <span className="mt-0.5 inline-flex size-9 shrink-0 items-center justify-center rounded-full bg-success-soft text-success">
                <Icon className="size-4" />
              </span>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium text-text">{KIND_LABEL[s.kind]}</p>
                {s.detail ? <p className="line-clamp-2 text-[15px] text-text/90 tabular">{s.detail}</p> : null}
                <p className="mt-0.5 inline-flex items-center gap-1 text-xs text-success">
                  <CircleCheck className="size-3.5" /> Synced
                </p>
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
