"use client";

import { useEffect, useState } from "react";
import { Check, Delete, Link2, Ruler } from "lucide-react";
import { DIMENSION_UNITS, INCH_FRACTIONS, type DimensionUnit, type DimensionValue, type InchFraction } from "@/lib/contracts/annotation";
import { DIMENSION_UNIT_LABELS, formatDimension } from "@/lib/calc/dimension";
import { Button } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import { Sheet } from "@/components/projects/sheet";
import { DimensionValueSchema } from "./annotation-geometry";

export interface MeasurementOption {
  id: string;
  name: string;
  label: string;
  photoId: string | null;
  approximate: boolean;
}

export interface DimensionResult {
  label: string;
  value: DimensionValue | null;
  measurementId: string | null;
}

type Tab = "ftin" | "decimal" | "measure";
const PREF_KEY = "markup:dimension-pref";

/**
 * Quick numeric pad for a dimension line: feet + inches (with inch fractions) or a decimal value
 * with a unit, or an existing project measurement. The label is always what the person typed or
 * picked — nothing is estimated from the photo.
 */
export function DimensionPad({
  open, initial, measurements, onClose, onApply,
}: {
  open: boolean;
  initial: { value?: DimensionValue | null; measurementId?: string | null } | null;
  measurements: MeasurementOption[];
  onClose: () => void;
  onApply: (r: DimensionResult) => void;
}) {
  const [tab, setTab] = useState<Tab>("ftin");
  const [field, setField] = useState<"ft" | "in">("ft");
  const [ft, setFt] = useState("");
  const [inch, setInch] = useState("");
  const [frac, setFrac] = useState<InchFraction | null>(null);
  const [num, setNum] = useState("");
  const [unit, setUnit] = useState<DimensionUnit>("ft");

  // Reset whenever the pad opens: the edited line's value, else the last-used mode / unit.
  useEffect(() => {
    if (!open) return;
    const v = initial?.value ?? null;
    let pref: { tab?: Tab; unit?: DimensionUnit } = {};
    try {
      pref = JSON.parse(localStorage.getItem(PREF_KEY) ?? "{}");
    } catch {
      /* ignore */
    }
    /* eslint-disable react-hooks/set-state-in-effect -- reset the pad each time it opens */
    setFt(v?.mode === "ftin" ? v.ft : "");
    setInch(v?.mode === "ftin" ? v.in : "");
    setFrac(v?.mode === "ftin" ? (v.frac ?? null) : null);
    setNum(v?.mode === "decimal" ? v.value : "");
    setUnit(v?.mode === "decimal" ? v.unit : (DIMENSION_UNITS as readonly string[]).includes(pref.unit ?? "") ? pref.unit! : "ft");
    setTab(initial?.measurementId && !v ? "measure" : v ? v.mode : pref.tab === "decimal" ? "decimal" : "ftin");
    setField("ft");
    /* eslint-enable react-hooks/set-state-in-effect */
  }, [open, initial]);

  const value: DimensionValue = tab === "decimal" ? { mode: "decimal", value: num, unit } : { mode: "ftin", ft, in: inch, frac };
  const parsed = DimensionValueSchema.safeParse(value);
  const valid = tab !== "measure" && parsed.success;
  const preview = tab === "measure" ? "" : valid ? formatDimension(parsed.data as DimensionValue) : "";
  const problem = tab !== "measure" && !parsed.success && (ft || inch || frac || num) ? parsed.error.issues[0]?.message : null;

  const press = (k: string) => {
    const edit = (cur: string, max: number, allowDot: boolean) => {
      if (k === "back") return cur.slice(0, -1);
      if (k === "clear") return "";
      if (k === ".") return !allowDot || cur.includes(".") ? cur : (cur || "0") + ".";
      const next = cur === "0" ? k : cur + k;
      const [, dp] = next.split(".");
      if (next.replace(".", "").length > max || (dp && dp.length > (tab === "decimal" ? 4 : 3))) return cur;
      return next;
    };
    if (tab === "decimal") setNum((c) => edit(c, 8, true));
    else if (field === "ft") setFt((c) => edit(c, 5, false));
    else setInch((c) => edit(c, 4, true));
  };

  const apply = () => {
    if (!valid) return;
    try {
      localStorage.setItem(PREF_KEY, JSON.stringify({ tab, unit }));
    } catch {
      /* ignore */
    }
    const v = parsed.data as DimensionValue;
    onApply({ label: formatDimension(v), value: v, measurementId: null });
  };

  // Desktop: type digits straight into the pad.
  useEffect(() => {
    if (!open || tab === "measure") return;
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (/^[0-9.]$/.test(e.key)) press(e.key);
      else if (e.key === "Backspace") press("back");
      else if (e.key === "Enter") apply();
      else if (e.key === "Tab" && tab === "ftin") setField((f) => (f === "ft" ? "in" : "ft"));
      else if (e.key === "'" && tab === "ftin") setField("in");
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const tabs: { id: Tab; label: string }[] = [
    { id: "ftin", label: "Feet + in" },
    { id: "decimal", label: "Decimal" },
    ...(measurements.length ? [{ id: "measure" as const, label: "Measurements" }] : []),
  ];

  return (
    <Sheet open={open} onClose={onClose} title={<span className="inline-flex items-center gap-2"><Ruler className="size-5 text-brand" /> Dimension</span>}>
      <div data-testid="dimension-pad" className="space-y-3">
        <div className="flex rounded-xl border border-border bg-surface-2 p-0.5" role="tablist" aria-label="How to enter the length">
          {tabs.map((t) => (
            <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} onClick={() => setTab(t.id)} className={cn("h-10 flex-1 rounded-lg px-2 text-sm", tab === t.id ? "bg-surface font-semibold shadow-card" : "text-muted")}>
              {t.label}
            </button>
          ))}
        </div>

        {tab === "measure" ? (
          <ul className="max-h-[50dvh] divide-y divide-border overflow-y-auto rounded-xl border border-border" aria-label="Project measurements">
            {measurements.map((m) => (
              <li key={m.id}>
                <button
                  type="button"
                  onClick={() => onApply({ label: m.label, value: null, measurementId: m.id })}
                  className={cn("flex min-h-12 w-full items-center gap-3 px-3 py-2 text-left hover:bg-surface-2", initial?.measurementId === m.id && "bg-surface-2")}
                >
                  <Link2 className="size-4 shrink-0 text-muted" />
                  <span className="min-w-0 flex-1">
                    <span className="block font-semibold tabular-nums">{m.label}</span>
                    <span className="block truncate text-xs text-muted">{m.name}{m.photoId ? " · from a photo" : ""}</span>
                  </span>
                  {initial?.measurementId === m.id ? <Check className="size-4 text-brand" /> : null}
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <>
            {tab === "ftin" ? (
              <div className="grid grid-cols-2 gap-2">
                {(["ft", "in"] as const).map((f) => (
                  <button
                    key={f}
                    type="button"
                    aria-label={f === "ft" ? "Feet" : "Inches"}
                    aria-pressed={field === f}
                    onClick={() => setField(f)}
                    className={cn("flex h-14 items-baseline justify-end gap-1.5 rounded-xl border px-3 text-2xl font-semibold tabular-nums", field === f ? "border-brand ring-2 ring-brand/30" : "border-border")}
                  >
                    <span className={cn(!(f === "ft" ? ft : inch) && "text-subtle")}>{(f === "ft" ? ft : inch) || "0"}</span>
                    <span className="text-base font-medium text-muted">{f === "ft" ? "ft" : "in"}</span>
                  </button>
                ))}
              </div>
            ) : (
              <div className="flex h-14 items-baseline justify-end gap-1.5 rounded-xl border border-brand px-3 text-2xl font-semibold tabular-nums ring-2 ring-brand/30" aria-label="Value">
                <span className={cn(!num && "text-subtle")}>{num || "0"}</span>
                <span className="text-base font-medium text-muted">{DIMENSION_UNIT_LABELS[unit]}</span>
              </div>
            )}

            {tab === "ftin" ? (
              <div className="-mx-1 flex gap-1 overflow-x-auto px-1 [scrollbar-width:none]" role="radiogroup" aria-label="Inch fraction">
                {[null, ...INCH_FRACTIONS].map((f) => (
                  <button key={f ?? "none"} type="button" role="radio" aria-checked={frac === f} onClick={() => setFrac(f)} className={cn("h-11 min-w-11 shrink-0 rounded-lg px-2 text-sm tabular-nums", frac === f ? "bg-brand font-semibold text-brand-fg" : "bg-surface-2 text-text")}>
                    {f ?? "—"}
                  </button>
                ))}
              </div>
            ) : (
              <div className="flex gap-1" role="radiogroup" aria-label="Unit">
                {DIMENSION_UNITS.map((u) => (
                  <button key={u} type="button" role="radio" aria-checked={unit === u} onClick={() => setUnit(u)} className={cn("h-11 flex-1 rounded-lg text-sm", unit === u ? "bg-brand font-semibold text-brand-fg" : "bg-surface-2 text-text")}>
                    {DIMENSION_UNIT_LABELS[u]}
                  </button>
                ))}
              </div>
            )}

            <div className="grid grid-cols-3 gap-1.5" aria-label="Number pad">
              {["1", "2", "3", "4", "5", "6", "7", "8", "9", ".", "0", "back"].map((k) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => press(k)}
                  disabled={k === "." && tab === "ftin" && field === "ft"}
                  aria-label={k === "back" ? "Delete digit" : k === "." ? "Decimal point" : k}
                  className="flex h-12 items-center justify-center rounded-xl bg-surface-2 text-xl font-medium tabular-nums active:bg-surface-3 disabled:opacity-30"
                >
                  {k === "back" ? <Delete className="size-5" /> : k}
                </button>
              ))}
            </div>
            {problem ? <p className="text-sm text-danger">{problem}</p> : null}
            <Button className="w-full" size="lg" disabled={!valid} onClick={apply} data-testid="dimension-apply">
              {valid ? `Label line ${preview}` : "Type the measured length"}
            </Button>
            <p className="text-center text-xs text-subtle">Type what you measured — the photo is not used to estimate lengths.</p>
          </>
        )}
      </div>
    </Sheet>
  );
}
