"use client";
import { useActionState } from "react";
import { MailCheck, Mail } from "lucide-react";
import { Button, FormError } from "@/components/ui";
import { IconInput } from "../fields";
import { requestResetAction } from "../actions";

export function ForgotPasswordForm() {
  const [state, act, pending] = useActionState(requestResetAction, null);
  if (state?.ok && state.data.enabled)
    return (
      <div role="status" className="mt-6 flex gap-3 rounded-2xl border border-border bg-surface p-4">
        <MailCheck className="mt-0.5 size-5 shrink-0 text-success" aria-hidden />
        <p className="text-[15px] leading-relaxed">If an account uses that email, a reset link is on its way. It works once and expires in 1 hour.</p>
      </div>
    );
  return (
    <form action={act} className="mt-6 space-y-4">
      <FormError message={state && !state.ok ? state.error : null} />
      <IconInput icon={<Mail />} label="Email" id="email" name="email" type="email" autoComplete="email" inputMode="email" required />
      <Button type="submit" size="xl" className="w-full" disabled={pending}>{pending ? "Sending…" : "Email me a reset link"}</Button>
    </form>
  );
}
