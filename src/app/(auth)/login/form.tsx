"use client";
import { useActionState } from "react";
import Link from "next/link";
import { Mail } from "lucide-react";
import { loginAction } from "../actions";
import { Button, FormError } from "@/components/ui";
import { IconInput, PasswordInput } from "../fields";

export function LoginForm({ next }: { next?: string }) {
  const [state, act, pending] = useActionState(loginAction, null);
  return (
    <form action={act} className="mt-7 space-y-4">
      <input type="hidden" name="next" value={next ?? ""} />
      <FormError message={state && !state.ok ? state.error : null} />
      <IconInput icon={<Mail />} label="Email" id="email" name="email" type="email" autoComplete="email" inputMode="email" required />
      <div>
        <PasswordInput id="password" name="password" autoComplete="current-password" required />
        <div className="mt-2 text-right">
          <Link href="/forgot-password" className="inline-flex min-h-9 items-center text-sm font-medium text-brand underline underline-offset-2">Forgot password?</Link>
        </div>
      </div>
      <Button type="submit" size="xl" className="mt-2 w-full" disabled={pending}>{pending ? "Signing in…" : "Sign In"}</Button>
    </form>
  );
}
