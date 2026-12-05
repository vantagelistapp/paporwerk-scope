"use client";
import { useEffect, useMemo, useState, useTransition } from "react";
import { ArrowDown, ArrowUp, Calendar, Camera, Check, CheckCircle2, ClipboardList, ImagePlus, ListChecks, Plus, Trash2, User } from "lucide-react";
import { Badge, Button, EmptyState, Field, FormError, Input, Select, Textarea } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import type { ActionResult } from "@/server/action";
import { PRIORITIES, TRADES, TRADE_LABELS, type Trade } from "@/lib/contracts/domain";
import { Segmented } from "@/components/pricing/fields";
import { Sheet } from "@/components/pricing/sheet";
import { PUNCH_STATUS_LABELS, type ClientPunch } from "./types";

type Status = ClientPunch["status"];
type Thumb = { id: string; thumbUrl: string; caption: string | null };
export interface PunchActions {
  quickAdd: (title: string, areaId: string | null) => Promise<ActionResult<ClientPunch>>;
  update: (id: string, patch: Record<string, unknown>) => Promise<ActionResult<ClientPunch>>;
  setStatus: (id: string, status: Status) => Promise<ActionResult<ClientPunch>>;
  toggle: (id: string) => Promise<ActionResult<ClientPunch>>;
  remove: (id: string) => Promise<ActionResult<null>>;
  reorder: (ids: string[]) => Promise<ActionResult<null>>;
  fromScope: (ids: string[]) => Promise<ActionResult<number>>;
  photos: (id: string) => Promise<ActionResult<Thumb[]>>;
  linkPhoto: (id: string, photoId: string, linked: boolean) => Promise<ActionResult<null>>;
}
type Filter = "active" | "all" | Status;
const FILTERS: { value: Filter; label: string }[] = [
  { value: "active", label: "To do" },
  { value: "all", label: "All" },
  { value: "done", label: "Done" },
  { value: "verified", label: "Verified" },
];
const isComplete = (s: Status) => s === "done" || s === "verified";
const today = () => new Date().toISOString().slice(0, 10);
const fmtDate = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString(undefined, { month: "short", day: "numeric" });

export function PunchList({
  projectId, initialItems, areas, scopeItems, projectPhotos, canEdit, actions,
}: {
  projectId: string; initialItems: ClientPunch[]; areas: { id: string; name: string }[];
  scopeItems: { id: string; proposedAction: string; locationLabel: string | null; hasPunch: boolean }[];
  projectPhotos: Thumb[]; canEdit: boolean; actions: PunchActions;
}) {
  const [items, setItems] = useState(initialItems);
  const [filter, setFilter] = useState<Filter>("active");
  const [areaFilter, setAreaFilter] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [reorder, setReorder] = useState(false);
  const [scopeOpen, setScopeOpen] = useState(false);
  const [, start] = useTransition();

  // Keep in sync when the server re-renders (e.g. after "add from scope").
  const [seen, setSeen] = useState(initialItems);
  if (seen !== initialItems) {
    setSeen(initialItems);
    setItems(initialItems);
  }

  const total = items.length;
  const complete = items.filter((i) => isComplete(i.status)).length;
  const verified = items.filter((i) => i.status === "verified").length;
  const visible = useMemo(
    () => items.filter((i) => (filter === "all" ? true : filter === "active" ? !isComplete(i.status) : i.status === filter) && (!areaFilter || i.areaId === areaFilter)),
    [items, filter, areaFilter],
  );
  const upsert = (row: ClientPunch) => setItems((l) => l.map((i) => (i.id === row.id ? { ...row, areaName: areas.find((a) => a.id === row.areaId)?.name ?? null, photoCount: i.photoCount } : i)));

  const toggle = (it: ClientPunch) => {
    const next: Status = isComplete(it.status) ? "open" : "done";
    setItems((l) => l.map((i) => (i.id === it.id ? { ...i, status: next } : i)));
    start(async () => {
      const r = await actions.toggle(it.id);
      if (!r.ok) {
        setError(r.error);
        setItems((l) => l.map((i) => (i.id === it.id ? it : i)));
      } else upsert(r.data);
    });
  };
  const move = (id: string, dir: -1 | 1) => {
    const idx = items.findIndex((i) => i.id === id);
    const j = idx + dir;
    if (idx < 0 || j < 0 || j >= items.length) return;
    const next = [...items];
    [next[idx], next[j]] = [next[j], next[idx]];
    setItems(next);
    start(async () => {
      const r = await actions.reorder(next.map((i) => i.id));
      if (!r.ok) setError(r.error);
    });
  };

  const detail = items.find((i) => i.id === detailId) ?? null;
  const pct = total ? Math.round((complete / total) * 100) : 0;

  return (
    <div className="space-y-4">
      {canEdit ? <QuickAdd projectId={projectId} areas={areas} defaultArea={areaFilter} onAdd={async (title, areaId) => {
        const r = await actions.quickAdd(title, areaId);
        if (!r.ok) return r.error;
        setItems((l) => [{ ...r.data, areaName: areas.find((a) => a.id === r.data.areaId)?.name ?? null }, ...l]);
        if (filter !== "active" && filter !== "all" && filter !== "open") setFilter("active");
        return null;
      }} /> : null}

      <div className="rounded-2xl border border-border bg-surface p-4 shadow-card">
        <div className="flex items-baseline justify-between gap-3">
          <p className="text-[15px] font-semibold"><span className="tabular">{complete}</span> of <span className="tabular">{total}</span> complete</p>
          <p className="text-xs text-muted">{verified ? `${verified} verified · ` : ""}{total - complete} to do</p>
        </div>
        <div className="mt-2.5 h-2.5 overflow-hidden rounded-full bg-surface-3" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label="Punch list progress">
          <div className="h-full rounded-full bg-success transition-[width]" style={{ width: `${pct}%` }} />
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <div className="min-w-0 flex-1 basis-64">
          <Segmented label="Filter by status" value={filter} onChange={setFilter} options={FILTERS} />
        </div>
        {areas.length ? (
          <Select aria-label="Filter by area" value={areaFilter} onChange={(e) => setAreaFilter(e.target.value)} className="h-11 w-auto min-w-36 flex-none">
            <option value="">All areas</option>
            {areas.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </Select>
        ) : null}
      </div>
      {canEdit ? (
        <div className="flex flex-wrap gap-2">
          <Button variant="ghost" size="sm" className="h-11" onClick={() => setScopeOpen(true)} disabled={scopeItems.length === 0}><ListChecks className="size-4" /> Add from scope</Button>
          <Button variant="ghost" size="sm" className="h-11" aria-pressed={reorder} onClick={() => { setReorder((r) => !r); setFilter("all"); setAreaFilter(""); }}>
            {reorder ? <><Check className="size-4" /> Done reordering</> : <><ArrowDown className="size-4" /> Reorder</>}
          </Button>
        </div>
      ) : null}
      <FormError message={error} />

      {total === 0 ? (
        <EmptyState icon={<ClipboardList />} title="No punch items yet" body="Type an item above and press Add — or pull items in from the scope. Tap the circle to check items off as they're finished." />
      ) : visible.length === 0 ? (
        <p className="rounded-2xl border border-dashed border-border-strong px-4 py-8 text-center text-sm text-muted">
          {filter === "active" ? "Nothing left to do here. Nice work." : "No items match this filter."}
        </p>
      ) : (
        <ul className="divide-y divide-border overflow-hidden rounded-2xl border border-border bg-surface shadow-card">
          {visible.map((it, idx) => {
            const overdue = it.dueDate && !isComplete(it.status) && it.dueDate < today();
            return (
              <li key={it.id} className="flex items-stretch">
                <button
                  type="button"
                  onClick={() => canEdit && toggle(it)}
                  disabled={!canEdit}
                  aria-label={isComplete(it.status) ? `Reopen: ${it.title}` : `Mark done: ${it.title}`}
                  aria-pressed={isComplete(it.status)}
                  className="flex w-16 shrink-0 items-center justify-center disabled:opacity-60"
                >
                  <span className={cn("flex size-8 items-center justify-center rounded-full border-2 transition-colors", isComplete(it.status) ? "border-success bg-success text-white" : "border-border-strong")}>
                    {isComplete(it.status) ? <Check className="size-5" strokeWidth={3} /> : null}
                  </span>
                </button>
                <button type="button" onClick={() => setDetailId(it.id)} className="min-h-16 min-w-0 flex-1 py-3 pr-3 text-left">
                  <span className={cn("block text-[15px] leading-snug", isComplete(it.status) ? "text-muted line-through decoration-1" : "text-text")}>{it.title}</span>
                  <span className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
                    {it.status === "in_progress" ? <Badge tone="info">In progress</Badge> : null}
                    {it.status === "verified" ? <Badge tone="success"><CheckCircle2 className="size-3" /> Verified</Badge> : null}
                    {it.priority === "high" || it.priority === "urgent" ? <Badge tone={it.priority === "urgent" ? "danger" : "warning"}>{it.priority === "urgent" ? "Urgent" : "High"}</Badge> : null}
                    {it.areaName ? <span>{it.areaName}</span> : null}
                    {it.assignee ? <span className="inline-flex items-center gap-1"><User className="size-3" /> {it.assignee}</span> : null}
                    {it.dueDate ? <span className={cn("inline-flex items-center gap-1", overdue && "font-medium text-danger")}><Calendar className="size-3" /> {fmtDate(it.dueDate)}</span> : null}
                    {it.photoCount ? <span className="inline-flex items-center gap-1"><Camera className="size-3" /> {it.photoCount}</span> : null}
                  </span>
                </button>
                {reorder ? (
                  <div className="flex shrink-0 flex-col justify-center pr-1">
                    <button type="button" aria-label="Move up" disabled={idx === 0} onClick={() => move(it.id, -1)} className="flex size-11 items-center justify-center rounded-lg text-muted hover:bg-surface-2 disabled:opacity-30"><ArrowUp className="size-4" /></button>
                    <button type="button" aria-label="Move down" disabled={idx === visible.length - 1} onClick={() => move(it.id, 1)} className="flex size-11 items-center justify-center rounded-lg text-muted hover:bg-surface-2 disabled:opacity-30"><ArrowDown className="size-4" /></button>
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}

      <PunchDetailSheet
        key={detail?.id ?? "none"}
        item={detail}
        onClose={() => setDetailId(null)}
        areas={areas}
        projectPhotos={projectPhotos}
        canEdit={canEdit}
        actions={actions}
        onSaved={upsert}
        onPhotoCount={(id, n) => setItems((l) => l.map((i) => (i.id === id ? { ...i, photoCount: n } : i)))}
        onDeleted={(id) => { setItems((l) => l.filter((i) => i.id !== id)); setDetailId(null); }}
      />
      <FromScopeSheet open={scopeOpen} onClose={() => setScopeOpen(false)} items={scopeItems} onCreate={async (ids) => {
        const r = await actions.fromScope(ids);
        if (!r.ok) return r.error;
        setScopeOpen(false);
        return null;
      }} />
    </div>
  );
}

function QuickAdd({ projectId, areas, defaultArea, onAdd }: { projectId: string; areas: { id: string; name: string }[]; defaultArea: string; onAdd: (title: string, areaId: string | null) => Promise<string | null> }) {
  const key = `scope:punch-draft:${projectId}`;
  const [title, setTitle] = useState("");
  const [areaId, setAreaId] = useState(defaultArea);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    try {
      const d = localStorage.getItem(key);
      // eslint-disable-next-line react-hooks/set-state-in-effect -- restore the persisted draft after hydration (localStorage is client-only)
      if (d) setTitle(d);
    } catch { /* storage unavailable */ }
  }, [key]);
  const [seenArea, setSeenArea] = useState(defaultArea);
  if (seenArea !== defaultArea) {
    setSeenArea(defaultArea);
    setAreaId(defaultArea);
  }
  const set = (v: string) => {
    setTitle(v);
    try {
      if (v) localStorage.setItem(key, v);
      else localStorage.removeItem(key);
    } catch { /* storage unavailable */ }
  };
  return (
    <form
      className="sticky top-12 z-20 -mx-1 space-y-2 rounded-2xl bg-bg/95 px-1 py-2 backdrop-blur"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!title.trim() || busy) return;
        setBusy(true);
        const r = await onAdd(title.trim(), areaId || null);
        setBusy(false);
        setErr(r);
        if (!r) set("");
      }}
    >
      <div className="flex gap-2">
        <Input value={title} onChange={(e) => set(e.target.value)} maxLength={300} placeholder="Add punch item…" aria-label="New punch item" enterKeyHint="done" className="min-w-0 flex-1" />
        <Button type="submit" size="lg" disabled={!title.trim() || busy} aria-label="Add item"><Plus className="size-5" /><span className="hidden sm:inline">Add</span></Button>
      </div>
      {areas.length ? (
        <div className="flex gap-1.5 overflow-x-auto [scrollbar-width:none]">
          <button type="button" onClick={() => setAreaId("")} className={cn("h-9 shrink-0 rounded-full border px-3 text-xs font-medium", !areaId ? "border-brand bg-brand-soft text-brand" : "border-border text-muted")}>No area</button>
          {areas.map((a) => (
            <button key={a.id} type="button" onClick={() => setAreaId(a.id)} className={cn("h-9 shrink-0 rounded-full border px-3 text-xs font-medium", areaId === a.id ? "border-brand bg-brand-soft text-brand" : "border-border text-muted")}>{a.name}</button>
          ))}
        </div>
      ) : null}
      {err ? <p className="text-sm text-danger">{err}</p> : null}
    </form>
  );
}

function PunchDetailSheet({
  item, onClose, areas, projectPhotos, canEdit, actions, onSaved, onDeleted, onPhotoCount,
}: {
  item: ClientPunch | null; onClose: () => void; areas: { id: string; name: string }[]; projectPhotos: Thumb[]; canEdit: boolean;
  actions: PunchActions; onSaved: (r: ClientPunch) => void; onDeleted: (id: string) => void; onPhotoCount: (id: string, n: number) => void;
}) {
  const [form, setForm] = useState(() => ({
    title: item?.title ?? "", description: item?.description ?? "", areaId: item?.areaId ?? "", trade: item?.trade ?? "",
    priority: item?.priority ?? "normal", assignee: item?.assignee ?? "", dueDate: item?.dueDate ?? "",
  }));
  const [status, setStatus] = useState<Status>(item?.status ?? "open");
  const [photos, setPhotos] = useState<Thumb[] | null>(null);
  const [picker, setPicker] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [pending, start] = useTransition();

  useEffect(() => {
    if (!item) return;
    let live = true;
    void actions.photos(item.id).then((r) => {
      if (live) setPhotos(r.ok ? r.data : []);
    });
    return () => { live = false; };
  }, [item, actions]);

  if (!item) return <Sheet open={false} onClose={onClose} title="">{null}</Sheet>;
  const dirty = form.title !== item.title || form.description !== item.description || form.areaId !== (item.areaId ?? "") || form.trade !== (item.trade ?? "") || form.priority !== item.priority || form.assignee !== item.assignee || form.dueDate !== item.dueDate;
  const dis = !canEdit;
  const linked = new Set((photos ?? []).map((p) => p.id));

  const changeStatus = (s: Status) => {
    const prev = status;
    setStatus(s);
    start(async () => {
      const r = await actions.setStatus(item.id, s);
      if (!r.ok) { setErr(r.error); setStatus(prev); }
      else { setErr(null); onSaved(r.data); }
    });
  };
  const togglePhoto = (p: Thumb) => {
    const on = linked.has(p.id);
    start(async () => {
      const r = await actions.linkPhoto(item.id, p.id, !on);
      if (!r.ok) return setErr(r.error);
      const next = on ? (photos ?? []).filter((x) => x.id !== p.id) : [...(photos ?? []), p];
      setPhotos(next);
      onPhotoCount(item.id, next.length);
    });
  };

  return (
    <Sheet
      open
      onClose={onClose}
      title="Punch item"
      footer={canEdit ? (
        <div className="flex gap-2">
          <Button variant="ghost" className="text-danger" disabled={pending} onClick={() => { if (confirm("Delete this punch item?")) start(async () => { const r = await actions.remove(item.id); if (r.ok) onDeleted(item.id); else setErr(r.error); }); }}>
            <Trash2 className="size-4" /> Delete
          </Button>
          <Button size="lg" className="flex-1" disabled={!dirty || !form.title.trim() || pending} onClick={() => start(async () => {
            const r = await actions.update(item.id, { ...form, areaId: form.areaId || null, trade: form.trade || null, dueDate: form.dueDate || null });
            if (!r.ok) setErr(r.error);
            else { setErr(null); onSaved(r.data); onClose(); }
          })}>
            {pending ? "Saving…" : "Save changes"}
          </Button>
        </div>
      ) : null}
    >
      <div className="space-y-4">
        <FormError message={err} />
        <div className="space-y-1">
          <span className="block text-xs font-medium text-muted">Status</span>
          <Segmented label="Status" value={status} disabled={dis || pending} onChange={changeStatus} options={(Object.keys(PUNCH_STATUS_LABELS) as Status[]).map((s) => ({ value: s, label: PUNCH_STATUS_LABELS[s] }))} />
          {item.completedAt && isComplete(status) ? <p className="text-xs text-muted">Completed {new Date(item.completedAt).toLocaleString()}</p> : null}
        </div>
        <Field label="Title" htmlFor="pi-title"><Input id="pi-title" value={form.title} disabled={dis} maxLength={300} onChange={(e) => setForm({ ...form, title: e.target.value })} /></Field>
        <Field label="Notes" htmlFor="pi-desc"><Textarea id="pi-desc" value={form.description} disabled={dis} maxLength={4000} onChange={(e) => setForm({ ...form, description: e.target.value })} /></Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Priority" htmlFor="pi-pri">
            <Select id="pi-pri" value={form.priority} disabled={dis} onChange={(e) => setForm({ ...form, priority: e.target.value })}>
              {PRIORITIES.map((p) => <option key={p} value={p}>{p[0].toUpperCase() + p.slice(1)}</option>)}
            </Select>
          </Field>
          <Field label="Due date" htmlFor="pi-due"><Input id="pi-due" type="date" value={form.dueDate} disabled={dis} onChange={(e) => setForm({ ...form, dueDate: e.target.value })} /></Field>
          <Field label="Assignee" htmlFor="pi-as" className="col-span-2"><Input id="pi-as" value={form.assignee} disabled={dis} maxLength={120} placeholder="Name or company" onChange={(e) => setForm({ ...form, assignee: e.target.value })} /></Field>
          {areas.length ? (
            <Field label="Area" htmlFor="pi-area">
              <Select id="pi-area" value={form.areaId} disabled={dis} onChange={(e) => setForm({ ...form, areaId: e.target.value })}>
                <option value="">No area</option>
                {areas.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
              </Select>
            </Field>
          ) : null}
          <Field label="Trade" htmlFor="pi-trade" className={areas.length ? "" : "col-span-2"}>
            <Select id="pi-trade" value={form.trade} disabled={dis} onChange={(e) => setForm({ ...form, trade: e.target.value })}>
              <option value="">Any trade</option>
              {TRADES.map((t) => <option key={t} value={t}>{TRADE_LABELS[t as Trade]}</option>)}
            </Select>
          </Field>
        </div>
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-sm font-medium">Photos</span>
            {canEdit && projectPhotos.length ? <Button variant="ghost" size="sm" className="h-11" onClick={() => setPicker((p) => !p)}><ImagePlus className="size-4" /> {picker ? "Done" : "Link photos"}</Button> : null}
          </div>
          {photos === null ? (
            <p className="text-sm text-muted">Loading photos…</p>
          ) : picker ? (
            <div className="grid grid-cols-4 gap-2">
              {projectPhotos.map((p) => (
                <button key={p.id} type="button" disabled={pending} aria-pressed={linked.has(p.id)} onClick={() => togglePhoto(p)} className={cn("relative aspect-square overflow-hidden rounded-xl border-2", linked.has(p.id) ? "border-brand" : "border-transparent")}>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={p.thumbUrl} alt={p.caption ?? "Project photo"} className="size-full object-cover" />
                  {linked.has(p.id) ? <CheckCircle2 className="absolute top-1 right-1 size-6 rounded-full bg-surface text-brand" /> : null}
                </button>
              ))}
            </div>
          ) : photos.length === 0 ? (
            <p className="text-sm text-muted">{projectPhotos.length ? "No photos linked." : "No project photos yet — take photos in the Photos tab to attach them here."}</p>
          ) : (
            <div className="grid grid-cols-4 gap-2">
              {photos.map((p) => (
                // eslint-disable-next-line @next/next/no-img-element
                <img key={p.id} src={p.thumbUrl} alt={p.caption ?? "Linked photo"} className="aspect-square w-full rounded-xl border border-border object-cover" />
              ))}
            </div>
          )}
        </div>
      </div>
    </Sheet>
  );
}

function FromScopeSheet({ open, onClose, items, onCreate }: { open: boolean; onClose: () => void; items: { id: string; proposedAction: string; locationLabel: string | null; hasPunch: boolean }[]; onCreate: (ids: string[]) => Promise<string | null> }) {
  const [sel, setSel] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const available = items.filter((i) => !i.hasPunch);
  return (
    <Sheet
      open={open}
      onClose={onClose}
      wide
      title="Add from scope"
      footer={
        <Button size="lg" className="w-full" disabled={!sel.length || busy} onClick={async () => {
          setBusy(true);
          const e = await onCreate(sel);
          setBusy(false);
          setErr(e);
          if (!e) setSel([]);
        }}>
          {busy ? "Adding…" : `Add ${sel.length || ""} to punch list`}
        </Button>
      }
    >
      <FormError message={err} />
      {available.length === 0 ? (
        <p className="text-sm text-muted">Every scope item is already on the punch list.</p>
      ) : (
        <>
          <button type="button" className="mb-2 min-h-11 text-sm font-medium text-brand" onClick={() => setSel(sel.length === available.length ? [] : available.map((i) => i.id))}>
            {sel.length === available.length ? "Clear selection" : "Select all"}
          </button>
          <ul className="divide-y divide-border rounded-2xl border border-border">
            {available.map((i) => (
              <li key={i.id}>
                <label className="flex min-h-14 cursor-pointer items-center gap-3 px-3 py-2">
                  <input type="checkbox" checked={sel.includes(i.id)} onChange={() => setSel((s) => (s.includes(i.id) ? s.filter((x) => x !== i.id) : [...s, i.id]))} className="size-5 shrink-0 accent-[var(--brand)]" />
                  <span className="min-w-0 flex-1 text-sm">
                    {i.proposedAction}
                    {i.locationLabel ? <span className="block text-xs text-muted">{i.locationLabel}</span> : null}
                  </span>
                </label>
              </li>
            ))}
          </ul>
        </>
      )}
    </Sheet>
  );
}
