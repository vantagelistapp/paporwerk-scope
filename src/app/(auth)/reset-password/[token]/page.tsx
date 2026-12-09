import type { Metadata } from "next";
import { CircleAlert } from "lucide-react";
import { LinkButton } from "@/components/ui";
import { previewResetToken } from "@/server/services/password-reset";
import { AuthHero } from "../../auth-hero";
import { ResetPasswordForm } from "./form";

export const metadata: Metadata = { title: "Choose a new password", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

const DEAD = {
  invalid: { title: "This reset link isn't valid", body: "Check that you opened the whole link, or ask for a new one." },
  expired: { title: "This reset link has expired", body: "Reset links last 1 hour. Ask your company owner or admin for a new one." },
  used: { title: "This reset link was already used", body: "Each link works once. Ask for a new one if you still need it." },
} as const;

export default async function ResetPasswordPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const r = await previewResetToken(token);
  return (
    <div className="flex flex-1 flex-col px-5 pb-10">
      <AuthHero />
      {r.status !== "valid" ? (
        <div className="relative mt-2 rounded-2xl border border-border bg-surface p-5 shadow-card">
          <CircleAlert className="size-7 text-warning" />
          <h1 className="mt-3 text-[22px] font-bold leading-tight">{DEAD[r.status].title}</h1>
          <p className="mt-1 text-[15px] text-muted">{DEAD[r.status].body}</p>
          <LinkButton href="/forgot-password" size="lg" variant="secondary" className="mt-5 w-full">Forgot password help</LinkButton>
        </div>
      ) : (
        <div className="relative mt-2">
          <h1 className="text-[32px] font-bold leading-tight tracking-tight">Choose a new password</h1>
          <p className="mt-2 text-[16px] text-muted">For <span className="font-medium text-text">{r.email}</span>. You&apos;ll be signed out on every device, then sign in with the new password.</p>
          <ResetPasswordForm token={token} />
        </div>
      )}
    </div>
  );
}
