"use client";
import { CircleCheck, CloudUpload, Loader2, TriangleAlert } from "lucide-react";
import { useUploadQueue } from "@/lib/offline/queue";
import { syncState } from "@/lib/offline/queue-logic";
import { HomeRow } from "./home-row";

/**
 * Uploads & Sync row: green check when this device's offline queue is empty for this account,
 * otherwise "N waiting" / "Syncing…" / "N need attention" (+ items held for another account).
 */
export function SyncRow() {
  const q = useUploadQueue();
  // Queued captures are shown on their project's capture screen; go there when they all belong to one project.
  const mine = q.items.filter((i) => !i.held);
  const projects = new Set(mine.map((i) => i.fields.projectId).filter(Boolean));
  const href = projects.size === 1 ? `/app/projects/${encodeURIComponent([...projects][0])}/capture` : "/offline/capture";
  const state = syncState(q);
  const heldNote = q.held ? ` · ${q.held} from another account` : "";
  let meta;
  let tone = "";
  if (state === "attention") {
    meta = <><TriangleAlert className="mr-1 size-4" aria-hidden />{q.rejected} need attention</>;
    tone = "text-danger";
  } else if (state === "syncing") {
    meta = <><Loader2 className="mr-1 size-4 animate-spin" aria-hidden />Syncing…</>;
    tone = "text-warning";
  } else if (state === "waiting" || state === "offline") {
    meta = `${q.pending} waiting${state === "offline" ? " · offline" : ""}${heldNote}`;
    tone = "text-warning";
  } else if (q.held) {
    meta = `${q.held} from another account`;
    tone = "text-muted";
  } else {
    meta = <><CircleCheck className="size-6 fill-success text-bg" aria-hidden /><span className="sr-only">All synced</span></>;
  }
  return <HomeRow href={href} icon={<CloudUpload />} label="Uploads & Sync" meta={meta} metaClassName={tone} />;
}
