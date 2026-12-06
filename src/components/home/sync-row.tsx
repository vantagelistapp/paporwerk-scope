"use client";
import { CircleCheck, CloudUpload, TriangleAlert } from "lucide-react";
import { useUploadQueue } from "@/lib/offline/queue";
import { HomeRow } from "./home-row";

/** Uploads & Sync row: green check when this device's offline queue is empty, otherwise what's waiting. */
export function SyncRow() {
  const q = useUploadQueue();
  // Queued captures are shown on their project's capture screen; go there when they all belong to one project.
  const projects = new Set(q.items.map((i) => i.fields.projectId).filter(Boolean));
  const href = projects.size === 1 ? `/app/projects/${encodeURIComponent([...projects][0])}/capture` : "/app/capture";
  const waiting = q.pending;
  let meta;
  let tone = "";
  if (q.rejected > 0) {
    meta = <><TriangleAlert className="mr-1 size-4" aria-hidden />{q.rejected} need attention</>;
    tone = "text-danger";
  } else if (waiting > 0) {
    meta = q.online ? `${waiting} waiting` : `${waiting} waiting · offline`;
    tone = "text-warning";
  } else {
    meta = <><CircleCheck className="size-6 fill-success text-bg" aria-hidden /><span className="sr-only">All synced</span></>;
  }
  return <HomeRow href={href} icon={<CloudUpload />} label="Uploads & Sync" meta={meta} metaClassName={tone} />;
}
