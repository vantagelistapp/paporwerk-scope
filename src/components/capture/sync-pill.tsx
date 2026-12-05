"use client";

import { CloudOff, Loader2, RefreshCw, TriangleAlert } from "lucide-react";
import { cn } from "@/components/ui/cn";

/** Small status pill: "N waiting to sync", offline state, and rejected uploads. */
export function SyncPill({
  pending,
  rejected,
  online,
  flushing,
  onFlush,
  onShowRejected,
  className,
}: {
  pending: number;
  rejected: number;
  online: boolean;
  flushing: boolean;
  onFlush: () => void;
  onShowRejected?: () => void;
  className?: string;
}) {
  if (!pending && !rejected && online) return null;
  return (
    <div className={cn("flex flex-wrap items-center gap-2", className)} aria-live="polite">
      {!online ? (
        <span className="inline-flex h-8 items-center gap-1.5 rounded-full bg-surface-2 px-3 text-xs font-medium text-muted">
          <CloudOff className="size-3.5" /> Offline — captures are saved on this device
        </span>
      ) : null}
      {pending ? (
        <button
          type="button"
          onClick={onFlush}
          disabled={!online || flushing}
          className="inline-flex h-8 items-center gap-1.5 rounded-full bg-warning-soft px-3 text-xs font-medium text-warning disabled:opacity-90"
        >
          {flushing ? <Loader2 className="size-3.5 animate-spin" /> : <RefreshCw className="size-3.5" />}
          {pending} waiting to sync
        </button>
      ) : null}
      {rejected ? (
        <button type="button" onClick={onShowRejected} className="inline-flex h-8 items-center gap-1.5 rounded-full bg-danger-soft px-3 text-xs font-medium text-danger">
          <TriangleAlert className="size-3.5" /> {rejected} couldn’t upload
        </button>
      ) : null}
    </div>
  );
}
