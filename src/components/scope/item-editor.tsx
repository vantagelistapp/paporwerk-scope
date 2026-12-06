"use client";
import { useState, useTransition, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { AlertTriangle, BookmarkPlus, Check, ChevronDown, Copy, Quote, Trash2, X } from "lucide-react";
import { Badge, Button, Field, FormError, Input, Select, Textarea } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import { Segmented } from "@/components/pricing/fields";
import { Sheet } from "@/components/pricing/sheet";
import type { ActionResult } from "@/server/action";
import { PRIORITIES, QUANTITY_STATUSES, SCOPE_CATEGORIES, SCOPE_STATUSES, TRADES, TRADE_LABELS, UNITS, UNIT_LABELS, type QuantityStatus } from "@/lib/contracts/domain";
import type { ReviewFlagCode } from "@/lib/contracts/trace";
import { CATEGORY_LABELS, FLAG_LABELS, PRIORITY_LABELS, QTY_STATUS_META, SCOPE_STATUS_LABELS, type ClientScopeItemFull } from "./types";

export type PhraseKind = "proposed_action" | "exclusion" | "assumption" | "material" | "note";
export interface ClientPhrase { id: string; kind: PhraseKind; text: string }
type R<T = null> = Promise<ActionResult<T>>;
export interface EditorActions {
  update: (id: string, patch: Record<string, unknown>) => R;
  confirm: (id: string) => R;
  resolveFlag: (id: string, code: ReviewFlagCode) => R;
  remove: (id: string) => R;
  duplicate: (id: string) => R<string>;
  addPhrase: (kind: PhraseKind, text: string, trade: string | null) => R<{ id: string; text: string }>;
  recordPhraseUse: (id: string) => R;
}

type Form = Record<
  | "proposedAction" | "areaId" | "locationLabel" | "trade" | "category" | "quantity" | "unit" | "quantityStatus" | "quantityNote"
  | "existingCondition" | "requestedWork" | "materialSpec" | "laborDescription" | "exclusions" | "assumptions" | "dependencies" | "notes"
  | "priority" | "status",
  string
>;
const fromItem = (i: ClientScopeItemFull): Form => ({
  proposedAction: i.proposedAction, areaId: i.areaId ?? "", locationLabel: i.locationLabel ?? "", trade: i.trade, category: i.category ?? "",
  quantity: i.quantity ?? "", unit: i.unit ?? "", quantityStatus: i.quantityStatus, quantityNote: i.quantityNote ?? "",
  existingCondition: i.existingCondition ?? "", requestedWork: i.requestedWork ?? "", materialSpec: i.materialSpec ?? "", laborDescription: i.laborDescription ?? "",
  exclusions: i.exclusions ?? "", assumptions: i.assumptions ?? "", dependencies: i.dependencies ?? "", notes: i.notes ?? "", priority: i.priority, status: i.status,
});

export function ScopeItemEditor({ projectId, item, areas, phrases: initialPhrases, canEdit, actions, evidence }: {
  projectId: string; item: ClientScopeItemFull; areas: { id: string; name: string }[]; phrases: ClientPhrase[]; canEdit: boolean; actions: EditorActions; evidence: ReactNode;
}) {
  const router = useRouter();
  const [base, setBase] = useState(() => fromItem(item));
  const [f, setF] = useState(base);
  const [seen, setSeen] = useState(item);
  if (seen !== item) {
    // Server re-rendered after a save: adopt fresh values.
    setSeen(item);
    const next = fromItem(item);
    setBase(next);
    setF(next);
  }
  const [phrases, setPhrases] = useState(initialPhrases);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [saved, setSaved] = useState(false);
  const [pending, start] = useTransition();
  const dirtyKeys = (Object.keys(f) as (keyof Form)[]).filter((k) => f[k] !== base[k]);
  const set = (k: keyof Form) => (v: string) => { setF((s) => ({ ...s, [k]: v })); setSaved(false); };

  const save = (thenConfirm = false) => {
    setError(null);
    setFieldErrors({});
    start(async () => {
      if (dirtyKeys.length) {
        const patch: Record<string, unknown> = {};
        for (const k of dirtyKeys) patch[k] = f[k] === "" ? null : f[k];
        if (patch.proposedAction === null) { setFieldErrors({ proposedAction: "Describe the work" }); return; }
        const r = await actions.update(item.id, patch);
        if (!r.ok) { setError(r.error); setFieldErrors(r.fieldErrors ?? {}); return; }
        setBase(f);
      }
      if (thenConfirm) {
        const r = await actions.confirm(item.id);
        if (!r.ok) { setError(r.error); return; }
      }
      setSaved(true);
    });
  };
  const run = <T,>(fn: () => R<T>, ok?: (d: T) => void) => {
    setError(null);
    start(async () => { const r = await fn(); if (!r.ok) setError(r.error); else ok?.(r.data); });
  };
  const ro = !canEdit;
  const phraseField = (k: keyof Form, kind: PhraseKind) => (
    <PhrasePicker kind={kind} phrases={phrases.filter((p) => p.kind === kind)} current={f[k]} disabled={ro}
      onPick={(p) => { set(k)(f[k] ? `${f[k]}\n${p.text}` : p.text); void actions.recordPhraseUse(p.id); }}
      onSave={(text) => run(() => actions.addPhrase(kind, text, f.trade || null), (p) => setPhrases((l) => (l.some((x) => x.id === p.id) ? l : [...l, { id: p.id, kind, text: p.text }])))} />
  );

  return (
    <div className="space-y-5 pb-28">
      <FormError message={error} />
      {item.flags.length > 0 && (
        <div className="space-y-2 rounded-2xl border border-warning/40 bg-warning-soft/50 p-4">
          <h3 className="text-sm font-semibold text-warning">Needs your review</h3>
          <ul className="space-y-2">
            {item.flags.map((fl, i) => (
              <li key={`${fl.code}${i}`} className="flex items-start gap-2 text-sm">
                <AlertTriangle className={cn("mt-0.5 size-4 shrink-0", fl.code === "safety_or_specialist" ? "text-danger" : "text-warning")} />
                <div className="min-w-0 flex-1">
                  <p className="font-medium text-text">{FLAG_LABELS[fl.code] ?? fl.code}</p>
                  <p className="text-muted">{fl.question ?? fl.message}</p>
                </div>
                {canEdit && fl.code !== "safety_or_specialist" && (
                  <button type="button" onClick={() => run(() => actions.resolveFlag(item.id, fl.code))} disabled={pending}
                    className="inline-flex min-h-11 shrink-0 items-center gap-1 rounded-lg px-2 text-sm font-medium text-muted hover:bg-surface hover:text-text">
                    <X className="size-4" /> Dismiss
                  </button>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Core */}
      <section className="space-y-4">
        <Field label="Work to be done" htmlFor="ed-action" error={fieldErrors.proposedAction}>
          <Textarea id="ed-action" value={f.proposedAction} readOnly={ro} onChange={(e) => set("proposedAction")(e.target.value)} />
        </Field>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label="Area" htmlFor="ed-area">
            <Select id="ed-area" value={f.areaId} disabled={ro} onChange={(e) => set("areaId")(e.target.value)}>
              <option value="">Unassigned</option>
              {areas.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
            </Select>
          </Field>
          <Field label="Location detail" htmlFor="ed-loc" hint="e.g. north wall, under sink">
            <Input id="ed-loc" value={f.locationLabel} readOnly={ro} onChange={(e) => set("locationLabel")(e.target.value)} />
          </Field>
          <Field label="Trade" htmlFor="ed-trade">
            <Select id="ed-trade" value={f.trade} disabled={ro} onChange={(e) => set("trade")(e.target.value)}>
              {TRADES.map((t) => <option key={t} value={t}>{TRADE_LABELS[t]}</option>)}
            </Select>
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Quantity" htmlFor="ed-qty" error={fieldErrors.quantity}>
              <Input id="ed-qty" inputMode="decimal" value={f.quantity} readOnly={ro} placeholder="Not stated"
                onChange={(e) => { set("quantity")(e.target.value); if (e.target.value && f.quantityStatus === "missing") set("quantityStatus")("confirmed"); }} />
            </Field>
            <Field label="Unit" htmlFor="ed-unit">
              <Input id="ed-unit" list="ed-units" value={f.unit} readOnly={ro} onChange={(e) => set("unit")(e.target.value)} />
              <datalist id="ed-units">{UNITS.map((u) => <option key={u} value={u}>{UNIT_LABELS[u].long}</option>)}</datalist>
            </Field>
          </div>
        </div>
        <div className="space-y-1.5">
          <span className="block text-sm font-medium">Quantity status</span>
          <Segmented<QuantityStatus> label="Quantity status" value={f.quantityStatus as QuantityStatus} disabled={ro} size="sm" onChange={set("quantityStatus")}
            options={QUANTITY_STATUSES.map((s) => ({ value: s, label: QTY_STATUS_META[s].label }))} />
        </div>
        {(f.quantityNote || f.quantityStatus !== "confirmed") && (
          <Field label="Quantity note" htmlFor="ed-qnote" hint="What was said, or how the number was measured">
            <Input id="ed-qnote" value={f.quantityNote} readOnly={ro} onChange={(e) => set("quantityNote")(e.target.value)} />
          </Field>
        )}
      </section>

      {/* More details */}
      <details className="group rounded-2xl border border-border bg-surface shadow-card" open={!!(item.existingCondition || item.exclusions || item.assumptions || item.materialSpec || item.notes)}>
        <summary className="flex min-h-12 cursor-pointer list-none items-center justify-between px-4 font-medium">
          More details <ChevronDown className="size-4 text-muted transition-transform group-open:rotate-180" />
        </summary>
        <div className="space-y-4 border-t border-border p-4">
          <Field label="Existing condition" htmlFor="ed-cond"><Textarea id="ed-cond" value={f.existingCondition} readOnly={ro} onChange={(e) => set("existingCondition")(e.target.value)} /></Field>
          <Field label="Requested work (as described)" htmlFor="ed-req"><Textarea id="ed-req" value={f.requestedWork} readOnly={ro} onChange={(e) => set("requestedWork")(e.target.value)} /></Field>
          <Field label={<LabelRow label="Material spec" picker={phraseField("materialSpec", "material")} />} htmlFor="ed-mat"><Textarea id="ed-mat" value={f.materialSpec} readOnly={ro} onChange={(e) => set("materialSpec")(e.target.value)} /></Field>
          <Field label="Labor description" htmlFor="ed-labor"><Textarea id="ed-labor" value={f.laborDescription} readOnly={ro} onChange={(e) => set("laborDescription")(e.target.value)} /></Field>
          <Field label={<LabelRow label="Exclusions" picker={phraseField("exclusions", "exclusion")} />} htmlFor="ed-excl"><Textarea id="ed-excl" value={f.exclusions} readOnly={ro} onChange={(e) => set("exclusions")(e.target.value)} /></Field>
          <Field label={<LabelRow label="Assumptions" picker={phraseField("assumptions", "assumption")} />} htmlFor="ed-assm"><Textarea id="ed-assm" value={f.assumptions} readOnly={ro} onChange={(e) => set("assumptions")(e.target.value)} /></Field>
          <Field label="Dependencies" htmlFor="ed-dep" hint="Work that must happen first"><Textarea id="ed-dep" value={f.dependencies} readOnly={ro} onChange={(e) => set("dependencies")(e.target.value)} /></Field>
          <Field label={<LabelRow label="Notes" picker={phraseField("notes", "note")} />} htmlFor="ed-notes"><Textarea id="ed-notes" value={f.notes} readOnly={ro} onChange={(e) => set("notes")(e.target.value)} /></Field>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <Field label="Priority" htmlFor="ed-pri">
              <Select id="ed-pri" value={f.priority} disabled={ro} onChange={(e) => set("priority")(e.target.value)}>
                {PRIORITIES.map((p) => <option key={p} value={p}>{PRIORITY_LABELS[p]}</option>)}
              </Select>
            </Field>
            <Field label="Status" htmlFor="ed-status">
              <Select id="ed-status" value={f.status} disabled={ro} onChange={(e) => set("status")(e.target.value)}>
                {SCOPE_STATUSES.map((s) => <option key={s} value={s}>{SCOPE_STATUS_LABELS[s]}</option>)}
              </Select>
            </Field>
            <Field label="Category" htmlFor="ed-cat">
              <Select id="ed-cat" value={f.category} disabled={ro} onChange={(e) => set("category")(e.target.value)}>
                <option value="">—</option>
                {SCOPE_CATEGORIES.map((c) => <option key={c} value={c}>{CATEGORY_LABELS[c]}</option>)}
              </Select>
            </Field>
          </div>
        </div>
      </details>

      {/* Evidence */}
      <details className="group rounded-2xl border border-border bg-surface shadow-card" open>
        <summary className="flex min-h-12 cursor-pointer list-none items-center justify-between px-4 font-medium">
          <span className="inline-flex items-center gap-2"><Quote className="size-4 text-muted" /> Evidence</span>
          <ChevronDown className="size-4 text-muted transition-transform group-open:rotate-180" />
        </summary>
        <div className="border-t border-border p-4">{evidence}</div>
      </details>

      {canEdit && (
        <div className="flex flex-wrap gap-2">
          <Button variant="ghost" disabled={pending} onClick={() => run(() => actions.duplicate(item.id), (id) => router.push(`/app/projects/${projectId}/scope/${id}`))}>
            <Copy className="size-4" /> Duplicate
          </Button>
          <Button variant="ghost" className="text-danger" disabled={pending}
            onClick={() => { if (confirm("Delete this scope item?")) run(() => actions.remove(item.id), () => router.push(`/app/projects/${projectId}/scope`)); }}>
            <Trash2 className="size-4" /> Delete
          </Button>
        </div>
      )}

      {canEdit && (
        <div className="fixed inset-x-0 bottom-0 z-20 border-t border-border bg-surface/95 px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] backdrop-blur lg:sticky lg:rounded-2xl lg:border">
          <div className="mx-auto flex max-w-3xl items-center gap-2">
            <span className="hidden flex-1 text-sm text-muted sm:block" aria-live="polite">
              {pending ? "Saving…" : dirtyKeys.length ? `${dirtyKeys.length} unsaved change${dirtyKeys.length === 1 ? "" : "s"}` : saved ? "Saved" : item.confirmed ? "Confirmed by you" : "Not yet confirmed"}
            </span>
            <Button variant="secondary" className="flex-1 sm:flex-none" disabled={pending || !dirtyKeys.length} onClick={() => save(false)}>Save</Button>
            <Button className="flex-1 sm:flex-none" disabled={pending} onClick={() => save(true)}>
              <Check className="size-4" /> {dirtyKeys.length ? "Save & confirm" : "Confirm"}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

function LabelRow({ label, picker }: { label: string; picker: ReactNode }) {
  return <span className="flex items-center justify-between gap-2">{label}{picker}</span>;
}

export function PhrasePicker({ kind, phrases, current, disabled, onPick, onSave }: {
  kind: PhraseKind; phrases: ClientPhrase[]; current: string; disabled: boolean; onPick: (p: ClientPhrase) => void; onSave: (text: string) => void;
}) {
  const [open, setOpen] = useState(false);
  if (disabled) return null;
  const title = { exclusion: "Saved exclusions", assumption: "Saved assumptions", material: "Saved materials", note: "Saved notes", proposed_action: "Saved work descriptions" }[kind];
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className="inline-flex min-h-9 items-center gap-1 rounded-lg px-2 text-xs font-medium text-brand hover:bg-brand-soft">
        <BookmarkPlus className="size-3.5" /> Phrases{phrases.length ? <Badge>{phrases.length}</Badge> : null}
      </button>
      <Sheet open={open} onClose={() => setOpen(false)} title={title}>
        <div className="space-y-3">
          {phrases.length === 0 ? <p className="text-sm text-muted">No saved phrases yet. Type text in the field, then save it here to reuse it on other items.</p> : (
            <ul className="divide-y divide-border rounded-xl border border-border">
              {phrases.map((p) => (
                <li key={p.id}>
                  <button type="button" className="min-h-12 w-full px-4 py-3 text-left text-[15px] hover:bg-surface-2" onClick={() => { onPick(p); setOpen(false); }}>{p.text}</button>
                </li>
              ))}
            </ul>
          )}
          {current.trim() && !phrases.some((p) => p.text.toLowerCase() === current.trim().toLowerCase()) && (
            <Button variant="secondary" className="w-full" onClick={() => onSave(current.trim())}>
              <BookmarkPlus className="size-4" /> Save current text as a phrase
            </Button>
          )}
        </div>
      </Sheet>
    </>
  );
}
