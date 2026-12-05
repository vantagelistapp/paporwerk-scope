"use client";
import { useState, useTransition } from "react";
import { ArrowDown, ArrowUp, Check, Pencil, Plus, Trash2, X } from "lucide-react";
import { Button, FormError, Input } from "@/components/ui";
import { addAreaAction, deleteAreaAction, renameAreaAction, reorderAreasAction } from "@/app/app/projects/[id]/actions";

type Area = { id: string; name: string; kind: string };
const SUGGESTIONS = ["Kitchen", "Living room", "Bathroom", "Primary bedroom", "Bedroom 2", "Hallway", "Laundry", "Garage", "Basement", "Exterior", "Roof"];

const iconBtn = "flex size-11 shrink-0 items-center justify-center rounded-xl text-muted hover:bg-surface-2 hover:text-text disabled:opacity-30 disabled:pointer-events-none";

export function AreaManager({ projectId, areas, canEdit }: { projectId: string; areas: Area[]; canEdit: boolean }) {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);

  const run = (fn: () => Promise<{ ok: boolean; error?: string }>, after?: () => void) =>
    start(async () => {
      setError(null);
      const r = await fn();
      if (!r.ok) setError(r.error ?? "Something went wrong");
      else after?.();
    });

  const add = (n: string) => {
    if (!n.trim()) return;
    run(() => addAreaAction(projectId, n), () => setName(""));
  };
  const move = (i: number, dir: -1 | 1) => {
    const ids = areas.map((a) => a.id);
    const j = i + dir;
    if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    run(() => reorderAreasAction(projectId, ids));
  };
  const existing = new Set(areas.map((a) => a.name.toLowerCase()));
  const suggestions = SUGGESTIONS.filter((s) => !existing.has(s.toLowerCase())).slice(0, 6);

  return (
    <div className="space-y-3" aria-busy={pending}>
      <FormError message={error} />
      {areas.length === 0 ? (
        <p className="text-sm text-muted">No areas yet. Areas are added automatically when you name a room while capturing, or add them here.</p>
      ) : (
        <ul className="divide-y divide-border rounded-xl border border-border">
          {areas.map((a, i) => (
            <li key={a.id} className="flex min-h-14 items-center gap-1 pl-3.5 pr-1">
              {editing === a.id ? (
                <form
                  className="flex flex-1 items-center gap-1 py-1.5"
                  onSubmit={(e) => { e.preventDefault(); run(() => renameAreaAction(projectId, a.id, draft), () => setEditing(null)); }}
                >
                  <Input autoFocus value={draft} onChange={(e) => setDraft(e.target.value)} aria-label="Area name" maxLength={120} className="h-11" />
                  <button type="submit" className={iconBtn} aria-label="Save name" disabled={pending || !draft.trim()}><Check className="size-5" /></button>
                  <button type="button" className={iconBtn} aria-label="Cancel" onClick={() => setEditing(null)}><X className="size-5" /></button>
                </form>
              ) : confirmDelete === a.id ? (
                <div className="flex flex-1 flex-wrap items-center justify-between gap-2 py-2">
                  <span className="text-sm">Delete <strong>{a.name}</strong>? Items stay in the project without an area.</span>
                  <span className="flex gap-2">
                    <Button size="sm" variant="secondary" onClick={() => setConfirmDelete(null)}>Cancel</Button>
                    <Button size="sm" variant="danger" disabled={pending} onClick={() => run(() => deleteAreaAction(projectId, a.id), () => setConfirmDelete(null))}>Delete</Button>
                  </span>
                </div>
              ) : (
                <>
                  <span className="min-w-0 flex-1 truncate text-[15px]">{a.name}</span>
                  {canEdit && (
                    <>
                      <button type="button" className={iconBtn} aria-label={`Move ${a.name} up`} disabled={pending || i === 0} onClick={() => move(i, -1)}><ArrowUp className="size-[18px]" /></button>
                      <button type="button" className={iconBtn} aria-label={`Move ${a.name} down`} disabled={pending || i === areas.length - 1} onClick={() => move(i, 1)}><ArrowDown className="size-[18px]" /></button>
                      <button type="button" className={iconBtn} aria-label={`Rename ${a.name}`} onClick={() => { setEditing(a.id); setDraft(a.name); }}><Pencil className="size-[18px]" /></button>
                      <button type="button" className={iconBtn} aria-label={`Delete ${a.name}`} onClick={() => setConfirmDelete(a.id)}><Trash2 className="size-[18px]" /></button>
                    </>
                  )}
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      {canEdit && (
        <>
          <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); add(name); }}>
            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Add an area, e.g. Master bathroom" aria-label="New area name" maxLength={120} />
            <Button type="submit" variant="secondary" size="lg" disabled={pending || !name.trim()} aria-label="Add area"><Plus className="size-5" /><span className="hidden sm:inline">Add</span></Button>
          </form>
          {suggestions.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {suggestions.map((s) => (
                <button key={s} type="button" disabled={pending} onClick={() => add(s)} className="h-10 rounded-full border border-border bg-surface px-3.5 text-sm text-muted hover:border-border-strong hover:text-text">
                  + {s}
                </button>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}
