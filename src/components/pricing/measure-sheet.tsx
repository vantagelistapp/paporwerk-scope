"use client";
import { useMemo, useState, useTransition } from "react";
import { Calculator, Trash2 } from "lucide-react";
import { Button, FormError } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import { qtyStr } from "@/lib/calc/decimal";
import { FORMULAS, evaluateFormula, type FormulaId } from "@/lib/calc/measure";
import { applyWasteAndRounding, inputLabel, isFormulaId } from "@/lib/calc/measure-apply";
import { PERCENT_RULE, QTY_RULE, checkDecimal } from "@/lib/calc/validate";
import { DecimalInput, Segmented } from "./fields";
import { Sheet } from "./sheet";
import { UnitPicker, unitShort } from "./line-editor";
import type { ClientItem, ClientMeasurement } from "./types";

export type MeasureInput =
  | { formula: FormulaId; inputs: Record<string, string>; label?: string; status: "confirmed" | "approximate" }
  | { value: string; unit: string; label?: string; status: "confirmed" | "approximate" };
export interface ApplyOpts { wastePct?: string; roundUpTo?: string }
type Res = { ok: true } | { ok: false; error: string };

const isLengthKey = (k: string) => !(k.endsWith("_in") || k.endsWith("_sf") || k.endsWith("_lf"));
const FORMULA_LIST = Object.entries(FORMULAS) as [FormulaId, (typeof FORMULAS)[FormulaId]][];

function describeMeasurement(m: ClientMeasurement) {
  const head = isFormulaId(m.formula) ? FORMULAS[m.formula].label : m.label;
  const ins = m.inputs ? Object.entries(m.inputs).map(([k, v]) => `${inputLabel(k)} ${v}`).join(", ") : "";
  return { head, ins };
}

/**
 * Measurement calculator: pick a formula (inputs accept 12'6", 150 in, 3.5 m…) or enter a
 * direct value, see the derived value live, optionally add waste / round up to purchase
 * units, then apply it to the scope item. The raw inputs are stored verbatim.
 */
export function MeasureSheet({
  open, onClose, item, measurements, onCreate, onApply, onDelete, canEdit, canDelete,
}: {
  open: boolean; onClose: () => void; item: ClientItem | null; measurements: ClientMeasurement[];
  onCreate: (input: MeasureInput, applyTo: { itemId: string; opts: ApplyOpts } | null) => Promise<Res>;
  onApply: (measurementId: string, itemId: string, opts: ApplyOpts) => Promise<Res>;
  onDelete: (measurementId: string) => Promise<Res>;
  canEdit: boolean;
  /** Per-measurement delete permission (field techs: only their own). Defaults to canEdit. */
  canDelete?: (m: ClientMeasurement) => boolean;
}) {
  const [mode, setMode] = useState<"formula" | "direct">("formula");
  const [formula, setFormula] = useState<FormulaId>("rect_area");
  const [inputs, setInputs] = useState<Record<string, string>>({});
  const [direct, setDirect] = useState({ value: "", unit: item?.unit ?? "" });
  const [label, setLabel] = useState("");
  const [approx, setApprox] = useState(false);
  const [waste, setWaste] = useState("");
  const [roundUp, setRoundUp] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const derived = useMemo((): { value: string; unit: string } | { error: string } | null => {
    if (mode === "direct") {
      if (!direct.value) return null;
      const e = checkDecimal(direct.value, { ...QTY_RULE, label: "Value" });
      if (e) return { error: e };
      if (!direct.unit.trim()) return { error: "Pick a unit" };
      return { value: direct.value, unit: direct.unit.trim().toLowerCase() };
    }
    const f = FORMULAS[formula];
    const required = f.inputs.filter((k) => !k.startsWith("openings"));
    if (required.some((k) => !inputs[k]?.trim())) return null;
    try {
      const r = evaluateFormula(formula, Object.fromEntries(Object.entries(inputs).filter(([k, v]) => (f.inputs as readonly string[]).includes(k) && v.trim()).map(([k, v]) => [k, v.trim()])));
      return { value: r.value.toString(), unit: r.unit };
    } catch (e) {
      return { error: e instanceof Error ? e.message.replace(/_/g, " ") : "Can't calculate" };
    }
  }, [mode, direct, formula, inputs]);

  const okDerived = derived && "value" in derived ? derived : null;
  const optsErr = checkDecimal(waste, { ...PERCENT_RULE, label: "Waste" }) ?? checkDecimal(roundUp, { ...QTY_RULE, label: "Round up" });
  const finalQty = okDerived && !optsErr ? applyWasteAndRounding(okDerived.value, { wastePct: waste, roundUpTo: roundUp }).toString() : null;
  const relevant = measurements.filter((m) => !item || m.scopeItemId === item.id || m.scopeItemId === null || (item.areaId && m.areaId === item.areaId));

  const input = (): MeasureInput | null => {
    if (!okDerived) return null;
    const status = approx ? "approximate" : "confirmed";
    return mode === "formula"
      ? { formula, inputs: Object.fromEntries(FORMULAS[formula].inputs.filter((k) => inputs[k]?.trim()).map((k) => [k, inputs[k].trim()])), label: label || undefined, status }
      : { value: direct.value, unit: direct.unit, label: label || undefined, status };
  };
  const run = (fn: () => Promise<Res>, close: boolean) =>
    start(async () => {
      setError(null);
      const r = await fn();
      if (!r.ok) setError(r.error);
      else if (close) onClose();
      else setInputs({});
    });

  return (
    <Sheet
      open={open}
      onClose={onClose}
      wide
      title={item ? <span className="flex items-center gap-2"><Calculator className="size-4 text-muted" /> Measure: {item.proposedAction}</span> : "Measurement calculator"}
      footer={
        canEdit ? (
          <div className="flex flex-col gap-2 sm:flex-row-reverse">
            {item ? (
              <Button size="lg" className="sm:flex-1" disabled={!okDerived || !!optsErr || pending} onClick={() => { const i = input(); if (i) run(() => onCreate(i, { itemId: item.id, opts: { wastePct: waste, roundUpTo: roundUp } }), true); }}>
                {pending ? "Applying…" : finalQty ? `Apply ${qtyStr(finalQty)} ${unitShort(okDerived!.unit)} to item` : "Apply to item"}
              </Button>
            ) : null}
            <Button variant="secondary" size="lg" className="sm:flex-1" disabled={!okDerived || pending} onClick={() => { const i = input(); if (i) run(() => onCreate(i, null), false); }}>
              Save measurement only
            </Button>
          </div>
        ) : null
      }
    >
      <div className="space-y-5">
        <FormError message={error} />
        <Segmented label="Measurement type" value={mode} onChange={setMode} options={[{ value: "formula", label: "Calculate" }, { value: "direct", label: "Enter value" }]} />

        {mode === "formula" ? (
          <div className="space-y-4">
            <div className="flex gap-2 overflow-x-auto pb-1 [scrollbar-width:none]">
              {FORMULA_LIST.map(([id, f]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setFormula(id)}
                  aria-pressed={formula === id}
                  className={cn("min-h-11 shrink-0 rounded-xl border px-3 text-sm font-medium", formula === id ? "border-brand bg-brand-soft text-brand" : "border-border bg-surface text-muted hover:text-text")}
                >
                  {f.label}
                </button>
              ))}
            </div>
            <div className="grid grid-cols-2 gap-3">
              {FORMULAS[formula].inputs.map((k) => (
                <label key={k} className="min-w-0 space-y-1">
                  <span className="block text-xs font-medium text-muted">{inputLabel(k)}{k.startsWith("openings") ? " (optional)" : ""}</span>
                  <input
                    value={inputs[k] ?? ""}
                    onChange={(e) => setInputs((s) => ({ ...s, [k]: e.target.value }))}
                    inputMode={isLengthKey(k) ? "text" : "decimal"}
                    autoComplete="off"
                    autoCapitalize="off"
                    placeholder={isLengthKey(k) ? `12'6"` : "0"}
                    className="tabular h-12 w-full rounded-xl border border-border bg-surface px-3 text-[16px] shadow-card focus:border-ring focus:outline-none"
                  />
                </label>
              ))}
            </div>
            <p className="text-xs text-subtle">Lengths accept feet-inches (12&apos;6&quot;, 12 ft 6 in), inches (150&quot;), or metric (3.5 m, 30 cm).</p>
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-3">
            <DecimalInput label="Value" value={direct.value} rule={{ ...QTY_RULE, label: "Value" }} onChange={(v) => setDirect((d) => ({ ...d, value: v }))} />
            <div className="min-w-0 space-y-1">
              <span className="block text-xs font-medium text-muted">Unit</span>
              <UnitPicker value={direct.unit} onChange={(v) => setDirect((d) => ({ ...d, unit: v }))} />
            </div>
          </div>
        )}

        <div className="grid grid-cols-2 gap-3">
          <label className="col-span-2 min-w-0 space-y-1 sm:col-span-1">
            <span className="block text-xs font-medium text-muted">Label (optional)</span>
            <input value={label} maxLength={160} onChange={(e) => setLabel(e.target.value)} placeholder="e.g. North wall" className="h-11 w-full rounded-xl border border-border bg-surface px-3 text-[16px] shadow-card focus:border-ring focus:outline-none" />
          </label>
          <label className="col-span-2 flex min-h-11 items-center gap-2.5 self-end text-sm sm:col-span-1">
            <input type="checkbox" checked={approx} onChange={(e) => setApprox(e.target.checked)} className="size-5 accent-[var(--brand)]" />
            Approximate (not measured precisely)
          </label>
        </div>

        <div className="rounded-2xl bg-surface-2 p-4">
          {derived && "error" in derived ? (
            <p className="text-sm text-danger">{derived.error}</p>
          ) : okDerived ? (
            <div className="space-y-1">
              <p className="text-xs text-muted">{mode === "formula" ? FORMULAS[formula].label : "Entered value"}</p>
              <p className="tabular text-2xl font-semibold">{qtyStr(okDerived.value)} <span className="text-base font-medium text-muted">{unitShort(okDerived.unit)}</span></p>
            </div>
          ) : (
            <p className="text-sm text-muted">Enter the dimensions to see the result.</p>
          )}
        </div>

        {item ? (
          <div className="space-y-2">
            <div className="grid grid-cols-2 gap-3">
              <DecimalInput label="Add waste to quantity" suffix="%" value={waste} rule={{ ...PERCENT_RULE, label: "Waste" }} onChange={setWaste} placeholder="0" />
              <DecimalInput label="Round up to multiples of" value={roundUp} rule={{ ...QTY_RULE, label: "Round up" }} onChange={setRoundUp} placeholder="e.g. 32 (box)" />
            </div>
            <p className="text-xs text-subtle">Pricing already adds the material waste % to cost. Add waste here only if the quantity itself should include it (e.g. ordering).</p>
            {finalQty && okDerived && finalQty !== okDerived.value ? (
              <p className="tabular text-sm">Quantity to apply: <strong>{qtyStr(finalQty)} {unitShort(okDerived.unit)}</strong></p>
            ) : null}
          </div>
        ) : null}

        {relevant.length > 0 ? (
          <div className="space-y-2">
            <h3 className="text-xs font-semibold tracking-wide text-muted uppercase">Saved measurements</h3>
            <ul className="divide-y divide-border rounded-2xl border border-border">
              {relevant.map((m) => {
                const d = describeMeasurement(m);
                return (
                  <li key={m.id} className="flex items-center gap-2 px-3 py-2">
                    <div className="min-w-0 flex-1">
                      <p className="tabular text-sm font-medium">{qtyStr(m.value)} {unitShort(m.unit)} <span className="font-normal text-muted">· {m.label !== d.head ? `${m.label} · ` : ""}{d.head}</span></p>
                      {d.ins ? <p className="truncate text-xs text-subtle">{d.ins}{m.status === "approximate" ? " · approximate" : ""}</p> : null}
                    </div>
                    {canEdit && item ? (
                      <Button size="sm" variant="secondary" className="h-11" disabled={pending || !!optsErr} onClick={() => run(() => onApply(m.id, item.id, { wastePct: waste, roundUpTo: roundUp }), true)}>Apply</Button>
                    ) : null}
                    {canEdit && (canDelete ? canDelete(m) : true) ? (
                      <button type="button" aria-label="Delete measurement" disabled={pending} onClick={() => run(() => onDelete(m.id), false)} className="flex size-11 items-center justify-center rounded-xl text-muted hover:bg-surface-2 hover:text-danger">
                        <Trash2 className="size-4" />
                      </button>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          </div>
        ) : null}
      </div>
    </Sheet>
  );
}
