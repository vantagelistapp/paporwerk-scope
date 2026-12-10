"use client";

import { CircleCheck, CloudOff, Loader2, RefreshCw, TriangleAlert, UserRound } from "lucide-react";
import { cn } from "@/components/ui/cn";
import { useUploadQueue } from "@/lib/offline/queue";
import { syncLabel, syncState } from "@/lib/offline/queue-logic";

/**
 * Calm, persistent sync status: "All synced" · "N waiting to sync" (tap to sync now) · "Syncing N…" ·
 * offline · "N couldn't upload" (tap to see them, with retry/discard) · items held for another account.
 */
export function SyncPill({
  pending,
  rejected,
  held = 0,
  online,
  flushing,
  ready = true,
  onFlush,
  onShowRejected,
  className,
}: {
  pending: number;
  rejected: number;
  held?: number;
  online: boolean;
  flushing: boolean;
  ready?: boolean;
  onFlush: () => void;
  onShowRejected?: () => void;
  className?: string;
}) {
  if (!ready) return null;
  const s = { pending, rejected, flushing, online };
  const state = syncState(s);
  const pill = "inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-xs font-medium";
  return (
    <div className={cn("flex flex-wrap items-center justify-end gap-2", className)} aria-live="polite" data-sync-state={state}>
      {!online && !pending && !rejected ? (
        <span className={cn(pill, "bg-surface-2 text-muted")}>
          <CloudOff className="size-3.5" /> Offline — captures save on this device
        </span>
      ) : null}
      {pending ? (
        <button type="button" onClick={onFlush} disabled={!online || flushing} className={cn(pill, "bg-warning-soft text-warning disabled:opacity-90")}>
          {flushing && online ? <Loader2 className="size-3.5 animate-spin" /> : online ? <RefreshCw className="size-3.5" /> : <CloudOff className="size-3.5" />}
          {syncLabel({ ...s, rejected: 0 })}
        </button>
      ) : null}
      {rejected ? (
        <button type="button" onClick={onShowRejected} className={cn(pill, "bg-danger-soft text-danger")}>
          <TriangleAlert className="size-3.5" /> {syncLabel({ ...s, pending: 0 })}
        </button>
      ) : null}
      {held ? (
        <span className={cn(pill, "bg-surface-2 text-muted")} title="Saved on this device by another account. They sync when that account signs in here.">
          <UserRound className="size-3.5" /> {held} from another account
        </span>
      ) : null}
      {online && !pending && !rejected ? (
        <span className={cn(pill, "bg-success-soft text-success")}>
          <CircleCheck className="size-3.5" /> All synced
        </span>
      ) : null}
    </div>
  );
}

/** Self-contained SyncPill bound to this device's upload queue (for capture screens). */
export function QueueSyncPill({ className, rejectedAnchor = "queued-items" }: { className?: string; rejectedAnchor?: string }) {
  const q = useUploadQueue();
  return (
    <SyncPill
      className={className}
      pending={q.pending}
      rejected={q.rejected}
      held={q.held}
      online={q.online}
      flushing={q.flushing}
      ready={q.ready}
      onFlush={() => void q.flush()}
      onShowRejected={() => document.getElementById(rejectedAnchor)?.scrollIntoView({ behavior: "smooth" })}
    />
  );
}
