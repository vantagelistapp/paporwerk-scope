"use client";
import { useActionState } from "react";
import Link from "next/link";
import { Building2, Mail, UserRound } from "lucide-react";
import { registerAction } from "../actions";
import { Button, FormError } from "@/components/ui";
import { IconInput, PasswordInput } from "../fields";

export function RegisterForm() {
  const [state, act, pending] = useActionState(registerAction, null);
  const fe = state && !state.ok ? state.fieldErrors ?? {} : {};
  return (
    <form action={act} className="mt-7 space-y-4">
      <FormError message={state && !state.ok ? state.error : null} />
      <IconInput icon={<UserRound />} label="Your name" id="name" name="name" autoComplete="name" required error={fe.name} />
      <IconInput icon={<Building2 />} label="Company name" id="companyName" name="companyName" autoComplete="organization" required error={fe.companyName}
        hint="Shown on your documents. You can change it later." />
      <IconInput icon={<Mail />} label="Email" id="email" name="email" type="email" autoComplete="email" inputMode="email" required error={fe.email} />
      <PasswordInput id="password" name="password" autoComplete="new-password" minLength={10} required error={fe.password} hint="At least 10 characters." />
      <label className="flex min-h-11 items-start gap-3 pt-1 text-sm text-muted">
        <input type="checkbox" name="accept" className="mt-0.5 size-5 shrink-0 accent-[var(--brand)]" required />
        <span>I agree to the <Link href="/terms" className="text-brand underline">Terms</Link> and <Link href="/privacy" className="text-brand underline">Privacy Policy</Link>.</span>
      </label>
      <Button type="submit" size="xl" className="w-full" disabled={pending}>{pending ? "Creating account…" : "Create Account"}</Button>
    </form>
  );
}
