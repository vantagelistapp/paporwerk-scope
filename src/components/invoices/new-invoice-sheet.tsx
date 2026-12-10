"use client";
import { useEffect, useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { AlertTriangle, Check, FileStack, Loader2, Percent, Plus, Receipt, Trash2, Wallet } from "lucide-react";
import { Button, Field, FormError, Input, Select } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import { Sheet } from "@/components/pricing/sheet";
import { formatMoney } from "@/lib/calc/decimal";
import { PAYMENT_TERMS, PAYMENT_TERMS_META } from "@/lib/invoicing/terms";
import type { BillingType } from "@/lib/invoicing/math";
import type { ActionResult } from "@/server/action";
import type { InvoicePreview, NewInvoiceInputT } from "@/server/services/invoices";

export interface SourceOption {
  key: string;
  description: string;
  detail: string | null;
  total: string;
  billed: string | null;
  group: "Contract items" | "Approved change orders";
}

type Custom = { description: string; quantity: string; unitPrice: string; taxable: boolean };

const TYPES: { id: BillingType; label: string; hint: string; icon: typeof Wallet; needsBasis: boolean }[] = [
  { id: "deposit", label: "Deposit", hint: "% of contract or fixed amount", icon: Wallet, needsBasis: false },
  { id: "progress", label: "Progress", hint: "Bill by percent complete", icon: Percent, needsBasis: true },
  { id: "full", label: "Full balance", hint: "Contract + approved changes, less billed", icon: Receipt, needsBasis: true },
  { id: "lines", label: "Select lines", hint: "Pick items or add your own", icon: FileStack, needsBasis: false },
];

export function NewInvoiceButton(props: {
  projectId: string;
  currency: string;
  basis: { label: string; total: string } | null;
  billedTotal: string;
  sources: SourceOption[];
  defaultTerms: string;
  initialType?: BillingType;
  previewAction: (projectId: string, input: NewInvoiceInputT) => Promise<ActionResult<InvoicePreview>>;
  createAction: (projectId: string, input: NewInvoiceInputT) => Promise<ActionResult<{ id: string } | { confirm: string }>>;
  variant?: "primary" | "secondary";
  label?: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button size="lg" variant={props.variant ?? "primary"} className="w-full rounded-2xl" onClick={() => setOpen(true)}>
        <Plus className="size-5" strokeWidth={2.5} /> {props.label ?? "New invoice"}
      </Button>
      {open ? <NewInvoiceSheet {...props} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

function NewInvoiceSheet({ projectId, currency, basis, billedTotal, sources, defaultTerms, initialType, previewAction, createAction, onClose }: Parameters<typeof NewInvoiceButton>[0] & { onClose: () => void }) {
  const router = useRouter();
  const money = (v: string) => formatMoney(v, currency);
  const [type, setType] = useState<BillingType>(initialType ?? (basis ? "deposit" : "lines"));
  const [depositMode, setDepositMode] = useState<"percent" | "amount">(basis ? "percent" : "amount");
  const [percent, setPercent] = useState(basis ? "30" : "");
  const [amount, setAmount] = useState("");
  const [progress, setProgress] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const [custom, setCustom] = useState<Custom[]>([]);
  const [terms, setTerms] = useState(defaultTerms);
  const [preview, setPreview] = useState<InvoicePreview | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const [previewing, startPreview] = useTransition();

  const input = useMemo((): NewInvoiceInputT | null => {
    const customLines = custom.filter((c) => c.description.trim() && c.unitPrice.trim()).map((c) => ({ description: c.description, quantity: c.quantity || "1", unitPrice: c.unitPrice, taxable: c.taxable }));
    const base = { terms: terms as NewInvoiceInputT["terms"] };
    if (type === "deposit") {
      if (depositMode === "percent" ? !percent.trim() : !amount.trim()) return null;
      return { ...base, type, ...(depositMode === "percent" ? { percent } : { amount }) };
    }
    if (type === "progress") return progress.trim() ? { ...base, type, percent: progress } : null;
    if (type === "full") return { ...base, type };
    if (!picked.length && !customLines.length) return null;
    return { ...base, type, sourceKeys: picked, customLines };
  }, [type, depositMode, percent, amount, progress, picked, custom, terms]);

  const key = JSON.stringify(input);
  useEffect(() => {
    if (!input) return;
    const t = setTimeout(() => {
      startPreview(async () => {
        const r = await previewAction(projectId, input);
        if (r.ok) {
          setPreview(r.data);
          setPreviewError(null);
        } else {
          setPreview(null);
          setPreviewError(r.error);
        }
      });
    }, 350);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on the serialized input
  }, [key]);
  const shown = input ? preview : null;
  const shownError = input ? previewError : null;

  const create = (confirmOverContract = false) => {
    if (!input) return;
    setError(null);
    start(async () => {
      const r = await createAction(projectId, { ...input, confirmOverContract });
      if (!r.ok) return setError(r.error);
      if ("confirm" in r.data) return setConfirm(r.data.confirm);
      router.push(`/app/invoices/${r.data.id}`);
    });
  };

  const groups = (["Contract items", "Approved change orders"] as const).map((g) => ({ g, items: sources.filter((s) => s.group === g) })).filter((x) => x.items.length);

  return (
    <Sheet
      open
      onClose={onClose}
      title="New invoice"
      wide
      footer={
        confirm ? (
          <div className="space-y-3">
            <p className="flex gap-2 rounded-xl bg-warning-soft px-3 py-2.5 text-sm" role="alert"><AlertTriangle className="mt-0.5 size-4 shrink-0 text-warning" /> {confirm}</p>
            <div className="grid grid-cols-2 gap-2">
              <Button variant="secondary" onClick={() => setConfirm(null)}>Go back</Button>
              <Button variant="danger" disabled={pending} onClick={() => create(true)}>{pending ? <Loader2 className="size-4 animate-spin" /> : null} Bill anyway</Button>
            </div>
          </div>
        ) : (
          <div className="flex items-center gap-3">
            <div className="min-w-0 flex-1">
              <p className="text-xs text-muted">Invoice total</p>
              <p className="tabular text-xl font-bold" data-testid="new-invoice-total">{shown ? money(shown.totals.total) : "—"}</p>
            </div>
            <Button size="lg" disabled={!shown || pending || previewing} onClick={() => create(false)}>
              {pending ? <Loader2 className="size-5 animate-spin" /> : <Check className="size-5" />} Create draft
            </Button>
          </div>
        )
      }
    >
      <div className="space-y-5">
        {basis ? (
          <p className="rounded-xl bg-surface-2 px-3.5 py-2.5 text-sm">
            <span className="text-muted">Contract:</span> <span className="font-medium">{basis.label}</span> · <span className="tabular font-semibold">{money(basis.total)}</span>
            {billedTotal !== "0.00" ? <span className="text-muted"> · {money(billedTotal)} invoiced</span> : null}
          </p>
        ) : (
          <p className="rounded-xl bg-surface-2 px-3.5 py-2.5 text-sm text-muted">No approved contract yet — you can bill a fixed deposit or your own lines. Approve the Scope of Work or record the client&apos;s acceptance of an estimate to bill against the contract.</p>
        )}

        <fieldset>
          <legend className="mb-2 text-sm font-medium">What are you billing?</legend>
          <div className="grid grid-cols-2 gap-2">
            {TYPES.map((t) => {
              const disabled = t.needsBasis && !basis;
              const on = type === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  disabled={disabled}
                  aria-pressed={on}
                  onClick={() => setType(t.id)}
                  className={cn("flex min-h-18 flex-col items-start gap-0.5 rounded-xl border px-3 py-2.5 text-left transition-colors disabled:opacity-45", on ? "border-brand bg-brand-soft" : "border-border bg-surface hover:bg-surface-2")}
                >
                  <span className={cn("flex items-center gap-1.5 text-[15px] font-semibold", on && "text-brand")}><t.icon className="size-4" /> {t.label}</span>
                  <span className="text-xs text-muted">{t.hint}</span>
                </button>
              );
            })}
          </div>
        </fieldset>

        {type === "deposit" ? (
          <div className="space-y-3">
            {basis ? (
              <div className="inline-flex rounded-xl border border-border p-1" role="group" aria-label="Deposit as">
                {(["percent", "amount"] as const).map((m) => (
                  <button key={m} type="button" aria-pressed={depositMode === m} onClick={() => setDepositMode(m)} className={cn("h-11 rounded-lg px-4 text-[15px] font-medium", depositMode === m ? "bg-brand-soft text-brand" : "text-muted")}>
                    {m === "percent" ? "Percent" : "Fixed amount"}
                  </button>
                ))}
              </div>
            ) : null}
            {depositMode === "percent" ? (
              <Field label="Deposit percent" htmlFor="inv-dep-pct">
                <Input id="inv-dep-pct" inputMode="decimal" value={percent} onChange={(e) => setPercent(e.target.value)} placeholder="30" />
              </Field>
            ) : (
              <Field label="Deposit amount" htmlFor="inv-dep-amt">
                <Input id="inv-dep-amt" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="1,500.00" />
              </Field>
            )}
          </div>
        ) : null}

        {type === "progress" ? (
          <Field label="Percent complete" htmlFor="inv-progress" hint="Bills this share of the contract, less everything already invoiced (deposits included).">
            <Input id="inv-progress" inputMode="decimal" value={progress} onChange={(e) => setProgress(e.target.value)} placeholder="50" />
          </Field>
        ) : null}

        {type === "lines" ? (
          <div className="space-y-4">
            {groups.map(({ g, items }) => (
              <fieldset key={g}>
                <legend className="mb-1.5 text-xs font-semibold tracking-wide text-muted uppercase">{g}</legend>
                <ul className="divide-y divide-border overflow-hidden rounded-xl border border-border">
                  {items.map((s) => {
                    const on = picked.includes(s.key);
                    return (
                      <li key={s.key}>
                        <label className="flex min-h-14 cursor-pointer items-center gap-3 px-3.5 py-2.5 hover:bg-surface-2">
                          <input type="checkbox" className="size-5 accent-[var(--color-brand)]" checked={on} onChange={() => setPicked((p) => (on ? p.filter((k) => k !== s.key) : [...p, s.key]))} />
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-[15px]">{s.description}</span>
                            <span className="block truncate text-xs text-muted">{[s.detail, s.billed ? `${money(s.billed)} already billed` : null].filter(Boolean).join(" · ")}</span>
                          </span>
                          <span className="tabular text-sm font-semibold">{money(s.total)}</span>
                        </label>
                      </li>
                    );
                  })}
                </ul>
              </fieldset>
            ))}
            <div className="space-y-2">
              <p className="text-xs font-semibold tracking-wide text-muted uppercase">Your own lines</p>
              {custom.map((c, i) => (
                <div key={i} className="space-y-2 rounded-xl border border-border p-3">
                  <Input aria-label="Description" placeholder="Description" value={c.description} onChange={(e) => setCustom((xs) => xs.map((x, j) => (j === i ? { ...x, description: e.target.value } : x)))} />
                  <div className="grid grid-cols-[5rem_1fr_auto] items-center gap-2">
                    <Input aria-label="Quantity" inputMode="decimal" placeholder="Qty" value={c.quantity} onChange={(e) => setCustom((xs) => xs.map((x, j) => (j === i ? { ...x, quantity: e.target.value } : x)))} />
                    <Input aria-label="Price" inputMode="decimal" placeholder="Price" value={c.unitPrice} onChange={(e) => setCustom((xs) => xs.map((x, j) => (j === i ? { ...x, unitPrice: e.target.value } : x)))} />
                    <button type="button" aria-label="Remove line" onClick={() => setCustom((xs) => xs.filter((_, j) => j !== i))} className="flex size-11 items-center justify-center rounded-xl text-muted hover:bg-surface-2"><Trash2 className="size-4" /></button>
                  </div>
                  <label className="flex min-h-9 items-center gap-2 text-sm"><input type="checkbox" className="size-4" checked={c.taxable} onChange={(e) => setCustom((xs) => xs.map((x, j) => (j === i ? { ...x, taxable: e.target.checked } : x)))} /> Taxable</label>
                </div>
              ))}
              <Button variant="secondary" className="w-full" onClick={() => setCustom((xs) => [...xs, { description: "", quantity: "1", unitPrice: "", taxable: true }])}><Plus className="size-4" /> Add a line</Button>
            </div>
          </div>
        ) : null}

        <Field label="Payment terms" htmlFor="inv-terms">
          <Select id="inv-terms" value={terms} onChange={(e) => setTerms(e.target.value)}>
            {PAYMENT_TERMS.map((t) => <option key={t} value={t}>{PAYMENT_TERMS_META[t].label}</option>)}
          </Select>
        </Field>

        <section aria-live="polite" className="space-y-2">
          <h3 className="flex items-center gap-2 text-sm font-semibold">Preview {previewing ? <Loader2 className="size-3.5 animate-spin text-muted" /> : null}</h3>
          {shownError ? <FormError message={shownError} /> : null}
          {shown ? (
            <div className="rounded-xl border border-border">
              <ul className="divide-y divide-border">
                {shown.lines.map((l, i) => (
                  <li key={i} className="flex items-start gap-3 px-3.5 py-2.5 text-sm">
                    <span className="min-w-0 flex-1"><span className="block">{l.description}</span>{l.detail ? <span className="block truncate text-xs text-muted">{l.detail}</span> : null}</span>
                    <span className="text-right tabular"><span className={cn("block font-medium", l.amount.startsWith("-") && "text-muted")}>{money(l.amount)}</span>{l.taxAmount !== "0.00" ? <span className="block text-xs text-subtle">tax {money(l.taxAmount)}</span> : null}</span>
                  </li>
                ))}
              </ul>
              <dl className="space-y-1 border-t border-border px-3.5 py-2.5 text-sm tabular">
                <div className="flex justify-between text-muted"><dt>Subtotal</dt><dd>{money(shown.totals.subtotal)}</dd></div>
                <div className="flex justify-between text-muted"><dt>Tax</dt><dd>{money(shown.totals.tax)}</dd></div>
                <div className="flex justify-between font-semibold"><dt>Total</dt><dd>{money(shown.totals.total)}</dd></div>
              </dl>
              {shown.check.over ? (
                <p className="flex gap-2 border-t border-border bg-warning-soft px-3.5 py-2.5 text-sm" role="alert">
                  <AlertTriangle className="mt-0.5 size-4 shrink-0 text-warning" /> This bills {money(shown.check.overBy)} more than the contract value ({money(shown.check.contractTotal ?? "0")}). You&apos;ll be asked to confirm.
                </p>
              ) : null}
            </div>
          ) : !shownError ? (
            <p className="text-sm text-muted">{input ? "Calculating…" : "Fill in the details above to see the invoice."}</p>
          ) : null}
        </section>
        <FormError message={error} />
      </div>
    </Sheet>
  );
}
