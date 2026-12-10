"use client";
import { useState, useSyncExternalStore, useTransition, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import {
  AlertTriangle, Ban, Check, Copy, Link2, Loader2, Pencil, Plus, RotateCcw, Send, Share2, Trash2, Wallet, XCircle,
} from "lucide-react";
import { Button, Field, FormError, Input, Select, Textarea } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import { Sheet } from "@/components/pricing/sheet";
import { formatMoney, qtyStr } from "@/lib/calc/decimal";
import { PAYMENT_METHODS, PAYMENT_METHOD_LABELS, type PaymentMethod } from "@/lib/invoicing/math";
import { PAYMENT_TERMS, PAYMENT_TERMS_META, fmtIsoDate } from "@/lib/invoicing/terms";
import type { ActionResult } from "@/server/action";

type R<T = null> = Promise<ActionResult<T>>;
type Confirmable<T> = Promise<ActionResult<T | { confirm: string }>>;

/** Server actions, pre-bound to (projectId, invoiceId) by the page. */
export interface InvoiceActions {
  send: (opts: { createLink: boolean; confirmOverContract?: boolean }) => Confirmable<{ url: string | null }>;
  revokeLink: () => R;
  reopen: () => R;
  void: (reason: string) => R;
  recordPayment: (input: { amount: string; method: (typeof PAYMENT_METHODS)[number]; receivedOn: string; reference: string; note: string }, opts?: { confirmOverContract?: boolean }) => Confirmable<{ status: string; balance: string }>;
  removePayment: (paymentId: string, reason: string) => R;
  update: (input: Record<string, unknown>) => R;
  addLine: (input: { description: string; quantity: string; unitPrice: string; unit: string | null; taxable: boolean }) => R;
  updateLine: (lineId: string, input: Record<string, unknown>) => R;
  removeLine: (lineId: string) => R;
}

export interface InvoiceManagerProps {
  number: string;
  status: string;
  display: string;
  currency: string;
  total: string;
  balanceDue: string;
  hasPayments: boolean;
  today: string;
  link: { active: boolean; createdAt: string | null; viewCount: number; lastViewedAt: string | null } | null;
  can: { edit: boolean; send: boolean; record: boolean; remove: boolean };
  planAllows: boolean;
  actions: InvoiceActions;
}

function useRun() {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const run = <T,>(fn: () => Promise<ActionResult<T>>, after?: (d: T) => void) => {
    setError(null);
    start(async () => {
      const r = await fn();
      if (!r.ok) return setError(r.error);
      after?.(r.data);
      router.refresh();
    });
  };
  return { pending, error, setError, run };
}

const fmtTs = (iso: string | null) => (iso ? new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "");
const noopSubscribe = () => () => {};
/** A timestamp in the viewer's own time zone. Rendered after hydration only, so the server (UTC) and the browser never disagree. */
function LocalTs({ iso }: { iso: string | null }) {
  const text = useSyncExternalStore(noopSubscribe, () => fmtTs(iso), () => "");
  return <time dateTime={iso ?? undefined}>{text}</time>;
}

/** Primary actions for one invoice: send / share link, record payment, move back to draft, void. */
export function InvoiceManager(p: InvoiceManagerProps) {
  const { pending, error, setError, run } = useRun();
  const [url, setUrl] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [confirm, setConfirm] = useState<{ message: string; createLink: boolean } | null>(null);
  const [paySheet, setPaySheet] = useState(false);
  const [voidSheet, setVoidSheet] = useState(false);
  const isDraft = p.status === "draft";
  const isVoid = p.status === "void";
  const open = p.status === "sent" || p.status === "partially_paid";
  const hasPaid = p.hasPayments;

  const send = (createLink: boolean, confirmOverContract = false) =>
    run(() => p.actions.send({ createLink, confirmOverContract }), (d) => {
      if ("confirm" in d) return setConfirm({ message: d.confirm, createLink });
      setConfirm(null);
      if (d.url) {
        setUrl(d.url);
        setCopied(false);
      }
    });
  const copy = async () => {
    if (!url) return;
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
    } catch {
      setError("Couldn't copy automatically — press and hold the link to copy it.");
    }
  };
  const share = async () => {
    if (!url) return;
    try {
      await navigator.share({ title: `Invoice ${p.number}`, text: `Invoice ${p.number}`, url });
    } catch {
      /* dismissed */
    }
  };
  const canShare = typeof navigator !== "undefined" && typeof navigator.share === "function";

  if (isVoid) return null;
  return (
    <div className="space-y-3" data-testid="invoice-manager">
      {!p.planAllows ? (
        <p className="rounded-xl border border-border bg-surface-2 px-3.5 py-2.5 text-sm text-muted">Your plan doesn&apos;t include invoicing, so this invoice is read-only. See More → Plan &amp; usage.</p>
      ) : null}

      {confirm ? (
        <div className="space-y-3 rounded-2xl border border-warning/40 bg-warning-soft p-4" role="alert">
          <p className="flex gap-2 text-sm"><AlertTriangle className="mt-0.5 size-4 shrink-0 text-warning" /> {confirm.message}</p>
          <div className="grid grid-cols-2 gap-2">
            <Button variant="secondary" onClick={() => setConfirm(null)}>Go back</Button>
            <Button variant="danger" disabled={pending} onClick={() => send(confirm.createLink, true)}>{pending ? <Loader2 className="size-4 animate-spin" /> : null} Send anyway</Button>
          </div>
        </div>
      ) : null}

      {isDraft && p.can.send && p.planAllows ? (
        <div className="space-y-2">
          <Button size="lg" className="w-full rounded-2xl" disabled={pending} onClick={() => send(true)} data-testid="invoice-send">
            {pending ? <Loader2 className="size-5 animate-spin" /> : <Send className="size-5" />} Send to client
          </Button>
          <p className="text-center text-xs text-muted">Creates a secure link you copy or share by text, email or any app. No account needed to view or pay.</p>
          <Button variant="ghost" className="w-full" disabled={pending} onClick={() => send(false)}>Mark as sent without a link</Button>
        </div>
      ) : null}

      {url ? (
        <div className="space-y-2 rounded-2xl border border-brand/30 bg-brand-soft/40 p-4" data-testid="invoice-link-box">
          <p className="text-sm font-medium">Client link ready</p>
          <input readOnly value={url} onFocus={(e) => e.currentTarget.select()} className="h-11 w-full rounded-xl border border-border bg-surface px-3 font-mono text-[13px]" aria-label="Invoice link" data-testid="invoice-link" />
          <div className="grid grid-cols-2 gap-2">
            <Button variant="secondary" onClick={copy}>{copied ? <Check className="size-4 text-success" /> : <Copy className="size-4" />} {copied ? "Copied" : "Copy link"}</Button>
            {canShare ? <Button variant="secondary" onClick={share}><Share2 className="size-4" /> Share…</Button> : <a href={url} target="_blank" rel="noopener noreferrer" className="inline-flex h-11 items-center justify-center gap-2 rounded-xl border border-border bg-surface-2 text-[15px] font-medium">Open</a>}
          </div>
          <p className="text-xs text-muted">This link is shown once. Making a new link ends the old one.</p>
        </div>
      ) : null}

      {open && p.can.record && p.planAllows ? (
        <Button size="lg" className="w-full rounded-2xl" onClick={() => setPaySheet(true)} data-testid="record-payment">
          <Wallet className="size-5" /> Record payment
        </Button>
      ) : null}

      {!isDraft && p.can.send && p.planAllows ? (
        <div className="rounded-2xl border border-border bg-surface p-4">
          <div className="flex items-start gap-3">
            <Link2 className="mt-0.5 size-5 shrink-0 text-muted" />
            <div className="min-w-0 flex-1">
              <p className="text-[15px] font-semibold">Client link</p>
              <p className="text-sm text-muted">
                {p.link?.active
                  ? <>Active since <LocalTs iso={p.link.createdAt} /> · {p.link.viewCount ? <>viewed {p.link.viewCount}×{p.link.lastViewedAt ? <>, last <LocalTs iso={p.link.lastViewedAt} /></> : null}</> : "not opened yet"}</>
                  : p.link
                    ? "Withdrawn. The old link shows a “withdrawn” message."
                    : "No link yet."}
              </p>
            </div>
          </div>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button variant="secondary" disabled={pending} onClick={() => send(true)} data-testid="invoice-new-link">
              <Share2 className="size-4" /> {p.link?.active ? "New link to share" : "Create link"}
            </Button>
            {p.link?.active ? (
              <Button variant="ghost" disabled={pending} onClick={() => run(() => p.actions.revokeLink(), () => setUrl(null))}>
                <XCircle className="size-4" /> Withdraw link
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}

      {!isDraft && p.can.edit && p.planAllows ? (
        <div className="flex flex-wrap justify-center gap-2">
          {!hasPaid ? (
            <Button variant="ghost" disabled={pending} onClick={() => run(() => p.actions.reopen())}><RotateCcw className="size-4" /> Move back to draft</Button>
          ) : null}
          {!hasPaid ? (
            <Button variant="ghost" className="text-danger" disabled={pending} onClick={() => setVoidSheet(true)} data-testid="invoice-void"><Ban className="size-4" /> Void</Button>
          ) : null}
        </div>
      ) : null}
      {isDraft && p.can.edit && p.planAllows ? (
        <div className="flex justify-center">
          <Button variant="ghost" className="text-danger" disabled={pending} onClick={() => setVoidSheet(true)} data-testid="invoice-void"><Ban className="size-4" /> Void draft</Button>
        </div>
      ) : null}
      {!isDraft && hasPaid && p.can.edit ? <p className="text-center text-xs text-muted">To correct or void this invoice, remove its payments first.</p> : null}

      <FormError message={paySheet || voidSheet ? null : error} />

      {paySheet ? <PaymentSheet balance={p.balanceDue} currency={p.currency} today={p.today} onClose={() => setPaySheet(false)} action={p.actions.recordPayment} /> : null}
      {voidSheet ? (
        <ReasonSheet
          title={`Void ${p.number}?`}
          body="A void invoice stays on record (numbers are never reused) but no longer counts as billed, and its client link shows it as void."
          label="Reason"
          cta="Void invoice"
          onClose={() => setVoidSheet(false)}
          onSubmit={(reason) => p.actions.void(reason)}
        />
      ) : null}
      <span className="sr-only" aria-live="polite">{p.display}</span>
    </div>
  );
}

/* ───────── Record payment ───────── */

function PaymentSheet({ balance, currency, today, onClose, action }: { balance: string; currency: string; today: string; onClose: () => void; action: InvoiceActions["recordPayment"] }) {
  const { pending, error, run } = useRun();
  const [amount, setAmount] = useState(balance);
  const [method, setMethod] = useState<(typeof PAYMENT_METHODS)[number] | "">("");
  const [receivedOn, setReceivedOn] = useState(today);
  const [reference, setReference] = useState("");
  const [note, setNote] = useState("");
  const [confirm, setConfirm] = useState<string | null>(null);
  const submit = (confirmOverContract = false) => {
    if (!method) return;
    run(() => action({ amount, method, receivedOn, reference, note }, { confirmOverContract }), (d) => ("confirm" in d ? setConfirm(d.confirm) : onClose()));
  };
  return (
    <Sheet
      open
      onClose={onClose}
      title="Record payment"
      footer={
        confirm ? (
          <div className="grid grid-cols-2 gap-2">
            <Button variant="secondary" size="lg" onClick={() => setConfirm(null)}>Go back</Button>
            <Button variant="danger" size="lg" disabled={pending} onClick={() => submit(true)} data-testid="payment-confirm">
              {pending ? <Loader2 className="size-5 animate-spin" /> : null} Record anyway
            </Button>
          </div>
        ) : (
          <Button size="lg" className="w-full" disabled={pending || !method || !amount.trim()} onClick={() => submit()} data-testid="payment-save">
            {pending ? <Loader2 className="size-5 animate-spin" /> : <Check className="size-5" />} Record {amount.trim() ? formatMoneySafe(amount, currency) : "payment"}
          </Button>
        )
      }
    >
      <div className="space-y-4">
        <p className="rounded-xl bg-surface-2 px-3.5 py-2.5 text-sm">Balance due <span className="tabular font-semibold">{formatMoney(balance, currency)}</span></p>
        <Field label="Amount received" htmlFor="pay-amount" hint="Up to the balance due.">
          <Input id="pay-amount" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} data-testid="payment-amount" />
        </Field>
        <Field label="Paid by" htmlFor="pay-method">
          <Select id="pay-method" value={method} onChange={(e) => setMethod(e.target.value as (typeof PAYMENT_METHODS)[number])} data-testid="payment-method">
            <option value="">Choose…</option>
            {PAYMENT_METHODS.map((m) => <option key={m} value={m}>{PAYMENT_METHOD_LABELS[m]}</option>)}
          </Select>
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Date received" htmlFor="pay-date">
            <Input id="pay-date" type="date" value={receivedOn} max={today} onChange={(e) => setReceivedOn(e.target.value)} />
          </Field>
          <Field label={method === "check" ? "Check number" : "Reference"} htmlFor="pay-ref">
            <Input id="pay-ref" value={reference} maxLength={120} onChange={(e) => setReference(e.target.value)} placeholder="Optional" />
          </Field>
        </div>
        <Field label="Note (optional)" htmlFor="pay-note">
          <Textarea id="pay-note" value={note} maxLength={1000} onChange={(e) => setNote(e.target.value)} className="min-h-20" />
        </Field>
        {confirm ? (
          <p className="flex gap-2 rounded-2xl border border-warning/40 bg-warning-soft p-4 text-sm" role="alert" data-testid="payment-over-contract">
            <AlertTriangle className="mt-0.5 size-4 shrink-0 text-warning" /> This draft is marked as sent when you record a payment. {confirm}
          </p>
        ) : null}
        <FormError message={error} />
      </div>
    </Sheet>
  );
}

function formatMoneySafe(v: string, currency: string) {
  const s = v.replace(/[,\s$]/g, "");
  return /^\d+(\.\d{1,2})?$/.test(s) ? formatMoney(s, currency) : "payment";
}

/* ───────── Reason sheet (void / remove payment) ───────── */

function ReasonSheet({ title, body, label, cta, onClose, onSubmit }: { title: string; body: ReactNode; label: string; cta: string; onClose: () => void; onSubmit: (reason: string) => Promise<ActionResult<null>> }) {
  const { pending, error, run } = useRun();
  const [reason, setReason] = useState("");
  return (
    <Sheet
      open
      onClose={onClose}
      title={title}
      footer={
        <Button variant="danger" size="lg" className="w-full" disabled={pending || reason.trim().length < 2} onClick={() => run(() => onSubmit(reason), onClose)} data-testid="reason-submit">
          {pending ? <Loader2 className="size-5 animate-spin" /> : null} {cta}
        </Button>
      }
    >
      <div className="space-y-4">
        <p className="text-sm text-muted">{body}</p>
        <Field label={label} htmlFor="reason">
          <Textarea id="reason" value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} className="min-h-20" data-testid="reason-input" />
        </Field>
        <FormError message={error} />
      </div>
    </Sheet>
  );
}

/* ───────── Payments list ───────── */

export interface PaymentRowView {
  id: string;
  amount: string;
  method: string;
  receivedOn: string;
  reference: string | null;
  note: string | null;
  source: string;
  status: string;
  createdByName: string | null;
  removedAt: string | null;
  removedByName: string | null;
  removeReason: string | null;
}

export function PaymentsList({ rows, currency, canRemove, removeAction }: { rows: PaymentRowView[]; currency: string; canRemove: boolean; removeAction: InvoiceActions["removePayment"] }) {
  const [removing, setRemoving] = useState<PaymentRowView | null>(null);
  if (!rows.length) return <p className="text-sm text-muted">No payments recorded yet.</p>;
  return (
    <>
      <ul className="divide-y divide-border" data-testid="payments-list">
        {rows.map((r) => {
          const removed = r.status === "removed";
          return (
            <li key={r.id} className="flex items-start gap-3 py-3">
              <div className="min-w-0 flex-1">
                <p className={cn("text-[15px] font-medium", removed && "text-muted line-through decoration-1")}>
                  {PAYMENT_METHOD_LABELS[r.method as PaymentMethod] ?? r.method}{r.reference ? ` · ${r.reference}` : ""}
                </p>
                <p className="text-xs text-muted">
                  {fmtIsoDate(r.receivedOn)}{r.source === "stripe" ? " · paid online" : r.createdByName ? ` · recorded by ${r.createdByName}` : ""}
                </p>
                {r.note ? <p className="mt-0.5 text-sm text-muted">{r.note}</p> : null}
                {removed ? <p className="mt-0.5 text-xs text-danger">Removed {r.removedAt ? <LocalTs iso={r.removedAt} /> : null}{r.removedByName ? ` by ${r.removedByName}` : ""}{r.removeReason ? ` — ${r.removeReason}` : ""}</p> : null}
              </div>
              <span className={cn("tabular text-[15px] font-semibold", removed ? "text-subtle line-through" : "text-success")}>{formatMoney(r.amount, currency)}</span>
              {canRemove && !removed ? (
                <button type="button" onClick={() => setRemoving(r)} aria-label={`Remove payment of ${formatMoney(r.amount, currency)}`} className="-my-1 flex size-11 shrink-0 items-center justify-center rounded-xl text-muted hover:bg-surface-2 hover:text-danger" data-testid="payment-remove">
                  <Trash2 className="size-4" />
                </button>
              ) : null}
            </li>
          );
        })}
      </ul>
      {removing ? (
        <ReasonSheet
          title="Remove this payment?"
          body={`${formatMoney(removing.amount, currency)} on ${fmtIsoDate(removing.receivedOn)} will no longer count toward the invoice. It stays in the payment history and audit log.${removing.source === "stripe" ? " This does not refund the client — refund in Stripe if needed." : ""}`}
          label="Reason"
          cta="Remove payment"
          onClose={() => setRemoving(null)}
          onSubmit={(reason) => removeAction(removing.id, reason)}
        />
      ) : null}
    </>
  );
}

/* ───────── Draft editing: details + lines ───────── */

export interface DraftDetails {
  title: string | null;
  terms: string;
  issueDate: string;
  dueDate: string;
  notes: string | null;
  taxRatePct: string;
  billTo: { name: string; company: string | null; email: string | null; phone: string | null; addressLines: string[] } | null;
}

export function EditDetailsButton({ details, action }: { details: DraftDetails; action: InvoiceActions["update"] }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="secondary" className="w-full" onClick={() => setOpen(true)} data-testid="invoice-edit"><Pencil className="size-4" /> Edit details</Button>
      {open ? <EditDetailsSheet details={details} action={action} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

function EditDetailsSheet({ details, action, onClose }: { details: DraftDetails; action: InvoiceActions["update"]; onClose: () => void }) {
  const { pending, error, run } = useRun();
  const [title, setTitle] = useState(details.title ?? "");
  const [terms, setTerms] = useState(details.terms);
  const [issueDate, setIssueDate] = useState(details.issueDate);
  const [dueDate, setDueDate] = useState(details.dueDate);
  const [dueTouched, setDueTouched] = useState(false);
  const [notes, setNotes] = useState(details.notes ?? "");
  const [tax, setTax] = useState(qtyStr(details.taxRatePct));
  const [name, setName] = useState(details.billTo?.name ?? "");
  const [company, setCompany] = useState(details.billTo?.company ?? "");
  const [email, setEmail] = useState(details.billTo?.email ?? "");
  const [phone, setPhone] = useState(details.billTo?.phone ?? "");
  const [address, setAddress] = useState((details.billTo?.addressLines ?? []).join("\n"));
  const save = () =>
    run(
      () =>
        action({
          title, terms, issueDate, notes, taxRatePct: tax,
          ...(dueTouched ? { dueDate } : {}),
          billTo: name.trim() ? { name, company, email, phone, address } : null,
        }),
      onClose,
    );
  return (
    <Sheet open onClose={onClose} title="Invoice details" wide footer={<Button size="lg" className="w-full" disabled={pending} onClick={save} data-testid="details-save">{pending ? <Loader2 className="size-5 animate-spin" /> : <Check className="size-5" />} Save</Button>}>
      <div className="space-y-4">
        <Field label="Title (optional)" htmlFor="inv-title"><Input id="inv-title" value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Deposit" /></Field>
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Invoice date" htmlFor="inv-issue"><Input id="inv-issue" type="date" value={issueDate} onChange={(e) => setIssueDate(e.target.value)} /></Field>
          <Field label="Terms" htmlFor="inv-terms2">
            <Select id="inv-terms2" value={terms} onChange={(e) => { setTerms(e.target.value); setDueTouched(false); }}>
              {PAYMENT_TERMS.map((t) => <option key={t} value={t}>{PAYMENT_TERMS_META[t].label}</option>)}
            </Select>
          </Field>
          <Field label="Due date" htmlFor="inv-due" hint={dueTouched ? undefined : "From the terms"}><Input id="inv-due" type="date" value={dueDate} min={issueDate} onChange={(e) => { setDueDate(e.target.value); setDueTouched(true); }} /></Field>
        </div>
        <Field label="Tax rate % (your own lines)" htmlFor="inv-tax" hint="Contract lines keep the tax already calculated on the contract.">
          <Input id="inv-tax" inputMode="decimal" value={tax} onChange={(e) => setTax(e.target.value)} />
        </Field>
        <fieldset className="space-y-3 rounded-2xl border border-border p-3.5">
          <legend className="px-1 text-sm font-medium">Bill to</legend>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Name" htmlFor="bt-name"><Input id="bt-name" value={name} onChange={(e) => setName(e.target.value)} /></Field>
            <Field label="Company" htmlFor="bt-co"><Input id="bt-co" value={company} onChange={(e) => setCompany(e.target.value)} /></Field>
            <Field label="Email" htmlFor="bt-email"><Input id="bt-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} /></Field>
            <Field label="Phone" htmlFor="bt-phone"><Input id="bt-phone" type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} /></Field>
          </div>
          <Field label="Address" htmlFor="bt-addr"><Textarea id="bt-addr" value={address} onChange={(e) => setAddress(e.target.value)} className="min-h-20" /></Field>
        </fieldset>
        <Field label="Notes on the invoice" htmlFor="inv-notes"><Textarea id="inv-notes" value={notes} maxLength={4000} onChange={(e) => setNotes(e.target.value)} /></Field>
        <FormError message={error} />
      </div>
    </Sheet>
  );
}

export interface LineView {
  id: string;
  kind: string;
  description: string;
  detail: string | null;
  quantity: string;
  unit: string | null;
  unitPrice: string;
  amount: string;
  taxAmount: string;
  taxable: boolean;
}

/** Draft lines: custom lines fully editable; contract-derived lines editable in wording only. */
export function DraftLinesEditor({ lines, currency, actions }: { lines: LineView[]; currency: string; actions: Pick<InvoiceActions, "addLine" | "updateLine" | "removeLine"> }) {
  const { pending, error, run } = useRun();
  const [editing, setEditing] = useState<LineView | "new" | null>(null);
  const money = (v: string) => formatMoney(v, currency);
  return (
    <div className="space-y-3">
      <ul className="divide-y divide-border overflow-hidden rounded-2xl border border-border bg-surface" data-testid="draft-lines">
        {lines.map((l) => (
          <li key={l.id} className="flex items-center gap-2 py-1.5 pr-1.5 pl-4">
            <button type="button" onClick={() => setEditing(l)} className="flex min-h-12 min-w-0 flex-1 items-center gap-3 text-left">
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[15px]">{l.description}</span>
                <span className="block truncate text-xs text-muted">{l.kind === "custom" ? `${qtyStr(l.quantity)}${l.unit ? ` ${l.unit}` : ""} × ${money(l.unitPrice)}${l.taxable ? " · taxable" : ""}` : (l.detail ?? "From the contract")}</span>
              </span>
              <span className={cn("tabular text-sm font-semibold", l.amount.startsWith("-") && "text-muted")}>{money(l.amount)}</span>
            </button>
            <button type="button" aria-label={`Remove ${l.description}`} disabled={pending} onClick={() => run(() => actions.removeLine(l.id))} className="flex size-11 shrink-0 items-center justify-center rounded-xl text-muted hover:bg-surface-2 hover:text-danger">
              <Trash2 className="size-4" />
            </button>
          </li>
        ))}
        {!lines.length ? <li className="px-4 py-4 text-sm text-muted">No lines. Add one to bill something.</li> : null}
      </ul>
      <Button variant="secondary" className="w-full" onClick={() => setEditing("new")} data-testid="add-line"><Plus className="size-4" /> Add a line</Button>
      <FormError message={editing ? null : error} />
      {editing ? <LineSheet line={editing === "new" ? null : editing} currency={currency} actions={actions} onClose={() => setEditing(null)} /> : null}
    </div>
  );
}

function LineSheet({ line, currency, actions, onClose }: { line: LineView | null; currency: string; actions: Pick<InvoiceActions, "addLine" | "updateLine">; onClose: () => void }) {
  const { pending, error, run } = useRun();
  const custom = !line || line.kind === "custom";
  const [description, setDescription] = useState(line?.description ?? "");
  const [detail, setDetail] = useState(line?.detail ?? "");
  const [quantity, setQuantity] = useState(line ? qtyStr(line.quantity) : "1");
  const [unit, setUnit] = useState(line?.unit ?? "");
  const [unitPrice, setUnitPrice] = useState(line ? line.unitPrice : "");
  const [taxable, setTaxable] = useState(line?.taxable ?? true);
  const save = () =>
    run(
      () =>
        !line
          ? actions.addLine({ description, quantity, unitPrice, unit: unit || null, taxable })
          : actions.updateLine(line.id, custom ? { description, detail, quantity, unitPrice, unit: unit || null, taxable } : { description, detail }),
      onClose,
    );
  return (
    <Sheet open onClose={onClose} title={line ? "Edit line" : "Add a line"} footer={<Button size="lg" className="w-full" disabled={pending || !description.trim() || (custom && !unitPrice.trim())} onClick={save} data-testid="line-save">{pending ? <Loader2 className="size-5 animate-spin" /> : <Check className="size-5" />} Save line</Button>}>
      <div className="space-y-4">
        {!custom ? <p className="rounded-xl bg-surface-2 px-3.5 py-2.5 text-sm text-muted">This line&apos;s amount ({formatMoney(line!.amount, currency)}) comes from the contract. You can reword it; to bill a different amount, remove it and add your own line.</p> : null}
        <Field label="Description" htmlFor="ln-desc"><Input id="ln-desc" value={description} maxLength={500} onChange={(e) => setDescription(e.target.value)} data-testid="line-description" /></Field>
        {line ? <Field label="Detail (optional)" htmlFor="ln-detail"><Input id="ln-detail" value={detail} maxLength={1000} onChange={(e) => setDetail(e.target.value)} /></Field> : null}
        {custom ? (
          <>
            <div className="grid grid-cols-[1fr_1fr_1.4fr] gap-2">
              <Field label="Qty" htmlFor="ln-qty"><Input id="ln-qty" inputMode="decimal" value={quantity} onChange={(e) => setQuantity(e.target.value)} /></Field>
              <Field label="Unit" htmlFor="ln-unit"><Input id="ln-unit" value={unit} maxLength={24} onChange={(e) => setUnit(e.target.value)} placeholder="ea" /></Field>
              <Field label="Price" htmlFor="ln-price"><Input id="ln-price" inputMode="decimal" value={unitPrice} onChange={(e) => setUnitPrice(e.target.value)} data-testid="line-price" /></Field>
            </div>
            <label className="flex min-h-11 items-center gap-3 text-[15px]"><input type="checkbox" className="size-5 accent-[var(--color-brand)]" checked={taxable} onChange={(e) => setTaxable(e.target.checked)} /> Taxable</label>
          </>
        ) : null}
        <FormError message={error} />
      </div>
    </Sheet>
  );
}
