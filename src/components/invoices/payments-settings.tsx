"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Check, CreditCard, ExternalLink, Loader2, RefreshCw, Unlink } from "lucide-react";
import { Button, Field, FormError, Input, Select, Textarea } from "@/components/ui";
import { PAYMENT_TERMS, PAYMENT_TERMS_META } from "@/lib/invoicing/terms";
import type { ActionResult } from "@/server/action";

function useSave() {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const run = <T,>(fn: () => Promise<ActionResult<T>>, after?: (d: T) => void) => {
    setError(null);
    setSaved(false);
    start(async () => {
      const r = await fn();
      if (!r.ok) return setError(r.error);
      setSaved(true);
      after?.(r.data);
      router.refresh();
    });
  };
  return { pending, error, saved, run };
}

export function InvoiceDefaultsForm({ terms, notes, canEdit, action }: { terms: string; notes: string | null; canEdit: boolean; action: (i: { terms: string; notes: string }) => Promise<ActionResult<null>> }) {
  const { pending, error, saved, run } = useSave();
  const [t, setT] = useState(terms);
  const [n, setN] = useState(notes ?? "");
  return (
    <div className="space-y-4">
      <Field label="Default payment terms" htmlFor="def-terms" hint="New invoices start with these terms; you can change them per invoice.">
        <Select id="def-terms" value={t} disabled={!canEdit} onChange={(e) => setT(e.target.value)}>
          {PAYMENT_TERMS.map((x) => <option key={x} value={x}>{PAYMENT_TERMS_META[x].label}</option>)}
        </Select>
      </Field>
      <Field label="Default invoice note" htmlFor="def-notes" hint="Printed on new invoices, e.g. “Thank you for your business. Checks payable to …”">
        <Textarea id="def-notes" value={n} disabled={!canEdit} maxLength={2000} onChange={(e) => setN(e.target.value)} />
      </Field>
      <FormError message={error} />
      {canEdit ? (
        <Button disabled={pending} onClick={() => run(() => action({ terms: t, notes: n }))}>
          {pending ? <Loader2 className="size-4 animate-spin" /> : saved ? <Check className="size-4" /> : null} {saved ? "Saved" : "Save defaults"}
        </Button>
      ) : null}
    </div>
  );
}

export function PaymentLinkForm({ url, canEdit, action }: { url: string | null; canEdit: boolean; action: (url: string) => Promise<ActionResult<{ url: string | null }>> }) {
  const { pending, error, saved, run } = useSave();
  const [v, setV] = useState(url ?? "");
  return (
    <div className="space-y-3">
      <Field label="Your payment page (optional)" htmlFor="pay-link" hint="Any https link where clients can pay you — e.g. your Square, PayPal, QuickBooks or bank payment page. Shown as “Pay online” on invoices.">
        <Input id="pay-link" type="url" inputMode="url" value={v} disabled={!canEdit} placeholder="https://" onChange={(e) => setV(e.target.value)} data-testid="payment-link-input" />
      </Field>
      <FormError message={error} />
      {canEdit ? (
        <div className="flex flex-wrap gap-2">
          <Button disabled={pending} onClick={() => run(() => action(v), (d) => setV(d.url ?? ""))} data-testid="payment-link-save">
            {pending ? <Loader2 className="size-4 animate-spin" /> : saved ? <Check className="size-4" /> : null} {saved ? "Saved" : "Save link"}
          </Button>
          {url ? <Button variant="ghost" disabled={pending} onClick={() => run(() => action(""), () => setV(""))}>Remove link</Button> : null}
        </div>
      ) : null}
    </div>
  );
}

export function ConnectControls({ connected, canManage, start, refresh, disconnect }: {
  connected: boolean;
  canManage: boolean;
  start: () => Promise<ActionResult<{ url: string }>>;
  refresh: () => Promise<ActionResult<null>>;
  disconnect: () => Promise<ActionResult<null>>;
}) {
  const { pending, error, run } = useSave();
  if (!canManage) return <p className="text-sm text-muted">Only owners and admins can connect a Stripe account.</p>;
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-2">
        <Button disabled={pending} onClick={() => run(start, (d) => window.location.assign(d.url))}>
          {pending ? <Loader2 className="size-4 animate-spin" /> : <CreditCard className="size-4" />} {connected ? "Continue Stripe setup" : "Connect Stripe account"} <ExternalLink className="size-3.5 opacity-70" />
        </Button>
        {connected ? (
          <>
            <Button variant="secondary" disabled={pending} onClick={() => run(refresh)}><RefreshCw className="size-4" /> Refresh status</Button>
            <Button variant="ghost" disabled={pending} onClick={() => run(disconnect)}><Unlink className="size-4" /> Disconnect</Button>
          </>
        ) : null}
      </div>
      <FormError message={error} />
    </div>
  );
}
