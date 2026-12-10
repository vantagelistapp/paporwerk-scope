"use client";
import { useState } from "react";
import { ArrowRight, Minus, Pencil } from "lucide-react";
import { Badge, Button, FormError } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import { Sheet } from "@/components/pricing/sheet";
import { DecimalInput } from "@/components/pricing/fields";
import { unitShort } from "@/components/pricing/line-editor";
import { formatMoney, qtyStr } from "@/lib/calc/decimal";
import { QTY_RULE } from "@/lib/calc/validate";
import { signedMoney, type BaselineItem } from "@/lib/calc/contract";
import { CO_CHANGE_META } from "./labels";

export type BaselineChange = { action: "remove"; itemId: string } | { action: "modify"; itemId: string; newQuantity: string };

const qtyLabel = (q: string | null, unit: string | null) => (q === null || q === "" ? (unit === "ls" ? "Lump sum" : "No qty") : `${qtyStr(q)} ${unit ? unitShort(unit) : ""}`.trim());

/** Signed price delta chip: +$ adds, −$ credits. */
export function DeltaAmount({ value, currency, priced = true, className }: { value: string | null; currency: string; priced?: boolean; className?: string }) {
  if (!priced || value === null) return <span className={cn("text-xs text-subtle", className)}>Not priced</span>;
  const neg = value.startsWith("-");
  return <span className={cn("tabular text-base font-semibold", neg ? "text-danger" : "text-success", className)}>{signedMoney(value, (v) => formatMoney(v, currency))}</span>;
}

export function ChangeChip({ change }: { change: string }) {
  const m = CO_CHANGE_META[change] ?? CO_CHANGE_META.add;
  return <Badge tone={m.tone} className="uppercase tracking-wide">{m.label}</Badge>;
}

/** A line that removes or changes the quantity of a contract item. */
export function BaselineLineCard({
  text, location, unit, change, baselineQuantity, newQuantity, delta, priced, currency, editable, onNewQuantity, footer,
}: {
  text: string; location: string | null; unit: string | null; change: "remove" | "modify"; baselineQuantity: string | null; newQuantity: string | null;
  delta: string | null; priced: boolean; currency: string; editable: boolean; onNewQuantity: (q: string) => Promise<string | null>; footer?: React.ReactNode;
}) {
  const [editing, setEditing] = useState(false);
  const [val, setVal] = useState(newQuantity ?? "");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <div className="rounded-2xl border border-border bg-surface shadow-card">
      <div className="flex items-start gap-3 p-4">
        <div className="min-w-0 flex-1">
          <ChangeChip change={change} />
          <p className="mt-1.5 text-[15px] leading-snug font-medium">{text}</p>
          {location ? <p className="mt-0.5 text-xs text-muted">{location}</p> : null}
        </div>
        <div className="text-right">
          <DeltaAmount value={delta} currency={currency} priced={priced} />
          <div className="text-[11px] text-subtle">vs contract</div>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2 border-t border-border px-4 py-3 text-sm">
        <span className="text-muted">Contract</span>
        <span className="tabular font-medium">{qtyLabel(baselineQuantity, unit)}</span>
        <ArrowRight className="size-4 text-subtle" />
        {change === "remove" ? (
          <span className="font-medium text-danger">Removed</span>
        ) : editing ? (
          <form
            className="flex w-full items-end gap-2 sm:w-auto"
            onSubmit={async (e) => {
              e.preventDefault();
              setBusy(true);
              const r = await onNewQuantity(val);
              setBusy(false);
              setErr(r);
              if (!r) setEditing(false);
            }}
          >
            <div className="w-32"><DecimalInput label="New quantity" value={val} rule={{ ...QTY_RULE, label: "New quantity" }} onChange={setVal} /></div>
            <Button type="submit" disabled={busy || !val}>Save</Button>
          </form>
        ) : (
          <>
            <span className="tabular font-semibold">{qtyLabel(newQuantity, unit)}</span>
            {editable ? (
              <button type="button" onClick={() => setEditing(true)} className="ml-auto inline-flex min-h-11 items-center gap-1.5 rounded-lg px-2 font-medium text-brand">
                <Pencil className="size-4" /> Change
              </button>
            ) : null}
          </>
        )}
        <FormError message={err} />
      </div>
      {footer}
    </div>
  );
}

/** Pick contract items to remove or change the quantity of. */
export function ContractItemsSheet({
  open, onClose, items, taken, revisionCode, currency, onSubmit,
}: {
  open: boolean; onClose: () => void; items: BaselineItem[]; taken: Set<string>; revisionCode: string | null; currency: string;
  onSubmit: (changes: BaselineChange[]) => Promise<string | null>;
}) {
  const [sel, setSel] = useState<Record<string, { mode: "modify" | "remove"; qty: string }>>({});
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const changes: BaselineChange[] = Object.entries(sel).map(([itemId, s]) => (s.mode === "remove" ? { action: "remove", itemId } : { action: "modify", itemId, newQuantity: s.qty }));
  const valid = changes.length > 0 && changes.every((c) => c.action === "remove" || c.newQuantity !== "");
  const set = (id: string, v: { mode: "modify" | "remove"; qty: string } | null) =>
    setSel((s) => {
      const n = { ...s };
      if (v) n[id] = v;
      else delete n[id];
      return n;
    });
  return (
    <Sheet
      open={open}
      onClose={onClose}
      wide
      title="Change contract items"
      footer={
        <Button
          size="lg"
          className="w-full"
          disabled={!valid || busy}
          onClick={async () => {
            setBusy(true);
            const r = await onSubmit(changes);
            setBusy(false);
            setErr(r);
            if (!r) setSel({});
          }}
        >
          {busy ? "Adding…" : `Add ${changes.length || ""} change${changes.length === 1 ? "" : "s"}`}
        </Button>
      }
    >
      <p className="mb-3 text-sm text-muted">From the approved contract{revisionCode ? ` (${revisionCode})` : ""}. Changes are priced at the contract&apos;s unit costs; the contract itself isn&apos;t edited.</p>
      <FormError message={err} />
      <ul className="space-y-2">
        {items.map((i) => {
          const s = sel[i.id];
          const used = taken.has(i.id);
          return (
            <li key={i.id} className={cn("rounded-2xl border px-3 py-3", s ? "border-brand bg-brand-soft/30" : "border-border", used && "opacity-60")}>
              <div className="flex items-start gap-2">
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium">{i.ref ? <span className="mr-1.5 font-mono text-xs text-muted">{i.ref}</span> : null}{i.proposedAction}</p>
                  <p className="text-xs text-muted">{[i.location, qtyLabel(i.quantity, i.unit), i.lineTotal ? formatMoney(i.lineTotal, currency) : "not priced"].filter(Boolean).join(" · ")}</p>
                </div>
                {used ? <Badge>In this CO</Badge> : null}
              </div>
              {!used ? (
                <div className="mt-2 grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    disabled={i.quantity === null}
                    aria-pressed={s?.mode === "modify"}
                    onClick={() => set(i.id, s?.mode === "modify" ? null : { mode: "modify", qty: i.quantity ? qtyStr(i.quantity) : "" })}
                    className={cn("inline-flex min-h-11 items-center justify-center gap-1.5 rounded-xl border text-sm font-medium disabled:opacity-40", s?.mode === "modify" ? "border-brand bg-brand text-brand-fg" : "border-border")}
                  >
                    <Pencil className="size-4" /> Change qty
                  </button>
                  <button
                    type="button"
                    aria-pressed={s?.mode === "remove"}
                    onClick={() => set(i.id, s?.mode === "remove" ? null : { mode: "remove", qty: "" })}
                    className={cn("inline-flex min-h-11 items-center justify-center gap-1.5 rounded-xl border text-sm font-medium", s?.mode === "remove" ? "border-danger bg-danger text-white" : "border-border")}
                  >
                    <Minus className="size-4" /> Remove
                  </button>
                  {s?.mode === "modify" ? (
                    <div className="col-span-2">
                      <DecimalInput label={`New quantity${i.unit ? ` (${unitShort(i.unit)})` : ""}`} value={s.qty} rule={{ ...QTY_RULE, label: "New quantity" }} onChange={(v) => set(i.id, { mode: "modify", qty: v })} />
                    </div>
                  ) : null}
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
    </Sheet>
  );
}

export interface FieldItem { id: string; proposedAction: string; locationLabel: string | null; quantity: string; unit: string }

/** Items captured after the contract (not in the baseline) → add as change-order work. */
export function FieldItemsSheet({ open, onClose, items, title, intro, onAdd, pending }: { open: boolean; onClose: () => void; items: FieldItem[]; title: string; intro: string; onAdd: (ids: string[]) => void; pending: boolean }) {
  const [sel, setSel] = useState<string[]>([]);
  const toggle = (id: string) => setSel((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));
  return (
    <Sheet
      open={open}
      onClose={onClose}
      wide
      title={title}
      footer={<Button size="lg" className="w-full" disabled={!sel.length || pending} onClick={() => { onAdd(sel); setSel([]); }}>Add {sel.length || ""} as new work</Button>}
    >
      <p className="mb-3 text-sm text-muted">{intro}</p>
      {items.length === 0 ? <p className="rounded-2xl border border-dashed border-border-strong px-4 py-6 text-center text-sm text-muted">Nothing new since the contract. Capture work on site, or add a line by hand.</p> : null}
      <ul className="divide-y divide-border rounded-2xl border border-border">
        {items.map((i) => (
          <li key={i.id}>
            <label className="flex min-h-14 cursor-pointer items-center gap-3 px-3 py-2">
              <input type="checkbox" checked={sel.includes(i.id)} onChange={() => toggle(i.id)} className="size-5 shrink-0 accent-[var(--brand)]" />
              <span className="min-w-0 flex-1">
                <span className="block text-sm">{i.proposedAction}</span>
                <span className="block text-xs text-muted">{[i.locationLabel, i.quantity ? `${qtyStr(i.quantity)} ${unitShort(i.unit)}` : null].filter(Boolean).join(" · ")}</span>
              </span>
            </label>
          </li>
        ))}
      </ul>
    </Sheet>
  );
}
