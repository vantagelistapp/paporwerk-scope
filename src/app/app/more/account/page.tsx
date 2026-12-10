import { Trash2 } from "lucide-react";
import { Card, CardBody, CardHeader, LinkButton, PageHeader } from "@/components/ui";
import { requireSession } from "@/server/auth/session";
import { userOrgs } from "@/server/services/accounts";
import { ThemeToggle } from "@/components/shell/theme-toggle";
import { LogoutButton } from "@/components/offline/logout-button";
import { NameForm, OrgSwitcher, PasswordForm, SetPasswordForm, SignInMethodsList } from "@/components/settings/account-forms";
import { OAuthErrorBanner } from "@/components/auth/oauth-buttons";
import { signInMethods } from "@/server/services/identities";
import { OAUTH_PROVIDERS, PROVIDER_LABEL } from "@/server/auth/oauth/providers";
import { signInProviders } from "@/server/native/request";

export const metadata = { title: "Account" };

const ROLE_LABEL: Record<string, string> = { owner: "Owner", admin: "Admin", member: "Member", viewer: "Viewer" };

export default async function AccountPage({ searchParams }: { searchParams: Promise<{ linked?: string; oauth_error?: string; provider?: string }> }) {
  const s = await requireSession();
  const sp = await searchParams;
  const [orgs, methods] = await Promise.all([userOrgs(s.user.id), signInMethods(s.ctx)]);
  // Inside the app, Google sign-in is hidden (Google blocks it in embedded web views).
  const available = await signInProviders();
  const linked = OAUTH_PROVIDERS.find((p) => p === sp.linked);
  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <PageHeader title="Account" back={{ href: "/app/more", label: "More" }} subtitle={`${s.user.email} · ${ROLE_LABEL[s.role] ?? s.role} at ${s.org.name}`} className="mb-0 sm:mb-0" />
      <Card>
        <CardHeader title="Your name" description="Shown on documents you prepare and in project activity." />
        <CardBody><NameForm name={s.user.name} /></CardBody>
      </Card>
      <Card>
        <CardHeader title="Appearance" />
        <CardBody><ThemeToggle /></CardBody>
      </Card>
      {orgs.length > 1 && (
        <Card>
          <CardHeader title="Organization" description="You belong to more than one organization." />
          <CardBody><OrgSwitcher current={s.org.id} orgs={orgs.map((o) => ({ id: o.id, name: o.name, role: ROLE_LABEL[o.role] ?? o.role }))} /></CardBody>
        </Card>
      )}
      <Card>
        <CardHeader title="Sign-in methods" description="Ways you can sign in to this account." />
        <CardBody>
          {linked && <p role="status" className="mb-4 rounded-xl border border-border bg-surface-2 px-4 py-3 text-sm text-text">{PROVIDER_LABEL[linked]} is now connected. You can use “Continue with {PROVIDER_LABEL[linked]}” to sign in.</p>}
          {sp.oauth_error && <div className="-mt-5 mb-4"><OAuthErrorBanner code={sp.oauth_error} provider={sp.provider} /></div>}
          <SignInMethodsList hasPassword={methods.hasPassword} identities={methods.identities.map((i) => ({ id: i.id, provider: i.provider, email: i.email }))} available={available} />
        </CardBody>
      </Card>
      {methods.hasPassword ? (
        <Card>
          <CardHeader title="Change password" description="You'll stay signed in here; other devices will be signed out." />
          <CardBody><PasswordForm /></CardBody>
        </Card>
      ) : (
        <Card>
          <CardHeader title="Set a password" description="Optional. Lets you sign in with your email and password as well as Apple or Google. For your security, this only works within 15 minutes of signing in with Apple or Google." />
          <CardBody><SetPasswordForm /></CardBody>
        </Card>
      )}
      <LogoutButton />
      <Card>
        <CardHeader title="Delete account" description="Permanently delete your account and sign out everywhere. Companies where you're the only member are deleted with it." />
        <CardBody>
          <LinkButton href="/app/more/account/delete" variant="secondary" size="lg" className="w-full text-danger sm:w-auto" data-testid="delete-account-link">
            <Trash2 className="size-5" /> Delete account…
          </LinkButton>
        </CardBody>
      </Card>
    </div>
  );
}
