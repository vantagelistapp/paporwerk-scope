"use client";
import { useState } from "react";
import { ChevronDown } from "lucide-react";
import { cn } from "@/components/ui/cn";
import type { TemplateItem } from "@/lib/templates/system";
import { tradeLabel } from "@/components/scope/format";
import { unitShort } from "@/components/scope/types";
import { itemDetails } from "./item-details";

/** Checkbox list of template items with select all / none and expandable details. */
export function TemplateItemPicker({ items, selected, onChange }: { items: TemplateItem[]; selected: Set<string>; onChange: (next: Set<string>) => void }) {
  const [open, setOpen] = useState<Set<string>>(new Set());
  const all = selected.size === items.length;
  const toggle = (set: Set<string>, k: string) => {
    const n = new Set(set);
    if (n.has(k)) n.delete(k);
    else n.add(k);
    return n;
  };
  return (
    <div>
      <div className="mb-2 flex items-center justify-between gap-3">
        <span className="text-sm text-muted"><span className="tabular font-semibold text-text">{selected.size}</span> of {items.length} selected</span>
        <div className="flex">
          <button type="button" className="min-h-11 px-3 text-sm font-medium text-brand disabled:text-subtle" disabled={all} onClick={() => onChange(new Set(items.map((i) => i.key)))}>Select all</button>
          <button type="button" className="min-h-11 px-3 text-sm font-medium text-brand disabled:text-subtle" disabled={selected.size === 0} onClick={() => onChange(new Set())}>None</button>
        </div>
      </div>
      <ul className="divide-y divide-border overflow-hidden rounded-2xl border border-border bg-surface">
        {items.map((i) => {
          const details = itemDetails(i);
          const isOpen = open.has(i.key);
          return (
            <li key={i.key}>
              <div className="flex items-start">
                <label className="flex min-h-14 flex-1 cursor-pointer items-start gap-3 py-3 pl-4">
                  <input type="checkbox" className="mt-0.5 size-5 shrink-0 accent-brand" checked={selected.has(i.key)} onChange={() => onChange(toggle(selected, i.key))} />
                  <span className="min-w-0 flex-1 text-[15px] leading-snug">
                    {i.proposedAction}
                    <span className="mt-0.5 block text-xs text-muted">{tradeLabel(i.trade)}{i.unit ? ` · per ${unitShort(i.unit)}` : ""}</span>
                  </span>
                </label>
                {details.length ? (
                  <button type="button" aria-expanded={isOpen} aria-label={isOpen ? "Hide details" : "Show details"} onClick={() => setOpen((s) => toggle(s, i.key))}
                    className="mt-1.5 mr-1 flex size-11 shrink-0 items-center justify-center rounded-lg text-muted hover:bg-surface-2">
                    <ChevronDown className={cn("size-4 transition-transform", isOpen && "rotate-180")} />
                  </button>
                ) : <span className="w-12 shrink-0" />}
              </div>
              {isOpen ? (
                <dl className="space-y-1 px-4 pb-3 pl-12 text-sm">
                  {details.map((d) => (
                    <div key={d.label} className="flex gap-2"><dt className="shrink-0 font-medium text-muted">{d.label}:</dt><dd className="min-w-0">{d.text}</dd></div>
                  ))}
                </dl>
              ) : null}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
