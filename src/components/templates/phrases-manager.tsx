"use client";
import { useState, useTransition } from "react";
import { Plus, Trash2 } from "lucide-react";
import { Button, FormError, Input, Section, Select } from "@/components/ui";
import type { ActionResult } from "@/server/action";

type PhraseKind = "proposed_action" | "exclusion" | "assumption" | "material" | "note";
type R<T = null> = Promise<ActionResult<T>>;
export interface PhraseActions {
  addPhrase: (kind: PhraseKind, text: string) => R;
  deletePhrase: (id: string) => R;
}
const PHRASE_KIND_LABELS: Record<PhraseKind, string> = {
  exclusion: "Exclusions", assumption: "Assumptions", material: "Materials", note: "Notes", proposed_action: "Work descriptions",
};

/** Saved phrases (exclusions, assumptions, …) shown under the template library. */
export function PhrasesManager({ phrases, canEdit, actions }: { phrases: { id: string; kind: string; text: string; useCount: number }[]; canEdit: boolean; actions: PhraseActions }) {
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const run = (fn: () => R<unknown>, ok?: () => void) => {
    setError(null);
    start(async () => { const r = await fn(); if (!r.ok) setError(r.error); else ok?.(); });
  };
  return (
    <>
      <FormError message={error} />
      <PhrasesSection phrases={phrases} canEdit={canEdit} pending={pending} run={run} actions={actions} />
    </>
  );
}

function PhrasesSection({ phrases, canEdit, pending, run, actions }: {
  phrases: { id: string; kind: string; text: string; useCount: number }[]; canEdit: boolean; pending: boolean;
  run: (fn: () => R<unknown>, ok?: () => void) => void; actions: PhraseActions;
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
