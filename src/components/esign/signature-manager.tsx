"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Check, Copy, Download, FileSignature, Loader2, Mail, MessageSquare, RefreshCw, Share, XCircle } from "lucide-react";
import { Button, Field, FormError, Input, Select, Textarea } from "@/components/ui";
import { SignatureStateBadge } from "./signature-badge";
import { Sheet } from "@/components/projects/sheet";
import type { SignatureDisplayState } from "@/lib/contracts/esign";
import type { ActionResult } from "@/server/action";

export interface SignatureRow {
  id: string;
  state: SignatureDisplayState;
  revisionCode: string;
  signerName: string;
  signerEmail: string | null;
  signerPhone: string | null;
  createdAt: string;
  createdByName: string | null;
  linkIssuedAt: string;
  expiresAt: string | null;
  firstViewedAt: string | null;
  lastViewedAt: string | null;
  viewCount: number;
  signedAt: string | null;
  declinedAt: string | null;
  declineReason: string | null;
  typedName: string | null;
  signerIp: string | null;
  signedPdfSha256: string | null;
  snapshotSha256: string;
  /** Signed requests: the signer's link still serves the signed copy (30 days, unless ended). */
  publicLinkActive?: boolean | null;
  publicAccessUntil?: string | null;
}

type LinkResult = ActionResult<{ url: string; requestId: string }>;
type RequestInput = { signerName: string; signerEmail: string; signerPhone: string; message: string; expiresInDays: number | null };

const fmt = (iso: string | null) => (iso ? new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" }) : "");

/** Link card shown once after a request / resend: copy, native share sheet, SMS / email via the user's own apps. */
export function LinkCard({ url, signerName, docLabel, phone, email, orgName }: { url: string; signerName: string; docLabel: string; phone: string | null; email: string | null; orgName: string }) {
  const [copied, setCopied] = useState(false);
  const text = `Hi ${signerName.split(" ")[0]}, please review and sign the ${docLabel} from ${orgName}: ${url}`;
  const canShare = typeof navigator !== "undefined" && typeof navigator.share === "function";
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };
  const share = async () => {
    try {
      await navigator.share({ title: `Please sign: ${docLabel}`, text });
    } catch {
      /* dismissed */
    }
  };
  const smsHref = `sms:${phone ? phone.replace(/[^+\d]/g, "") : ""}${/iPhone|iPad/.test(typeof navigator !== "undefined" ? navigator.userAgent : "") ? "&" : "?"}body=${encodeURIComponent(text)}`;
  return (
    <div className="space-y-3 rounded-xl border border-success/30 bg-success-soft p-3" data-testid="signature-link">
      <p className="text-sm font-medium text-success">Signing link ready. Copy or send it now — for security it is shown only once.</p>
      <div className="flex gap-2">
        <input readOnly value={url} onFocus={(e) => e.currentTarget.select()} className="h-11 min-w-0 flex-1 rounded-lg border border-border bg-surface px-3 font-mono text-[13px]" aria-label="Signing link" />
        <Button variant="secondary" onClick={copy} aria-label="Copy signing link">
          {copied ? <Check className="size-4" /> : <Copy className="size-4" />} {copied ? "Copied" : "Copy"}
        </Button>
      </div>
      <div className="grid grid-cols-2 gap-2">
        {canShare ? (
          <Button onClick={share} className="col-span-2">
            <Share className="size-4" /> Share…
          </Button>
        ) : null}
        <a href={smsHref} className="inline-flex h-11 items-center justify-center gap-2 rounded-xl border border-border bg-surface px-3 text-[15px] font-medium hover:bg-surface-2">
          <MessageSquare className="size-4" /> Text
        </a>
        <a
          href={`mailto:${email ?? ""}?subject=${encodeURIComponent(`Please sign: ${docLabel}`)}&body=${encodeURIComponent(text)}`}
          className="inline-flex h-11 items-center justify-center gap-2 rounded-xl border border-border bg-surface px-3 text-[15px] font-medium hover:bg-surface-2"
        >
          <Mail className="size-4" /> Email
        </a>
      </div>
      <p className="text-xs text-muted">Text and Email open your own phone&apos;s apps. PAPORWERK Scope does not send messages for you.</p>
    </div>
  );
}

export function SignatureManager({
  docId,
  revisionId,
  revisionCode,
  docLabel,
  orgName,
  canEdit,
  requestable,
  blockedReason,
  defaults,
  rows,
  requestAction,
  resendAction,
  revokeAction,
  endLinkAction,
}: {
  docId: string;
  revisionId: string;
  revisionCode: string;
  docLabel: string;
  orgName: string;
  canEdit: boolean;
  requestable: boolean;
  blockedReason: string | null;
  defaults: { signerName: string; signerEmail: string; signerPhone: string };
  rows: SignatureRow[];
  requestAction: (docId: string, revisionId: string, input: RequestInput) => Promise<LinkResult>;
  resendAction: (docId: string, requestId: string, expiresInDays: number | null) => Promise<LinkResult>;
  revokeAction: (docId: string, requestId: string) => Promise<ActionResult<null>>;
  endLinkAction?: (docId: string, requestId: string) => Promise<ActionResult<null>>;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [form, setForm] = useState({ ...defaults, message: "", expiry: "30" });
  const [link, setLink] = useState<{ url: string; requestId: string; signerName: string; phone: string | null; email: string | null } | null>(null);
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => setForm((f) => ({ ...f, [k]: e.target.value }));

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setFieldErrors({});
    start(async () => {
      const r = await requestAction(docId, revisionId, {
        signerName: form.signerName,
        signerEmail: form.signerEmail,
        signerPhone: form.signerPhone,
        message: form.message,
        expiresInDays: form.expiry ? Number(form.expiry) : null,
      });
      if (!r.ok) {
        setError(r.error);
        setFieldErrors(r.fieldErrors ?? {});
        return;
      }
      setLink({ ...r.data, signerName: form.signerName, phone: form.signerPhone || null, email: form.signerEmail || null });
      router.refresh();
    });
  };
  const resend = (row: SignatureRow) => {
    setError(null);
    start(async () => {
      const r = await resendAction(docId, row.id, 30);
      if (!r.ok) return setError(r.error);
      setLink({ ...r.data, signerName: row.signerName, phone: row.signerPhone, email: row.signerEmail });
      setOpen(true);
      router.refresh();
    });
  };
  const revoke = (row: SignatureRow) => {
    if (!window.confirm(`Revoke the signing link for ${row.signerName}? The link will stop working immediately.`)) return;
    setError(null);
    start(async () => {
      const r = await revokeAction(docId, row.id);
      if (!r.ok) setError(r.error);
      router.refresh();
    });
  };
  const endLink = (row: SignatureRow) => {
    if (!endLinkAction) return;
    if (!window.confirm(`Close ${row.signerName}'s link to the signed copy? They will no longer be able to download it from the link. The signature record and your copy are not affected.`)) return;
    setError(null);
    start(async () => {
      const r = await endLinkAction(docId, row.id);
      if (!r.ok) setError(r.error);
      router.refresh();
    });
  };
  const openSheet = () => {
    setLink(null);
    setError(null);
    setOpen(true);
  };

  const signed = rows.find((r) => r.state === "signed" && r.revisionCode === revisionCode);
  const open_ = rows.find((r) => (r.state === "awaiting" || r.state === "viewed") && r.revisionCode === revisionCode);

  return (
    <div className="space-y-4">
      {canEdit ? (
        requestable && !signed && !open_ ? (
          <Button onClick={openSheet} size="lg" className="w-full" data-testid="request-signature">
            <FileSignature className="size-5" /> Request signature
          </Button>
        ) : !requestable && blockedReason ? (
          <p className="text-sm text-muted">{blockedReason}</p>
        ) : null
      ) : null}
      {!open ? <FormError message={error} /> : null}

      {rows.length ? (
        <ul className="divide-y divide-border rounded-xl border border-border" data-testid="signature-requests">
          {rows.map((r) => (
            <li key={r.id} className="space-y-2 px-3 py-3 text-sm">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium">{r.signerName}</span>
                <SignatureStateBadge state={r.state} />
                <span className="ml-auto font-mono text-xs text-muted">{r.revisionCode}</span>
              </div>
              <p className="text-xs text-muted">
                Sent {fmt(r.linkIssuedAt)}
                {r.createdByName ? ` by ${r.createdByName}` : ""}
                {r.firstViewedAt ? ` · opened ${fmt(r.lastViewedAt ?? r.firstViewedAt)}` : " · not opened yet"}
                {r.expiresAt && (r.state === "awaiting" || r.state === "viewed" || r.state === "expired") ? ` · ${r.state === "expired" ? "expired" : "expires"} ${fmt(r.expiresAt)}` : ""}
              </p>
              {r.state === "signed" ? (
                <div className="space-y-2 rounded-lg bg-success-soft p-2.5">
                  <p className="text-[13px]">
                    Signed by <span className="font-medium">{r.typedName}</span> on {fmt(r.signedAt)}
                    {r.signerIp ? ` · IP ${r.signerIp}` : ""}
                  </p>
                  <a href={`/api/signatures/${r.id}/pdf`} className="inline-flex h-11 items-center gap-2 rounded-xl bg-surface px-3.5 text-sm font-medium hover:bg-surface-2" data-testid="signed-pdf-download">
                    <Download className="size-4" /> Signed PDF
                  </a>
                  <p className="font-mono text-[11px] text-subtle">
                    content sha256 {r.snapshotSha256.slice(0, 12)}
                    {r.signedPdfSha256 ? ` · signed pdf ${r.signedPdfSha256.slice(0, 12)}` : ""}
                  </p>
                  <p className="text-xs text-muted" data-testid="signed-link-status">
                    {r.publicLinkActive
                      ? `Client's link shows the signed copy until ${fmt(r.publicAccessUntil ?? null)}.`
                      : "Client's link to the signed copy is closed."}
                  </p>
                  {canEdit && r.publicLinkActive && endLinkAction ? (
                    <Button variant="ghost" size="md" onClick={() => endLink(r)} disabled={pending} aria-label={`Close the signed-copy link for ${r.signerName}`}>
                      <XCircle className="size-4" /> Close client link
                    </Button>
                  ) : null}
                </div>
              ) : null}
              {r.state === "declined" ? <p className="rounded-lg bg-danger-soft p-2.5 text-[13px]">Declined {fmt(r.declinedAt)}{r.declineReason ? `: “${r.declineReason}”` : " (no reason given)"}</p> : null}
              {r.state === "revision_changed" ? <p className="text-xs text-warning">A newer revision was approved, so this link can no longer be signed.</p> : null}
              {canEdit && (r.state === "awaiting" || r.state === "viewed" || r.state === "expired") ? (
                <div className="flex flex-wrap gap-2">
                  <Button variant="secondary" size="md" onClick={() => resend(r)} disabled={pending}>
                    <RefreshCw className="size-4" /> New link
                  </Button>
                  <Button variant="ghost" size="md" onClick={() => revoke(r)} disabled={pending} aria-label={`Revoke signing link for ${r.signerName}`}>
                    <XCircle className="size-4" /> Revoke
                  </Button>
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted">No signature requests yet.</p>
      )}

      <Sheet open={open} onClose={() => setOpen(false)} title={link ? "Send the signing link" : `Request signature · ${revisionCode}`}>
        {link ? (
          <div className="space-y-4">
            <LinkCard url={link.url} signerName={link.signerName} docLabel={docLabel} phone={link.phone} email={link.email} orgName={orgName} />
            <Button variant="secondary" size="lg" className="w-full" onClick={() => setOpen(false)}>
              Done
            </Button>
          </div>
        ) : (
          <form onSubmit={submit} className="space-y-4" data-testid="request-signature-form">
            <p className="text-sm text-muted">
              The client reviews {revisionCode} exactly as approved and signs on their phone. Any later change needs a new revision and a new signature.
            </p>
            <Field label="Signer's full name" htmlFor="sig-name" error={fieldErrors.signerName}>
              <Input id="sig-name" value={form.signerName} onChange={set("signerName")} autoComplete="off" required maxLength={160} />
            </Field>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Mobile (optional)" htmlFor="sig-phone" error={fieldErrors.signerPhone}>
                <Input id="sig-phone" type="tel" inputMode="tel" value={form.signerPhone} onChange={set("signerPhone")} maxLength={40} />
              </Field>
              <Field label="Email (optional)" htmlFor="sig-email" error={fieldErrors.signerEmail}>
                <Input id="sig-email" type="email" inputMode="email" value={form.signerEmail} onChange={set("signerEmail")} maxLength={254} />
              </Field>
            </div>
            <Field label="Link expires" htmlFor="sig-exp">
              <Select id="sig-exp" value={form.expiry} onChange={set("expiry")}>
                <option value="7">In 7 days</option>
                <option value="14">In 14 days</option>
                <option value="30">In 30 days</option>
                <option value="90">In 90 days</option>
                <option value="">Never (until revoked)</option>
              </Select>
            </Field>
            <Field label="Note to the client (optional)" htmlFor="sig-msg" hint="Shown above the document on the signing page.">
              <Textarea id="sig-msg" value={form.message} onChange={set("message")} maxLength={1000} className="min-h-20" />
            </Field>
            <FormError message={error} />
            <Button type="submit" size="lg" className="w-full" disabled={pending}>
              {pending ? <Loader2 className="size-4 animate-spin" /> : <FileSignature className="size-4" />} Create signing link
            </Button>
            <p className="text-xs text-muted">Nothing is sent automatically. You&apos;ll get a link to text, email or share from your phone.</p>
          </form>
        )}
      </Sheet>
    </div>
  );
}
