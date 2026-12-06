"use client";

import Link from "next/link";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Calculator, Link2, Ruler, Trash2 } from "lucide-react";
import { Button, Select } from "@/components/ui";
import { qtyStr } from "@/lib/calc/decimal";
import { FORMULAS } from "@/lib/calc/measure";
import { inputLabel, isFormulaId } from "@/lib/calc/measure-apply";
import { MeasureSheet } from "@/components/pricing/measure-sheet";
import { unitShort } from "@/components/pricing/line-editor";
import type { ClientItem, ClientMeasurement } from "@/components/pricing/types";
import { applyCaptureMeasurementAction, createCaptureMeasurementAction, deleteCaptureMeasurementAction } from "@/app/app/projects/[id]/capture/measure/actions";
import { AreaChips, NoticeBar, useCaptureArea, useNotice, type AreaOpt } from "./capture-kit";

/**
 * Add Measurements: formula calculator (feet-inches etc.) from the pricing lane, tagged with the
 * current area, optionally applied to a scope item's quantity; recent measurements below.
 */
export function MeasureScreen({ projectId, areas: initialAreas, items, measurements, canEdit, initialItemId }: {
  projectId: string;
  areas: AreaOpt[];
  items: ClientItem[];
  measurements: ClientMeasurement[];
  canEdit: boolean;
  initialItemId: string | null;
}) {
  const router = useRouter();
  const [notice, setNotice] = useNotice();
  const { areas, areaId, setAreaId, addArea } = useCaptureArea(projectId, initialAreas);
  const [itemId, setItemId] = useState<string>(initialItemId ?? "");
  const [open, setOpen] = useState(canEdit);
  const [sheetKey, setSheetKey] = useState(0);
  const [pending, start] = useTransition();
  const item = items.find((i) => i.id === itemId) ?? null;
  const itemName = (id: string | null) => items.find((i) => i.id === id)?.proposedAction ?? null;
  const areaName = (id: string | null) => areas.find((a) => a.id === id)?.name ?? null;
  const recent = [...measurements].reverse();

  const openSheet = () => {
    setSheetKey((k) => k + 1);
    setOpen(true);
  };

  return (
    <div className="space-y-5 pb-4">
      <div>
        <p className="mb-2 text-xs font-semibold tracking-wide text-muted uppercase">You’re in</p>
        <AreaChips projectId={projectId} areas={areas} areaId={areaId} onSelect={setAreaId} onAdded={addArea} canEdit={canEdit} />
      </div>

      {canEdit ? (
        <div className="space-y-3">
          <label className="block space-y-1.5">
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
          </label>
          <Button size="xl" className="w-full" onClick={openSheet}>
            <Calculator className="size-5" /> New measurement
          </Button>
        </div>
      ) : null}

      <NoticeBar notice={notice} />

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
                      {[ins, areaName(m.areaId), m.status === "approximate" ? "approximate" : null].filter(Boolean).join(" · ")}
                    </p>
                    {applied && m.scopeItemId ? (
                      <Link href={`/app/projects/${projectId}/scope/${m.scopeItemId}`} className="mt-0.5 inline-flex max-w-full items-center gap-1 truncate text-xs font-medium text-brand">
                        <Link2 className="size-3.5 shrink-0" /> {applied}
                      </Link>
                    ) : null}
                  </div>
                  {canEdit ? (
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
        onCreate={async (input, applyTo) => {
          const r = await createCaptureMeasurementAction(projectId, input, areaId, applyTo);
          if (!r.ok) return r;
          setNotice({ tone: "ok", text: r.data.item ? `Applied ${qtyStr(r.data.measurement.value)} ${unitShort(r.data.measurement.unit)} to “${r.data.item.proposedAction}”` : `Saved ${qtyStr(r.data.measurement.value)} ${unitShort(r.data.measurement.unit)}` });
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
