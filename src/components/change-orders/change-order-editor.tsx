"use client";
import { useCallback, useMemo, useState, useTransition } from "react";
import Link from "next/link";
import { CheckCircle2, ClipboardPen, Copy, FileText, HardHat, ImagePlus, Lock, Plus, Trash2, XCircle } from "lucide-react";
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
import type { BaselineItem } from "@/lib/calc/contract";
import { CO_REASON_LABELS, CO_STATUS_META, coNumber } from "./labels";
import { BaselineLineCard, ChangeChip, ContractItemsSheet, DeltaAmount, FieldItemsSheet, type BaselineChange, type FieldItem } from "./contract-lines";
import { SignoffPanel, type HistoryRow, type SignoffActions, type SignoffCo, type SignoffSignature } from "./signoff-panel";

export interface CoView {
  id: string; number: number; title: string; reason: string | null; reasonDetail: string | null; description: string | null;
  scheduleImpactDays: number | null; status: string;
}
export interface PhotoThumb { id: string; thumbUrl: string; caption: string | null }
export type BaseItem = FieldItem;
export interface AckView { id: string; response: string; signerName: string; signerEmail: string | null; comment: string | null; createdAt: string; revisionCode: string; documentId: string }
export interface LineMetaView { change: "add" | "remove" | "modify"; sourceItemId: string | null; baselineQuantity: string | null; newQuantity: string | null }
export type CoLineView = ClientItem & { meta: LineMetaView };

export interface CoActions extends Omit<SignoffActions, "setStatus"> {
  update: (input: Record<string, unknown>) => Promise<ActionResult<null>>;
  setStatus: SignoffActions["setStatus"];
  addLine: (input: { proposedAction: string; areaId?: string | null; quantity?: string; unit?: string; isCredit?: boolean }) => Promise<ActionResult<CoLineView>>;
  copyLines: (ids: string[], mode: "add" | "credit") => Promise<ActionResult<CoLineView[]>>;
  baselineChanges: (changes: BaselineChange[]) => Promise<ActionResult<CoLineView[]>>;
  setNewQuantity: (itemId: string, q: string) => Promise<ActionResult<CoLineView>>;
  updateLineText: (itemId: string, text: string) => Promise<ActionResult<null>>;
  updateLinePricing: (itemId: string, patch: ItemPatch) => Promise<ActionResult<CoLineView>>;
  removeLine: (itemId: string) => Promise<ActionResult<null>>;
  linkPhoto: (itemId: string, photoId: string, linked: boolean) => Promise<ActionResult<null>>;
}

const DETAILS_KEY = "__details";

export function ChangeOrderEditor({
  co: initialCo, signoff: initialSignoff, initialLines, settings, currency, areas, baseline, fieldItems, baseItems, projectPhotos, initialLinks, acks, signatures, history,
  canEdit, canApproveInternal, signaturesEnabled, signerDefaults, orgName, actions, documentHref,
}: {
  co: CoView; signoff: SignoffCo; initialLines: CoLineView[]; settings: PricingSettings; currency: string; areas: { id: string; name: string }[];
  baseline: { revisionCode: string | null; source: string; items: BaselineItem[] } | null; fieldItems: FieldItem[]; baseItems: BaseItem[];
  projectPhotos: PhotoThumb[]; initialLinks: Record<string, string[]>; acks: AckView[]; signatures: SignoffSignature[]; history: HistoryRow[];
  canEdit: boolean; canApproveInternal: boolean; signaturesEnabled: boolean; signerDefaults: { signerName: string; signerEmail: string; signerPhone: string }; orgName: string;
  actions: CoActions; documentHref: string | null;
}) {
  const [co, setCo] = useState(initialCo);
  const [lines, setLines] = useState(initialLines);
  const [links, setLinks] = useState(initialLinks);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const [sheet, setSheet] = useState<null | "add" | "contract" | "field" | "copy">(null);
  const [photoFor, setPhotoFor] = useState<string | null>(null);
  const editable = canEdit && co.status === "draft";
  const baselineById = useMemo(() => new Map((baseline?.items ?? []).map((i) => [i.id, i])), [baseline]);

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
  const taken = useMemo(() => new Set(lines.filter((l) => l.meta.change !== "add" && l.meta.sourceItemId).map((l) => l.meta.sourceItemId!)), [lines]);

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
  const flushAll = async () => {
    await Promise.all([DETAILS_KEY, ...lines.map((l) => l.id)].map((k) => autosave.flush(k)));
  };

  const st = CO_STATUS_META[co.status] ?? CO_STATUS_META.draft;
  const unpriced = lines.filter((l) => !l.pricingEnabled).length;
  const adds = lines.filter((l) => !l.isCredit).length;

  const lineFooter = (l: CoLineView) =>
    editable || (links[l.id] ?? []).length ? (
      <div className="flex flex-wrap items-center gap-2 border-t border-border bg-surface-2/60 px-4 py-2">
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
            {l.meta.change === "add" ? (
              <LineTextEditor initial={l.proposedAction} onSave={(t) => run(() => actions.updateLineText(l.id, t), () => setLines((ls) => ls.map((x) => (x.id === l.id ? { ...x, proposedAction: t } : x))))} />
            ) : null}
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
    ) : null;

  return (
    <div className="lg:grid lg:grid-cols-[minmax(0,1fr)_340px] lg:gap-6">
      <div className="space-y-5 pb-24 lg:pb-0">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-mono text-sm font-semibold text-muted">{coNumber(co.number)}</span>
          <Badge tone={st.tone}>{st.label}</Badge>
          <span className="ml-auto"><SaveIndicator state={autosave.state} error={autosave.error} onRetry={autosave.retry} /></span>
        </div>
        <FormError message={error} />
        {!editable && canEdit && co.status !== "draft" && co.status !== "approved" && co.status !== "void" ? (
          <div className="flex items-start gap-2.5 rounded-2xl border border-border bg-surface-2 px-4 py-3 text-sm text-muted">
            <Lock className="mt-0.5 size-4 shrink-0" />
            <p>This change order is {st.label.toLowerCase()}, so its content is locked to match what the client saw. Return it to draft to make changes, then send it again.</p>
          </div>
        ) : null}

        {/* Net change (mobile-first summary) */}
        <Card className="lg:hidden">
          <CardBody className="flex items-center justify-between gap-3">
            <div>
              <p className="text-xs text-muted">Net change to contract</p>
              <DeltaAmount value={co.status === "approved" && initialSignoff.approvedTotal ? initialSignoff.approvedTotal : result.total} currency={currency} className="text-2xl" />
            </div>
            <div className="text-right text-xs text-muted">
              <p>{lines.length} line{lines.length === 1 ? "" : "s"} · {lines.length - unpriced} priced</p>
              {co.scheduleImpactDays ? <p>{co.scheduleImpactDays > 0 ? "+" : ""}{co.scheduleImpactDays} day{Math.abs(co.scheduleImpactDays) === 1 ? "" : "s"}</p> : null}
            </div>
          </CardBody>
        </Card>

        {/* Lines */}
        <section className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold tracking-wide text-muted uppercase">Changes ({lines.length})</h2>
          </div>
          {editable ? (
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              {baseline ? (
                <Button variant="secondary" className="justify-start" onClick={() => setSheet("contract")} disabled={!baseline.items.length}><ClipboardPen className="size-4" /> Change contract item</Button>
              ) : (
                <Button variant="secondary" className="justify-start" onClick={() => setSheet("copy")} disabled={baseItems.length === 0}><Copy className="size-4" /> From scope</Button>
              )}
              {baseline ? (
                <Button variant="secondary" className="justify-start" onClick={() => setSheet("field")}><HardHat className="size-4" /> New field items{fieldItems.length ? ` (${fieldItems.length})` : ""}</Button>
              ) : null}
              <Button className="justify-start" onClick={() => setSheet("add")}><Plus className="size-4" /> Add new work</Button>
            </div>
          ) : null}
          {editable && !baseline ? (
            <p className="text-xs text-muted">No approved contract yet — approve the Scope of Work to price changes against it. You can still add work and credits.</p>
          ) : null}
          {lines.length === 0 ? (
            <p className="rounded-2xl border border-dashed border-border-strong px-4 py-8 text-center text-sm text-muted">
              Add new work, change a contract quantity, or remove a contract item. Each line shows its price change against the contract.
            </p>
          ) : null}
          {lines.map((l) => {
            const priced = pricedById.get(l.id) ?? null;
            const b = l.meta.sourceItemId ? baselineById.get(l.meta.sourceItemId) : undefined;
            if (l.meta.change !== "add" && (b || l.meta.baselineQuantity !== null)) {
              return (
                <BaselineLineCard
                  key={l.id}
                  text={b?.proposedAction ?? l.proposedAction}
                  location={l.locationLabel}
                  unit={l.unit || null}
                  change={l.meta.change}
                  baselineQuantity={l.meta.baselineQuantity}
                  newQuantity={l.meta.newQuantity}
                  delta={priced?.total ?? null}
                  priced={l.pricingEnabled}
                  currency={currency}
                  editable={editable && l.meta.change === "modify"}
                  onNewQuantity={async (q) => {
                    const r = await actions.setNewQuantity(l.id, q);
                    if (!r.ok) return r.error;
                    setLines((ls) => ls.map((x) => (x.id === l.id ? r.data : x)));
                    return null;
                  }}
                  footer={lineFooter(l)}
                />
              );
            }
            return (
              <div key={l.id} className="overflow-hidden rounded-2xl">
                <div className="flex items-center justify-between gap-2 rounded-t-2xl border border-b-0 border-border bg-surface-2/60 px-4 py-2">
                  <ChangeChip change={l.isCredit ? "remove" : "add"} />
                  <span className="flex items-baseline gap-1.5"><DeltaAmount value={priced?.total ?? null} currency={currency} priced={l.pricingEnabled} className="text-sm" /><span className="text-[11px] text-subtle">vs contract</span></span>
                </div>
                <div className="[&>div]:rounded-t-none">
                  <LineEditor item={l} priced={priced} settings={settings} currency={currency} canEdit={editable} showCredit onChange={(p) => changeLine(l.id, p)} />
                </div>
                {lineFooter(l) ? <div className="-mt-px overflow-hidden rounded-b-2xl border border-t-0 border-border">{lineFooter(l)}</div> : null}
              </div>
            );
          })}
        </section>

        <SignoffPanel
          co={{ ...initialSignoff, status: co.status }}
          lineCount={lines.length}
          total={result.total}
          currency={currency}
          canEdit={canEdit}
          canApproveInternal={canApproveInternal}
          signaturesEnabled={signaturesEnabled}
          defaults={signerDefaults}
          orgName={orgName}
          signatures={signatures}
          history={history}
          actions={actions}
          beforeAction={flushAll}
          onStatus={(s) => setCo((c) => ({ ...c, status: s }))}
          documentHref={documentHref}
        />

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
              <Field label="Schedule impact (days)" htmlFor="co-days" hint="Negative if the change shortens the schedule.">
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

        {acks.length ? (
          <Card>
            <CardHeader title="Client responses" description="Responses recorded on shared change-order links (a review, not a price approval)." />
            <CardBody>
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
            </CardBody>
          </Card>
        ) : null}
      </div>

      <aside className="space-y-4 lg:sticky lg:top-16 lg:self-start">
        <PricingSummary
          title="Change order total"
          result={result}
          currency={currency}
          pricedCount={lines.length - unpriced}
          itemCount={lines.length}
          warningCount={result.lines.reduce((a, l) => a + l.warnings.length, 0)}
          footer={<p className="border-t border-border pt-3 text-xs text-subtle">{adds} addition{adds === 1 ? "" : "s"}, {lines.length - adds} credit{lines.length - adds === 1 ? "" : "s"}. Same tax and markup rules as the estimate.</p>}
        />
      </aside>

      <AddLineSheet open={sheet === "add"} onClose={() => setSheet(null)} areas={areas} onAdd={async (input) => {
          setError(null);
          const r = await actions.addLine(input);
          if (!r.ok) return r.error;
          setLines((l) => [...l, r.data]);
          setSheet(null);
          return null;
        }} />
      {baseline ? (
        <ContractItemsSheet
          open={sheet === "contract"}
          onClose={() => setSheet(null)}
          items={baseline.items}
          taken={taken}
          revisionCode={baseline.revisionCode}
          currency={currency}
          onSubmit={async (changes) => {
            const r = await actions.baselineChanges(changes);
            if (!r.ok) return r.error;
            setLines((l) => [...l, ...r.data]);
            setSheet(null);
            return null;
          }}
        />
      ) : null}
      <FieldItemsSheet
        open={sheet === "field"}
        onClose={() => setSheet(null)}
        items={fieldItems}
        title="New field items"
        intro="Scope items captured after the contract was approved. Added work is copied into this change order; your scope stays as is."
        pending={pending}
        onAdd={(ids) => run(() => actions.copyLines(ids, "add"), (rows) => { setLines((l) => [...l, ...rows]); setSheet(null); })}
      />
      <CopySheet open={sheet === "copy"} onClose={() => setSheet(null)} items={baseItems} pending={pending} onCopy={(ids, mode) => run(() => actions.copyLines(ids, mode), (rows) => { setLines((l) => [...l, ...rows]); setSheet(null); })} />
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
