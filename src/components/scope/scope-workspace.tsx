"use client";
import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { AlertTriangle, ArrowDown, BookmarkPlus, Lock, ArrowUp, Camera, Check, ChevronRight, Copy, LayoutTemplate, ListChecks, Mic, Plus, Trash2, X } from "lucide-react";
import { Badge, Button, EmptyState, Field, FormError, Input, LinkButton, Select, Textarea } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import { Segmented } from "@/components/pricing/fields";
import { Sheet } from "@/components/pricing/sheet";
import type { ActionResult } from "@/server/action";
import { groupScopeItems } from "@/lib/scope/group";
import { PRIORITIES, SCOPE_STATUSES, TRADES, TRADE_LABELS, UNITS, UNIT_LABELS, type OrganizeBy, type Trade } from "@/lib/contracts/domain";
import type { ReviewFlagCode } from "@/lib/contracts/trace";
import type { ClientTemplate } from "@/components/templates/types";
import { TemplateLibrary } from "@/components/templates/library";
import { TemplateItemPicker } from "@/components/templates/item-picker";
import { newRequestId, useTemplateItems } from "@/components/templates/use-template-items";
import { FLAG_LABELS, PRIORITY_LABELS, QTY_STATUS_META, SCOPE_STATUS_LABELS, formatQty, unitShort, type ClientScopeItem } from "./types";
import { WebPurchaseOnly } from "@/components/shell/store-gate";

export type TemplateOption = ClientTemplate;
type R<T = null> = Promise<ActionResult<T>>;
export interface ScopeActions {
  setOrganizeBy: (by: OrganizeBy) => R;
  create: (input: { proposedAction: string; areaId?: string | null; trade?: Trade; quantity?: string | null; unit?: string | null }) => R<string>;
  update: (id: string, patch: Record<string, unknown>) => R;
  confirm: (id: string) => R;
  resolveFlag: (id: string, code: ReviewFlagCode) => R;
  remove: (id: string) => R;
  duplicate: (id: string) => R<string>;
  bulkUpdate: (ids: string[], patch: { status?: string; trade?: string; areaId?: string | null; priority?: string }) => R<number>;
  bulkConfirm: (ids: string[]) => R<number>;
  bulkDelete: (ids: string[]) => R<number>;
  reorder: (ids: string[]) => R;
  applyTemplate: (templateId: string, itemKeys: string[], areaId: string | null, requestId: string) => R<number>;
  saveAsTemplate: (input: { name: string; trade: string; description?: string | null; scopeItemIds: string[] }) => R<string>;
}

const ORGANIZE_OPTIONS: { value: OrganizeBy; label: string }[] = [
  { value: "area", label: "Area" },
  { value: "trade", label: "Trade" },
  { value: "sequence", label: "Sequence" },
];
const tradeLabel = (t: string) => TRADE_LABELS[t as Trade] ?? t;

export function ScopeWorkspace({
  projectId, items, areas, organizeBy: initialOrganize, initialReviewOnly = false, templates, recentTemplateIds = [], initialTemplateId, canEdit, canSaveTemplates, templatesPlanLocked = false, actions, pendingSuggestions = 0,
}: {
  projectId: string; initialReviewOnly?: boolean; pendingSuggestions?: number; items: ClientScopeItem[]; areas: { id: string; name: string }[]; organizeBy: OrganizeBy;
  templates: TemplateOption[]; recentTemplateIds?: string[]; /** Opens the apply sheet on this template (from the library's "Add to a project"). */ initialTemplateId?: string; canEdit: boolean; canSaveTemplates: boolean;
  /** Editor whose plan doesn't include own templates: "Save as template" opens an upgrade note. */
  templatesPlanLocked?: boolean; actions: ScopeActions;
}) {
  const [organizeBy, setOrganize] = useState<OrganizeBy>(initialOrganize);
  const [reviewOnly, setReviewOnly] = useState(initialReviewOnly);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<React.ReactNode>(null);
  const [addOpen, setAddOpen] = useState(false);
  const startTpl = canEdit && initialTemplateId && templates.some((t) => t.id === initialTemplateId) ? initialTemplateId : "";
  const [tplOpen, setTplOpen] = useState(!!startTpl);
  const [saveTplOpen, setSaveTplOpen] = useState(false);
  const [pending, start] = useTransition();

  const reviewCount = items.filter((i) => i.needsReview).length;
  const visible = useMemo(() => (reviewOnly ? items.filter((i) => i.needsReview) : items), [items, reviewOnly]);
  const groups = useMemo(
    () => groupScopeItems(visible, organizeBy, areas.map((a, idx) => ({ id: a.id, name: a.name, sortOrder: idx }))),
    [visible, organizeBy, areas],
  );
  const liveSelected = [...selected].filter((id) => items.some((i) => i.id === id));

  const run = <T,>(fn: () => Promise<ActionResult<T>>, ok?: (d: T) => void) => {
    setError(null);
    start(async () => {
      const r = await fn();
      if (!r.ok) setError(r.error);
      else ok?.(r.data);
    });
  };
  const changeOrganize = (by: OrganizeBy) => {
    setOrganize(by);
    if (canEdit) run(() => actions.setOrganizeBy(by));
  };
  const toggleSel = (id: string) => setSelected((s) => {
    const n = new Set(s);
    if (n.has(id)) n.delete(id);
    else n.add(id);
    return n;
  });
  const move = (id: string, dir: -1 | 1) => {
    const order = items.map((i) => i.id);
    const idx = order.indexOf(id);
    const j = idx + dir;
    if (idx < 0 || j < 0 || j >= order.length) return;
    [order[idx], order[j]] = [order[j], order[idx]];
    run(() => actions.reorder(order));
  };

  return (
    <div className="space-y-4">
      {/* Toolbar */}
      <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center">
        <div className="sm:w-72">
          <Segmented label="Organize by" value={organizeBy} onChange={changeOrganize} options={ORGANIZE_OPTIONS} />
        </div>
        <button
          type="button"
          aria-pressed={reviewOnly}
          onClick={() => setReviewOnly((v) => !v)}
          className={cn(
            "inline-flex min-h-11 items-center gap-2 rounded-xl border px-3.5 text-sm font-medium",
            reviewOnly ? "border-warning bg-warning-soft text-warning" : "border-border bg-surface text-text hover:bg-surface-2",
          )}
        >
          <AlertTriangle className="size-4" /> Needs review <span className="tabular rounded-full bg-surface-2 px-1.5 text-xs text-muted">{reviewCount}</span>
        </button>
        {canEdit && (
          <div className="flex gap-2 sm:ml-auto">
            <Button variant="secondary" onClick={() => setTplOpen(true)} className="flex-1 sm:flex-none">
              <LayoutTemplate className="size-4" /> Apply template
            </Button>
            {(canSaveTemplates || templatesPlanLocked) && items.length > 0 ? (
              <Button variant="secondary" onClick={() => setSaveTplOpen(true)} aria-label="Save as template" className="px-3 sm:px-4">
                <BookmarkPlus className="size-4" /> <span className="hidden sm:inline">Save as template</span>
              </Button>
            ) : null}
            <Button onClick={() => setAddOpen(true)} className="flex-1 sm:flex-none">
              <Plus className="size-4" /> Add item
            </Button>
          </div>
        )}
      </div>

      <FormError message={error} />
      {notice ? (
        <div role="status" className="flex items-center justify-between gap-3 rounded-xl border border-success/30 bg-success-soft px-4 py-3 text-sm text-success">
          {notice}
          <button type="button" onClick={() => setNotice(null)} aria-label="Dismiss" className="flex size-9 items-center justify-center rounded-lg"><X className="size-4" /></button>
        </div>
      ) : null}

      {items.length === 0 ? (
        <EmptyState
          icon={<ListChecks />}
          title={pendingSuggestions ? "No accepted items yet" : "No scope items yet"}
          body={
            pendingSuggestions
              ? `Review the ${pendingSuggestions} drafted suggestion${pendingSuggestions === 1 ? "" : "s"} above — accepted items appear here.`
              : "Record a walkthrough on the Capture tab and items will be drafted from what you say, or add items yourself or from a trade template."
          }
          action={canEdit ? (
            <div className="flex flex-wrap justify-center gap-2">
              <LinkButton href={`/app/projects/${projectId}/capture`} variant="secondary"><Mic className="size-4" /> Capture</LinkButton>
              <Button onClick={() => setAddOpen(true)}><Plus className="size-4" /> Add item</Button>
            </div>
          ) : null}
        />
      ) : visible.length === 0 ? (
        <EmptyState icon={<Check />} title="Nothing needs review" body="Every item has been checked. Turn off the filter to see the full scope." />
      ) : (
        <>
          {/* Bulk bar (desktop) */}
          {canEdit && liveSelected.length > 0 && (
            <BulkBar
              count={liveSelected.length}
              areas={areas}
              pending={pending}
              canSaveTemplates={canSaveTemplates}
              onClear={() => setSelected(new Set())}
              onPatch={(patch) => run(() => actions.bulkUpdate(liveSelected, patch), (n) => setNotice(`Updated ${n} item${n === 1 ? "" : "s"}.`))}
              onConfirm={() => run(() => actions.bulkConfirm(liveSelected), (n) => { setSelected(new Set()); setNotice(`Confirmed ${n} item${n === 1 ? "" : "s"}.`); })}
              onDelete={() => {
                if (!confirm(`Delete ${liveSelected.length} item(s)? This cannot be undone.`)) return;
                run(() => actions.bulkDelete(liveSelected), (n) => { setSelected(new Set()); setNotice(`Deleted ${n} item${n === 1 ? "" : "s"}.`); });
              }}
              onSaveTemplate={() => setSaveTplOpen(true)}
            />
          )}

          {groups.map((g) => (
            <section key={g.key} className="space-y-2">
              <h3 className="flex items-center gap-2 text-sm font-semibold tracking-wide text-muted uppercase">
                {g.label} <span className="tabular text-xs font-normal normal-case">{g.items.length}</span>
              </h3>
              {/* Mobile cards */}
              <ul className="space-y-2 lg:hidden">
                {g.items.map((it) => (
                  <li key={it.id}>
                    <ItemCard projectId={projectId} item={it} canEdit={canEdit} pending={pending}
                      onQuantity={(q, unit) => run(() => actions.update(it.id, { quantity: q, unit, quantityStatus: "confirmed" }))}
                      onConfirm={() => run(() => actions.confirm(it.id))}
                      onArea={(areaId) => run(() => actions.update(it.id, { areaId }))}
                      areas={areas}
                    />
                  </li>
                ))}
              </ul>
              {/* Desktop table */}
              <div className="hidden overflow-x-auto rounded-2xl border border-border bg-surface shadow-card lg:block">
                <table className="w-full text-sm">
                  <thead className="border-b border-border bg-surface-2 text-left text-xs text-muted">
                    <tr>
                      {canEdit && (
                        <th className="w-10 px-3 py-2">
                          <input type="checkbox" aria-label="Select all in group" className="size-4 accent-brand"
                            checked={g.items.every((i) => selected.has(i.id))}
                            onChange={(e) => setSelected((s) => { const n = new Set(s); for (const i of g.items) { if (e.target.checked) n.add(i.id); else n.delete(i.id); } return n; })} />
                        </th>
                      )}
                      <th className="px-2 py-2 font-medium">Work</th>
                      <th className="w-40 px-2 py-2 font-medium">Location</th>
                      <th className="w-40 px-2 py-2 font-medium">Trade</th>
                      <th className="w-28 px-2 py-2 font-medium">Qty</th>
                      <th className="w-24 px-2 py-2 font-medium">Unit</th>
                      <th className="w-32 px-2 py-2 font-medium">Status</th>
                      <th className="w-44 px-2 py-2" />
                    </tr>
                  </thead>
                  <tbody>
                    {g.items.map((it) => (
                      <ItemRow key={`${it.id}:${it.proposedAction}:${it.quantity}:${it.unit}:${it.areaId}:${it.trade}`} projectId={projectId} item={it} areas={areas} canEdit={canEdit}
                        selected={selected.has(it.id)} onSelect={() => toggleSel(it.id)} pending={pending}
                        onPatch={(patch) => run(() => actions.update(it.id, patch))}
                        onConfirm={() => run(() => actions.confirm(it.id))}
                        onDuplicate={() => run(() => actions.duplicate(it.id))}
                        onDelete={() => { if (confirm("Delete this item?")) run(() => actions.remove(it.id)); }}
                        onMove={(d) => move(it.id, d)}
                      />
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          ))}
        </>
      )}

      <AddItemSheet open={addOpen} onClose={() => setAddOpen(false)} areas={areas} pending={pending}
        onSubmit={(input) => run(() => actions.create(input), () => { setAddOpen(false); setNotice("Item added."); })} />
      <ApplyTemplateSheet initialId={startTpl} open={tplOpen} onClose={() => setTplOpen(false)} templates={templates} recentIds={recentTemplateIds} areas={areas} pending={pending}
        onApply={(tid, keys, areaId, requestId) => run(() => actions.applyTemplate(tid, keys, areaId, requestId), (n) => { setTplOpen(false); if (startTpl) window.history.replaceState(null, "", window.location.pathname); setNotice(`Added ${n} item${n === 1 ? "" : "s"} from the template. Enter quantities where flagged.`); })} />
      {saveTplOpen ? (
        <SaveTemplateSheet onClose={() => setSaveTplOpen(false)} items={items} initialSelected={liveSelected} pending={pending} planLocked={!canSaveTemplates}
          onSave={(name, trade, description, ids) => run(() => actions.saveAsTemplate({ name, trade, description, scopeItemIds: ids }), (tid) => { setSaveTplOpen(false); setNotice(<>Saved template “{name}”. <Link className="font-semibold underline underline-offset-2" href={`/app/more/templates/${tid}/edit`}>Edit it</Link></>); })} />
      ) : null}
    </div>
  );
}

/* ─────────── Pieces ─────────── */

function QtyBadge({ it }: { it: ClientScopeItem }) {
  const meta = QTY_STATUS_META[it.quantityStatus];
  const q = formatQty(it.quantity, it.unit);
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      {q ? <span className="tabular font-medium text-text">{it.quantityStatus === "approximate" ? "≈ " : ""}{q}</span> : it.unit ? <span className="text-muted">{unitShort(it.unit)}</span> : null}
      {it.quantityStatus !== "confirmed" || !q ? <Badge tone={meta.tone}>{meta.label}</Badge> : null}
    </span>
  );
}

function FlagList({ it, compact }: { it: ClientScopeItem; compact?: boolean }) {
  if (!it.flags.length) return null;
  return (
    <ul className="space-y-1">
      {it.flags.map((f, i) => (
        <li key={`${f.code}${i}`} className={cn("flex gap-1.5 text-sm", f.code === "safety_or_specialist" ? "text-danger" : "text-warning")}>
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
          <span>
            <span className="font-medium">{FLAG_LABELS[f.code] ?? f.code}</span>
            {!compact && f.question ? <span className="text-muted"> — {f.question}</span> : null}
          </span>
        </li>
      ))}
    </ul>
  );
}

function ItemCard({ projectId, item: it, canEdit, pending, onQuantity, onConfirm, onArea, areas }: {
  projectId: string; item: ClientScopeItem; canEdit: boolean; pending: boolean; areas: { id: string; name: string }[];
  onQuantity: (q: string, unit: string | null) => void; onConfirm: () => void; onArea: (areaId: string) => void;
}) {
  const [qty, setQty] = useState("");
  const [unit, setUnit] = useState(it.unit ?? "");
  const needsQty = it.quantity === null && it.flags.some((f) => f.code === "quantity_missing");
  const needsArea = !it.areaId && it.flags.some((f) => f.code === "location_unknown") && areas.length > 0;
  return (
    <div className={cn("rounded-2xl border bg-surface p-4 shadow-card", it.needsReview ? "border-warning/50" : "border-border")}>
      <Link href={`/app/projects/${projectId}/scope/${it.id}`} className="block">
        <div className="flex items-center gap-2 text-xs text-muted">
          <span className="min-w-0 truncate">{it.areaName ?? it.locationLabel ?? "No location"}</span>
          <Badge tone="brand">{tradeLabel(it.trade)}</Badge>
          {it.confirmed && <Badge tone="success"><Check className="size-3" /> Confirmed</Badge>}
          {it.photoCount > 0 && <span className="ml-auto inline-flex items-center gap-1"><Camera className="size-3.5" />{it.photoCount}</span>}
        </div>
        <p className="mt-1.5 flex items-start justify-between gap-2 text-[15px] font-medium text-text">
          <span>{it.proposedAction}</span>
          <ChevronRight className="mt-0.5 size-4 shrink-0 text-subtle" />
        </p>
        <div className="mt-2 text-sm"><QtyBadge it={it} /></div>
      </Link>
      {it.flags.length > 0 && <div className="mt-3 border-t border-border pt-3"><FlagList it={it} /></div>}
      {canEdit && needsQty && (
        <form
          className="mt-3 flex gap-2"
          onSubmit={(e) => { e.preventDefault(); if (qty.trim()) onQuantity(qty.trim(), unit || null); }}
        >
          <Input inputMode="decimal" placeholder="Quantity" aria-label="Quantity" value={qty} onChange={(e) => setQty(e.target.value)} className="h-11 min-w-0 flex-1" />
          <Select aria-label="Unit" value={unit} onChange={(e) => setUnit(e.target.value)} className="h-11 w-28 shrink-0">
            <option value="">Unit</option>
            {UNITS.map((u) => <option key={u} value={u}>{UNIT_LABELS[u].short}</option>)}
            {it.unit && !(UNITS as readonly string[]).includes(it.unit) ? <option value={it.unit}>{it.unit}</option> : null}
          </Select>
          <Button type="submit" disabled={pending || !qty.trim()}>Save</Button>
        </form>
      )}
      {canEdit && needsArea && (
        <Select aria-label="Choose area" className="mt-3 h-11" value="" onChange={(e) => e.target.value && onArea(e.target.value)}>
          <option value="">Choose area…</option>
          {areas.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
        </Select>
      )}
      {canEdit && it.needsReview && (
        <Button variant="secondary" className="mt-3 w-full" disabled={pending} onClick={onConfirm}>
          <Check className="size-4" /> Confirm item
        </Button>
      )}
    </div>
  );
}

const cell = "h-10 w-full rounded-lg border border-transparent bg-transparent px-2 text-sm hover:border-border focus:border-ring focus:bg-surface focus:outline-none disabled:opacity-60";

function ItemRow({ projectId, item: it, areas, canEdit, selected, onSelect, pending, onPatch, onConfirm, onDuplicate, onDelete, onMove }: {
  projectId: string; item: ClientScopeItem; areas: { id: string; name: string }[]; canEdit: boolean; selected: boolean; onSelect: () => void; pending: boolean;
  onPatch: (p: Record<string, unknown>) => void; onConfirm: () => void; onDuplicate: () => void; onDelete: () => void; onMove: (d: -1 | 1) => void;
}) {
  const [action, setAction] = useState(it.proposedAction);
  const [qty, setQty] = useState(it.quantity ?? "");
  const [unit, setUnit] = useState(it.unit ?? "");
  const commitQty = () => {
    const next = qty.trim();
    if (next === (it.quantity ?? "")) return;
    onPatch({ quantity: next || null, ...(next ? { quantityStatus: it.quantityStatus === "missing" ? "confirmed" : it.quantityStatus } : { quantityStatus: "missing" }) });
  };
  return (
    <tr className={cn("border-b border-border align-top last:border-0", selected && "bg-brand-soft/40")}>
      {canEdit && (
        <td className="px-3 py-2.5"><input type="checkbox" aria-label="Select item" checked={selected} onChange={onSelect} className="size-4 accent-brand" /></td>
      )}
      <td className="px-2 py-1.5">
        <input className={cn(cell, "font-medium")} aria-label="Work" value={action} disabled={!canEdit}
          onChange={(e) => setAction(e.target.value)} onBlur={() => action.trim() && action.trim() !== it.proposedAction && onPatch({ proposedAction: action.trim() })} />
        {it.flags.length > 0 && <div className="px-2 pt-1"><FlagList it={it} compact /></div>}
      </td>
      <td className="px-2 py-1.5">
        <select className={cell} aria-label="Location" disabled={!canEdit} value={it.areaId ?? ""} onChange={(e) => onPatch({ areaId: e.target.value || null })}>
          <option value="">{it.locationLabel ?? "Unassigned"}</option>
          {areas.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
        </select>
      </td>
      <td className="px-2 py-1.5">
        <select className={cell} aria-label="Trade" disabled={!canEdit} value={it.trade} onChange={(e) => onPatch({ trade: e.target.value })}>
          {TRADES.map((t) => <option key={t} value={t}>{TRADE_LABELS[t]}</option>)}
        </select>
      </td>
      <td className="px-2 py-1.5">
        <input className={cn(cell, "tabular")} inputMode="decimal" aria-label="Quantity" placeholder="—" value={qty} disabled={!canEdit}
          onChange={(e) => setQty(e.target.value)} onBlur={commitQty} />
      </td>
      <td className="px-2 py-1.5">
        <input className={cell} aria-label="Unit" list="scope-units" value={unit} disabled={!canEdit} placeholder="—"
          onChange={(e) => setUnit(e.target.value)} onBlur={() => unit.trim() !== (it.unit ?? "") && onPatch({ unit: unit.trim() || null })} />
        <datalist id="scope-units">{UNITS.map((u) => <option key={u} value={u}>{UNIT_LABELS[u].long}</option>)}</datalist>
      </td>
      <td className="px-2 py-2.5"><QtyBadge it={{ ...it, quantity: null }} /></td>
      <td className="px-2 py-1.5">
        <div className="flex justify-end gap-0.5">
          {canEdit && it.needsReview && (
            <button type="button" title="Confirm" aria-label="Confirm" disabled={pending} onClick={onConfirm} className="flex size-10 items-center justify-center rounded-lg text-success hover:bg-success-soft"><Check className="size-4" /></button>
          )}
          {canEdit && (
            <>
              <button type="button" title="Move up" aria-label="Move up" disabled={pending} onClick={() => onMove(-1)} className="flex size-10 items-center justify-center rounded-lg text-muted hover:bg-surface-2"><ArrowUp className="size-4" /></button>
              <button type="button" title="Move down" aria-label="Move down" disabled={pending} onClick={() => onMove(1)} className="flex size-10 items-center justify-center rounded-lg text-muted hover:bg-surface-2"><ArrowDown className="size-4" /></button>
              <button type="button" title="Duplicate" aria-label="Duplicate" disabled={pending} onClick={onDuplicate} className="flex size-10 items-center justify-center rounded-lg text-muted hover:bg-surface-2"><Copy className="size-4" /></button>
              <button type="button" title="Delete" aria-label="Delete" disabled={pending} onClick={onDelete} className="flex size-10 items-center justify-center rounded-lg text-muted hover:bg-danger-soft hover:text-danger"><Trash2 className="size-4" /></button>
            </>
          )}
          <Link href={`/app/projects/${projectId}/scope/${it.id}`} title="Open details" aria-label="Open details" className="flex size-10 items-center justify-center rounded-lg text-muted hover:bg-surface-2"><ChevronRight className="size-4" /></Link>
        </div>
      </td>
    </tr>
  );
}

function BulkBar({ count, areas, pending, canSaveTemplates, onClear, onPatch, onConfirm, onDelete, onSaveTemplate }: {
  count: number; areas: { id: string; name: string }[]; pending: boolean; canSaveTemplates: boolean; onClear: () => void;
  onPatch: (p: { status?: string; trade?: string; areaId?: string | null; priority?: string }) => void; onConfirm: () => void; onDelete: () => void; onSaveTemplate: () => void;
}) {
  const sel = "h-11 w-auto text-sm";
  return (
    <div className="sticky top-2 z-10 hidden flex-wrap items-center gap-2 rounded-2xl border border-brand/30 bg-surface p-3 shadow-pop lg:flex">
      <span className="px-1 text-sm font-medium">{count} selected</span>
      <Select aria-label="Set status" className={sel} value="" disabled={pending} onChange={(e) => e.target.value && onPatch({ status: e.target.value })}>
        <option value="">Status…</option>
        {SCOPE_STATUSES.map((s) => <option key={s} value={s}>{SCOPE_STATUS_LABELS[s]}</option>)}
      </Select>
      <Select aria-label="Set trade" className={sel} value="" disabled={pending} onChange={(e) => e.target.value && onPatch({ trade: e.target.value })}>
        <option value="">Trade…</option>
        {TRADES.map((t) => <option key={t} value={t}>{TRADE_LABELS[t]}</option>)}
      </Select>
      <Select aria-label="Set area" className={sel} value="" disabled={pending} onChange={(e) => e.target.value && onPatch({ areaId: e.target.value === "none" ? null : e.target.value })}>
        <option value="">Area…</option>
        <option value="none">Unassigned</option>
        {areas.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
      </Select>
      <Select aria-label="Set priority" className={sel} value="" disabled={pending} onChange={(e) => e.target.value && onPatch({ priority: e.target.value })}>
        <option value="">Priority…</option>
        {PRIORITIES.map((p) => <option key={p} value={p}>{PRIORITY_LABELS[p]}</option>)}
      </Select>
      <Button variant="secondary" disabled={pending} onClick={onConfirm}><Check className="size-4" /> Confirm</Button>
      {canSaveTemplates && <Button variant="secondary" disabled={pending} onClick={onSaveTemplate}><LayoutTemplate className="size-4" /> Save as template</Button>}
      <Button variant="ghost" disabled={pending} onClick={onDelete} className="text-danger"><Trash2 className="size-4" /> Delete</Button>
      <Button variant="ghost" onClick={onClear} className="ml-auto">Clear</Button>
    </div>
  );
}

function AddItemSheet({ open, onClose, areas, pending, onSubmit }: {
  open: boolean; onClose: () => void; areas: { id: string; name: string }[]; pending: boolean;
  onSubmit: (i: { proposedAction: string; areaId: string | null; trade: Trade; quantity: string | null; unit: string | null }) => void;
}) {
  const [action, setAction] = useState("");
  const [areaId, setAreaId] = useState("");
  const [trade, setTrade] = useState<Trade>("general");
  const [qty, setQty] = useState("");
  const [unit, setUnit] = useState("");
  return (
    <Sheet open={open} onClose={onClose} title="Add scope item"
      footer={<Button className="w-full" disabled={pending || !action.trim()} form="add-scope-item" type="submit">Add item</Button>}>
      <form id="add-scope-item" className="space-y-4" onSubmit={(e) => {
        e.preventDefault();
        onSubmit({ proposedAction: action.trim(), areaId: areaId || null, trade, quantity: qty.trim() || null, unit: unit || null });
        setAction(""); setQty("");
      }}>
        <Field label="Work to be done" htmlFor="si-action"><Textarea id="si-action" value={action} onChange={(e) => setAction(e.target.value)} placeholder="e.g. Replace damaged baseboard" required /></Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Area" htmlFor="si-area">
            <Select id="si-area" value={areaId} onChange={(e) => setAreaId(e.target.value)}>
              <option value="">Unassigned</option>
              {areas.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
            </Select>
          </Field>
          <Field label="Trade" htmlFor="si-trade">
            <Select id="si-trade" value={trade} onChange={(e) => setTrade(e.target.value as Trade)}>
              {TRADES.map((t) => <option key={t} value={t}>{TRADE_LABELS[t]}</option>)}
            </Select>
          </Field>
          <Field label="Quantity" htmlFor="si-qty" hint="Leave blank if unknown"><Input id="si-qty" inputMode="decimal" value={qty} onChange={(e) => setQty(e.target.value)} /></Field>
          <Field label="Unit" htmlFor="si-unit">
            <Select id="si-unit" value={unit} onChange={(e) => setUnit(e.target.value)}>
              <option value="">—</option>
              {UNITS.map((u) => <option key={u} value={u}>{UNIT_LABELS[u].short} · {UNIT_LABELS[u].long}</option>)}
            </Select>
          </Field>
        </div>
      </form>
    </Sheet>
  );
}

function ApplyTemplateSheet({ initialId, open, onClose, templates, recentIds, areas, pending, onApply }: {
  initialId: string; open: boolean; onClose: () => void; templates: TemplateOption[]; recentIds: string[]; areas: { id: string; name: string }[]; pending: boolean;
  onApply: (templateId: string, keys: string[], areaId: string | null, requestId: string) => void;
}) {
  const [tid, setTid] = useState(initialId);
  const [keys, setKeys] = useState<Set<string>>(new Set());
  const [areaId, setAreaId] = useState("");
  // One nonce per opened template: a double tap replays the same apply instead of adding items twice.
  const [requestId, setRequestId] = useState(() => newRequestId());
  const tpl = templates.find((t) => t.id === tid);
  const loaded = useTemplateItems(tpl?.id, (items) => setKeys(new Set(items.map((i) => i.key))));
  const pick = (t: TemplateOption) => {
    setTid(t.id);
    setKeys(new Set());
    setRequestId(newRequestId());
  };
  const submitted = useRef<string | null>(null);
  const submit = () => {
    if (!tpl || pending || submitted.current === requestId) return;
    submitted.current = requestId;
    onApply(tpl.id, [...keys], areaId || null, requestId);
  };
  useEffect(() => {
    // A failed apply (or reopened sheet) may be retried with a fresh nonce.
    if (!pending && submitted.current) {
      submitted.current = null;
      setRequestId(newRequestId());
    }
  }, [pending]);
  return (
    <Sheet open={open} onClose={onClose} title={tpl ? tpl.name : "Apply a template"} wide
      footer={tpl ? (
        <div className="flex gap-2">
          <Button variant="secondary" onClick={() => setTid("")}>Back</Button>
          <Button className="flex-1" disabled={pending || !loaded.items || keys.size === 0} onClick={submit}>
            {pending ? "Adding…" : `Add ${keys.size} item${keys.size === 1 ? "" : "s"}`}
          </Button>
        </div>
      ) : null}>
      {!tpl ? (
        templates.length === 0 ? <p className="text-sm text-muted">No templates are available.</p> : <TemplateLibrary templates={templates} recentIds={recentIds} onSelect={pick} compact />
      ) : (
        <div className="space-y-4">
          {tpl.description ? <p className="text-sm text-muted">{tpl.description}</p> : null}
          <Field label="Room or area" htmlFor="tpl-area" hint={areas.length ? undefined : "Add rooms on the Capture tab to assign items as you add them."}>
            <Select id="tpl-area" value={areaId} onChange={(e) => setAreaId(e.target.value)}>
              <option value="">Unassigned — choose later</option>
              {areas.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
            </Select>
          </Field>
          {loaded.items ? <TemplateItemPicker items={loaded.items} selected={keys} onChange={setKeys} />
            : loaded.error ? <p role="alert" className="text-sm text-danger">{loaded.error}</p>
            : <p className="text-sm text-muted" aria-live="polite">Loading items…</p>}
          <p className="text-sm text-muted">Quantities are never pre-filled — each measurable item is flagged so you enter what applies to this job.{loaded.hasPricing ? " Your default unit prices are copied to the items." : ""}</p>
        </div>
      )}
    </Sheet>
  );
}

function SaveTemplateSheet({ onClose, items, initialSelected, pending, planLocked, onSave }: {
  onClose: () => void; items: ClientScopeItem[]; initialSelected: string[]; pending: boolean; planLocked: boolean;
  onSave: (name: string, trade: Trade, description: string | null, ids: string[]) => void;
}) {
  const [name, setName] = useState("");
  const [trade, setTrade] = useState<Trade>(() => {
    const counts = new Map<string, number>();
    for (const i of items) counts.set(i.trade, (counts.get(i.trade) ?? 0) + 1);
    const top = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
    return (TRADES as readonly string[]).includes(top ?? "") ? (top as Trade) : "general";
  });
  const [desc, setDesc] = useState("");
  const [sel, setSel] = useState<Set<string>>(() => new Set(initialSelected.length ? initialSelected : items.map((i) => i.id)));
  if (planLocked) {
    return (
      <Sheet open onClose={onClose} title="Save as template">
        <div className="space-y-4">
          <p className="flex gap-2 rounded-xl border border-border bg-surface-2 px-4 py-3 text-sm text-muted">
            <Lock className="mt-0.5 size-4 shrink-0" />
            <span>
              <WebPurchaseOnly inline native="Saving your own templates isn't included in your company's current plan.">Saving your own templates is part of the Pro and Business plans.</WebPurchaseOnly>{" "}
              Your current plan can still use every built-in trade template.
            </span>
          </p>
          <WebPurchaseOnly><LinkButton href="/app/more/plan" className="w-full">Compare plans</LinkButton></WebPurchaseOnly>
        </div>
      </Sheet>
    );
  }
  return (
    <Sheet open onClose={onClose} title="Save as template" wide
      footer={<Button className="w-full" disabled={pending || !name.trim() || sel.size === 0} onClick={() => onSave(name.trim(), trade, desc.trim() || null, items.filter((i) => sel.has(i.id)).map((i) => i.id))}>Save template ({sel.size} item{sel.size === 1 ? "" : "s"})</Button>}>
      <div className="space-y-4">
        <p className="text-sm text-muted">Saves the wording, trade, unit and notes of the chosen items. Quantities, locations and prices are not saved.</p>
        <Field label="Template name" htmlFor="st-name"><Input id="st-name" value={name} placeholder="e.g. Standard tear-off & reroof" onChange={(e) => setName(e.target.value)} /></Field>
        <Field label="Trade" htmlFor="st-trade">
          <Select id="st-trade" value={trade} onChange={(e) => setTrade(e.target.value as Trade)}>
            {TRADES.map((t) => <option key={t} value={t}>{TRADE_LABELS[t]}</option>)}
          </Select>
        </Field>
        <Field label="Description (optional)" htmlFor="st-desc"><Textarea id="st-desc" value={desc} onChange={(e) => setDesc(e.target.value)} /></Field>
        <TemplateItemPicker items={items.map((i) => ({ key: i.id, proposedAction: i.proposedAction, trade: i.trade as Trade, category: "other", unit: i.unit }))} selected={sel} onChange={setSel} />
      </div>
    </Sheet>
  );
}
