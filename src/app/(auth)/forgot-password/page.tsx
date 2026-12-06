import type { Metadata } from "next";
import Link from "next/link";
import { ChevronLeft, KeyRound, LifeBuoy, LogIn } from "lucide-react";
import { LinkButton } from "@/components/ui";
import { AuthHero } from "../auth-hero";
export const metadata: Metadata = { title: "Forgot password" };

export default function ForgotPasswordPage() {
  return (
    <div className="flex flex-1 flex-col px-5 pb-10">
      <AuthHero />
      <div className="relative mt-2">
        <Link href="/login" className="-ml-1 mb-3 inline-flex h-10 items-center gap-1 pr-2 text-[15px] text-muted hover:text-text">
          <ChevronLeft className="size-5" /> Sign in
        </Link>
        <h1 className="text-[32px] font-bold leading-tight tracking-tight">Forgot your password?</h1>
        <p className="mt-2 text-[16px] leading-relaxed text-muted">
          Self-service password reset by email isn&apos;t available yet. No reset email will be sent from this page.
        </p>
        <ul className="mt-6 space-y-3">
          <li className="flex gap-3.5 rounded-2xl border border-border bg-surface p-4">
            <KeyRound className="mt-0.5 size-5 shrink-0 text-brand" aria-hidden />
            <div>
              <p className="font-medium">Still signed in on another device?</p>
              <p className="mt-0.5 text-sm leading-relaxed text-muted">Open More → Account there to change your password, then sign in here with the new one.</p>
            </div>
          </li>
          <li className="flex gap-3.5 rounded-2xl border border-border bg-surface p-4">
            <LifeBuoy className="mt-0.5 size-5 shrink-0 text-brand" aria-hidden />
            <div>
              <p className="font-medium">Contact support</p>
              <p className="mt-0.5 text-sm leading-relaxed text-muted">We&apos;ll verify your identity and help you get back in. Never send your password to anyone, including us.</p>
            </div>
          </li>
        </ul>
        <div className="mt-7 space-y-3">
          <LinkButton href="/support" size="xl" className="w-full"><LifeBuoy className="size-5" /> Get help</LinkButton>
          <LinkButton href="/login" size="xl" variant="secondary" className="w-full"><LogIn className="size-5" /> Back to sign in</LinkButton>
        </div>
      </div>
    </div>
  );
}
