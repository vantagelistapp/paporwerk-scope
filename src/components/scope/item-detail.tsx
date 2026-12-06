"use client";
import { useState, useTransition, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AlertTriangle, Camera, Check, ChevronDown, ChevronLeft, ChevronRight, CircleCheck, Copy, DollarSign, Loader2, Pencil, Plus, Quote, Trash2, X } from "lucide-react";
import { Button, Field, FormError, Input, Select, Textarea } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import { Sheet } from "@/components/pricing/sheet";
import { PhotoCaptureButton } from "@/components/photos/photo-capture-button";
import type { ActionResult } from "@/server/action";
import { PRIORITIES, SCOPE_CATEGORIES, SCOPE_STATUSES, TRADES, TRADE_LABELS, isKnownUnit } from "@/lib/contracts/domain";
import type { ReviewFlagCode } from "@/lib/contracts/trace";
import { CATEGORY_LABELS, FLAG_LABELS, PRIORITY_LABELS, SCOPE_STATUS_LABELS, type ClientScopeItemFull } from "./types";
import { PRIORITY_DOT, UNIT_OPTIONS } from "./format";
import { PhrasePicker, type ClientPhrase, type EditorActions, type PhraseKind } from "./item-editor";
import { TradeChip } from "./trade-chip";

type R<T = null> = Promise<ActionResult<T>>;
export interface DetailActions extends EditorActions {
  linkPhoto: (photoId: string, linked: boolean) => R;
  linkUploaded: (photoIds: string[]) => R;
}
export interface DetailPhoto { id: string; thumbUrl: string; displayUrl: string; caption: string | null }

type Inline = { quantity: string; unit: string; location: string; locationLabel: string; priority: string };
const inlineFrom = (i: ClientScopeItemFull): Inline => ({
  quantity: i.quantity ? (i.quantity.includes(".") ? i.quantity.replace(/0+$/, "").replace(/\.$/, "") : i.quantity) : "",
  unit: i.unit ?? "",
  location: i.areaId ? `a:${i.areaId}` : i.locationLabel ? "other" : "",
  locationLabel: i.locationLabel ?? "",
  priority: i.priority,
});

const rowLabel = "w-[5.5rem] shrink-0 text-[15px] font-medium text-text";

export function ScopeItemDetailView({ projectId, item, areas, linkedPhotos, projectPhotos, phrases, canEdit, actions, evidence }: {
  projectId: string;
  item: ClientScopeItemFull;
  areas: { id: string; name: string }[];
  linkedPhotos: DetailPhoto[];
  projectPhotos: { id: string; thumbUrl: string; caption: string | null }[];
  phrases: ClientPhrase[];
  canEdit: boolean;
  actions: DetailActions;
  evidence: ReactNode;
}) {
  const router = useRouter();
  const base = `/app/projects/${projectId}`;
  const [f, setF] = useState(() => inlineFrom(item));
  const [seen, setSeen] = useState(item);
  if (seen !== item) {
    setSeen(item);
    setF(inlineFrom(item));
  }
  const [customUnit, setCustomUnit] = useState(() => !!item.unit && !isKnownUnit(item.unit));
  const [status, setStatus] = useState<"idle" | "saving" | "saved">("idle");
  const [error, setError] = useState<string | null>(null);
  const [editOpen, setEditOpen] = useState(false);
  const [photoOpen, setPhotoOpen] = useState(false);
  const [pending, start] = useTransition();
  const ro = !canEdit;

  const save = (patch: Record<string, unknown>) => {
    setError(null);
    setStatus("saving");
    start(async () => {
      const r = await actions.update(item.id, patch);
      if (!r.ok) { setError(r.error); setStatus("idle"); return; }
      setStatus("saved");
    });
  };
  const run = <T,>(fn: () => R<T>, ok?: (d: T) => void) => {
    setError(null);
    start(async () => { const r = await fn(); if (!r.ok) setError(r.error); else ok?.(r.data); });
  };

  const saveQuantity = () => {
    const cur = item.quantity ? inlineFrom(item).quantity : "";
    if (f.quantity.trim() === cur) return;
    const q = f.quantity.trim();
    save({ quantity: q || null, ...(q && item.quantityStatus === "missing" ? { quantityStatus: "confirmed" } : {}), ...(!q ? { quantityStatus: "missing" } : {}) });
  };
  const changeUnit = (v: string) => {
    if (v === "__custom") { setCustomUnit(true); setF((s) => ({ ...s, unit: "" })); return; }
    setCustomUnit(false);
    setF((s) => ({ ...s, unit: v }));
    save({ unit: v || null });
  };
  const changeLocation = (v: string) => {
    // A label that just mirrors the old area name is cleared, so it doesn't linger after a move.
    const labelIsArea = !item.locationLabel || item.locationLabel.toLowerCase() === (item.areaName ?? "").toLowerCase();
    const clear = labelIsArea ? { locationLabel: null } : {};
    setF((s) => ({ ...s, location: v, ...(labelIsArea ? { locationLabel: "" } : {}) }));
    if (v.startsWith("a:")) save({ areaId: v.slice(2), ...clear });
    else if (v === "") save({ areaId: null, locationLabel: null });
    else save({ areaId: null, ...clear });
  };
  const changePriority = (v: string) => {
    setF((s) => ({ ...s, priority: v }));
    save({ priority: v });
  };

  const description = [item.existingCondition, item.requestedWork, item.notes].filter((t): t is string => !!t && !!t.trim());
  const hero = linkedPhotos[0];
  const approx = item.quantity && (item.quantityStatus === "approximate" || item.quantityStatus === "needs_verification");

  return (
    <div className="mx-auto max-w-2xl pb-10">
      {/* Top bar */}
      <header className="no-print sticky top-0 z-30 -mx-4 -mt-5 mb-4 border-b border-border/60 bg-bg/95 backdrop-blur sm:-mx-6 lg:-mx-10 lg:-mt-8">
        <div className="mx-auto grid h-14 max-w-2xl grid-cols-[6rem_1fr_6rem] items-center px-2 sm:px-4">
          <Link href={base} aria-label="Back to project" className="flex size-11 items-center justify-center rounded-xl text-text hover:bg-surface-2">
            <ChevronLeft className="size-6" />
          </Link>
          <h1 className="truncate text-center text-[17px] font-semibold">Scope Item</h1>
          <div className="flex justify-end">
            {canEdit && (
              <>
                <button type="button" onClick={() => setEditOpen(true)} aria-label="Edit item text" className="flex size-11 items-center justify-center rounded-xl text-text hover:bg-surface-2">
                  <Pencil className="size-5" />
                </button>
                <button type="button" aria-label="Delete item" disabled={pending}
                  onClick={() => { if (confirm("Delete this scope item? This can't be undone.")) run(() => actions.remove(item.id), () => router.push(base)); }}
                  className="flex size-11 items-center justify-center rounded-xl text-warning hover:bg-surface-2">
                  <Trash2 className="size-5" />
                </button>
              </>
            )}
          </div>
        </div>
      </header>

      {/* Hero */}
      {hero ? (
        <Link href={`${base}/photos/${hero.id}`} className="block overflow-hidden rounded-2xl border border-border bg-surface-2">
          {/* eslint-disable-next-line @next/next/no-img-element -- signed URLs */}
          <img src={hero.displayUrl} alt={hero.caption ?? "Item photo"} className="aspect-[16/10] w-full object-cover" />
        </Link>
      ) : (
        <button type="button" disabled={ro} onClick={() => setPhotoOpen(true)}
          className="hero-backdrop relative flex aspect-[16/9] w-full flex-col items-center justify-center gap-2 overflow-hidden rounded-2xl border border-border text-muted">
          <span className="relative flex size-14 items-center justify-center rounded-full border border-brand/40 bg-bg/60 text-brand"><Camera className="size-7" /></span>
          <span className="relative text-sm">{ro ? "No photo linked" : "Add a photo of this item"}</span>
        </button>
      )}

      {/* Title + description */}
      <div className="mt-4">
        <TradeChip trade={item.trade} />
        <h2 className="mt-2 text-2xl leading-tight font-bold tracking-tight text-text">{item.proposedAction}</h2>
        {description.length > 0 ? (
          <div className="mt-2 space-y-2 text-[15px] leading-relaxed text-muted">
            {description.map((d, i) => <p key={i} className="whitespace-pre-line">{d}</p>)}
          </div>
        ) : canEdit ? (
          <button type="button" onClick={() => setEditOpen(true)} className="mt-2 text-sm text-subtle hover:text-text">No description yet. Tap to add the condition and details.</button>
        ) : null}
      </div>

      <div className="mt-4"><FormError message={error} /></div>

      {/* Inline fields */}
      <div className="mt-3 space-y-3">
        <div className="flex items-center gap-3">
          <label htmlFor="d-qty" className={rowLabel}>Quantity</label>
          <Input id="d-qty" inputMode="decimal" value={f.quantity} readOnly={ro} placeholder="Not stated" className="h-11 min-w-0 flex-1"
            onChange={(e) => setF((s) => ({ ...s, quantity: e.target.value }))} onBlur={saveQuantity}
            onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }} />
          {customUnit ? (
            <Input aria-label="Custom unit" value={f.unit} readOnly={ro} placeholder="unit" className="h-11 w-28" maxLength={40} autoFocus
              onChange={(e) => setF((s) => ({ ...s, unit: e.target.value }))}
              onBlur={() => { if ((f.unit || null) !== item.unit) save({ unit: f.unit.trim() || null }); if (!f.unit.trim()) setCustomUnit(false); }} />
          ) : (
            <Select aria-label="Unit" value={f.unit} disabled={ro} onChange={(e) => changeUnit(e.target.value)} className="h-11 w-32">
              <option value="">Unit</option>
              {UNIT_OPTIONS.map((u) => <option key={u.value} value={u.value}>{u.label}</option>)}
              {f.unit && !isKnownUnit(f.unit) && <option value={f.unit}>{f.unit}</option>}
              <option value="__custom">Custom…</option>
            </Select>
          )}
        </div>
        {approx && (
          <p className="-mt-1 pl-[6.25rem] text-xs text-warning">
            Approximate{item.quantityNote ? ` — ${item.quantityNote}` : ""}.{" "}
            {canEdit && <button type="button" className="font-medium underline underline-offset-2" onClick={() => save({ quantityStatus: "confirmed" })}>Mark as measured</button>}
          </p>
        )}

        <div className="flex items-center gap-3">
          <label htmlFor="d-loc" className={rowLabel}>Location</label>
          <Select id="d-loc" value={f.location} disabled={ro} onChange={(e) => changeLocation(e.target.value)} className="h-11 min-w-0 flex-1">
            <option value="">Not set</option>
            {areas.map((a) => <option key={a.id} value={`a:${a.id}`}>{a.name}</option>)}
            <option value="other">Other…</option>
          </Select>
        </div>
        {(f.location === "other" || (f.location.startsWith("a:") && !!item.locationLabel && item.locationLabel.toLowerCase() !== (item.areaName ?? "").toLowerCase())) && (
          <div className="flex items-center gap-3">
            <span className={rowLabel} aria-hidden />
            <Input aria-label="Location detail" value={f.locationLabel} readOnly={ro} placeholder={f.location === "other" ? "e.g. Exterior, north side" : "Detail, e.g. north wall"} className="h-11 min-w-0 flex-1" maxLength={160}
              onChange={(e) => setF((s) => ({ ...s, locationLabel: e.target.value }))}
              onBlur={() => { if ((f.locationLabel.trim() || null) !== item.locationLabel) save({ locationLabel: f.locationLabel.trim() || null }); }} />
          </div>
        )}

        <div className="flex items-center gap-3">
          <label htmlFor="d-pri" className={rowLabel}>Priority</label>
          <div className="relative min-w-0 flex-1">
            <span className={cn("pointer-events-none absolute top-1/2 left-3.5 size-2.5 -translate-y-1/2 rounded-full", PRIORITY_DOT[f.priority] ?? "bg-subtle")} aria-hidden />
            <Select id="d-pri" value={f.priority} disabled={ro} onChange={(e) => changePriority(e.target.value)} className="h-11 pl-8">
              {PRIORITIES.map((p) => <option key={p} value={p}>{PRIORITY_LABELS[p]}</option>)}
            </Select>
          </div>
        </div>
        <p className="h-4 text-right text-xs text-muted" aria-live="polite">
          {status === "saving" || pending ? <span className="inline-flex items-center gap-1"><Loader2 className="size-3 animate-spin" /> Saving…</span> : status === "saved" ? "Saved" : ""}
        </p>
      </div>

      {/* Review */}
      {item.flags.length > 0 ? (
        <section className="mt-2 space-y-3 rounded-2xl border border-warning/40 bg-warning-soft/50 p-4">
          <h3 className="flex items-center gap-2 text-sm font-semibold text-warning"><AlertTriangle className="size-4" /> Needs your review</h3>
          <ul className="space-y-2.5">
            {item.flags.map((fl, i) => (
              <li key={`${fl.code}${i}`} className="flex items-start gap-2 text-sm">
                <div className="min-w-0 flex-1">
                  <p className="font-medium text-text">{FLAG_LABELS[fl.code as ReviewFlagCode] ?? fl.code}</p>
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
          {canEdit && (
            <Button className="w-full" disabled={pending} onClick={() => run(() => actions.confirm(item.id))}>
              <Check className="size-4" /> Confirm item
            </Button>
          )}
        </section>
      ) : canEdit ? (
        <div className="mt-2 flex min-h-12 items-center gap-2 rounded-2xl border border-border bg-surface px-4 text-sm">
          {item.confirmed ? (
            <><CircleCheck className="size-4 text-success" /> <span className="flex-1 text-muted">Confirmed by you</span></>
          ) : (
            <>
              <span className="flex-1 text-muted">Not yet confirmed</span>
              <Button size="sm" variant="secondary" disabled={pending} onClick={() => run(() => actions.confirm(item.id))}><Check className="size-4" /> Confirm item</Button>
            </>
          )}
        </div>
      ) : null}

      {/* Photos */}
      <section className="mt-6">
        <h3 className="mb-2 text-[15px] font-semibold">Photos ({linkedPhotos.length})</h3>
        <ul className="grid grid-cols-3 gap-2 sm:grid-cols-4">
          {linkedPhotos.map((p) => (
            <li key={p.id}>
              <Link href={`${base}/photos/${p.id}`} className="block overflow-hidden rounded-xl border border-border bg-surface-2">
                {/* eslint-disable-next-line @next/next/no-img-element -- signed URLs */}
                <img src={p.thumbUrl} alt={p.caption ?? "Item photo"} className="aspect-square w-full object-cover" loading="lazy" />
              </Link>
            </li>
          ))}
          {canEdit && (
            <li>
              <button type="button" onClick={() => setPhotoOpen(true)} aria-label="Add photo"
                className="flex aspect-square w-full items-center justify-center rounded-xl border border-border-strong bg-surface text-text hover:border-brand hover:text-brand">
                <Plus className="size-7" />
              </button>
            </li>
          )}
        </ul>
        {!canEdit && linkedPhotos.length === 0 && <p className="text-sm text-muted">No photos linked.</p>}
      </section>

      {/* Pricing link */}
      <Link href={`${base}/pricing`} className="mt-6 flex min-h-12 items-center gap-3 rounded-2xl border border-border bg-surface px-4 text-[15px] hover:border-border-strong">
        <DollarSign className="size-5 text-muted" /> <span className="flex-1">Pricing for this project</span> <ChevronRight className="size-4 text-muted" />
      </Link>

      {/* Evidence */}
      <details className="group mt-3 rounded-2xl border border-border bg-surface">
        <summary className="flex min-h-12 cursor-pointer list-none items-center justify-between px-4 text-[15px] font-medium">
          <span className="inline-flex items-center gap-2"><Quote className="size-4 text-muted" /> Evidence</span>
          <ChevronDown className="size-4 text-muted transition-transform group-open:rotate-180" />
        </summary>
        <div className="border-t border-border p-4">{evidence}</div>
      </details>

      {canEdit && (
        <div className="mt-4 flex flex-wrap gap-2">
          <Button variant="ghost" disabled={pending} onClick={() => run(() => actions.duplicate(item.id), (id) => router.push(`${base}/scope/${id}`))}>
            <Copy className="size-4" /> Duplicate
          </Button>
          <Link href={`${base}/scope`} className="inline-flex h-11 items-center gap-2 rounded-xl px-4 text-[15px] font-medium text-muted hover:bg-surface-2 hover:text-text">
            Open scope table
          </Link>
        </div>
      )}

      {canEdit && (
        <PhotoSheet open={photoOpen} onClose={() => setPhotoOpen(false)} projectId={projectId} areaId={item.areaId} projectPhotos={projectPhotos}
          linkedIds={linkedPhotos.map((p) => p.id)} actions={actions} onChanged={() => router.refresh()} />
      )}
      {canEdit && (
        <EditSheet open={editOpen} onClose={() => setEditOpen(false)} item={item} phrases={phrases} actions={actions} />
      )}
    </div>
  );
}

/* ─────────── Add / link photos ─────────── */

function PhotoSheet({ open, onClose, projectId, areaId, projectPhotos, linkedIds, actions, onChanged }: {
  open: boolean; onClose: () => void; projectId: string; areaId: string | null; projectPhotos: { id: string; thumbUrl: string; caption: string | null }[];
  linkedIds: string[]; actions: DetailActions; onChanged: () => void;
}) {
  const [linked, setLinked] = useState(() => new Set(linkedIds));
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const toggle = (id: string) => {
    const next = !linked.has(id);
    setError(null);
    start(async () => {
      const r = await actions.linkPhoto(id, next);
      if (!r.ok) { setError(r.error); return; }
      setLinked((s) => { const n = new Set(s); if (next) n.add(id); else n.delete(id); return n; });
      onChanged();
    });
  };
  return (
    <Sheet open={open} onClose={onClose} title="Add photos" wide>
      <div className="space-y-5">
        <PhotoCaptureButton projectId={projectId} areaId={areaId} compact
          onUploaded={async (ids) => {
            const r = await actions.linkUploaded(ids);
            if (!r.ok) setError(r.error);
            else { setLinked((s) => new Set([...s, ...ids])); onChanged(); }
          }} />
        <FormError message={error} />
        <div>
          <h3 className="mb-2 text-xs font-semibold tracking-wide text-muted uppercase">Or link a project photo</h3>
          {projectPhotos.length === 0 ? <p className="text-sm text-muted">This project has no other photos yet.</p> : (
            <ul className="grid grid-cols-3 gap-2 sm:grid-cols-4">
              {projectPhotos.map((p) => (
                <li key={p.id}>
                  <button type="button" disabled={pending} onClick={() => toggle(p.id)} aria-pressed={linked.has(p.id)}
                    className={cn("relative block w-full overflow-hidden rounded-xl border-2", linked.has(p.id) ? "border-brand" : "border-transparent")}>
                    {/* eslint-disable-next-line @next/next/no-img-element -- signed URLs */}
                    <img src={p.thumbUrl} alt={p.caption ?? "Project photo"} className="aspect-square w-full object-cover" loading="lazy" />
                    {linked.has(p.id) && <span className="absolute top-1 right-1 flex size-6 items-center justify-center rounded-full bg-brand text-brand-fg"><Check className="size-4" /></span>}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </Sheet>
  );
}

/* ─────────── Edit text fields ─────────── */

type TextKey = "proposedAction" | "existingCondition" | "requestedWork" | "materialSpec" | "laborDescription" | "exclusions" | "assumptions" | "dependencies" | "notes" | "trade" | "category" | "status";
const textFrom = (i: ClientScopeItemFull): Record<TextKey, string> => ({
  proposedAction: i.proposedAction, existingCondition: i.existingCondition ?? "", requestedWork: i.requestedWork ?? "", materialSpec: i.materialSpec ?? "",
  laborDescription: i.laborDescription ?? "", exclusions: i.exclusions ?? "", assumptions: i.assumptions ?? "", dependencies: i.dependencies ?? "", notes: i.notes ?? "",
  trade: i.trade, category: i.category ?? "", status: i.status,
});

function EditSheet({ open, onClose, item, phrases: initialPhrases, actions }: {
  open: boolean; onClose: () => void; item: ClientScopeItemFull; phrases: ClientPhrase[]; actions: DetailActions;
}) {
  const [f, setF] = useState(() => textFrom(item));
  const [wasOpen, setWasOpen] = useState(open);
  if (wasOpen !== open) {
    setWasOpen(open);
    if (open) setF(textFrom(item)); // fresh copy each time the sheet opens
  }
  const [phrases, setPhrases] = useState(initialPhrases);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [pending, start] = useTransition();
  const orig = textFrom(item);
  const dirty = (Object.keys(f) as TextKey[]).filter((k) => f[k] !== orig[k]);
  const set = (k: TextKey) => (v: string) => setF((s) => ({ ...s, [k]: v }));

  const submit = () => {
    setError(null);
    setFieldErrors({});
    if (!f.proposedAction.trim()) { setFieldErrors({ proposedAction: "Describe the work" }); return; }
    if (!dirty.length) { onClose(); return; }
    start(async () => {
      const patch: Record<string, unknown> = {};
      for (const k of dirty) patch[k] = f[k] === "" ? null : f[k];
      const r = await actions.update(item.id, patch);
      if (!r.ok) { setError(r.error); setFieldErrors(r.fieldErrors ?? {}); return; }
      onClose();
    });
  };
  const picker = (k: TextKey, kind: PhraseKind) => (
    <PhrasePicker kind={kind} phrases={phrases.filter((p) => p.kind === kind)} current={f[k]} disabled={false}
      onPick={(p) => { set(k)(f[k] ? `${f[k]}\n${p.text}` : p.text); void actions.recordPhraseUse(p.id); }}
      onSave={(text) => {
        start(async () => {
          const r = await actions.addPhrase(kind, text, f.trade || null);
          if (!r.ok) setError(r.error);
          else setPhrases((l) => (l.some((x) => x.id === r.data.id) ? l : [...l, { id: r.data.id, kind, text: r.data.text }]));
        });
      }} />
  );
  const label = (text: string, p?: ReactNode) => (p ? <span className="flex items-center justify-between gap-2">{text}{p}</span> : text);

  return (
    <Sheet open={open} onClose={onClose} title="Edit item" wide
      footer={
        <div className="flex gap-2">
          <Button variant="secondary" size="lg" className="flex-1" onClick={onClose}>Cancel</Button>
          <Button size="lg" className="flex-1" disabled={pending} onClick={submit}>{pending ? "Saving…" : "Save"}</Button>
        </div>
      }>
      <div className="space-y-4">
        <FormError message={error} />
        <Field label={label("Work to be done", picker("proposedAction", "proposed_action"))} htmlFor="e-action" error={fieldErrors.proposedAction}>
          <Textarea id="e-action" value={f.proposedAction} onChange={(e) => set("proposedAction")(e.target.value)} maxLength={1000} />
        </Field>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <Field label="Trade" htmlFor="e-trade">
            <Select id="e-trade" value={f.trade} onChange={(e) => set("trade")(e.target.value)}>
              {TRADES.map((t) => <option key={t} value={t}>{TRADE_LABELS[t]}</option>)}
            </Select>
          </Field>
          <Field label="Category" htmlFor="e-cat">
            <Select id="e-cat" value={f.category} onChange={(e) => set("category")(e.target.value)}>
              <option value="">—</option>
              {SCOPE_CATEGORIES.map((c) => <option key={c} value={c}>{CATEGORY_LABELS[c]}</option>)}
            </Select>
          </Field>
          <Field label="Status" htmlFor="e-status">
            <Select id="e-status" value={f.status} onChange={(e) => set("status")(e.target.value)}>
              {SCOPE_STATUSES.map((s) => <option key={s} value={s}>{SCOPE_STATUS_LABELS[s]}</option>)}
            </Select>
          </Field>
        </div>
        <Field label="Existing condition" htmlFor="e-cond"><Textarea id="e-cond" value={f.existingCondition} onChange={(e) => set("existingCondition")(e.target.value)} /></Field>
        <Field label="Requested work (as described)" htmlFor="e-req"><Textarea id="e-req" value={f.requestedWork} onChange={(e) => set("requestedWork")(e.target.value)} /></Field>
        <Field label={label("Materials", picker("materialSpec", "material"))} htmlFor="e-mat"><Textarea id="e-mat" value={f.materialSpec} onChange={(e) => set("materialSpec")(e.target.value)} /></Field>
        <Field label="Labor" htmlFor="e-labor"><Textarea id="e-labor" value={f.laborDescription} onChange={(e) => set("laborDescription")(e.target.value)} /></Field>
        <Field label={label("Exclusions", picker("exclusions", "exclusion"))} htmlFor="e-excl"><Textarea id="e-excl" value={f.exclusions} onChange={(e) => set("exclusions")(e.target.value)} /></Field>
        <Field label={label("Assumptions", picker("assumptions", "assumption"))} htmlFor="e-assm"><Textarea id="e-assm" value={f.assumptions} onChange={(e) => set("assumptions")(e.target.value)} /></Field>
        <Field label="Dependencies" htmlFor="e-dep" hint="Work that must happen first"><Textarea id="e-dep" value={f.dependencies} onChange={(e) => set("dependencies")(e.target.value)} /></Field>
        <Field label={label("Notes", picker("notes", "note"))} htmlFor="e-notes"><Textarea id="e-notes" value={f.notes} onChange={(e) => set("notes")(e.target.value)} /></Field>
      </div>
    </Sheet>
  );
}
