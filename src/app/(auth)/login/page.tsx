import type { Metadata } from "next";
import Link from "next/link";
import { LoginForm } from "./form";
import { AuthHero } from "../auth-hero";
import { OAuthButtons, OAuthErrorBanner } from "@/components/auth/oauth-buttons";
import { configuredProviders } from "@/server/auth/oauth/providers";
export const metadata: Metadata = { title: "Sign in" };

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ next?: string; error?: string; provider?: string; reset?: string }> }) {
  const { next, error, provider, reset } = await searchParams;
  const providers = configuredProviders();
  return (
    <div className="flex flex-1 flex-col px-5 pb-10">
      <AuthHero />
      <div className="relative mt-2">
        <h1 className="text-[32px] font-bold leading-tight tracking-tight">Welcome back.</h1>
        <p className="mt-1 text-[16px] text-muted">Sign in to your account.</p>
        {reset === "1" ? <p role="status" className="mt-4 rounded-xl bg-success-soft px-4 py-3 text-sm font-medium text-success">Your password was changed. Sign in with the new one.</p> : null}
        <OAuthErrorBanner code={error} provider={provider} />
        <LoginForm next={next} />
        <OAuthButtons providers={providers} from="login" next={next} divider="or continue with" />
      </div>
      <p className="relative mt-auto pt-10 text-center text-[15px] text-muted">
        New here? <Link href="/register" className="font-medium text-brand underline underline-offset-2">Create an account</Link>
      </p>
    </div>
  );
}
