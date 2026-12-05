"use client";
import { useActionState } from "react";
import { loginAction } from "../actions";
import { Button, Field, FormError, Input } from "@/components/ui";

export function LoginForm({ next }: { next?: string }) {
  const [state, act, pending] = useActionState(loginAction, null);
  return (
    <form action={act} className="mt-6 space-y-4">
      <input type="hidden" name="next" value={next ?? ""} />
      <FormError message={state && !state.ok ? state.error : null} />
      <Field label="Email" htmlFor="email"><Input id="email" name="email" type="email" autoComplete="email" required inputMode="email" /></Field>
      <Field label="Password" htmlFor="password"><Input id="password" name="password" type="password" autoComplete="current-password" required /></Field>
      <Button type="submit" size="lg" className="w-full" disabled={pending}>{pending ? "Logging in…" : "Log in"}</Button>
    </form>
  );
}
