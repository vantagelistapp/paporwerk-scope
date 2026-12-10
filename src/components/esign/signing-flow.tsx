"use client";
import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { FileSignature, Loader2, ShieldCheck, XCircle } from "lucide-react";
import { Button, Field, FormError, Input, Textarea, cn } from "@/components/ui";
import { ESIGN_CONSENT_CHECKBOX } from "@/lib/contracts/esign";
import type { ActionResult } from "@/server/action";
import { SignaturePad, type SignaturePadHandle } from "./signature-pad";

export interface SignInputClient {
  typedName: string;
  consent: boolean;
  consentVersion: string;
  signature: string;
  snapshotSha256: string;
  timezone: string | null;
}

/**
 * Public signing step: e-sign disclosure + consent, typed full name, drawn signature, or decline.
 * The disclosure text is rendered from the server-provided string that is also stored as evidence.
 */
export function SigningFlow({
  token,
  signerName,
  orgName,
  kindLabel,
  revisionCode,
  snapshotSha256,
  consentText,
  consentVersion,
  consentIsTemplate,
  signAction,
  declineAction,
}: {
  token: string;
  signerName: string;
  orgName: string;
  kindLabel: string;
  revisionCode: string;
  snapshotSha256: string;
  consentText: string;
  consentVersion: string;
  consentIsTemplate: boolean;
  signAction: (token: string, input: SignInputClient) => Promise<ActionResult<{ signedAt: string }>>;
  declineAction: (token: string, input: { reason: string; snapshotSha256: string }) => Promise<ActionResult<{ declinedAt: string }>>;
}) {
  const router = useRouter();
  const pad = useRef<SignaturePadHandle>(null);
  const [pending, start] = useTransition();
  const [consent, setConsent] = useState(false);
  const [name, setName] = useState(signerName);
  const [hasInk, setHasInk] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [declining, setDeclining] = useState(false);
  const [reason, setReason] = useState("");

  const sign = (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setFieldErrors({});
    if (!consent) return setError("Please agree to sign electronically first.");
    if (name.trim().length < 2) return setFieldErrors({ typedName: "Type your full name" });
    const png = pad.current?.toPng();
    if (!png) return setError("Please draw your signature in the box.");
    let timezone: string | null = null;
    try {
      timezone = Intl.DateTimeFormat().resolvedOptions().timeZone ?? null;
    } catch {
      timezone = null;
    }
    start(async () => {
      const r = await signAction(token, { typedName: name, consent, consentVersion, signature: png, snapshotSha256, timezone });
      if (!r.ok) {
        setError(r.error);
        setFieldErrors(r.fieldErrors ?? {});
        return;
      }
      router.refresh();
    });
  };

  const decline = () => {
    setError(null);
    start(async () => {
      const r = await declineAction(token, { reason, snapshotSha256 });
      if (!r.ok) return setError(r.error);
      router.refresh();
    });
  };

  if (declining)
    return (
      <div className="space-y-4">
        <p className="text-[15px] text-muted">
          Let {orgName} know you won&apos;t sign {revisionCode}. They&apos;ll see your reason. You can&apos;t sign this link after declining.
        </p>
        <Field label="Reason (optional)" htmlFor="decline-reason">
          <Textarea id="decline-reason" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={2000} placeholder="e.g. I'd like to discuss the price first" />
        </Field>
        <FormError message={error} />
        <div className="grid gap-2 sm:grid-cols-2">
          <Button type="button" variant="danger" size="lg" onClick={decline} disabled={pending}>
            {pending ? <Loader2 className="size-4 animate-spin" /> : <XCircle className="size-4" />} Decline to sign
          </Button>
          <Button type="button" variant="secondary" size="lg" onClick={() => setDeclining(false)} disabled={pending}>
            Back to signing
          </Button>
        </div>
      </div>
    );

  return (
    <form onSubmit={sign} className="space-y-6" noValidate>
      <section aria-labelledby="consent-h" className="space-y-3">
        <h3 id="consent-h" className="flex items-center gap-2 text-[15px] font-semibold">
          <span className="flex size-6 items-center justify-center rounded-full bg-brand-soft text-xs font-bold text-brand">1</span> Agree to sign electronically
        </h3>
        <div className="max-h-56 overflow-y-auto rounded-xl border border-border bg-surface-2 px-4 py-3 text-[13px] leading-relaxed whitespace-pre-line text-muted" tabIndex={0} aria-label="Electronic signature disclosure">
          {consentText}
          <p className="mt-3 font-mono text-[11px] text-subtle">
            Disclosure {consentVersion}
            {consentIsTemplate ? " · template wording" : ""}
          </p>
        </div>
        <label className={cn("flex min-h-12 cursor-pointer items-start gap-3 rounded-xl border px-3.5 py-3 text-[15px]", consent ? "border-brand bg-brand-soft" : "border-border bg-surface")}>
          <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} className="mt-0.5 size-5 shrink-0 accent-[var(--brand)]" name="consent" />
          <span>{ESIGN_CONSENT_CHECKBOX}</span>
        </label>
      </section>

      <section aria-labelledby="name-h" className="space-y-3">
        <h3 id="name-h" className="flex items-center gap-2 text-[15px] font-semibold">
          <span className="flex size-6 items-center justify-center rounded-full bg-brand-soft text-xs font-bold text-brand">2</span> Type your full name
        </h3>
        <Field label={<span className="sr-only">Full name</span>} htmlFor="typed-name" error={fieldErrors.typedName}>
          <Input id="typed-name" name="typedName" autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} maxLength={160} placeholder="Full name" />
        </Field>
      </section>

      <section aria-labelledby="draw-h" className="space-y-3">
        <h3 id="draw-h" className="flex items-center gap-2 text-[15px] font-semibold">
          <span className="flex size-6 items-center justify-center rounded-full bg-brand-soft text-xs font-bold text-brand">3</span> Draw your signature
        </h3>
        <SignaturePad ref={pad} onChange={setHasInk} label="Draw your signature with your finger or mouse" />
      </section>

      <FormError message={error} />

      <div className="space-y-3">
        <Button type="submit" size="xl" className="w-full rounded-2xl" disabled={pending || !consent || !hasInk || name.trim().length < 2}>
          {pending ? <Loader2 className="size-5 animate-spin" /> : <FileSignature className="size-5" />} Sign {kindLabel.toLowerCase()}
        </Button>
        <p className="flex items-start gap-2 text-xs text-muted">
          <ShieldCheck className="mt-0.5 size-4 shrink-0" />
          <span>
            Signing applies to {revisionCode} exactly as shown above (fingerprint {snapshotSha256.slice(0, 12)}). Your name, signature, time, IP address and browser are recorded.
          </span>
        </p>
        <button type="button" onClick={() => setDeclining(true)} className="mx-auto flex h-11 items-center gap-1.5 rounded-xl px-4 text-sm font-medium text-muted hover:bg-surface-2 hover:text-text">
          <XCircle className="size-4" /> Decline to sign
        </button>
      </div>
    </form>
  );
}
