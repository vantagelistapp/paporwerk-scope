"use client";
import { useState } from "react";
import { AlertTriangle, ChevronDown, Ruler } from "lucide-react";
import { Badge } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import { formatMoney } from "@/lib/calc/decimal";
import type { PricedLine, PricingSettings } from "@/lib/calc/pricing";
import { MARKUP_RULE, MONEY_RULE, PERCENT_RULE, QTY_RULE } from "@/lib/calc/validate";
import { TRADE_LABELS, UNITS, UNIT_LABELS, isKnownUnit, type Trade } from "@/lib/contracts/domain";
import { DecimalInput, Segmented, Switch } from "./fields";
import type { ClientItem, ItemPatch } from "./types";

export const QTY_STATUS_LABELS: Record<string, string> = {
  confirmed: "Confirmed",
  approximate: "Approximate",
  needs_verification: "Needs verification",
  missing: "Missing",
};
const statusTone = (s: string) => (s === "confirmed" ? "success" : s === "missing" ? "danger" : "warning") as "success" | "danger" | "warning";

/** Unit picker: known units plus free-text custom units. */
export function UnitPicker({ value, onChange, disabled, id }: { value: string; onChange: (v: string) => void; disabled?: boolean; id?: string }) {
  const [custom, setCustom] = useState(() => !!value && !isKnownUnit(value));
  if (custom)
    return (
      <div className="flex h-11 items-center rounded-xl border border-border bg-surface shadow-card focus-within:border-ring">
        <input
          id={id}
          value={value}
          maxLength={24}
          disabled={disabled}
          placeholder="e.g. sheets"
          onChange={(e) => onChange(e.target.value)}
          className="h-full w-full min-w-0 bg-transparent px-3 text-[16px] focus:outline-none"
        />
        <button type="button" disabled={disabled} onClick={() => { setCustom(false); onChange(""); }} className="h-full px-3 text-xs font-medium text-muted hover:text-text">
          List
        </button>
      </div>
    );
  return (
    <select
      id={id}
      value={isKnownUnit(value) ? value : ""}
      disabled={disabled}
      onChange={(e) => {
        if (e.target.value === "__custom") { setCustom(true); onChange(""); }
        else onChange(e.target.value);
      }}
      className="h-11 w-full rounded-xl border border-border bg-surface px-3 text-[16px] shadow-card focus:border-ring focus:outline-none disabled:opacity-60"
    >
      <option value="">Unit…</option>
      {UNITS.map((u) => (
        <option key={u} value={u}>{UNIT_LABELS[u].short} — {UNIT_LABELS[u].long}</option>
      ))}
      <option value="__custom">Custom unit…</option>
    </select>
  );
}

export const unitShort = (u: string) => (isKnownUnit(u) ? UNIT_LABELS[u].short : u);

/**
 * One scope item's quantity + optional pricing. Calls `onChange` with a patch on every
 * edit (the parent applies it locally and autosaves). `priced` comes from the same
 * isomorphic engine the server uses.
 */
export function LineEditor({
  item, priced, settings, currency, onChange, onMeasure, canEdit, showCredit,
}: {
  item: ClientItem; priced: PricedLine | null; settings: PricingSettings; currency: string;
  onChange: (patch: ItemPatch) => void; onMeasure?: () => void; canEdit: boolean; showCredit?: boolean;
}) {
  const laborDefault: "unit" | "hours" = item.laborUnitCost ? "unit" : item.laborHours || item.laborRate ? "hours" : "unit";
  const [laborMode, setLaborMode] = useState<"unit" | "hours">(laborDefault);
  const [open, setOpen] = useState(item.pricingEnabled);
  const u = item.unit ? unitShort(item.unit) : "unit";
  const missingQty = !item.quantity && item.unit !== "ls";
  const dis = !canEdit;
  const trade = (TRADE_LABELS as Record<string, string>)[item.trade as Trade] ?? item.trade;

  return (
    <div className={cn("rounded-2xl border bg-surface shadow-card", item.pricingEnabled ? "border-border" : "border-border/70")}>
      <div className="flex items-start gap-3 p-4">
        <div className="min-w-0 flex-1">
          <p className="text-[15px] leading-snug font-medium text-text">{item.proposedAction}</p>
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
            <Badge>{trade}</Badge>
            {item.locationLabel ? <Badge>{item.locationLabel}</Badge> : null}
            {item.isCredit ? <Badge tone="info">Credit</Badge> : null}
            {item.needsReview ? <Badge tone="warning">Needs review</Badge> : null}
          </div>
        </div>
        {priced && item.pricingEnabled ? (
          <div className="text-right">
            <div className="tabular text-base font-semibold">{formatMoney(priced.total, currency)}</div>
            {priced.unitPrice && item.quantity ? <div className="tabular text-xs text-muted">{formatMoney(priced.unitPrice, currency)} / {u}</div> : null}
          </div>
        ) : null}
      </div>

      {/* Quantity */}
      <div className="grid grid-cols-2 gap-2 border-t border-border px-4 py-3 sm:grid-cols-[1fr_1fr_1fr]">
        <DecimalInput label="Quantity" value={item.quantity} rule={{ ...QTY_RULE, label: "Quantity" }} disabled={dis} placeholder={item.unit === "ls" ? "1 (lump sum)" : "—"} onChange={(v) => onChange({ quantity: v })} />
        <div className="min-w-0 space-y-1">
          <span className="block text-xs font-medium text-muted">Unit</span>
          <UnitPicker value={item.unit} disabled={dis} onChange={(v) => onChange({ unit: v })} />
        </div>
        <div className="col-span-2 min-w-0 space-y-1 sm:col-span-1">
          <span className="block text-xs font-medium text-muted">Quantity status</span>
          <select
            value={item.quantityStatus}
            disabled={dis}
            onChange={(e) => onChange({ quantityStatus: e.target.value })}
            className="h-11 w-full rounded-xl border border-border bg-surface px-3 text-[16px] shadow-card focus:border-ring focus:outline-none disabled:opacity-60"
          >
            {Object.entries(QTY_STATUS_LABELS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select>
        </div>
        {item.quantityNote ? <p className="col-span-2 text-xs leading-relaxed text-muted sm:col-span-3">{item.quantityNote}</p> : null}
        {missingQty ? (
          <div className="col-span-2 flex flex-wrap items-center justify-between gap-2 rounded-xl bg-warning-soft px-3 py-2 sm:col-span-3">
            <span className="text-sm text-warning">No quantity yet — per-unit costs can&apos;t be applied.</span>
            {onMeasure && canEdit ? (
              <button type="button" onClick={onMeasure} className="inline-flex min-h-11 items-center gap-1.5 rounded-lg px-2 text-sm font-semibold text-warning underline-offset-2 hover:underline">
                <Ruler className="size-4" /> Measure
              </button>
            ) : null}
          </div>
        ) : onMeasure && canEdit ? (
          <button type="button" onClick={onMeasure} className="col-span-2 inline-flex min-h-11 items-center gap-1.5 justify-self-start rounded-lg text-sm font-medium text-brand sm:col-span-3">
            <Ruler className="size-4" /> Measure / recalculate
          </button>
        ) : null}
      </div>

      {/* Pricing */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border px-4 py-1.5">
        <Switch
          checked={item.pricingEnabled}
          disabled={dis}
          label="Price this item"
          onChange={(v) => {
            onChange({ pricingEnabled: v });
            setOpen(v);
          }}
        />
        <div className="flex items-center gap-2">
          {item.quantityStatus !== "confirmed" && item.pricingEnabled ? <Badge tone={statusTone(item.quantityStatus)}>{QTY_STATUS_LABELS[item.quantityStatus]} qty</Badge> : null}
          {item.pricingEnabled ? (
            <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} className="inline-flex min-h-11 items-center gap-1 rounded-lg px-2 text-sm font-medium text-muted hover:text-text">
              {open ? "Hide costs" : "Edit costs"} <ChevronDown className={cn("size-4 transition-transform", open && "rotate-180")} />
            </button>
          ) : null}
        </div>
      </div>

      {item.pricingEnabled && open ? (
        <div className="space-y-3 border-t border-border px-4 py-4">
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            <DecimalInput label={`Material / ${u}`} prefix="$" value={item.materialUnitCost} rule={{ ...MONEY_RULE, label: "Material cost" }} disabled={dis} onChange={(v) => onChange({ materialUnitCost: v })} />
            <DecimalInput label="Waste" suffix="%" value={item.wastePct} rule={{ ...PERCENT_RULE, label: "Waste" }} disabled={dis} placeholder={`${settings.defaultWastePct ?? 0} (default)`} onChange={(v) => onChange({ wastePct: v })} />
            <DecimalInput label="Equipment (flat)" prefix="$" value={item.equipmentCost} rule={{ ...MONEY_RULE, label: "Equipment" }} disabled={dis} onChange={(v) => onChange({ equipmentCost: v })} className="col-span-2 sm:col-span-1" />
          </div>
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-3">
              <span className="text-xs font-medium text-muted">Labor</span>
              <div className="w-56">
                <Segmented
                  label="Labor pricing mode"
                  size="sm"
                  value={laborMode}
                  disabled={dis}
                  onChange={(m) => {
                    setLaborMode(m);
                    if (m === "unit") onChange({ laborHours: "", laborRate: "" });
                    else onChange({ laborUnitCost: "" });
                  }}
                  options={[{ value: "unit", label: `Per ${u}` }, { value: "hours", label: "Hours × rate" }]}
                />
              </div>
            </div>
            {laborMode === "unit" ? (
              <DecimalInput label={`Labor / ${u}`} prefix="$" value={item.laborUnitCost} rule={{ ...MONEY_RULE, label: "Labor cost" }} disabled={dis} onChange={(v) => onChange({ laborUnitCost: v })} />
            ) : (
              <div className="grid grid-cols-2 gap-2">
                <DecimalInput label="Hours" value={item.laborHours} rule={{ ...QTY_RULE, label: "Hours" }} disabled={dis} suffix="h" onChange={(v) => onChange({ laborHours: v })} />
                <DecimalInput label="Rate" prefix="$" suffix="/h" value={item.laborRate} rule={{ ...MONEY_RULE, label: "Rate" }} disabled={dis} onChange={(v) => onChange({ laborRate: v })} />
              </div>
            )}
          </div>
          <div className="grid grid-cols-2 items-end gap-2">
            <DecimalInput label="Markup" suffix="%" value={item.markupPct} rule={{ ...MARKUP_RULE, label: "Markup" }} disabled={dis} placeholder={`${settings.defaultMarkupPct ?? 0} (default)`} onChange={(v) => onChange({ markupPct: v })} />
            <div className="flex flex-col">
              <Switch checked={item.taxable} disabled={dis} label="Taxable" onChange={(v) => onChange({ taxable: v })} />
              {showCredit ? <Switch checked={item.isCredit} disabled={dis} label="Credit (removed work)" onChange={(v) => onChange({ isCredit: v })} /> : null}
            </div>
          </div>
          {priced ? (
            <dl className="tabular grid grid-cols-2 gap-x-4 gap-y-1 rounded-xl bg-surface-2 px-3 py-2.5 text-xs text-muted sm:grid-cols-4">
              <div className="flex justify-between gap-2"><dt>Material</dt><dd className="text-text">{formatMoney(priced.material, currency)}</dd></div>
              <div className="flex justify-between gap-2"><dt>Labor</dt><dd className="text-text">{formatMoney(priced.labor, currency)}</dd></div>
              <div className="flex justify-between gap-2"><dt>Equipment</dt><dd className="text-text">{formatMoney(priced.equipment, currency)}</dd></div>
              <div className="flex justify-between gap-2"><dt>Markup</dt><dd className="text-text">{formatMoney(priced.markup, currency)}</dd></div>
            </dl>
          ) : null}
        </div>
      ) : null}
      {priced && priced.warnings.length > 0 && item.pricingEnabled ? (
        <ul className="space-y-1 border-t border-border px-4 py-2.5">
          {priced.warnings.map((w) => (
            <li key={w} className="flex items-start gap-1.5 text-xs text-warning"><AlertTriangle className="mt-px size-3.5 shrink-0" /> {w}</li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
