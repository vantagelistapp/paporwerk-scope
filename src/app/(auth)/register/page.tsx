import type { Metadata } from "next";
import Link from "next/link";
import { RegisterForm } from "./form";
import { AuthHero } from "../auth-hero";
export const metadata: Metadata = { title: "Create account" };

export default function RegisterPage() {
  return (
    <div className="flex flex-1 flex-col px-5 pb-10">
      <AuthHero />
      <div className="relative mt-2">
        <h1 className="text-[32px] font-bold leading-tight tracking-tight">Create your account.</h1>
        <p className="mt-1 text-[16px] text-muted">Start on the Free plan. No card required.</p>
        <RegisterForm />
      </div>
      <p className="relative mt-auto pt-10 text-center text-[15px] text-muted">
        Already have an account? <Link href="/login" className="font-medium text-brand underline underline-offset-2">Sign in</Link>
      </p>
    </div>
  );
}
