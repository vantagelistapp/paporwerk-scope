"use client";
import { useState, useTransition } from "react";
import { CheckCircle2, Loader2 } from "lucide-react";
import { Button, Field, FormError, Input, Textarea, cn } from "@/components/ui";
import { ACK_RESPONSES, ACK_RESPONSE_LABELS, acknowledgmentStatementForResponse, type AckResponse } from "@/lib/contracts/document";
import type { ActionResult } from "@/server/action";

/**
 * Customer acknowledgment form on the public share page. The statement shown is computed
 * from the same function the server uses to store `statementShown`, so the recorded text is
 * exactly what the customer saw.
 */
export function AcknowledgmentForm({
  token,
  revisionCode,
  snapshotSha256,
  action,
}: {
  token: string;
  revisionCode: string;
  snapshotSha256: string;
  action: (
    token: string,
    input: { signerName: string; signerEmail: string; response: AckResponse; comment: string; snapshotSha256: string },
  ) => Promise<ActionResult<{ statementShown: string; createdAt: string; response: string }>>;
}) {
  const [pending, start] = useTransition();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [response, setResponse] = useState<AckResponse>("acknowledged");
  const [comment, setComment] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [done, setDone] = useState<{ statementShown: string; createdAt: string; response: string } | null>(null);
  const statement = acknowledgmentStatementForResponse(revisionCode, response);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setFieldErrors({});
    start(async () => {
      const r = await action(token, { signerName: name, signerEmail: email, response, comment, snapshotSha256 });
      if (!r.ok) {
        setError(r.error);
        setFieldErrors(r.fieldErrors ?? {});
        return;
      }
      setDone(r.data);
    });
  };

  if (done)
    return (
      <div className="rounded-2xl border border-success/30 bg-success-soft p-5" role="status">
        <p className="flex items-center gap-2 font-semibold text-success">
          <CheckCircle2 className="size-5" /> Your response was recorded
        </p>
        <p className="mt-2 text-sm">
          {ACK_RESPONSE_LABELS[done.response as AckResponse] ?? done.response} · {new Date(done.createdAt).toLocaleString()}
        </p>
        <blockquote className="mt-3 border-l-2 border-success/40 pl-3 text-sm">“{done.statementShown}”</blockquote>
      </div>
    );

  return (
    <form onSubmit={submit} className="space-y-4">
      <fieldset>
        <legend className="mb-2 text-sm font-medium">Your response</legend>
        <div className="grid gap-2 sm:grid-cols-3">
          {ACK_RESPONSES.map((r) => (
            <label
              key={r}
              className={cn(
                "flex min-h-12 cursor-pointer items-center gap-3 rounded-xl border px-3.5 text-[15px]",
                response === r ? "border-brand bg-brand-soft font-medium" : "border-border bg-surface",
              )}
            >
              <input type="radio" name="response" value={r} checked={response === r} onChange={() => setResponse(r)} className="size-4 accent-[var(--brand)]" />
              {ACK_RESPONSE_LABELS[r]}
            </label>
          ))}
        </div>
      </fieldset>
      <div className="rounded-xl bg-surface-2 px-4 py-3 text-[15px] leading-relaxed" aria-live="polite">
        <span className="mb-1 block text-xs font-semibold tracking-wider text-muted uppercase">Statement</span>
        {statement}
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Full name" htmlFor="ack-name" error={fieldErrors.signerName}>
          <Input id="ack-name" value={name} onChange={(e) => setName(e.target.value)} required minLength={2} maxLength={160} autoComplete="name" />
        </Field>
        <Field label="Email (optional)" htmlFor="ack-email" error={fieldErrors.signerEmail}>
          <Input id="ack-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} maxLength={254} autoComplete="email" inputMode="email" />
        </Field>
      </div>
      <Field label={response === "questions" ? "Your questions" : "Comment (optional)"} htmlFor="ack-comment" error={fieldErrors.comment}>
        <Textarea id="ack-comment" value={comment} onChange={(e) => setComment(e.target.value)} maxLength={4000} required={response === "questions"} />
      </Field>
      <FormError message={error} />
      <Button type="submit" size="lg" disabled={pending || name.trim().length < 2} className="w-full sm:w-auto">
        {pending ? <Loader2 className="size-4 animate-spin" /> : null} Submit response
      </Button>
      <p className="text-xs text-muted">
        We record your name, the statement above, the time, your IP address and a fingerprint of this exact document version. This is a record of review — not a contract signature, certification or acceptance of any price.
      </p>
    </form>
  );
}
