"use client";
import { useState, useTransition } from "react";
import Link from "next/link";
import { Ban, BadgeCheck, FileSignature, FileText, History, Lock, RotateCcw, ShieldCheck, Trash2, XCircle } from "lucide-react";
import { Badge, Button, Card, CardBody, CardHeader, Field, FormError, Input, Select, Textarea } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import { Sheet } from "@/components/pricing/sheet";
import { LinkCard } from "@/components/esign/signature-manager";
import { SignatureStateBadge } from "@/components/esign/signature-badge";
import type { SignatureDisplayState } from "@/lib/contracts/esign";
import type { ActionResult } from "@/server/action";
import { formatMoney } from "@/lib/calc/decimal";
import { CO_APPROVAL_LABELS, CO_STATUS_META, coNumber } from "./labels";

export interface SignoffCo {
  id: string;
  number: number;
  status: string;
  approvalMethod: string | null;
  approvalNote: string | null;
  approvedAt: string | null;
  approvedTotal: string | null;
  voidReason: string | null;
  voidedAt: string | null;
  sentAt: string | null;
}
export interface SignoffSignature {
  id: string;
  state: SignatureDisplayState;
  signerName: string;
  revisionCode: string;
  documentId: string;
  createdAt: string;
  signedAt: string | null;
  declineReason: string | null;
}
export interface HistoryRow { id: string; label: string; detail: string | null; at: string; by: string | null }

type SendInput = { signerName: string; signerEmail: string; signerPhone: string; message: string; expiresInDays: number | null };
export interface SignoffActions {
  send: (input: SendInput) => Promise<ActionResult<{ url: string; requestId: string; documentId: string; revisionCode: string }>>;
  approve: (method: "internal" | "paper", note: string) => Promise<ActionResult<string>>;
  setStatus: (status: "issued" | "declined" | "void" | "draft", reason?: string) => Promise<ActionResult<string>>;
  remove: () => Promise<ActionResult<null>>;
}

const fmt = (iso: string | null) => (iso ? new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" }) : "");

/**
 * Sign-off for a change order: one-tap "Send for client signature" (generates the change-order
 * document and a signing link), approval without a client signature (clearly labeled), decline,
 * reopen, void with a reason, and the audit trail.
 */
export function SignoffPanel({
  co, lineCount, total, currency, canEdit, canApproveInternal, signaturesEnabled, defaults, orgName, signatures, history, actions, beforeAction, onStatus, documentHref,
}: {
  co: SignoffCo; lineCount: number; total: string; currency: string; canEdit: boolean; canApproveInternal: boolean; signaturesEnabled: boolean;
  defaults: { signerName: string; signerEmail: string; signerPhone: string }; orgName: string; signatures: SignoffSignature[]; history: HistoryRow[];
  actions: SignoffActions; beforeAction: () => Promise<void>; onStatus: (status: string) => void; documentHref: string | null;
}) {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [sheet, setSheet] = useState<null | "send" | "approve" | "void">(null);
  const [link, setLink] = useState<{ url: string; signerName: string; email: string | null; phone: string | null } | null>(null);
  const [form, setForm] = useState({ ...defaults, message: "", expiry: "30" });
  const [method, setMethod] = useState<"paper" | "internal">("paper");
  const [note, setNote] = useState("");
  const [reason, setReason] = useState("");
  const st = CO_STATUS_META[co.status] ?? CO_STATUS_META.draft;
  const open = ["draft", "issued", "acknowledged", "declined"].includes(co.status);

  const run = <T,>(fn: () => Promise<ActionResult<T>>, then?: (d: T) => void) =>
    start(async () => {
      setError(null);
      await beforeAction();
      const r = await fn();
      if (!r.ok) setError(r.error);
      else {
        then?.(r.data); // the server action revalidates this page (history, signatures)
      }
    });

  return (
    <Card>
      <CardHeader
        title={<span className="flex items-center gap-2"><FileSignature className="size-4 text-brand" /> Sign-off</span>}
        action={<Badge tone={st.tone}>{st.label}</Badge>}
      />
      <CardBody className="space-y-4">
        <FormError message={error} />

        {co.status === "approved" ? (
          <div className="space-y-1 rounded-2xl border border-success/30 bg-success-soft/40 px-4 py-3 text-sm">
            <p className="flex items-center gap-2 font-semibold text-success"><BadgeCheck className="size-4" /> Approved — {CO_APPROVAL_LABELS[co.approvalMethod ?? ""] ?? co.approvalMethod}</p>
            <p className="text-muted">{fmt(co.approvedAt)}{co.approvalNote ? ` · “${co.approvalNote}”` : ""}</p>
            <p className="text-muted"><Lock className="mr-1 inline size-3.5 align-[-2px]" />Price locked at <span className="tabular font-semibold text-text">{formatMoney(co.approvedTotal ?? total, currency)}</span> — counted in the revised contract.</p>
          </div>
        ) : null}
        {co.status === "void" ? (
          <div className="rounded-2xl border border-warning/30 bg-warning-soft/40 px-4 py-3 text-sm">
            <p className="font-semibold text-warning">Void — not part of the contract</p>
            {co.voidReason ? <p className="mt-0.5 text-muted">Reason: “{co.voidReason}” · {fmt(co.voidedAt)}</p> : null}
          </div>
        ) : null}
        {co.status === "acknowledged" ? (
          <p className="rounded-xl bg-surface-2 px-3 py-2 text-sm text-muted">The client acknowledged reviewing this change order. That is not a price approval — send it for signature or record the approval.</p>
        ) : null}
        {co.status === "issued" && signatures.length === 0 ? (
          <p className="rounded-xl bg-surface-2 px-3 py-2 text-sm text-muted">Sent{co.sentAt ? ` ${fmt(co.sentAt)}` : ""}. Lines are locked while the client reviews.</p>
        ) : null}

        {canEdit && open ? (
          <div className="space-y-2">
            <Button size="lg" className="w-full" disabled={pending || lineCount === 0 || !signaturesEnabled} onClick={() => setSheet("send")}>
              <FileSignature className="size-5" /> {signatures.some((s) => s.state === "awaiting" || s.state === "viewed") ? "Send a new signing link" : "Send for client signature"}
            </Button>
            {!signaturesEnabled ? <p className="text-xs text-muted">Client e-signatures are available on the Pro and Business plans. You can still record a paper signature below.</p> : null}
            {lineCount === 0 ? <p className="text-xs text-muted">Add at least one line first.</p> : null}
            <Button variant="secondary" className="w-full" disabled={pending || lineCount === 0} onClick={() => setSheet("approve")}>
              <ShieldCheck className="size-4" /> Approve without e-signature
            </Button>
            <div className="grid grid-cols-2 gap-2">
              {co.status === "issued" || co.status === "acknowledged" ? (
                <Button variant="ghost" disabled={pending} onClick={() => run(() => actions.setStatus("declined"), onStatus)}><XCircle className="size-4" /> Client declined</Button>
              ) : null}
              {co.status !== "draft" ? (
                <Button variant="ghost" disabled={pending} onClick={() => { if (confirm("Return to draft? Open signing links are withdrawn.")) run(() => actions.setStatus("draft"), onStatus); }}>
                  <RotateCcw className="size-4" /> Back to draft
                </Button>
              ) : null}
            </div>
          </div>
        ) : null}

        {signatures.length ? (
          <div>
            <h3 className="mb-2 text-xs font-semibold tracking-wide text-muted uppercase">Signature requests</h3>
            <ul className="divide-y divide-border rounded-2xl border border-border">
              {signatures.map((s) => (
                <li key={s.id} className="flex min-h-14 items-center gap-3 px-3 py-2">
                  <div className="min-w-0 flex-1 text-sm">
                    <p className="truncate font-medium">{s.signerName}</p>
                    <p className="truncate text-xs text-muted">{s.revisionCode} · {fmt(s.signedAt ?? s.createdAt)}{s.declineReason ? ` · “${s.declineReason}”` : ""}</p>
                  </div>
                  <SignatureStateBadge state={s.state} />
                  <Link href={`/app/documents/${s.documentId}`} className="inline-flex size-11 items-center justify-center rounded-xl text-muted hover:bg-surface-2 hover:text-text" aria-label="Open document">
                    <FileText className="size-4" />
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        {documentHref && co.status !== "void" ? (
          <Link href={documentHref} className="flex min-h-11 items-center justify-center gap-2 rounded-xl border border-border text-sm font-medium text-muted hover:text-text">
            <FileText className="size-4" /> Change order document
          </Link>
        ) : null}

        {canEdit && co.status !== "void" ? (
          <div className="flex flex-wrap gap-2 border-t border-border pt-3">
            {co.status !== "draft" ? (
              <Button variant="ghost" size="sm" className="h-11 text-warning" disabled={pending} onClick={() => setSheet("void")}><Ban className="size-4" /> Void</Button>
            ) : null}
            {co.status === "draft" && signatures.length === 0 && !documentHref ? (
              <Button variant="ghost" size="sm" className="h-11 text-danger" disabled={pending} onClick={() => { if (confirm("Delete this change order and its lines permanently?")) run(() => actions.remove()); }}>
                <Trash2 className="size-4" /> Delete draft
              </Button>
            ) : null}
          </div>
        ) : null}

        {history.length ? (
          <details className="group rounded-2xl border border-border">
            <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 px-3 text-sm font-medium">
              <History className="size-4 text-muted" /> History ({history.length})
            </summary>
            <ol className="space-y-3 border-t border-border px-3 py-3">
              {history.map((h) => (
                <li key={h.id} className="flex gap-3 text-sm">
                  <span className="mt-1.5 size-2 shrink-0 rounded-full bg-brand" aria-hidden />
                  <div className="min-w-0">
                    <p><span className="font-medium">{h.label}</span>{h.detail ? <span className="text-muted"> — {h.detail}</span> : null}</p>
                    <p className="text-xs text-subtle">{fmt(h.at)}{h.by ? ` · ${h.by}` : ""}</p>
                  </div>
                </li>
              ))}
            </ol>
          </details>
        ) : null}
      </CardBody>

      <Sheet open={sheet === "send"} onClose={() => { setSheet(null); setLink(null); }} title={link ? "Signing link ready" : `Send ${coNumber(co.number)} for signature`}>
        {link ? (
          <div className="space-y-4">
            <LinkCard url={link.url} signerName={link.signerName} docLabel={`change order ${coNumber(co.number)}`} phone={link.phone} email={link.email} orgName={orgName} />
            <p className="text-xs text-muted">The client signs on their phone — no account needed. When they sign, this change order is approved and its price is added to the revised contract.</p>
            <Button variant="secondary" className="w-full" onClick={() => { setSheet(null); setLink(null); }}>Done</Button>
          </div>
        ) : (
          <form
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              run(
                () => actions.send({ signerName: form.signerName, signerEmail: form.signerEmail, signerPhone: form.signerPhone, message: form.message, expiresInDays: form.expiry ? Number(form.expiry) : null }),
                (d) => {
                  onStatus(co.status === "acknowledged" ? "acknowledged" : "issued");
                  setLink({ url: d.url, signerName: form.signerName, email: form.signerEmail || null, phone: form.signerPhone || null });
                },
              );
            }}
          >
            <p className="text-sm text-muted">We generate the change order document (with pricing), approve it as the version to sign, and create a private signing link. Lines lock while it&apos;s out for signature.</p>
            <FormError message={error} />
            <Field label="Client name" htmlFor="so-name">
              <Input id="so-name" value={form.signerName} onChange={(e) => setForm((f) => ({ ...f, signerName: e.target.value }))} required minLength={2} maxLength={160} autoComplete="off" />
            </Field>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Email (optional)" htmlFor="so-email">
                <Input id="so-email" type="email" inputMode="email" value={form.signerEmail} onChange={(e) => setForm((f) => ({ ...f, signerEmail: e.target.value }))} maxLength={254} />
              </Field>
              <Field label="Mobile (optional)" htmlFor="so-phone">
                <Input id="so-phone" type="tel" inputMode="tel" value={form.signerPhone} onChange={(e) => setForm((f) => ({ ...f, signerPhone: e.target.value }))} maxLength={40} />
              </Field>
            </div>
            <Field label="Link expires" htmlFor="so-exp">
              <Select id="so-exp" value={form.expiry} onChange={(e) => setForm((f) => ({ ...f, expiry: e.target.value }))}>
                <option value="7">In 7 days</option>
                <option value="14">In 14 days</option>
                <option value="30">In 30 days</option>
                <option value="">Never</option>
              </Select>
            </Field>
            <Field label="Message (optional)" htmlFor="so-msg">
              <Textarea id="so-msg" value={form.message} onChange={(e) => setForm((f) => ({ ...f, message: e.target.value }))} maxLength={1000} placeholder="e.g. Here is the change we discussed on site today." />
            </Field>
            <Button type="submit" size="lg" className="w-full" disabled={pending || form.signerName.trim().length < 2}>
              <FileSignature className="size-5" /> {pending ? "Preparing…" : "Create signing link"}
            </Button>
          </form>
        )}
      </Sheet>

      <Sheet open={sheet === "approve"} onClose={() => setSheet(null)} title="Approve without e-signature">
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            run(() => actions.approve(method, note), (s) => { onStatus(s); setSheet(null); });
          }}
        >
          <FormError message={error} />
          <fieldset className="space-y-2">
            <legend className="mb-1 text-xs font-medium text-muted">How was it approved?</legend>
            {([
              ["paper", "Client signed on paper", "The client signed a printed copy. Keep the paper copy on file."],
              ["internal", "Internal approval — no client signature", canApproveInternal ? "An owner/admin approves a change that doesn't need the client's signature (e.g. internal re-scoping). Labeled as internal everywhere." : "Only an owner or admin can approve internally."],
            ] as const).map(([v, label, hint]) => (
              <label key={v} className={cn("flex min-h-14 cursor-pointer items-start gap-3 rounded-2xl border px-3 py-3", method === v ? "border-brand bg-brand-soft/40" : "border-border", v === "internal" && !canApproveInternal && "cursor-not-allowed opacity-60")}>
                <input type="radio" name="method" value={v} checked={method === v} disabled={v === "internal" && !canApproveInternal} onChange={() => setMethod(v)} className="mt-1 size-5 accent-[var(--brand)]" />
                <span className="min-w-0">
                  <span className="block text-[15px] font-medium">{label}</span>
                  <span className="block text-xs text-muted">{hint}</span>
                </span>
              </label>
            ))}
          </fieldset>
          <Field label={method === "paper" ? "Note (who signed, when, where the copy is)" : "Approval note (who approved and why)"} htmlFor="ap-note">
            <Textarea id="ap-note" value={note} onChange={(e) => setNote(e.target.value)} required minLength={3} maxLength={2000} />
          </Field>
          <p className="text-xs text-muted">Approving locks this change order and its price ({formatMoney(total, currency)}) and adds it to the revised contract total.</p>
          <Button type="submit" size="lg" className="w-full" disabled={pending || note.trim().length < 3}><ShieldCheck className="size-5" /> Approve &amp; lock</Button>
        </form>
      </Sheet>

      <Sheet open={sheet === "void"} onClose={() => setSheet(null)} title={`Void ${coNumber(co.number)}`}>
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            run(() => actions.setStatus("void", reason), (s) => { onStatus(s); setSheet(null); });
          }}
        >
          <FormError message={error} />
          <p className="text-sm text-muted">A void change order stays on record but no longer counts toward the contract{co.status === "approved" ? " — the revised total goes back down" : ""}. Open signing links are withdrawn.</p>
          <Field label="Reason (required)" htmlFor="void-reason">
            <Textarea id="void-reason" value={reason} onChange={(e) => setReason(e.target.value)} required minLength={3} maxLength={2000} placeholder="e.g. Client cancelled the extra outlet." />
          </Field>
          <Button type="submit" size="lg" variant="danger" className="w-full" disabled={pending || reason.trim().length < 3}><Ban className="size-5" /> Void change order</Button>
        </form>
      </Sheet>
    </Card>
  );
}
