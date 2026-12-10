import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { ArrowRight } from "lucide-react";
import { Logo } from "@/components/brand/logo";
import { LinkButton } from "@/components/ui";
import { getSession } from "@/server/auth/session";
import { WelcomeSlides } from "./slides";
import { OAuthButtons } from "@/components/auth/oauth-buttons";
import { configuredProviders } from "@/server/auth/oauth/providers";

export const metadata: Metadata = { title: "Welcome", robots: { index: false } };

/** App entry for the installed PWA (manifest start_url) and first-time visitors on mobile. */
export default async function WelcomePage() {
  if (await getSession()) redirect("/app");
  const providers = configuredProviders();
  return (
    <div className="relative flex min-h-dvh flex-1 flex-col overflow-hidden px-6 pb-[max(1.5rem,env(safe-area-inset-bottom))] pt-[max(2.75rem,env(safe-area-inset-top))] sm:my-8 sm:min-h-[860px] sm:rounded-3xl sm:border sm:border-border">
      {/* Full-bleed site photo, fading into the slate background (mockup screen 1). */}
      <div aria-hidden className="absolute inset-x-0 top-20 h-[62%]">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/photos/worker-phone.jpg" alt="" className="size-full object-cover object-[62%_30%]" />
        <div className="absolute inset-0 bg-gradient-to-b from-bg via-bg/5 to-bg" />
        <div className="absolute inset-0 bg-gradient-to-r from-bg/60 via-transparent to-transparent" />
      </div>
      <div className="relative flex justify-center">
        <Logo size="lg" />
      </div>
      <div className="min-h-40 flex-1" />
      <div className="relative">
        <h1 className="text-[36px] font-bold leading-[1.05] tracking-tight drop-shadow-[0_2px_12px_rgb(0_0_0/0.6)]">
          Walk the job.<br />Document the work.<br /><span className="text-brand">Produce the report.</span>
        </h1>
        <div className="mt-4"><WelcomeSlides /></div>
        <LinkButton href="/register" size="xl" className="mt-5 w-full">Get Started <ArrowRight className="size-5" /></LinkButton>
        {providers.length > 0 && <div className="mt-3"><OAuthButtons providers={providers} from="welcome" variant="compact" divider={null} /></div>}
        <div className="mt-2 flex justify-center">
          <Link href="/login" className="inline-flex min-h-11 items-center px-4 text-[16px] font-medium text-brand">Sign In</Link>
        </div>
      </div>
    </div>
  );
}
