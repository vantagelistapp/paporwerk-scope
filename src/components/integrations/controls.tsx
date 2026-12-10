"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Check, Loader2, RefreshCw, RotateCw, Unlink } from "lucide-react";
import { Button, Field, FormError, Select } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import type { ActionResult } from "@/server/action";

function useRun() {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const run = <T,>(fn: () => Promise<ActionResult<T>>) => {
    setError(null);
    setDone(false);
    start(async () => {
      const r = await fn();
      if (!r.ok) return setError(r.error);
      setDone(true);
      router.refresh();
    });
  };
  return { pending, error, done, run };
}

export function SyncNowButton({ provider, action, label = "Sync now" }: { provider: string; action: (p: string) => Promise<ActionResult<null>>; label?: string }) {
  const { pending, error, done, run } = useRun();
  return (
    <div className="space-y-2">
      <Button variant="secondary" disabled={pending} onClick={() => run(() => action(provider))} data-testid={`${provider}-sync-now`}>
        {pending ? <Loader2 className="size-4 animate-spin" /> : done ? <Check className="size-4" /> : <RefreshCw className="size-4" />} {done ? "Sync started" : label}
      </Button>
      <FormError message={error} />
    </div>
  );
}

export function DisconnectButton({ provider, action, what }: { provider: string; action: (p: string) => Promise<ActionResult<{ revoked: boolean }>>; what: string }) {
  const { pending, error, run } = useRun();
  const [confirm, setConfirm] = useState(false);
  if (!confirm)
    return (
      <Button variant="ghost" onClick={() => setConfirm(true)} data-testid={`${provider}-disconnect`}>
        <Unlink className="size-4" /> Disconnect
      </Button>
    );
  return (
    <div className="w-full space-y-3 rounded-xl border border-danger/30 bg-danger-soft/40 p-3.5" role="alertdialog" aria-label={`Disconnect ${what}`}>
      <p className="text-sm">{what === "QuickBooks" ? "Syncing stops and access is revoked. Everything already in QuickBooks stays there." : "Syncing stops and Google access is revoked. The Paporwerk Scope calendar stays in your Google account — delete it there if you don't need it."}</p>
      <div className="flex flex-wrap gap-2">
        <Button variant="danger" disabled={pending} onClick={() => run(() => action(provider))} data-testid={`${provider}-disconnect-confirm`}>
          {pending ? <Loader2 className="size-4 animate-spin" /> : <Unlink className="size-4" />} Disconnect {what}
        </Button>
        <Button variant="ghost" disabled={pending} onClick={() => setConfirm(false)}>Keep connected</Button>
      </div>
      <FormError message={error} />
    </div>
  );
}

export interface ItemOption { id: string; name: string; incomeAccount: string | null }

export function QboSettingsForm({
  items, itemsError, initial, action,
}: {
  items: ItemOption[];
  itemsError: string | null;
  initial: { itemId: string | null; taxMode: "send_total" | "qbo_calculates"; autoSync: boolean };
  action: (i: { itemId: string; taxMode: "send_total" | "qbo_calculates"; autoSync: boolean }) => Promise<ActionResult<{ itemName: string }>>;
}) {
  const { pending, error, done, run } = useRun();
  const [itemId, setItemId] = useState(initial.itemId ?? "");
  const [taxMode, setTaxMode] = useState(initial.taxMode);
  const [autoSync, setAutoSync] = useState(initial.autoSync);
  const chosen = items.find((i) => i.id === itemId);
  const opt = (on: boolean) => cn("flex min-h-14 w-full items-start gap-3 rounded-xl border px-3.5 py-3 text-left", on ? "border-brand bg-brand-soft/60" : "border-border bg-surface hover:bg-surface-2");
  return (
    <div className="space-y-4" data-testid="qbo-settings">
      <Field
        label="Product / service for invoice lines"
        htmlFor="qbo-item"
        hint={chosen?.incomeAccount ? `Income goes to “${chosen.incomeAccount}” in QuickBooks.` : "Every invoice line is recorded against this QuickBooks item (and its income account). Line descriptions are kept."}
      >
        <Select id="qbo-item" value={itemId} onChange={(e) => setItemId(e.target.value)} disabled={!items.length} data-testid="qbo-item">
          <option value="">{items.length ? "Choose…" : "No services found in QuickBooks"}</option>
          {items.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}
        </Select>
      </Field>
      {itemsError ? <p className="text-sm text-danger">{itemsError}</p> : null}
      <div className="space-y-2" role="radiogroup" aria-label="Sales tax">
        <p className="text-sm font-medium">Sales tax</p>
        <button type="button" role="radio" aria-checked={taxMode === "send_total"} className={opt(taxMode === "send_total")} onClick={() => setTaxMode("send_total")}>
          <span className="min-w-0">
            <span className="block text-[15px] font-medium">Use the tax on my invoice</span>
            <span className="block text-sm text-muted">Taxable lines are marked taxable and the invoice&apos;s tax total is sent, so QuickBooks matches what your client sees.</span>
          </span>
        </button>
        <button type="button" role="radio" aria-checked={taxMode === "qbo_calculates"} className={opt(taxMode === "qbo_calculates")} onClick={() => setTaxMode("qbo_calculates")}>
          <span className="min-w-0">
            <span className="block text-[15px] font-medium">Let QuickBooks calculate tax</span>
            <span className="block text-sm text-muted">QuickBooks applies its own rates (Automated Sales Tax). Totals can then differ; differences are flagged below.</span>
          </span>
        </button>
      </div>
      <label className="flex min-h-11 cursor-pointer items-center gap-3 text-[15px]">
        <input type="checkbox" className="size-5 accent-[var(--brand)]" checked={autoSync} onChange={(e) => setAutoSync(e.target.checked)} data-testid="qbo-autosync" />
        Sync automatically when an invoice is sent, paid or voided
      </label>
      <FormError message={error} />
      <Button disabled={pending || !itemId} onClick={() => run(() => action({ itemId, taxMode, autoSync }))} data-testid="qbo-settings-save">
        {pending ? <Loader2 className="size-4 animate-spin" /> : done ? <Check className="size-4" /> : null} {done ? "Saved" : "Save settings"}
      </Button>
    </div>
  );
}

export function RetrySyncButton({ invoiceId, action, label = "Retry sync" }: { invoiceId: string; action: (id: string) => Promise<ActionResult<null>>; label?: string }) {
  const { pending, error, done, run } = useRun();
  return (
    <div className="space-y-2">
      <Button size="md" variant="secondary" disabled={pending || done} onClick={() => run(() => action(invoiceId))} data-testid="qbo-retry">
        {pending ? <Loader2 className="size-4 animate-spin" /> : <RotateCw className="size-4" />} {done ? "Sync queued" : label}
      </Button>
      <FormError message={error} />
    </div>
  );
}
