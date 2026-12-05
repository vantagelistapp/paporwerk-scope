"use client";
import { useActionState } from "react";
import Link from "next/link";
import { registerAction } from "../actions";
import { Button, Field, FormError, Input } from "@/components/ui";

export function RegisterForm() {
  const [state, act, pending] = useActionState(registerAction, null);
  const fe = state && !state.ok ? state.fieldErrors ?? {} : {};
  return (
    <form action={act} className="mt-6 space-y-4">
      <FormError message={state && !state.ok ? state.error : null} />
      <Field label="Your name" htmlFor="name" error={fe.name}><Input id="name" name="name" autoComplete="name" required /></Field>
      <Field label="Company name" htmlFor="companyName" hint="Shown on your documents. You can change it later." error={fe.companyName}>
        <Input id="companyName" name="companyName" autoComplete="organization" required />
      </Field>
      <Field label="Email" htmlFor="email" error={fe.email}><Input id="email" name="email" type="email" autoComplete="email" inputMode="email" required /></Field>
      <Field label="Password" htmlFor="password" hint="At least 10 characters." error={fe.password}>
        <Input id="password" name="password" type="password" autoComplete="new-password" minLength={10} required />
      </Field>
      <label className="flex items-start gap-3 text-sm text-muted">
        <input type="checkbox" name="accept" className="mt-0.5 size-5 accent-[var(--brand)]" required />
        <span>I agree to the <Link href="/terms" className="text-brand underline">Terms</Link> and <Link href="/privacy" className="text-brand underline">Privacy Policy</Link>.</span>
      </label>
      <Button type="submit" size="lg" className="w-full" disabled={pending}>{pending ? "Creating account…" : "Create account"}</Button>
    </form>
  );
}
