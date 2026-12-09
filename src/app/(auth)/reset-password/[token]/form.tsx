"use client";
import { useActionState } from "react";
import { Button, FormError } from "@/components/ui";
import { PasswordInput } from "../../fields";
import { resetPasswordAction } from "../../actions";

export function ResetPasswordForm({ token }: { token: string }) {
  const [state, act, pending] = useActionState(resetPasswordAction.bind(null, token), null);
  const fe = state && !state.ok ? state.fieldErrors ?? {} : {};
  return (
    <form action={act} className="mt-6 space-y-4">
      <FormError message={state && !state.ok ? state.error : null} />
      <PasswordInput id="password" name="password" label="New password" showLabel autoComplete="new-password" minLength={10} required error={fe.password} hint="At least 10 characters." />
      <PasswordInput id="confirm" name="confirm" label="Confirm new password" showLabel autoComplete="new-password" minLength={10} required error={fe.confirm} />
      <Button type="submit" size="xl" className="w-full" disabled={pending}>{pending ? "Saving…" : "Set new password"}</Button>
    </form>
  );
}
