"use client";
import { useState, useTransition } from "react";
import { ChevronDown, Pencil, Plus, Trash2 } from "lucide-react";
import { Badge, Button, EmptyState, Field, FormError, Input, Section, Select, Textarea } from "@/components/ui";
import { Sheet } from "@/components/pricing/sheet";
import type { ActionResult } from "@/server/action";
import { SCOPE_CATEGORIES, TRADES, TRADE_LABELS, UNITS, UNIT_LABELS, type Trade } from "@/lib/contracts/domain";
import type { TemplateItem } from "@/lib/templates/system";
import { CATEGORY_LABELS, unitShort } from "./types";

interface TplView { id: string; name: string; trade: string; description: string | null; items: TemplateItem[] }
type PhraseKind = "proposed_action" | "exclusion" | "assumption" | "material" | "note";
type R<T = null> = Promise<ActionResult<T>>;
type ItemDraft = { key: string; proposedAction: string; trade: string; category: string; unit: string | null; materialSpec?: string; laborDescription?: string; exclusions?: string; assumptions?: string };
export interface TemplatesActions {
  create: (input: { name: string; trade: string; description?: string | null; items: ItemDraft[] }) => R<string>;
  update: (id: string, input: { name?: string; trade?: string; description?: string | null; items?: ItemDraft[] }) => R;
  remove: (id: string) => R;
  addPhrase: (kind: PhraseKind, text: string) => R;
  deletePhrase: (id: string) => R;
}
const PHRASE_KIND_LABELS: Record<PhraseKind, string> = {
  exclusion: "Exclusions", assumption: "Assumptions", material: "Materials", note: "Notes", proposed_action: "Work descriptions",
};
const tradeLabel = (t: string) => TRADE_LABELS[t as Trade] ?? t;

export function TemplatesManager({ system, org, canCreate, canEdit, phrases, actions }: {
  system: TplView[]; org: TplView[]; canCreate: boolean; canEdit: boolean;
  phrases: { id: string; kind: string; text: string; useCount: number }[]; actions: TemplatesActions;
}) {
  const [editing, setEditing] = useState<TplView | "new" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const run = (fn: () => R<unknown>, ok?: () => void) => {
    setError(null);
    start(async () => { const r = await fn(); if (!r.ok) setError(r.error); else ok?.(); });
  };

  return (
    <div>
      <FormError message={error} />
      <Section title="Your company templates" action={canCreate ? <Button size="sm" className="h-11" onClick={() => setEditing("new")}><Plus className="size-4" /> New</Button> : null}>
        {org.length === 0 ? (
          <EmptyState title="No company templates yet" body={canCreate ? "Create one here, or select items on a project's Scope tab (desktop) and choose “Save as template”." : "Company templates are available on the Pro and Business plans."} />
        ) : (
          <ul className="space-y-2">
            {org.map((t) => (
              <TemplateCard key={t.id} t={t} actions={canCreate ? (
                <>
                  <Button variant="ghost" size="sm" className="h-11" onClick={() => setEditing(t)}><Pencil className="size-4" /> Edit</Button>
                  <Button variant="ghost" size="sm" className="h-11 text-danger" disabled={pending}
                    onClick={() => { if (confirm(`Delete template “${t.name}”?`)) run(() => actions.remove(t.id)); }}><Trash2 className="size-4" /> Delete</Button>
                </>
              ) : canEdit ? (
                <Button variant="ghost" size="sm" className="h-11 text-danger" disabled={pending}
                  onClick={() => { if (confirm(`Delete template “${t.name}”?`)) run(() => actions.remove(t.id)); }}><Trash2 className="size-4" /> Delete</Button>
              ) : null} />
            ))}
          </ul>
        )}
      </Section>

      <Section title="Built-in trade templates">
        <ul className="space-y-2">
          {system.map((t) => <TemplateCard key={t.id} t={t} />)}
        </ul>
      </Section>

      <PhrasesSection phrases={phrases} canEdit={canEdit} pending={pending} run={run} actions={actions} />

      {editing && (
        <TemplateEditor key={editing === "new" ? "new" : editing.id} initial={editing === "new" ? null : editing} pending={pending} onClose={() => setEditing(null)}
          onSave={(d) => run(() => (editing === "new" ? actions.create(d) : actions.update(editing.id, d)), () => setEditing(null))} />
      )}
    </div>
  );
}

function TemplateCard({ t, actions }: { t: TplView; actions?: React.ReactNode }) {
  return (
    <li>
      <details className="group rounded-2xl border border-border bg-surface shadow-card">
        <summary className="flex min-h-14 cursor-pointer list-none items-center gap-3 px-4 py-3">
          <span className="min-w-0 flex-1">
            <span className="block font-medium">{t.name}</span>
            <span className="block text-sm text-muted">{tradeLabel(t.trade)} · {t.items.length} items</span>
          </span>
          <ChevronDown className="size-4 text-muted transition-transform group-open:rotate-180" />
        </summary>
        <div className="border-t border-border px-4 py-3">
          {t.description ? <p className="mb-2 text-sm text-muted">{t.description}</p> : null}
          <ul className="space-y-1.5 text-sm">
            {t.items.map((i) => (
              <li key={i.key} className="flex items-start justify-between gap-3">
                <span>{i.proposedAction}{i.exclusions ? <span className="block text-xs text-muted">Excludes: {i.exclusions}</span> : null}</span>
                {i.unit ? <Badge>{unitShort(i.unit)}</Badge> : null}
              </li>
            ))}
          </ul>
          {actions ? <div className="mt-3 flex flex-wrap gap-2 border-t border-border pt-2">{actions}</div> : null}
        </div>
      </details>
    </li>
  );
}

function TemplateEditor({ initial, pending, onClose, onSave }: {
  initial: TplView | null; pending: boolean; onClose: () => void;
  onSave: (d: { name: string; trade: string; description: string | null; items: ItemDraft[] }) => void;
}) {
  const [name, setName] = useState(initial?.name ?? "");
  const [trade, setTrade] = useState(initial?.trade ?? "general");
  const [desc, setDesc] = useState(initial?.description ?? "");
  const [items, setItems] = useState<ItemDraft[]>(
    initial?.items.map((i) => ({ ...i, unit: i.unit ?? null })) ?? [{ key: "i1", proposedAction: "", trade: "general", category: "repair", unit: null }],
  );
  const patch = (idx: number, p: Partial<ItemDraft>) => setItems((l) => l.map((x, i) => (i === idx ? { ...x, ...p } : x)));
  const nextKey = () => {
    let n = items.length + 1;
    while (items.some((i) => i.key === `i${n}`)) n++;
    return `i${n}`;
  };
  const valid = name.trim() && items.length > 0 && items.every((i) => i.proposedAction.trim());
  return (
    <Sheet open onClose={onClose} title={initial ? "Edit template" : "New template"} wide
      footer={<Button className="w-full" disabled={pending || !valid} onClick={() => onSave({ name: name.trim(), trade, description: desc.trim() || null, items: items.map((i) => ({ ...i, proposedAction: i.proposedAction.trim() })) })}>Save template</Button>}>
      <div className="space-y-4">
        <Field label="Name" htmlFor="te-name"><Input id="te-name" value={name} onChange={(e) => setName(e.target.value)} /></Field>
        <Field label="Trade" htmlFor="te-trade">
          <Select id="te-trade" value={trade} onChange={(e) => setTrade(e.target.value)}>{TRADES.map((t) => <option key={t} value={t}>{TRADE_LABELS[t]}</option>)}</Select>
        </Field>
        <Field label="Description (optional)" htmlFor="te-desc"><Textarea id="te-desc" value={desc} onChange={(e) => setDesc(e.target.value)} /></Field>
        <div className="space-y-3">
          <h3 className="text-sm font-semibold">Items</h3>
          {items.map((it, idx) => (
            <div key={it.key} className="space-y-2 rounded-xl border border-border p-3">
              <Textarea aria-label={`Item ${idx + 1} work`} className="min-h-16" value={it.proposedAction} placeholder="Describe the work" onChange={(e) => patch(idx, { proposedAction: e.target.value })} />
              <div className="grid grid-cols-3 gap-2">
                <Select aria-label="Trade" value={it.trade} onChange={(e) => patch(idx, { trade: e.target.value })}>{TRADES.map((t) => <option key={t} value={t}>{TRADE_LABELS[t]}</option>)}</Select>
                <Select aria-label="Category" value={it.category} onChange={(e) => patch(idx, { category: e.target.value })}>{SCOPE_CATEGORIES.map((c) => <option key={c} value={c}>{CATEGORY_LABELS[c]}</option>)}</Select>
                <Select aria-label="Unit" value={it.unit ?? ""} onChange={(e) => patch(idx, { unit: e.target.value || null })}>
                  <option value="">No unit</option>
                  {UNITS.map((u) => <option key={u} value={u}>{UNIT_LABELS[u].short}</option>)}
                  {it.unit && !(UNITS as readonly string[]).includes(it.unit) ? <option value={it.unit}>{it.unit}</option> : null}
                </Select>
              </div>
              <div className="flex justify-end">
                <Button variant="ghost" size="sm" className="h-11 text-danger" disabled={items.length === 1} onClick={() => setItems((l) => l.filter((_, i) => i !== idx))}><Trash2 className="size-4" /> Remove</Button>
              </div>
            </div>
          ))}
          <Button variant="secondary" className="w-full" onClick={() => setItems((l) => [...l, { key: nextKey(), proposedAction: "", trade, category: "repair", unit: null }])}><Plus className="size-4" /> Add item</Button>
        </div>
      </div>
    </Sheet>
  );
}

function PhrasesSection({ phrases, canEdit, pending, run, actions }: {
  phrases: { id: string; kind: string; text: string; useCount: number }[]; canEdit: boolean; pending: boolean;
  run: (fn: () => R<unknown>, ok?: () => void) => void; actions: TemplatesActions;
}) {
  const [kind, setKind] = useState<PhraseKind>("exclusion");
  const [text, setText] = useState("");
  const list = phrases.filter((p) => p.kind === kind);
  return (
    <Section title="Saved phrases">
      <p className="mb-3 text-sm text-muted">Reusable exclusions, assumptions, materials and notes. Pick them from the “Phrases” button when editing a scope item.</p>
      <Select aria-label="Phrase type" value={kind} onChange={(e) => setKind(e.target.value as PhraseKind)} className="mb-3">
        {(Object.keys(PHRASE_KIND_LABELS) as PhraseKind[]).map((k) => <option key={k} value={k}>{PHRASE_KIND_LABELS[k]} ({phrases.filter((p) => p.kind === k).length})</option>)}
      </Select>
      {canEdit && (
        <form className="mb-3 flex gap-2" onSubmit={(e) => { e.preventDefault(); if (text.trim()) run(() => actions.addPhrase(kind, text.trim()), () => setText("")); }}>
          <Input aria-label="New phrase" value={text} placeholder="Add a phrase…" onChange={(e) => setText(e.target.value)} className="flex-1" />
          <Button type="submit" className="h-12" disabled={pending || !text.trim()}><Plus className="size-4" /> Add</Button>
        </form>
      )}
      {list.length === 0 ? <p className="text-sm text-muted">No saved {PHRASE_KIND_LABELS[kind].toLowerCase()} yet.</p> : (
        <ul className="divide-y divide-border rounded-2xl border border-border bg-surface">
          {list.map((p) => (
            <li key={p.id} className="flex items-center gap-2 px-4 py-2">
              <span className="min-w-0 flex-1 text-[15px]">{p.text}</span>
              {p.useCount > 0 && <span className="text-xs text-muted">used {p.useCount}×</span>}
              {canEdit && (
                <button type="button" aria-label="Delete phrase" disabled={pending} onClick={() => run(() => actions.deletePhrase(p.id))}
                  className="flex size-11 items-center justify-center rounded-lg text-muted hover:bg-danger-soft hover:text-danger"><Trash2 className="size-4" /></button>
              )}
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}
