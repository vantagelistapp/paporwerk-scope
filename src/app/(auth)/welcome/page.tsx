import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { ArrowRight } from "lucide-react";
import { Logo } from "@/components/brand/logo";
import { LinkButton } from "@/components/ui";
import { getSession } from "@/server/auth/session";
import { WelcomeSlides } from "./slides";

export const metadata: Metadata = { title: "Welcome", robots: { index: false } };

/** App entry for the installed PWA (manifest start_url) and first-time visitors on mobile. */
export default async function WelcomePage() {
  if (await getSession()) redirect("/app");
  return (
    <div className="hero-backdrop flex min-h-dvh flex-1 flex-col px-6 pb-[max(2rem,env(safe-area-inset-bottom))] pt-[max(3.5rem,env(safe-area-inset-top))] sm:my-8 sm:min-h-0 sm:rounded-3xl sm:border sm:border-border">
      <div className="relative flex justify-center">
        <Logo size="xl" stacked />
      </div>
      <div className="min-h-16 flex-1" />
      <div className="relative">
        <h1 className="text-[38px] font-bold leading-[1.08] tracking-tight sm:text-[42px]">
          Walk the job.<br />Document the work.<br /><span className="text-brand">Produce the report.</span>
        </h1>
        <div className="mt-5"><WelcomeSlides /></div>
        <LinkButton href="/register" size="xl" className="mt-6 w-full">Get Started <ArrowRight className="size-5" /></LinkButton>
        <div className="mt-3 flex justify-center">
          <Link href="/login" className="inline-flex min-h-11 items-center px-4 text-[16px] font-medium text-brand">Sign In</Link>
        </div>
      </div>
    </div>
  );
}
