import type { Metadata } from "next";
import Link from "next/link";
import { CircleAlert, Clock, ShieldCheck } from "lucide-react";
import { AuthHero } from "../../auth-hero";
import { OAuthButtons } from "@/components/auth/oauth-buttons";
import { configuredProviders } from "@/server/auth/oauth/providers";
import { getSession } from "@/server/auth/session";
import { previewInvitation } from "@/server/services/team";
import { ROLE_META } from "@/lib/contracts/domain";
import { LinkButton } from "@/components/ui";
import { AcceptInviteButton, InviteSignupForm } from "./form";

export const metadata: Metadata = { title: "Join your team", robots: { index: false, follow: false } };

const DEAD: Record<string, { title: string; body: string }> = {
  invalid: { title: "This link isn't valid", body: "Check that you opened the whole link, or ask your team admin to send a new one." },
  expired: { title: "This invitation has expired", body: "Invitations last 7 days. Ask your team admin to send you a new link." },
  revoked: { title: "This invitation was withdrawn", body: "Ask your team admin if you should still have access." },
  used: { title: "This invitation was already used", body: "Each link works once. If that wasn't you, ask your team admin for a new link." },
};

export default async function InvitePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const [inv, session] = await Promise.all([previewInvitation(token), getSession()]);
  const next = `/invite/${token}`;

  if (inv.status !== "valid") {
    const d = DEAD[inv.status];
    return (
      <div className="flex flex-1 flex-col px-5 pb-10">
        <AuthHero />
        <div className="relative mt-2 rounded-2xl border border-border bg-surface p-5 shadow-card">
          <CircleAlert className="size-7 text-warning" />
          <h1 className="mt-3 text-[22px] font-bold leading-tight">{d.title}</h1>
          <p className="mt-1 text-[15px] text-muted">{inv.orgName ? `Invitation to ${inv.orgName}. ` : ""}{d.body}</p>
          <LinkButton href={session ? "/app" : "/login"} size="lg" variant="secondary" className="mt-5 w-full">{session ? "Go to the app" : "Sign in"}</LinkButton>
        </div>
      </div>
    );
  }

  const role = ROLE_META[inv.role!];
  const daysLeft = inv.daysLeft ?? 7;
  const providers = configuredProviders();
  const mismatch = session && session.user.email.toLowerCase() !== inv.email!.toLowerCase();

  return (
    <div className="flex flex-1 flex-col px-5 pb-10">
      <AuthHero />
      <div className="relative mt-2">
        <p className="text-sm font-medium tracking-wide text-brand uppercase">Team invitation</p>
        <h1 className="mt-1 text-[30px] font-bold leading-tight tracking-tight">Join {inv.orgName}</h1>
        <p className="mt-1 text-[16px] text-muted">
          {inv.inviterName ? `${inv.inviterName} invited you` : "You've been invited"} to work in PAPORWERK Scope as <span className="font-semibold text-text">{role.label}</span>.
        </p>

        <div className="mt-5 rounded-2xl border border-border bg-surface p-4 shadow-card">
          <p className="flex items-center gap-2 text-[15px] font-semibold"><ShieldCheck className="size-5 text-brand" /> {role.label}</p>
          <p className="mt-1 text-sm text-muted">{role.description}</p>
          <p className="mt-3 flex items-center gap-1.5 text-xs text-subtle"><Clock className="size-3.5" /> Link expires in {daysLeft} day{daysLeft === 1 ? "" : "s"} · works once</p>
        </div>

        <div className="mt-6">
          {session ? (
            <div className="space-y-4">
              <p className="text-sm text-muted">
                Signed in as <span className="font-medium text-text">{session.user.email}</span>.
                {mismatch && <> This invitation was sent to {inv.email}. If you join, it will be added to the account you&apos;re signed in with.</>}
              </p>
              <AcceptInviteButton token={token} orgName={inv.orgName!} mismatch={mismatch ? { invited: inv.email!, account: session.user.email } : null} />
              <p className="text-center text-sm text-muted">
                Not you? <Link href={`/login?next=${encodeURIComponent(next)}`} className="font-medium text-brand underline underline-offset-2">Sign in with another account</Link>
              </p>
            </div>
          ) : inv.hasAccount ? (
            <div className="space-y-4">
              <p className="text-sm text-muted">There&apos;s already an account for <span className="font-medium text-text">{inv.email}</span>. Sign in to accept.</p>
              <LinkButton href={`/login?next=${encodeURIComponent(next)}`} size="xl" className="w-full">Sign in to join</LinkButton>
              <OAuthButtons providers={providers} from="login" next={next} divider="or continue with" />
            </div>
          ) : (
            <div>
              <InviteSignupForm token={token} email={inv.email!} />
              <OAuthButtons providers={providers} from="login" next={next} divider="or continue with" />
              <p className="mt-8 text-center text-[15px] text-muted">
                Already have an account? <Link href={`/login?next=${encodeURIComponent(next)}`} className="font-medium text-brand underline underline-offset-2">Sign in</Link>
              </p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
