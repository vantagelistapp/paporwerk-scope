"use client";
import { useCallback, useMemo, useState } from "react";
import { Calculator, ChevronRight, Info, Receipt } from "lucide-react";
import { Button, EmptyState, LinkButton } from "@/components/ui";
import { priceSignedDocument } from "@/lib/calc/signed";
import type { PricedLine } from "@/lib/calc/pricing";
import type { ActionResult } from "@/server/action";
import { EstimateSettingsCard } from "./estimate-settings";
import { SaveIndicator, type SaveState } from "./fields";
import { LineEditor } from "./line-editor";
import { MeasureSheet, type ApplyOpts, type MeasureInput } from "./measure-sheet";
import { PricingSummary } from "./summary";
import { clientLine, clientSettings, isPricedClient, type ClientEstimate, type ClientItem, type ClientMeasurement, type ItemPatch } from "./types";
import { useAutosave } from "./use-autosave";

export interface PricingActions {
  updateEstimate: (projectId: string, input: Record<string, unknown>) => Promise<ActionResult<null>>;
  updateItem: (projectId: string, itemId: string, patch: ItemPatch) => Promise<ActionResult<ClientItem>>;
  bulk: (projectId: string, ids: string[], enabled: boolean) => Promise<ActionResult<number>>;
  createMeasurement: (projectId: string, input: MeasureInput, applyTo: { itemId: string; opts: ApplyOpts } | null) => Promise<ActionResult<{ measurement: ClientMeasurement; item: ClientItem | null }>>;
  applyMeasurement: (projectId: string, measurementId: string, itemId: string, opts: ApplyOpts) => Promise<ActionResult<ClientItem>>;
  deleteMeasurement: (projectId: string, measurementId: string) => Promise<ActionResult<null>>;
}

const ESTIMATE_KEY = "__estimate";

function estimatePayload(p: Partial<ClientEstimate>) {
  const out: Record<string, unknown> = { ...p };
  if ("validDays" in p) out.validDays = p.validDays ? Number(p.validDays) : null;
  return out;
}

export function PricingWorkspace({
  projectId, currency, initialEstimate, initialItems, areas, initialMeasurements, canEdit, actions, scopeHref, documentsHref, estimatesHref,
}: {
  projectId: string; currency: string; initialEstimate: ClientEstimate; initialItems: ClientItem[]; areas: { id: string; name: string }[];
  initialMeasurements: ClientMeasurement[]; canEdit: boolean; actions: PricingActions; scopeHref: string; documentsHref: string;
  /** Estimates & invoices section (office roles only). */
  estimatesHref?: string | null;
}) {
  const [estimate, setEstimate] = useState(initialEstimate);
  const [items, setItems] = useState(initialItems);
  const [measurements, setMeasurements] = useState(initialMeasurements);
  const [measureFor, setMeasureFor] = useState<string | null>(null);
  const [bulkState, setBulkState] = useState<SaveState>("idle");

  const save = useCallback(
    async (key: string, patch: Record<string, unknown>) => {
      if (key === ESTIMATE_KEY) return actions.updateEstimate(projectId, estimatePayload(patch as Partial<ClientEstimate>));
      const r = await actions.updateItem(projectId, key, patch as ItemPatch);
      if (r.ok) setItems((list) => list.map((i) => (i.id === key ? { ...i, quantityStatus: r.data.quantityStatus, needsReview: r.data.needsReview } : i)));
      return r;
    },
    [actions, projectId],
  );
  const autosave = useAutosave<Record<string, unknown>>(save);

  const settings = useMemo(() => clientSettings(estimate), [estimate]);
  const result = useMemo(() => priceSignedDocument(items.filter(isPricedClient).map((i) => ({ ...clientLine(i), isCredit: false })), settings), [items, settings]);
  const pricedById = useMemo(() => new Map<string, PricedLine>(result.lines.map((l) => [l.id, l])), [result]);
  const warningCount = result.lines.reduce((a, l) => a + l.warnings.length, 0);
  const pricedCount = items.filter(isPricedClient).length;

  const changeItem = (id: string, patch: ItemPatch) => {
    setItems((list) => list.map((i) => (i.id === id ? { ...i, ...patch, ...(patch.quantity && i.quantityStatus === "missing" && !patch.quantityStatus ? { quantityStatus: "confirmed" } : {}) } : i)));
    autosave.schedule(id, patch);
  };
  const changeEstimate = (patch: Partial<ClientEstimate>) => {
    setEstimate((e) => ({ ...e, ...patch }));
    autosave.schedule(ESTIMATE_KEY, patch);
  };

  const groups = useMemo(() => {
    const byArea = new Map<string, ClientItem[]>();
    for (const i of items) {
      const k = i.areaId ?? "";
      byArea.set(k, [...(byArea.get(k) ?? []), i]);
    }
    const out: { id: string; name: string; items: ClientItem[] }[] = [];
    for (const a of areas) if (byArea.has(a.id)) out.push({ id: a.id, name: a.name, items: byArea.get(a.id)! });
    for (const [k, v] of byArea) if (k && !areas.some((a) => a.id === k)) out.push({ id: k, name: "Other area", items: v });
    if (byArea.has("")) out.push({ id: "", name: areas.length ? "General / no area" : "Scope items", items: byArea.get("")! });
    return out;
  }, [items, areas]);

  const bulk = async (enabled: boolean) => {
    const ids = items.filter((i) => i.pricingEnabled !== enabled).map((i) => i.id);
    if (!ids.length) return;
    setBulkState("saving");
    const r = await actions.bulk(projectId, ids, enabled);
    if (r.ok) {
      setItems((l) => l.map((i) => ({ ...i, pricingEnabled: enabled })));
      setBulkState("saved");
    } else setBulkState("error");
  };

  const target = items.find((i) => i.id === measureFor) ?? null;
  const replaceItem = (it: ClientItem) => setItems((l) => l.map((i) => (i.id === it.id ? { ...i, quantity: it.quantity, unit: it.unit, quantityStatus: it.quantityStatus, quantityNote: it.quantityNote, needsReview: it.needsReview } : i)));

  if (items.length === 0) {
    return (
      <div className="space-y-4">
        <OptionalNote documentsHref={documentsHref} />
        <EmptyState
          icon={<Calculator />}
          title="No scope items to price yet"
          body="Pricing works on your scope items. Capture a walkthrough or add items in Scope, then come back to add quantities and costs."
          action={<LinkButton href={scopeHref}>Go to scope</LinkButton>}
        />
      </div>
    );
  }

  const saveState = bulkState === "error" ? "error" : autosave.state;
  return (
    <div className="lg:grid lg:grid-cols-[minmax(0,1fr)_320px] lg:gap-6">
      <div className="space-y-5 pb-24 lg:pb-0">
        <OptionalNote documentsHref={documentsHref} />
        {estimatesHref ? <EstimatesLink href={estimatesHref} /> : null}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <SaveIndicator state={saveState} error={autosave.error ?? (bulkState === "error" ? "Couldn't update items" : null)} onRetry={autosave.retry} />
          {canEdit ? (
            <div className="flex gap-2">
              <Button variant="ghost" size="sm" className="h-11" onClick={() => bulk(true)}>Price all</Button>
              <Button variant="ghost" size="sm" className="h-11" onClick={() => bulk(false)}>Price none</Button>
              <Button variant="secondary" size="sm" className="h-11" onClick={() => setMeasureFor("")}><Calculator className="size-4" /> Calculator</Button>
            </div>
          ) : null}
        </div>
        <EstimateSettingsCard value={estimate} onChange={changeEstimate} canEdit={canEdit} />
        {groups.map((g) => (
          <section key={g.id || "none"} className="space-y-3">
            <h2 className="flex items-baseline justify-between gap-3 text-sm font-semibold tracking-wide text-muted uppercase">
              <span>{g.name}</span>
              <span className="text-xs font-normal normal-case">{g.items.length} item{g.items.length === 1 ? "" : "s"}</span>
            </h2>
            {g.items.map((i) => (
              <LineEditor
                key={i.id}
                item={i}
                priced={pricedById.get(i.id) ?? null}
                settings={settings}
                currency={currency}
                canEdit={canEdit}
                onChange={(p) => changeItem(i.id, p)}
                onMeasure={() => setMeasureFor(i.id)}
              />
            ))}
          </section>
        ))}
      </div>
      <aside className="lg:sticky lg:top-16 lg:self-start">
        <PricingSummary
          result={result}
          currency={currency}
          pricedCount={pricedCount}
          itemCount={items.length}
          warningCount={warningCount}
          discountLabel={estimate.discountType === "percent" ? `Discount (${estimate.discountValue || 0}%)` : "Discount"}
          taxLabel={`Tax (${estimate.taxRatePct || 0}%${estimate.taxBasis === "materials_only" ? ", materials" : ""})`}
          footer={result.assumptions.length ? <ul className="space-y-1 border-t border-border pt-3 text-xs text-subtle">{result.assumptions.map((a) => <li key={a}>{a}</li>)}</ul> : null}
        />
      </aside>
      <MeasureSheet
        key={measureFor ?? "closed"}
        open={measureFor !== null}
        onClose={() => setMeasureFor(null)}
        item={target}
        measurements={measurements}
        canEdit={canEdit}
        onCreate={async (input, applyTo) => {
          await autosave.flush(applyTo?.itemId ?? "");
          const r = await actions.createMeasurement(projectId, input, applyTo);
          if (!r.ok) return r;
          setMeasurements((m) => [...m, r.data.measurement]);
          if (r.data.item) replaceItem(r.data.item);
          return { ok: true };
        }}
        onApply={async (mid, itemId, opts) => {
          await autosave.flush(itemId);
          const r = await actions.applyMeasurement(projectId, mid, itemId, opts);
          if (!r.ok) return r;
          replaceItem(r.data);
          setMeasurements((m) => m.map((x) => (x.id === mid ? { ...x, scopeItemId: itemId } : x)));
          return { ok: true };
        }}
        onDelete={async (mid) => {
          const r = await actions.deleteMeasurement(projectId, mid);
          if (!r.ok) return r;
          setMeasurements((m) => m.filter((x) => x.id !== mid));
          return { ok: true };
        }}
      />
    </div>
  );
}

function EstimatesLink({ href }: { href: string }) {
  return (
    <a href={href} className="flex min-h-14 items-center gap-3 rounded-2xl border border-border bg-surface px-4 py-2.5 shadow-card hover:bg-surface-2/60" data-testid="pricing-to-estimates">
      <Receipt className="size-5 shrink-0 text-brand" />
      <span className="min-w-0 flex-1">
        <span className="block text-[15px] font-semibold">Estimates &amp; invoices</span>
        <span className="block truncate text-xs text-muted">Send these prices as an estimate, then bill deposits and invoices</span>
      </span>
      <ChevronRight className="size-5 shrink-0 text-subtle" />
    </a>
  );
}

function OptionalNote({ documentsHref }: { documentsHref: string }) {
  return (
    <div className="flex gap-3 rounded-2xl border border-info/20 bg-info-soft px-4 py-3 text-sm text-info">
      <Info className="mt-0.5 size-4 shrink-0" />
      <p>
        Pricing is optional. Costs stay internal until you choose to include prices when generating a{" "}
        <a href={documentsHref} className="font-medium underline underline-offset-2">document</a>. Totals are calculated exactly (to the cent) from your inputs — nothing is estimated for you.
      </p>
    </div>
  );
}
