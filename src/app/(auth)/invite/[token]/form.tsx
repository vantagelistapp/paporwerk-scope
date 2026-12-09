"use client";
import { useActionState, useState, useTransition } from "react";
import Link from "next/link";
import { Mail, UserRound } from "lucide-react";
import { Button, FormError } from "@/components/ui";
import { IconInput, PasswordInput } from "../../fields";
import { acceptInviteAction, signupWithInviteAction } from "./actions";

export function AcceptInviteButton({ token, orgName, mismatch }: { token: string; orgName: string; mismatch?: { invited: string; account: string } | null }) {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  return (
    <div className="space-y-3">
      <FormError message={error} />
      {mismatch ? (
        <label className="flex min-h-11 items-start gap-3 rounded-xl border border-warning/40 bg-warning-soft px-3.5 py-3 text-sm text-text">
          <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} className="mt-0.5 size-5 shrink-0 accent-[var(--brand)]" />
          <span>Yes, add this invitation (sent to <strong className="font-semibold">{mismatch.invited}</strong>) to my account <strong className="font-semibold">{mismatch.account}</strong>.</span>
        </label>
      ) : null}
      <Button size="xl" className="w-full" disabled={pending || (!!mismatch && !confirmed)} onClick={() => start(async () => {
        const r = await acceptInviteAction(token, !!mismatch && confirmed);
        if (r && !r.ok) setError(r.error);
      })}>
        {pending ? "Joining…" : `Join ${orgName}`}
      </Button>
    </div>
  );
}

export function InviteSignupForm({ token, email }: { token: string; email: string }) {
  const [state, act, pending] = useActionState(signupWithInviteAction.bind(null, token), null);
  const fe = state && !state.ok ? state.fieldErrors ?? {} : {};
  return (
    <form action={act} className="space-y-4">
      <FormError message={state && !state.ok ? state.error : null} />
      <IconInput icon={<UserRound />} label="Your name" id="name" name="name" autoComplete="name" required error={fe.name} />
      <IconInput icon={<Mail />} label="Email" id="email" type="email" value={email} readOnly aria-readonly hint="Your invitation is for this address." />
      <PasswordInput id="password" name="password" autoComplete="new-password" minLength={10} required error={fe.password} hint="At least 10 characters." />
      <label className="flex min-h-11 items-start gap-3 pt-1 text-sm text-muted">
        <input type="checkbox" name="accept" className="mt-0.5 size-5 shrink-0 accent-[var(--brand)]" required />
        <span>I agree to the <Link href="/terms" className="text-brand underline">Terms</Link> and <Link href="/privacy" className="text-brand underline">Privacy Policy</Link>.</span>
      </label>
      <Button type="submit" size="xl" className="w-full" disabled={pending}>{pending ? "Creating account…" : "Create account & join"}</Button>
    </form>
  );
}
