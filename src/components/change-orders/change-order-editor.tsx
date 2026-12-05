"use client";
import { useCallback, useMemo, useState, useTransition } from "react";
import Link from "next/link";
import { Ban, CheckCircle2, Copy, FileText, ImagePlus, Lock, Plus, RotateCcw, Send, Trash2, XCircle } from "lucide-react";
import { Badge, Button, Card, CardBody, CardHeader, Field, FormError, Input, Select, Textarea } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import type { ActionResult } from "@/server/action";
import type { PricedLine, PricingSettings } from "@/lib/calc/pricing";
import { priceSignedDocument } from "@/lib/calc/signed";
import { qtyStr } from "@/lib/calc/decimal";
import { QTY_RULE } from "@/lib/calc/validate";
import { DecimalInput, SaveIndicator, Switch } from "@/components/pricing/fields";
import { LineEditor, UnitPicker, unitShort } from "@/components/pricing/line-editor";
import { Sheet } from "@/components/pricing/sheet";
import { PricingSummary } from "@/components/pricing/summary";
import { clientLine, isPricedClient, type ClientItem, type ItemPatch } from "@/components/pricing/types";
import { useAutosave } from "@/components/pricing/use-autosave";
import { CO_REASON_LABELS, CO_STATUS_META, coNumber } from "./labels";

export interface CoView {
  id: string; number: number; title: string; reason: string | null; reasonDetail: string | null; description: string | null;
  scheduleImpactDays: number | null; status: string;
}
export interface PhotoThumb { id: string; thumbUrl: string; caption: string | null }
export interface BaseItem { id: string; proposedAction: string; locationLabel: string | null; quantity: string; unit: string }
export interface AckView { id: string; response: string; signerName: string; signerEmail: string | null; comment: string | null; createdAt: string; revisionCode: string; documentId: string }
type CoStatus = "issued" | "acknowledged" | "declined" | "void" | "draft";

export interface CoActions {
  update: (input: Record<string, unknown>) => Promise<ActionResult<null>>;
  setStatus: (status: CoStatus) => Promise<ActionResult<string>>;
  remove: () => Promise<ActionResult<null>>;
  addLine: (input: { proposedAction: string; areaId?: string | null; quantity?: string; unit?: string; isCredit?: boolean }) => Promise<ActionResult<ClientItem>>;
  copyLines: (ids: string[], mode: "add" | "credit") => Promise<ActionResult<ClientItem[]>>;
  updateLineText: (itemId: string, text: string) => Promise<ActionResult<null>>;
  updateLinePricing: (itemId: string, patch: ItemPatch) => Promise<ActionResult<ClientItem>>;
  removeLine: (itemId: string) => Promise<ActionResult<null>>;
  linkPhoto: (itemId: string, photoId: string, linked: boolean) => Promise<ActionResult<null>>;
}

const DETAILS_KEY = "__details";

export function ChangeOrderEditor({
  co: initialCo, initialLines, settings, currency, areas, baseItems, projectPhotos, initialLinks, acks, documentCount, canEdit, actions, documentHref,
}: {
  co: CoView; initialLines: ClientItem[]; settings: PricingSettings; currency: string; areas: { id: string; name: string }[];
  baseItems: BaseItem[]; projectPhotos: PhotoThumb[]; initialLinks: Record<string, string[]>; acks: AckView[]; documentCount: number;
  canEdit: boolean; actions: CoActions; documentHref: string;
}) {
  const [co, setCo] = useState(initialCo);
  const [lines, setLines] = useState(initialLines);
  const [links, setLinks] = useState(initialLinks);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const [addOpen, setAddOpen] = useState(false);
  const [copyOpen, setCopyOpen] = useState(false);
  const [photoFor, setPhotoFor] = useState<string | null>(null);
  const editable = canEdit && co.status === "draft";

  const save = useCallback(
    async (key: string, patch: Record<string, unknown>) => {
      if (key === DETAILS_KEY) return actions.update(patch);
      return actions.updateLinePricing(key, patch as ItemPatch);
    },
    [actions],
  );
  const autosave = useAutosave<Record<string, unknown>>(save);

  const result = useMemo(() => priceSignedDocument(lines.filter(isPricedClient).map(clientLine), settings), [lines, settings]);
  const pricedById = useMemo(() => new Map<string, PricedLine>(result.lines.map((l) => [l.id, l])), [result]);
  const photoById = useMemo(() => new Map(projectPhotos.map((p) => [p.id, p])), [projectPhotos]);

  const changeDetails = (patch: Partial<CoView>) => {
    setCo((c) => ({ ...c, ...patch }));
    autosave.schedule(DETAILS_KEY, patch);
  };
  const changeLine = (id: string, patch: ItemPatch) => {
    setLines((l) => l.map((i) => (i.id === id ? { ...i, ...patch } : i)));
    autosave.schedule(id, patch);
  };
  const run = <T,>(fn: () => Promise<ActionResult<T>>, then?: (d: T) => void) =>
    start(async () => {
      setError(null);
      const r = await fn();
      if (!r.ok) setError(r.error);
      else then?.(r.data);
    });
  const setStatus = async (s: CoStatus) => {
    await Promise.all([DETAILS_KEY, ...lines.map((l) => l.id)].map((k) => autosave.flush(k)));
    run(() => actions.setStatus(s), (st) => setCo((c) => ({ ...c, status: st })));
  };

  const st = CO_STATUS_META[co.status] ?? CO_STATUS_META.draft;
  const unpriced = lines.filter((l) => !l.pricingEnabled).length;

  return (
    <div className="lg:grid lg:grid-cols-[minmax(0,1fr)_320px] lg:gap-6">
      <div className="space-y-5 pb-24 lg:pb-0">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-mono text-sm text-muted">{coNumber(co.number)}</span>
          <Badge tone={st.tone}>{st.label}</Badge>
          <span className="ml-auto"><SaveIndicator state={autosave.state} error={autosave.error} onRetry={autosave.retry} /></span>
        </div>
        <FormError message={error} />
        {!editable && canEdit && co.status !== "draft" ? (
          <div className="flex items-start gap-2.5 rounded-2xl border border-border bg-surface-2 px-4 py-3 text-sm text-muted">
            <Lock className="mt-0.5 size-4 shrink-0" />
            <p>This change order is {st.label.toLowerCase()}, so its content is locked to match what the customer saw.{co.status === "issued" || co.status === "declined" ? " Return it to draft to make changes, then issue a new revision." : ""}</p>
          </div>
        ) : null}

        {/* Details */}
        <Card>
          <CardHeader title="Details" description="What changed and why. Stick to facts you observed or were told." />
          <CardBody className="space-y-4">
            <Field label="Title" htmlFor="co-title">
              <Input id="co-title" value={co.title} disabled={!editable} maxLength={200} onChange={(e) => changeDetails({ title: e.target.value })} />
            </Field>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Reason" htmlFor="co-reason">
                <Select id="co-reason" value={co.reason ?? ""} disabled={!editable} onChange={(e) => changeDetails({ reason: e.target.value || null })}>
                  <option value="">Select…</option>
                  {Object.entries(CO_REASON_LABELS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
                </Select>
              </Field>
              <Field label="Schedule impact (days)" htmlFor="co-days" hint="Use a negative number if the change shortens the schedule.">
                <Input
                  id="co-days"
                  inputMode="numeric"
                  disabled={!editable}
                  value={co.scheduleImpactDays === null ? "" : String(co.scheduleImpactDays)}
                  onChange={(e) => {
                    const v = e.target.value.replace(/[^\d-]/g, "").slice(0, 4);
                    const n = v === "" || v === "-" ? null : Number(v);
                    setCo((c) => ({ ...c, scheduleImpactDays: n }));
                    if (n === null || Number.isFinite(n)) autosave.schedule(DETAILS_KEY, { scheduleImpactDays: n });
                  }}
                />
              </Field>
            </div>
            <Field label="Reason details" htmlFor="co-rd">
              <Textarea id="co-rd" value={co.reasonDetail ?? ""} disabled={!editable} maxLength={2000} placeholder="e.g. Subfloor found rotted after removing tile; extent confirmed on site." onChange={(e) => changeDetails({ reasonDetail: e.target.value })} />
            </Field>
            <Field label="Description of change" htmlFor="co-desc">
              <Textarea id="co-desc" value={co.description ?? ""} disabled={!editable} maxLength={8000} onChange={(e) => changeDetails({ description: e.target.value })} />
            </Field>
          </CardBody>
        </Card>

        {/* Lines */}
        <section className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold tracking-wide text-muted uppercase">Lines ({lines.length})</h2>
            {editable ? (
              <div className="flex gap-2">
                <Button variant="secondary" onClick={() => setCopyOpen(true)} disabled={baseItems.length === 0}><Copy className="size-4" /> From scope</Button>
                <Button onClick={() => setAddOpen(true)}><Plus className="size-4" /> Add line</Button>
              </div>
            ) : null}
          </div>
          {lines.length === 0 ? (
            <p className="rounded-2xl border border-dashed border-border-strong px-4 py-8 text-center text-sm text-muted">
              Add the work being added — or copy items from the original scope as additions or credits (work removed).
            </p>
          ) : null}
          {lines.map((l) => (
            <div key={l.id} className="space-y-0">
              <LineEditor item={l} priced={pricedById.get(l.id) ?? null} settings={settings} currency={currency} canEdit={editable} showCredit onChange={(p) => changeLine(l.id, p)} />
              <div className="-mt-2 rounded-b-2xl border border-t-0 border-border bg-surface-2/60 px-4 pt-4 pb-2">
                <div className="flex flex-wrap items-center gap-2">
                  {(links[l.id] ?? []).map((pid) => {
                    const p = photoById.get(pid);
                    return p ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img key={pid} src={p.thumbUrl} alt={p.caption ?? "Linked photo"} className="size-14 rounded-lg border border-border object-cover" />
                    ) : null;
                  })}
                  {editable ? (
                    <>
                      <Button variant="ghost" size="sm" className="h-11" onClick={() => setPhotoFor(l.id)}><ImagePlus className="size-4" /> Photos</Button>
                      <LineTextEditor initial={l.proposedAction} onSave={(t) => run(() => actions.updateLineText(l.id, t), () => setLines((ls) => ls.map((x) => (x.id === l.id ? { ...x, proposedAction: t } : x))))} />
                      <Button
                        variant="ghost"
                        size="sm"
                        className="ml-auto h-11 text-danger"
                        onClick={() => {
                          if (confirm("Remove this line from the change order?")) run(() => actions.removeLine(l.id), () => setLines((ls) => ls.filter((x) => x.id !== l.id)));
                        }}
                      >
                        <Trash2 className="size-4" /> Remove
                      </Button>
                    </>
                  ) : null}
                </div>
              </div>
            </div>
          ))}
        </section>

        {/* Customer responses */}
        <Card>
          <CardHeader title="Customer acknowledgment" description="Responses recorded from shared change-order documents." />
          <CardBody>
            {acks.length === 0 ? (
              <p className="text-sm text-muted">
                No responses yet. {documentCount === 0 ? "Generate the change order document, approve it and share it with the customer to request acknowledgment." : "Share an approved revision with the customer to request acknowledgment."}
              </p>
            ) : (
              <ul className="space-y-3">
                {acks.map((a) => (
                  <li key={a.id} className="flex gap-3">
                    {a.response === "acknowledged" ? <CheckCircle2 className="mt-0.5 size-5 shrink-0 text-success" /> : a.response === "declined" ? <XCircle className="mt-0.5 size-5 shrink-0 text-danger" /> : <FileText className="mt-0.5 size-5 shrink-0 text-info" />}
                    <div className="min-w-0 text-sm">
                      <p><span className="font-medium">{a.signerName}</span> {a.response === "questions" ? "has questions about" : a.response} <Link href={`/app/documents/${a.documentId}`} className="text-brand underline-offset-2 hover:underline">{a.revisionCode}</Link></p>
                      <p className="text-xs text-muted">{new Date(a.createdAt).toLocaleString()}{a.signerEmail ? ` · ${a.signerEmail}` : ""}</p>
                      {a.comment ? <p className="mt-1 rounded-lg bg-surface-2 px-3 py-2 text-muted">“{a.comment}”</p> : null}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </CardBody>
        </Card>
      </div>

      <aside className="space-y-4 lg:sticky lg:top-16 lg:self-start">
        <PricingSummary
          title="Change order total"
          result={result}
          currency={currency}
          pricedCount={lines.length - unpriced}
          itemCount={lines.length}
          warningCount={result.lines.reduce((a, l) => a + l.warnings.length, 0)}
          footer={
            <div className="space-y-2 border-t border-border pt-3">
              {co.status !== "void" ? (
                <Link href={documentHref} className="flex min-h-11 items-center justify-center gap-2 rounded-xl bg-brand px-4 text-[15px] font-medium text-brand-fg hover:bg-brand-hover">
                  <FileText className="size-4" /> Generate change order document
                </Link>
              ) : null}
              <p className="text-xs text-subtle">Prices appear on the document only if you choose to include them.</p>
            </div>
          }
        />
        {canEdit ? (
          <Card>
            <CardBody className="space-y-2">
              <h3 className="text-sm font-semibold">Status</h3>
              {co.status === "draft" ? (
                <Button className="w-full" disabled={pending || lines.length === 0} onClick={() => setStatus("issued")}><Send className="size-4" /> Mark as issued</Button>
              ) : null}
              {co.status === "declined" ? (
                <Button className="w-full" disabled={pending} onClick={() => setStatus("issued")}><Send className="size-4" /> Re-issue</Button>
              ) : null}
              {co.status === "issued" ? (
                <>
                  <p className="text-xs text-muted">Customer responded outside the app (e.g. signed on paper)? Record it:</p>
                  <div className="grid grid-cols-2 gap-2">
                    <Button variant="secondary" disabled={pending} onClick={() => setStatus("acknowledged")}><CheckCircle2 className="size-4" /> Acknowledged</Button>
                    <Button variant="secondary" disabled={pending} onClick={() => setStatus("declined")}><XCircle className="size-4" /> Declined</Button>
                  </div>
                </>
              ) : null}
              {co.status === "issued" || co.status === "declined" ? (
                <Button variant="ghost" className="w-full" disabled={pending} onClick={() => setStatus("draft")}><RotateCcw className="size-4" /> Return to draft</Button>
              ) : null}
              {co.status !== "void" ? (
                <Button variant="ghost" className="w-full text-warning" disabled={pending} onClick={() => { if (confirm("Void this change order? It stays on record but no longer counts.")) void setStatus("void"); }}><Ban className="size-4" /> Void</Button>
              ) : null}
              {(co.status === "draft" || co.status === "void") && documentCount === 0 ? (
                <Button variant="ghost" className="w-full text-danger" disabled={pending} onClick={() => { if (confirm("Delete this change order and its lines permanently?")) run(() => actions.remove()); }}><Trash2 className="size-4" /> Delete</Button>
              ) : null}
            </CardBody>
          </Card>
        ) : null}
      </aside>

      <AddLineSheet open={addOpen} onClose={() => setAddOpen(false)} areas={areas} onAdd={async (input) => {
          setError(null);
          const r = await actions.addLine(input);
          if (!r.ok) return r.error;
          setLines((l) => [...l, r.data]);
          setAddOpen(false);
          return null;
        }} />
      <CopySheet open={copyOpen} onClose={() => setCopyOpen(false)} items={baseItems} pending={pending} onCopy={(ids, mode) => run(() => actions.copyLines(ids, mode), (rows) => { setLines((l) => [...l, ...rows]); setCopyOpen(false); })} />
      <Sheet open={photoFor !== null} onClose={() => setPhotoFor(null)} title="Link photos" wide>
        {projectPhotos.length === 0 ? (
          <p className="text-sm text-muted">This project has no photos yet. Add photos in the Photos tab, then link them here.</p>
        ) : (
          <div className="grid grid-cols-3 gap-2 sm:grid-cols-5">
            {projectPhotos.map((p) => {
              const on = photoFor ? (links[photoFor] ?? []).includes(p.id) : false;
              return (
                <button
                  key={p.id}
                  type="button"
                  aria-pressed={on}
                  disabled={pending}
                  onClick={() => {
                    const item = photoFor!;
                    run(() => actions.linkPhoto(item, p.id, !on), () => setLinks((m) => ({ ...m, [item]: on ? (m[item] ?? []).filter((x) => x !== p.id) : [...(m[item] ?? []), p.id] })));
                  }}
                  className={cn("relative aspect-square overflow-hidden rounded-xl border-2", on ? "border-brand" : "border-transparent")}
                >
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={p.thumbUrl} alt={p.caption ?? "Project photo"} className="size-full object-cover" />
                  {on ? <CheckCircle2 className="absolute top-1 right-1 size-6 rounded-full bg-surface text-brand" /> : null}
                </button>
              );
            })}
          </div>
        )}
      </Sheet>
    </div>
  );
}

function LineTextEditor({ initial, onSave }: { initial: string; onSave: (t: string) => void }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState(initial);
  if (!open) return <Button variant="ghost" size="sm" className="h-11" onClick={() => setOpen(true)}>Edit text</Button>;
  return (
    <div className="flex w-full gap-2">
      <Input value={text} onChange={(e) => setText(e.target.value)} maxLength={2000} className="h-11" autoFocus />
      <Button size="sm" className="h-11" disabled={!text.trim()} onClick={() => { onSave(text.trim()); setOpen(false); }}>Save</Button>
    </div>
  );
}

function AddLineSheet({ open, onClose, areas, onAdd }: { open: boolean; onClose: () => void; areas: { id: string; name: string }[]; onAdd: (i: { proposedAction: string; areaId: string | null; quantity: string; unit: string; isCredit: boolean }) => Promise<string | null> }) {
  const [text, setText] = useState("");
  const [areaId, setAreaId] = useState("");
  const [qty, setQty] = useState("");
  const [unit, setUnit] = useState("");
  const [credit, setCredit] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  return (
    <Sheet open={open} onClose={onClose} title="Add line">
      <form
        className="space-y-4"
        onSubmit={async (e) => {
          e.preventDefault();
          if (!text.trim()) return;
          setBusy(true);
          const e2 = await onAdd({ proposedAction: text.trim(), areaId: areaId || null, quantity: qty, unit, isCredit: credit });
          setBusy(false);
          setErr(e2);
          if (!e2) { setText(""); setQty(""); setCredit(false); }
        }}
      >
        <FormError message={err} />
        <Field label="Work description" htmlFor="l-text">
          <Textarea id="l-text" value={text} onChange={(e) => setText(e.target.value)} required maxLength={2000} placeholder="e.g. Replace 3/4in subfloor under hall bath" />
        </Field>
        {areas.length ? (
          <Field label="Area" htmlFor="l-area">
            <Select id="l-area" value={areaId} onChange={(e) => setAreaId(e.target.value)}>
              <option value="">No specific area</option>
              {areas.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
            </Select>
          </Field>
        ) : null}
        <div className="grid grid-cols-2 gap-3">
          <DecimalInput label="Quantity (if known)" value={qty} rule={{ ...QTY_RULE, label: "Quantity" }} onChange={setQty} />
          <div className="min-w-0 space-y-1">
            <span className="block text-xs font-medium text-muted">Unit</span>
            <UnitPicker value={unit} onChange={setUnit} />
          </div>
        </div>
        <Switch checked={credit} onChange={setCredit} label="Credit — this is work being removed" />
        <Button type="submit" size="lg" className="w-full" disabled={busy || !text.trim()}>{busy ? "Adding…" : "Add line"}</Button>
      </form>
    </Sheet>
  );
}

function CopySheet({ open, onClose, items, onCopy, pending }: { open: boolean; onClose: () => void; items: BaseItem[]; onCopy: (ids: string[], mode: "add" | "credit") => void; pending: boolean }) {
  const [sel, setSel] = useState<string[]>([]);
  const toggle = (id: string) => setSel((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));
  return (
    <Sheet
      open={open}
      onClose={onClose}
      wide
      title="Copy from original scope"
      footer={
        <div className="grid grid-cols-2 gap-2">
          <Button variant="secondary" size="lg" disabled={!sel.length || pending} onClick={() => onCopy(sel, "credit")}>Credit {sel.length || ""} (remove)</Button>
          <Button size="lg" disabled={!sel.length || pending} onClick={() => onCopy(sel, "add")}>Add {sel.length || ""} as extra</Button>
        </div>
      }
    >
      <p className="mb-3 text-sm text-muted">Pick items, then add them as extra work or as credits for work removed from the contract. The original scope isn&apos;t changed.</p>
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
