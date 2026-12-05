"use client";
import { useState } from "react";
import { ChevronDown, Settings2 } from "lucide-react";
import { Card } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import { MARKUP_RULE, MONEY_RULE, PERCENT_RULE } from "@/lib/calc/validate";
import { DecimalInput, Segmented } from "./fields";
import type { ClientEstimate } from "./types";

/** Estimate-wide settings: tax, defaults, discount, validity, notes. */
export function EstimateSettingsCard({ value, onChange, canEdit }: { value: ClientEstimate; onChange: (patch: Partial<ClientEstimate>) => void; canEdit: boolean }) {
  const [open, setOpen] = useState(false);
  const dis = !canEdit;
  const summary = [
    `Tax ${value.taxRatePct || 0}%`,
    `Markup ${value.defaultMarkupPct || 0}%`,
    `Waste ${value.defaultWastePct || 0}%`,
    value.discountType === "percent" ? `Discount ${value.discountValue || 0}%` : value.discountType === "amount" ? `Discount $${value.discountValue || 0}` : null,
  ].filter(Boolean).join(" · ");
  return (
    <Card>
      <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} className="flex min-h-14 w-full items-center gap-3 px-4 py-3 text-left sm:px-5">
        <Settings2 className="size-5 shrink-0 text-muted" />
        <span className="min-w-0 flex-1">
          <span className="block text-[15px] font-semibold">Estimate settings</span>
          <span className="tabular block truncate text-sm text-muted">{summary}</span>
        </span>
        <ChevronDown className={cn("size-5 text-muted transition-transform", open && "rotate-180")} />
      </button>
      {open ? (
        <div className="space-y-4 border-t border-border px-4 py-4 sm:px-5">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            <DecimalInput label="Tax rate" suffix="%" value={value.taxRatePct} rule={{ ...PERCENT_RULE, label: "Tax rate" }} disabled={dis} onChange={(v) => onChange({ taxRatePct: v })} />
            <DecimalInput label="Default markup" suffix="%" value={value.defaultMarkupPct} rule={{ ...MARKUP_RULE, label: "Markup" }} disabled={dis} onChange={(v) => onChange({ defaultMarkupPct: v })} />
            <DecimalInput label="Default material waste" suffix="%" value={value.defaultWastePct} rule={{ ...PERCENT_RULE, label: "Waste" }} disabled={dis} onChange={(v) => onChange({ defaultWastePct: v })} className="col-span-2 sm:col-span-1" />
          </div>
          <div className="space-y-1">
            <span className="block text-xs font-medium text-muted">Tax applies to</span>
            <Segmented
              label="Tax basis"
              value={value.taxBasis}
              disabled={dis}
              onChange={(v) => onChange({ taxBasis: v })}
              options={[{ value: "taxable_items", label: "Taxable line totals" }, { value: "materials_only", label: "Materials only" }]}
            />
          </div>
          <div className="space-y-2">
            <span className="block text-xs font-medium text-muted">Discount</span>
            <Segmented
              label="Discount type"
              value={value.discountType}
              disabled={dis}
              onChange={(v) => onChange({ discountType: v, ...(v === "none" ? { discountValue: "" } : {}) })}
              options={[{ value: "none", label: "None" }, { value: "percent", label: "Percent" }, { value: "amount", label: "Amount" }]}
            />
            {value.discountType !== "none" ? (
              <DecimalInput
                label={value.discountType === "percent" ? "Discount percent" : "Discount amount"}
                prefix={value.discountType === "amount" ? "$" : undefined}
                suffix={value.discountType === "percent" ? "%" : undefined}
                value={value.discountValue}
                rule={value.discountType === "percent" ? { ...PERCENT_RULE, label: "Discount" } : { ...MONEY_RULE, label: "Discount" }}
                disabled={dis}
                onChange={(v) => onChange({ discountValue: v })}
              />
            ) : null}
          </div>
          <div className="grid grid-cols-2 gap-3">
            <label className="min-w-0 space-y-1">
              <span className="block text-xs font-medium text-muted">Valid for (days)</span>
              <input
                inputMode="numeric"
                value={value.validDays}
                disabled={dis}
                onChange={(e) => onChange({ validDays: e.target.value.replace(/\D/g, "").slice(0, 3) })}
                className="tabular h-11 w-full rounded-xl border border-border bg-surface px-3 text-[16px] shadow-card focus:border-ring focus:outline-none disabled:opacity-60"
              />
            </label>
          </div>
          <label className="block space-y-1">
            <span className="block text-xs font-medium text-muted">Pricing notes (shown on priced documents)</span>
            <textarea
              value={value.notes}
              disabled={dis}
              maxLength={4000}
              onChange={(e) => onChange({ notes: e.target.value })}
              placeholder="e.g. Prices assume normal working hours and site access."
              className="min-h-24 w-full rounded-xl border border-border bg-surface px-3 py-2.5 text-[16px] leading-relaxed shadow-card focus:border-ring focus:outline-none disabled:opacity-60"
            />
          </label>
        </div>
      ) : null}
    </Card>
  );
}
