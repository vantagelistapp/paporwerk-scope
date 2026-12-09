import type { Metadata } from "next";
import Link from "next/link";
import { RegisterForm } from "./form";
import { AuthHero } from "../auth-hero";
import { OAuthButtons, OAuthErrorBanner } from "@/components/auth/oauth-buttons";
import { configuredProviders } from "@/server/auth/oauth/providers";
export const metadata: Metadata = { title: "Create account" };

export default async function RegisterPage({ searchParams }: { searchParams: Promise<{ error?: string; provider?: string }> }) {
  const { error, provider } = await searchParams;
  const providers = configuredProviders();
  return (
    <div className="flex flex-1 flex-col px-5 pb-10">
      <AuthHero />
      <div className="relative mt-2">
        <h1 className="text-[32px] font-bold leading-tight tracking-tight">Create your account.</h1>
        <p className="mt-1 text-[16px] text-muted">Start on the Free plan. No card required.</p>
        <OAuthErrorBanner code={error} provider={provider} />
        {providers.length > 0 && (
          <div className="mt-7">
            <OAuthButtons providers={providers} from="register" divider={null} />
            <div className="-mb-2 mt-6 flex items-center gap-3 text-sm text-muted" aria-hidden>
              <span className="h-px flex-1 bg-border" />or sign up with email<span className="h-px flex-1 bg-border" />
            </div>
          </div>
        )}
        <RegisterForm />
      </div>
      <p className="relative mt-auto pt-10 text-center text-[15px] text-muted">
        Already have an account? <Link href="/login" className="font-medium text-brand underline underline-offset-2">Sign in</Link>
      </p>
    </div>
  );
}
