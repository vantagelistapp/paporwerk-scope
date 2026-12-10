"use client";

import Link from "next/link";
import { useCallback, useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Calculator, Camera, Link2, Ruler, Trash2 } from "lucide-react";
import { Button, Select } from "@/components/ui";
import { qtyStr } from "@/lib/calc/decimal";
import { FORMULAS } from "@/lib/calc/measure";
import { inputLabel, isFormulaId } from "@/lib/calc/measure-apply";
import { MeasureSheet } from "@/components/pricing/measure-sheet";
import { unitShort } from "@/components/pricing/line-editor";
import type { ClientItem, ClientMeasurement } from "@/components/pricing/types";
import { applyCaptureMeasurementAction, deleteCaptureMeasurementAction } from "@/app/app/projects/[id]/capture/measure/actions";
import { useUploadQueue, type UploadResult } from "@/lib/offline/queue";
import { submitMeasurement, type MeasurementResponse } from "@/components/offline/measure-queue";
import { QueuedItemsList } from "@/components/offline/queued-items";
import { AreaChips, NoticeBar, useCaptureArea, useNotice, type AreaOpt } from "./capture-kit";
import { SyncPill } from "./sync-pill";

/**
 * Add Measurements: formula calculator (feet-inches etc.) from the pricing lane, tagged with the
 * current area, optionally applied to a scope item's quantity; recent measurements below.
 * New measurements go through the offline queue (POST /api/capture/measurement, idempotent per
 * clientId), so they're kept on the device and synced later when there's no connection.
 */
export function MeasureScreen({ projectId, areas: initialAreas, items, measurements, canEdit, canApply, ownOnlyUserId, initialItemId }: {
  projectId: string;
  areas: AreaOpt[];
  items: ClientItem[];
  measurements: ClientMeasurement[];
  canEdit: boolean;
  /** May apply measurements to scope items (scope.edit). Field techs only record measurements. */
  canApply: boolean;
  /** Set for field techs: they may only delete measurements they recorded. */
  ownOnlyUserId: string | null;
  initialItemId: string | null;
}) {
  const router = useRouter();
  const [notice, setNotice] = useNotice();
  const { areas, areaId, setAreaId, addArea } = useCaptureArea(projectId, initialAreas);
  const [itemId, setItemId] = useState<string>(canApply ? (initialItemId ?? "") : "");
  const canDelete = (m: ClientMeasurement) => canEdit && (!ownOnlyUserId || m.createdBy === ownOnlyUserId);
  const [open, setOpen] = useState(canEdit);
  const [sheetKey, setSheetKey] = useState(0);
  const [pending, start] = useTransition();
  const item = items.find((i) => i.id === itemId) ?? null;
  const itemName = (id: string | null) => items.find((i) => i.id === id)?.proposedAction ?? null;
  const areaName = (id: string | null) => areas.find((a) => a.id === id)?.name ?? null;
  const recent = [...measurements].reverse();

  const onQueueResult = useCallback((r: UploadResult) => { if (r.fields.projectId === projectId) router.refresh(); }, [projectId, router]);
  const queue = useUploadQueue({ onResult: onQueueResult });
  const queuedHere = useMemo(() => queue.items.filter((i) => i.kind === "measurement" && i.fields.projectId === projectId && !i.held), [queue.items, projectId]);

  const openSheet = () => {
    setSheetKey((k) => k + 1);
    setOpen(true);
  };

  return (
    <div className="space-y-5 pb-4">
      <div>
        <div className="mb-2 flex items-center justify-between gap-2">
          <p className="text-xs font-semibold tracking-wide text-muted uppercase">You’re in</p>
          <SyncPill
            pending={queue.pending}
            rejected={queue.rejected}
            held={queue.held}
            ready={queue.ready}
            online={queue.online}
            flushing={queue.flushing}
            onFlush={() => void queue.flush()}
            onShowRejected={() => document.getElementById("queued-items")?.scrollIntoView({ behavior: "smooth" })}
          />
        </div>
        <AreaChips projectId={projectId} areas={areas} areaId={areaId} onSelect={setAreaId} onAdded={addArea} canEdit={canEdit} />
      </div>

      {canEdit ? (
        <div className="space-y-3">
          {canApply ? <label className="block space-y-1.5">
            <span className="block text-sm font-medium text-text">Apply to scope item (optional)</span>
            <Select value={itemId} onChange={(e) => setItemId(e.target.value)}>
              <option value="">Don’t apply — just record it</option>
              {items.map((i) => (
                <option key={i.id} value={i.id}>
                  {i.proposedAction}
                  {i.locationLabel ? ` — ${i.locationLabel}` : ""}
                </option>
              ))}
            </Select>
          </label> : <p className="text-sm text-muted">Measurements are saved to this area. Your estimator applies them to scope items.</p>}
          <Button size="xl" className="w-full" onClick={openSheet}>
            <Calculator className="size-5" /> New measurement
          </Button>
        </div>
      ) : null}

      <NoticeBar notice={notice} />

      <QueuedItemsList
        items={queuedHere}
        title="Waiting to sync"
        onRetry={(id) => void queue.retry(id)}
        onDiscard={(id) => void queue.discard(id)}
      />

      <section aria-label="Recent measurements">
        <h2 className="mb-3 text-sm font-semibold tracking-wide text-muted uppercase">Recent measurements</h2>
        {recent.length ? (
          <ul className="divide-y divide-border overflow-hidden rounded-2xl border border-border bg-surface shadow-card">
            {recent.map((m) => {
              const head = isFormulaId(m.formula) ? FORMULAS[m.formula].label : m.label;
              const ins = m.inputs ? Object.entries(m.inputs).map(([k, v]) => `${inputLabel(k)} ${v}`).join(", ") : "";
              const applied = itemName(m.scopeItemId);
              return (
                <li key={m.id} className="flex items-center gap-3 px-4 py-3">
                  <Ruler className="size-5 shrink-0 text-muted" />
                  <div className="min-w-0 flex-1">
                    <p className="tabular font-semibold text-text">
                      {qtyStr(m.value)} {unitShort(m.unit)}
                      <span className="font-normal text-muted"> · {m.label !== head ? `${m.label} · ` : ""}{head}</span>
                    </p>
                    <p className="truncate text-xs text-subtle">
                      {[ins, m.rawText ? `typed ${m.rawText}` : null, areaName(m.areaId), m.status === "approximate" ? "approximate" : null].filter(Boolean).join(" · ")}
                    </p>
                    {m.photoId ? (
                      <Link href={`/app/projects/${projectId}/photos/${m.photoId}`} className="mt-0.5 inline-flex max-w-full items-center gap-1 truncate text-xs font-medium text-brand" data-testid="measurement-photo-link">
                        <Camera className="size-3.5 shrink-0" /> From photo markup
                      </Link>
                    ) : null}
                    {applied && m.scopeItemId ? (
                      <Link href={`/app/projects/${projectId}/scope/${m.scopeItemId}`} className="mt-0.5 inline-flex max-w-full items-center gap-1 truncate text-xs font-medium text-brand">
                        <Link2 className="size-3.5 shrink-0" /> {applied}
                      </Link>
                    ) : null}
                  </div>
                  {canDelete(m) ? (
                    <button
                      type="button"
                      aria-label="Delete measurement"
                      disabled={pending}
                      onClick={() =>
                        start(async () => {
                          const r = await deleteCaptureMeasurementAction(projectId, m.id);
                          if (!r.ok) setNotice({ tone: "err", text: r.error });
                          router.refresh();
                        })
                      }
                      className="flex size-11 items-center justify-center rounded-xl text-muted hover:bg-surface-2 hover:text-danger"
                    >
                      <Trash2 className="size-4" />
                    </button>
                  ) : null}
                </li>
              );
            })}
          </ul>
        ) : (
          <div className="rounded-2xl border border-dashed border-border-strong px-5 py-10 text-center">
            <Ruler className="mx-auto mb-2 size-7 text-subtle" />
            <p className="font-medium">No measurements yet</p>
            <p className="mx-auto mt-1 max-w-xs text-sm text-muted">Enter lengths like 12&apos;6&quot; — areas and quantities are calculated for you.</p>
          </div>
        )}
      </section>

      <MeasureSheet
        key={`${sheetKey}:${itemId}`}
        open={open}
        onClose={() => setOpen(false)}
        item={item}
        measurements={measurements}
        canEdit={canEdit}
        canDelete={canDelete}
        onCreate={async (input, applyTo) => {
          const out = await submitMeasurement({ projectId, input, areaId, applyTo, itemName: applyTo ? itemName(applyTo.itemId) : null });
          if (out.state === "rejected") {
            // The sheet shows the error inline; don't also keep the refused copy in the queue.
            if (out.queuedId) void queue.discard(out.queuedId);
            return { ok: false, error: out.error };
          }
          if (out.state === "queued") {
            setNotice({ tone: "warn", text: "Saved on this device — it will sync when you’re back online." });
            return { ok: true };
          }
          const b = out.body as MeasurementResponse;
          if (b.applySkipped) {
            setNotice({ tone: "ok", text: `Saved ${qtyStr(b.measurement.value)} ${unitShort(b.measurement.unit)} — your estimator will apply it to the scope item` });
            router.refresh();
            return { ok: true };
          }
          setNotice({ tone: "ok", text: b.item ? `Applied ${qtyStr(b.measurement.value)} ${unitShort(b.measurement.unit)} to “${b.item.proposedAction}”` : `Saved ${qtyStr(b.measurement.value)} ${unitShort(b.measurement.unit)}` });
          router.refresh();
          return { ok: true };
        }}
        onApply={async (measurementId, targetId, opts) => {
          const r = await applyCaptureMeasurementAction(projectId, measurementId, targetId, opts);
          if (!r.ok) return r;
          setNotice({ tone: "ok", text: `Applied to “${r.data.proposedAction}”` });
          router.refresh();
          return { ok: true };
        }}
        onDelete={async (measurementId) => {
          const r = await deleteCaptureMeasurementAction(projectId, measurementId);
          if (!r.ok) return r;
          router.refresh();
          return { ok: true };
        }}
      />
    </div>
  );
}
