"use client";
import { newRequestId } from "./use-template-items";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { ArrowDown, ArrowUp, ChevronDown, Loader2, Plus, Trash2 } from "lucide-react";
import { Button, Field, FormError, Input, Select, Textarea } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import type { ActionResult } from "@/server/action";
import { SCOPE_CATEGORIES, TRADES, TRADE_LABELS, UNITS, UNIT_LABELS } from "@/lib/contracts/domain";
import { CATEGORY_LABELS } from "@/components/scope/types";

export type EditorItem = {
  key: string; proposedAction: string; trade: string; category: string; unit: string | null;
  materialSpec?: string; laborDescription?: string; exclusions?: string; assumptions?: string; notes?: string;
  materialUnitCost?: string | null; laborUnitCost?: string | null;
};
export type EditorValue = { name: string; trade: string; description: string | null; items: EditorItem[] };

const TEXT_FIELDS = [
  { k: "materialSpec", label: "Material / spec", ph: "e.g. Product and color per owner selection" },
  { k: "laborDescription", label: "Labor description", ph: "How the work is done" },
  { k: "assumptions", label: "Assumptions", ph: "What this line assumes" },
  { k: "exclusions", label: "Exclusions", ph: "What this line does not include" },
  { k: "notes", label: "Notes", ph: "Internal or customer-facing note" },
] as const;

/**
 * Full-page template editor: rename, trade, description, and add / edit / reorder / remove items
 * with units, notes, assumptions and exclusions. Default unit prices are shown only with `canPrice`.
 */
export function TemplateEditor({ initial, canPrice, onSave, cancelHref }: {
  initial: EditorValue;
  canPrice: boolean;
  onSave: (v: EditorValue) => Promise<ActionResult<string>>;
  cancelHref: string;
}) {
  const router = useRouter();
  const [name, setName] = useState(initial.name);
  const [trade, setTrade] = useState(initial.trade);
  const [desc, setDesc] = useState(initial.description ?? "");
  const [items, setItems] = useState<EditorItem[]>(initial.items.length ? initial.items : [{ key: "i1", proposedAction: "", trade: initial.trade, category: "repair", unit: null }]);
  const [open, setOpen] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const patch = (idx: number, p: Partial<EditorItem>) => setItems((l) => l.map((x, i) => (i === idx ? { ...x, ...p } : x)));
  const move = (idx: number, d: -1 | 1) => setItems((l) => {
    const j = idx + d;
    if (j < 0 || j >= l.length) return l;
    const n = [...l];
    [n[idx], n[j]] = [n[j], n[idx]];
    return n;
  });
  const add = () => {
    // Random keys: a removed item's key is never reused (scope items trace back to template keys).
    let key = `i${newRequestId().slice(0, 8)}`;
    while (items.some((i) => i.key === key)) key = `i${newRequestId().slice(0, 8)}`;
    setItems((l) => [...l, { key, proposedAction: "", trade, category: "repair", unit: null }]);
    setOpen(key);
  };
  const valid = !!name.trim() && items.length > 0 && items.every((i) => i.proposedAction.trim());
  const save = () => {
    setError(null);
    start(async () => {
      const r = await onSave({ name: name.trim(), trade, description: desc.trim() || null, items: items.map((i) => ({ ...i, proposedAction: i.proposedAction.trim() })) });
      if (!r.ok) setError(r.error);
      else router.push(`/app/more/templates/${r.data}`);
    });
  };

  return (
    <div className="space-y-5 pb-4">
      <FormError message={error} />
      <div className="space-y-4 rounded-2xl border border-border bg-surface p-4 shadow-card">
        <Field label="Template name" htmlFor="te-name"><Input id="te-name" value={name} maxLength={120} onChange={(e) => setName(e.target.value)} placeholder="e.g. Standard tear-off & reroof" /></Field>
        <Field label="Trade" htmlFor="te-trade">
          <Select id="te-trade" value={trade} onChange={(e) => setTrade(e.target.value)}>{TRADES.map((t) => <option key={t} value={t}>{TRADE_LABELS[t]}</option>)}</Select>
        </Field>
        <Field label="Description (optional)" htmlFor="te-desc"><Textarea id="te-desc" rows={2} value={desc} maxLength={1000} onChange={(e) => setDesc(e.target.value)} /></Field>
      </div>

      <div>
        <h2 className="mb-2 text-sm font-semibold tracking-wide text-muted uppercase">Line items ({items.length})</h2>
        <ol className="space-y-3">
          {items.map((it, idx) => {
            const isOpen = open === it.key;
            const extra = TEXT_FIELDS.filter((f) => it[f.k]).length + (it.materialUnitCost || it.laborUnitCost ? 1 : 0);
            return (
              <li key={it.key} className="rounded-2xl border border-border bg-surface p-3 shadow-card">
                <div className="mb-2 flex items-center gap-1">
                  <span className="tabular flex-1 pl-1 text-sm font-semibold text-muted">Item {idx + 1}</span>
                  <IconBtn label={`Move item ${idx + 1} up`} disabled={idx === 0} onClick={() => move(idx, -1)}><ArrowUp className="size-4" /></IconBtn>
                  <IconBtn label={`Move item ${idx + 1} down`} disabled={idx === items.length - 1} onClick={() => move(idx, 1)}><ArrowDown className="size-4" /></IconBtn>
                  <IconBtn label={`Remove item ${idx + 1}`} danger disabled={items.length === 1} onClick={() => setItems((l) => l.filter((_, i) => i !== idx))}><Trash2 className="size-4" /></IconBtn>
                </div>
                <Textarea aria-label={`Item ${idx + 1} work`} rows={2} className="min-h-16" value={it.proposedAction} placeholder="Describe the work" maxLength={1000}
                  onChange={(e) => patch(idx, { proposedAction: e.target.value })} />
                <div className="mt-2 grid grid-cols-3 gap-2">
                  <Select aria-label={`Item ${idx + 1} trade`} value={it.trade} onChange={(e) => patch(idx, { trade: e.target.value })}>{TRADES.map((t) => <option key={t} value={t}>{TRADE_LABELS[t]}</option>)}</Select>
                  <Select aria-label={`Item ${idx + 1} category`} value={it.category} onChange={(e) => patch(idx, { category: e.target.value })}>{SCOPE_CATEGORIES.map((c) => <option key={c} value={c}>{CATEGORY_LABELS[c]}</option>)}</Select>
                  <Select aria-label={`Item ${idx + 1} unit`} value={it.unit ?? ""} onChange={(e) => patch(idx, { unit: e.target.value || null })}>
                    <option value="">No unit</option>
                    {UNITS.map((u) => <option key={u} value={u}>{UNIT_LABELS[u].short}</option>)}
                    {it.unit && !(UNITS as readonly string[]).includes(it.unit) ? <option value={it.unit}>{it.unit}</option> : null}
                  </Select>
                </div>
                <button type="button" aria-expanded={isOpen} onClick={() => setOpen(isOpen ? null : it.key)}
                  className="mt-1 flex min-h-11 w-full items-center gap-2 text-left text-sm font-medium text-brand">
                  <ChevronDown className={cn("size-4 transition-transform", isOpen && "rotate-180")} />
                  {isOpen ? "Hide details" : `Details${canPrice ? " & default pricing" : ""}`}
                  {extra && !isOpen ? <span className="text-muted">({extra} set)</span> : null}
                </button>
                {isOpen ? (
                  <div className="space-y-3 pt-1">
                    {TEXT_FIELDS.map((f) => (
                      <Field key={f.k} label={f.label} htmlFor={`te-${it.key}-${f.k}`}>
                        <Textarea id={`te-${it.key}-${f.k}`} rows={2} className="min-h-14" maxLength={2000} placeholder={f.ph} value={it[f.k] ?? ""} onChange={(e) => patch(idx, { [f.k]: e.target.value })} />
                      </Field>
                    ))}
                    {canPrice ? (
                      <div className="rounded-xl border border-border bg-surface-2/60 p-3">
                        <p className="mb-2 text-sm text-muted">Optional default unit prices, copied to the scope item when this template is used. Field techs never see them.</p>
                        <div className="grid grid-cols-2 gap-2">
                          <Field label={`Material${it.unit ? ` / ${it.unit.toUpperCase()}` : ""}`} htmlFor={`te-${it.key}-mat`}>
                            <Input id={`te-${it.key}-mat`} inputMode="decimal" placeholder="0.00" value={it.materialUnitCost ?? ""} onChange={(e) => patch(idx, { materialUnitCost: e.target.value })} />
                          </Field>
                          <Field label={`Labor${it.unit ? ` / ${it.unit.toUpperCase()}` : ""}`} htmlFor={`te-${it.key}-lab`}>
                            <Input id={`te-${it.key}-lab`} inputMode="decimal" placeholder="0.00" value={it.laborUnitCost ?? ""} onChange={(e) => patch(idx, { laborUnitCost: e.target.value })} />
                          </Field>
                        </div>
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </li>
            );
          })}
        </ol>
        <Button variant="secondary" size="lg" className="mt-3 w-full" onClick={add}><Plus className="size-5" /> Add item</Button>
      </div>

      <div className="sticky bottom-[var(--nav-offset)] z-10 flex gap-2 bg-bg/90 py-2 backdrop-blur lg:static lg:bg-transparent">
        <Button variant="secondary" size="xl" onClick={() => router.push(cancelHref)} disabled={pending}>Cancel</Button>
        <Button size="xl" className="flex-1" disabled={pending || !valid} onClick={save}>
          {pending ? <Loader2 className="size-5 animate-spin" /> : null} Save template
        </Button>
      </div>
    </div>
  );
}

function IconBtn({ label, onClick, disabled, danger, children }: { label: string; onClick: () => void; disabled?: boolean; danger?: boolean; children: React.ReactNode }) {
  return (
    <button type="button" aria-label={label} title={label} disabled={disabled} onClick={onClick}
      className={cn("flex size-11 items-center justify-center rounded-lg text-muted hover:bg-surface-2 disabled:opacity-30", danger && "hover:bg-danger-soft hover:text-danger")}>
      {children}
    </button>
  );
}
