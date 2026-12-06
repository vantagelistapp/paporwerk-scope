"use client";
import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ChevronLeft, Plus } from "lucide-react";
import { Button, Field, FormError, Input, Select, Textarea } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import type { ActionResult } from "@/server/action";
import { PRIORITIES, TRADES, TRADE_LABELS, isKnownUnit } from "@/lib/contracts/domain";
import { PRIORITY_LABELS } from "./types";
import { PRIORITY_DOT, UNIT_OPTIONS } from "./format";

export interface NewItemInput {
  proposedAction: string; trade: string; areaId: string | null; locationLabel: string | null; quantity: string | null; unit: string | null;
  priority: string; existingCondition: string | null; notes: string | null;
}

/** Manual "Add Item" screen: describe the work, then trade / location / quantity / priority. Opens the new item afterwards. */
export function NewScopeItemForm({ projectId, areas, defaultAreaId, create }: {
  projectId: string; areas: { id: string; name: string }[]; defaultAreaId: string | null;
  create: (input: NewItemInput) => Promise<ActionResult<string>>;
}) {
  const router = useRouter();
  const base = `/app/projects/${projectId}`;
  const [f, setF] = useState({
    proposedAction: "", trade: "general", location: defaultAreaId ? `a:${defaultAreaId}` : "", locationLabel: "", quantity: "", unit: "", customUnit: false,
    priority: "normal", existingCondition: "", notes: "",
  });
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [pending, start] = useTransition();
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF((s) => ({ ...s, [k]: v }));
  const n = (v: string) => (v.trim() ? v.trim() : null);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setFieldErrors({});
    if (!f.proposedAction.trim()) { setFieldErrors({ proposedAction: "Describe the work" }); return; }
    start(async () => {
      const r = await create({
        proposedAction: f.proposedAction.trim(),
        trade: f.trade,
        areaId: f.location.startsWith("a:") ? f.location.slice(2) : null,
        locationLabel: f.location === "other" ? n(f.locationLabel) : null,
        quantity: n(f.quantity),
        unit: n(f.unit),
        priority: f.priority,
        existingCondition: n(f.existingCondition),
        notes: n(f.notes),
      });
      if (!r.ok) { setError(r.error); setFieldErrors(r.fieldErrors ?? {}); return; }
      router.replace(`${base}/scope/${r.data}`);
    });
  };

  return (
    <div className="mx-auto max-w-2xl">
      <header className="no-print sticky top-0 z-30 -mx-4 -mt-5 mb-4 border-b border-border/60 bg-bg/95 backdrop-blur sm:-mx-6 lg:-mx-10 lg:-mt-8">
        <div className="mx-auto grid h-14 max-w-2xl grid-cols-[3rem_1fr_3rem] items-center px-2 sm:px-4">
          <Link href={base} aria-label="Back to project" className="flex size-11 items-center justify-center rounded-xl text-text hover:bg-surface-2">
            <ChevronLeft className="size-6" />
          </Link>
          <h1 className="truncate text-center text-[17px] font-semibold">Add Item</h1>
          <span />
        </div>
      </header>

      <form onSubmit={submit} className="space-y-5 pb-6">
        <FormError message={error} />
        <Field label="Work to be done" htmlFor="n-action" error={fieldErrors.proposedAction} hint="e.g. Replace damaged drywall and match existing texture">
          <Textarea id="n-action" value={f.proposedAction} onChange={(e) => set("proposedAction", e.target.value)} maxLength={1000} autoFocus required />
        </Field>
        <Field label="Trade" htmlFor="n-trade">
          <Select id="n-trade" value={f.trade} onChange={(e) => set("trade", e.target.value)}>
            {TRADES.map((t) => <option key={t} value={t}>{TRADE_LABELS[t]}</option>)}
          </Select>
        </Field>
        <Field label="Location" htmlFor="n-loc">
          <Select id="n-loc" value={f.location} onChange={(e) => set("location", e.target.value)}>
            <option value="">Not set</option>
            {areas.map((a) => <option key={a.id} value={`a:${a.id}`}>{a.name}</option>)}
            <option value="other">Other…</option>
          </Select>
        </Field>
        {f.location === "other" && (
          <Field label="Describe the location" htmlFor="n-loclabel">
            <Input id="n-loclabel" value={f.locationLabel} onChange={(e) => set("locationLabel", e.target.value)} placeholder="e.g. Exterior, north side" maxLength={160} />
          </Field>
        )}
        <div className="space-y-1.5">
          <span className="block text-sm font-medium">Quantity</span>
          <div className="flex gap-2">
            <Input aria-label="Quantity" inputMode="decimal" value={f.quantity} onChange={(e) => set("quantity", e.target.value)} placeholder="Not stated" className="min-w-0 flex-1" />
            {f.customUnit ? (
              <Input aria-label="Custom unit" value={f.unit} onChange={(e) => set("unit", e.target.value)} placeholder="unit" className="w-32" maxLength={40} />
            ) : (
              <Select aria-label="Unit" value={f.unit} className="w-36"
                onChange={(e) => (e.target.value === "__custom" ? setF((s) => ({ ...s, customUnit: true, unit: "" })) : set("unit", e.target.value))}>
                <option value="">Unit</option>
                {UNIT_OPTIONS.map((u) => <option key={u.value} value={u.value}>{u.label}</option>)}
                {f.unit && !isKnownUnit(f.unit) && <option value={f.unit}>{f.unit}</option>}
                <option value="__custom">Custom…</option>
              </Select>
            )}
          </div>
          {fieldErrors.quantity ? <p className="text-sm text-danger">{fieldErrors.quantity}</p> : <p className="text-sm text-muted">Leave blank if it hasn&apos;t been measured.</p>}
        </div>
        <Field label="Priority" htmlFor="n-pri">
          <div className="relative">
            <span className={cn("pointer-events-none absolute top-1/2 left-3.5 size-2.5 -translate-y-1/2 rounded-full", PRIORITY_DOT[f.priority])} aria-hidden />
            <Select id="n-pri" value={f.priority} onChange={(e) => set("priority", e.target.value)} className="pl-8">
              {PRIORITIES.map((p) => <option key={p} value={p}>{PRIORITY_LABELS[p]}</option>)}
            </Select>
          </div>
        </Field>
        <Field label="Existing condition" htmlFor="n-cond" hint="Optional. What you see today.">
          <Textarea id="n-cond" value={f.existingCondition} onChange={(e) => set("existingCondition", e.target.value)} />
        </Field>
        <Field label="Notes" htmlFor="n-notes" hint="Optional. Specifications, finish, access.">
          <Textarea id="n-notes" value={f.notes} onChange={(e) => set("notes", e.target.value)} />
        </Field>
        <Button type="submit" size="lg" className="w-full rounded-2xl" disabled={pending}>
          <Plus className="size-5" strokeWidth={2.5} /> {pending ? "Adding…" : "Add Item"}
        </Button>
        <p className="text-center text-sm text-muted">You can add photos on the next screen.</p>
      </form>
    </div>
  );
}
