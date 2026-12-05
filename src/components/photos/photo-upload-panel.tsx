"use client";

import { useCallback, useState } from "react";
import { useRouter } from "next/navigation";
import { PHOTO_PHASES, type PhotoPhase } from "@/lib/contracts/domain";
import { Card, CardBody, Select } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import { PhotoCaptureButton } from "./photo-capture-button";
import { PHASE_LABELS } from "./photo-labels";

/** Upload card on the Photos tab: choose area + phase once, then shoot or pick many photos. */
export function PhotoUploadPanel({ projectId, areas, defaultAreaId }: { projectId: string; areas: { id: string; name: string }[]; defaultAreaId?: string | null }) {
  const router = useRouter();
  const [areaId, setAreaId] = useState<string>(defaultAreaId ?? "");
  const [phase, setPhase] = useState<PhotoPhase>("general");
  const onUploaded = useCallback(() => router.refresh(), [router]);
  return (
    <Card>
      <CardBody className="space-y-3">
        <div className="grid gap-3 sm:grid-cols-[1fr_auto] sm:items-end">
          <div>
            <label htmlFor="upload-area" className="mb-1.5 block text-sm font-medium text-text">Area for new photos</label>
            <Select id="upload-area" value={areaId} onChange={(e) => setAreaId(e.target.value)}>
              <option value="">No area (assign later)</option>
              {areas.map((a) => (
                <option key={a.id} value={a.id}>{a.name}</option>
              ))}
            </Select>
          </div>
          <div role="radiogroup" aria-label="Phase for new photos" className="flex rounded-xl border border-border bg-surface-2 p-1">
            {PHOTO_PHASES.map((p) => (
              <button
                key={p}
                type="button"
                role="radio"
                aria-checked={phase === p}
                onClick={() => setPhase(p)}
                className={cn("h-10 flex-1 rounded-lg px-3 text-sm font-medium transition-colors sm:flex-none", phase === p ? "bg-surface text-text shadow-card" : "text-muted hover:text-text")}
              >
                {PHASE_LABELS[p]}
              </button>
            ))}
          </div>
        </div>
        <PhotoCaptureButton projectId={projectId} areaId={areaId || null} phase={phase} compact onUploaded={onUploaded} />
      </CardBody>
    </Card>
  );
}
