"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Camera, CheckCircle2, CloudOff, Copy, ImagePlus, Loader2, PenLine, TriangleAlert, X } from "lucide-react";
import { cn } from "@/components/ui/cn";
import { buttonClass } from "@/components/ui/button";
import { newClientId, uploadPhoto, type PhotoUploadResult } from "./upload-client";

export interface PhotoCaptureButtonProps {
  projectId: string;
  areaId?: string | null;
  walkthroughId?: string | null;
  observationId?: string | null;
  /** Optional phase for photos captured here (before | during | after | general). */
  phase?: string | null;
  className?: string;
  /** Compact = single row of buttons (used inside dense screens). */
  compact?: boolean;
  onUploaded?: (photoIds: string[]) => void;
}

interface Item {
  key: string;
  name: string;
  preview: string | null;
  progress: number;
  state: "uploading" | "done" | "queued" | "error";
  message?: string;
  duplicate?: "exact" | "near" | null;
  photoId?: string;
}

const CONCURRENCY = 2;

/**
 * Large "Take photo" button for field capture, with a secondary "Choose from library".
 * Each file uploads independently with progress; offline/network failures go to the
 * offline queue and are reported honestly ("Saved — will upload when online").
 */
export function PhotoCaptureButton({ projectId, areaId, walkthroughId, observationId, phase, className, compact, onUploaded }: PhotoCaptureButtonProps) {
  const cameraRef = useRef<HTMLInputElement>(null);
  const libraryRef = useRef<HTMLInputElement>(null);
  const [items, setItems] = useState<Item[]>([]);
  const previews = useRef<string[]>([]);

  useEffect(() => {
    const urls = previews.current;
    return () => urls.forEach((u) => URL.revokeObjectURL(u));
  }, []);

  const patch = useCallback((key: string, p: Partial<Item>) => setItems((xs) => xs.map((x) => (x.key === key ? { ...x, ...p } : x))), []);

  const handleFiles = useCallback(
    async (list: FileList | null) => {
      const files = Array.from(list ?? []).filter((f) => f.size > 0);
      if (!files.length) return;
      const batch = files.map((f) => {
        const key = newClientId();
        let preview: string | null = null;
        try {
          preview = URL.createObjectURL(f);
          previews.current.push(preview);
        } catch {
          preview = null;
        }
        return { key, file: f, item: { key, name: f.name || "Photo", preview, progress: 0, state: "uploading" as const } };
      });
      setItems((xs) => [...batch.map((b) => b.item), ...xs].slice(0, 30));

      const uploadedIds: string[] = [];
      let cursor = 0;
      const worker = async () => {
        while (cursor < batch.length) {
          const b = batch[cursor++];
          const r: PhotoUploadResult = await uploadPhoto(b.file, { projectId, areaId, walkthroughId, observationId, phase }, (p) => patch(b.key, { progress: p }), b.key);
          if (r.status === "uploaded") {
            uploadedIds.push(r.photo.id);
            patch(b.key, {
              state: "done",
              photoId: r.photo.id,
              progress: 1,
              duplicate: r.duplicate,
              message: r.duplicate === "exact" ? "Already in this project — kept the existing photo" : r.duplicate === "near" ? "Looks like a near-duplicate of another photo" : "Uploaded",
            });
          } else if (r.status === "queued") {
            patch(b.key, { state: "queued", message: "Saved on this device — will upload when back online" });
          } else {
            patch(b.key, { state: "error", message: r.error });
          }
        }
      };
      await Promise.all(Array.from({ length: Math.min(CONCURRENCY, batch.length) }, worker));
      if (uploadedIds.length) onUploaded?.(uploadedIds);
    },
    [projectId, areaId, walkthroughId, observationId, phase, onUploaded, patch],
  );

  const active = items.filter((i) => i.state === "uploading").length;

  return (
    <div className={cn("space-y-3", className)}>
      <div className={cn("flex gap-2", compact ? "flex-row" : "flex-col sm:flex-row")}>
        <button type="button" onClick={() => cameraRef.current?.click()} className={buttonClass("primary", compact ? "lg" : "xl", "flex-1")} aria-label="Take photo">
          <Camera className="size-5" aria-hidden />
          Take photo
        </button>
        <button type="button" onClick={() => libraryRef.current?.click()} className={buttonClass("secondary", compact ? "lg" : "xl", compact ? "" : "sm:flex-none")}>
          <ImagePlus className="size-5" aria-hidden />
          {compact ? <span className="sr-only sm:not-sr-only">Library</span> : "Choose from library"}
        </button>
      </div>
      <input
        ref={cameraRef}
        type="file"
        accept="image/*"
        capture="environment"
        multiple
        className="sr-only"
        tabIndex={-1}
        aria-hidden
        onChange={(e) => {
          void handleFiles(e.currentTarget.files);
          e.currentTarget.value = "";
        }}
      />
      <input
        ref={libraryRef}
        type="file"
        accept="image/jpeg,image/png,image/webp,image/heic,image/heif,image/*"
        multiple
        className="sr-only"
        tabIndex={-1}
        aria-hidden
        onChange={(e) => {
          void handleFiles(e.currentTarget.files);
          e.currentTarget.value = "";
        }}
      />

      {items.length ? (
        <div className="rounded-2xl border border-border bg-surface p-2 shadow-card" aria-live="polite">
          <div className="flex items-center justify-between px-2 py-1">
            <p className="text-sm font-medium text-text">{active ? `Uploading ${active} photo${active === 1 ? "" : "s"}…` : "Photos"}</p>
            {!active ? (
              <button type="button" onClick={() => setItems([])} className="inline-flex size-9 items-center justify-center rounded-lg text-muted hover:bg-surface-2" aria-label="Dismiss upload status">
                <X className="size-4" />
              </button>
            ) : null}
          </div>
          <ul className="divide-y divide-border">
            {items.map((i) => (
              <li key={i.key} className="flex items-center gap-3 px-2 py-2">
                <div className="size-11 shrink-0 overflow-hidden rounded-lg bg-surface-2">
                  {i.preview ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={i.preview} alt="" className="size-full object-cover" />
                  ) : null}
                </div>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm text-text">{i.name}</p>
                  {i.state === "uploading" ? (
                    <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-surface-2" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(i.progress * 100)}>
                      <div className="h-full rounded-full bg-brand transition-[width]" style={{ width: `${Math.max(4, Math.round(i.progress * 100))}%` }} />
                    </div>
                  ) : (
                    <p className={cn("mt-0.5 text-xs", i.state === "error" ? "text-danger" : i.state === "queued" || i.duplicate ? "text-warning" : "text-muted")}>{i.message}</p>
                  )}
                </div>
                {i.state === "done" && i.photoId ? (
                  <Link href={`/app/projects/${projectId}/photos/${i.photoId}/annotate?from=photos`} className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg bg-surface-2 px-3 text-sm font-medium text-text hover:bg-surface-3" data-testid="upload-markup">
                    <PenLine className="size-4" /> Mark up
                  </Link>
                ) : null}
                <div className="shrink-0 text-muted [&>svg]:size-5">
                  {i.state === "uploading" ? (
                    <Loader2 className="animate-spin" aria-label="Uploading" />
                  ) : i.state === "queued" ? (
                    <CloudOff className="text-warning" aria-label="Queued" />
                  ) : i.state === "error" ? (
                    <TriangleAlert className="text-danger" aria-label="Failed" />
                  ) : i.duplicate ? (
                    <Copy className="text-warning" aria-label="Duplicate" />
                  ) : (
                    <CheckCircle2 className="text-success" aria-label="Uploaded" />
                  )}
                </div>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

export default PhotoCaptureButton;
