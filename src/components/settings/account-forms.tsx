"use client";
import { ROLE_META, isRole } from "@/lib/contracts/domain";
import { useActionState, useState, useTransition } from "react";
import { Check, KeyRound } from "lucide-react";
import { Button, Field, FormError, Input, Select } from "@/components/ui";
import { changePasswordAction, setPasswordAction, switchOrgAction, unlinkIdentityAction, updateNameAction } from "@/app/app/more/account/actions";
import { AppleLogo, GoogleLogo } from "@/components/brand/provider-logos";
import { oauthStartHref, providerButtonClass } from "@/components/auth/oauth-buttons";
import { OAUTH_PROVIDER_LABEL, type OAuthUiProvider } from "@/lib/oauth-messages";

export function NameForm({ name }: { name: string }) {
  const [state, act, pending] = useActionState(updateNameAction, null);
  return (
    <form action={act} className="space-y-3">
      <FormError message={state && !state.ok ? state.error : null} />
      <div className="flex gap-2">
        <Input name="name" defaultValue={name} required maxLength={120} autoComplete="name" aria-label="Your name" />
        <Button type="submit" size="lg" disabled={pending}>{pending ? "Saving…" : "Save"}</Button>
      </div>
      {state?.ok && !pending && <p className="inline-flex items-center gap-1 text-sm text-success"><Check className="size-4" /> Saved</p>}
    </form>
  );
}

export function PasswordForm() {
  const [state, act, pending] = useActionState(changePasswordAction, null);
  const fe = state && !state.ok ? state.fieldErrors : undefined;
  return (
    <form action={act} className="space-y-4" key={state?.ok ? "done" : "form"}>
      <FormError message={state && !state.ok ? state.error : null} />
      {state?.ok && <p className="inline-flex items-center gap-1 text-sm text-success"><Check className="size-4" /> Password changed. Other sessions were signed out.</p>}
      <Field label="Current password" htmlFor="pw-cur" error={fe?.current}><Input id="pw-cur" name="current" type="password" autoComplete="current-password" required /></Field>
      <Field label="New password" htmlFor="pw-new" hint="At least 10 characters." error={fe?.next}><Input id="pw-new" name="next" type="password" autoComplete="new-password" minLength={10} required /></Field>
      <Field label="Confirm new password" htmlFor="pw-conf" error={fe?.confirm}><Input id="pw-conf" name="confirm" type="password" autoComplete="new-password" minLength={10} required /></Field>
      <Button type="submit" size="lg" disabled={pending}>{pending ? "Updating…" : "Change password"}</Button>
    </form>
  );
}

export function OrgSwitcher({ current, orgs }: { current: string; orgs: { id: string; name: string; role: string }[] }) {
  const [value, setValue] = useState(current);
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="space-y-3">
      <FormError message={error} />
      <div className="flex gap-2">
        <Select value={value} onChange={(e) => setValue(e.target.value)} aria-label="Organization">
          {orgs.map((o) => <option key={o.id} value={o.id}>{o.name} ({isRole(o.role) ? ROLE_META[o.role].label : o.role})</option>)}
        </Select>
        <Button size="lg" variant="secondary" disabled={pending || value === current}
          onClick={() => start(async () => { const r = await switchOrgAction(value); if (r && !r.ok) setError(r.error); })}>
          {pending ? "Switching…" : "Switch"}
        </Button>
      </div>
    </div>
  );
}

/** First password for accounts created with Sign in with Apple/Google. */
export function SetPasswordForm() {
  const [state, act, pending] = useActionState(setPasswordAction, null);
  const fe = state && !state.ok ? state.fieldErrors : undefined;
  if (state?.ok) return <p className="inline-flex items-center gap-1 text-sm text-success"><Check className="size-4" /> Password set. You can now also sign in with your email and password.</p>;
  return (
    <form action={act} className="space-y-4">
      <FormError message={state && !state.ok ? state.error : null} />
      <Field label="New password" htmlFor="pw-set" hint="At least 10 characters." error={fe?.next}><Input id="pw-set" name="next" type="password" autoComplete="new-password" minLength={10} required /></Field>
      <Field label="Confirm password" htmlFor="pw-set-conf" error={fe?.confirm}><Input id="pw-set-conf" name="confirm" type="password" autoComplete="new-password" minLength={10} required /></Field>
      <Button type="submit" size="lg" disabled={pending}>{pending ? "Saving…" : "Set password"}</Button>
    </form>
  );
}

export interface LinkedIdentity { id: string; provider: OAuthUiProvider; email: string | null }

const ProviderIcon = ({ p }: { p: OAuthUiProvider }) => (
  <span className="flex size-10 shrink-0 items-center justify-center rounded-xl border border-border bg-surface-2 text-text">
    {p === "apple" ? <AppleLogo className="size-5 -mt-0.5" /> : <GoogleLogo className="size-5" />}
  </span>
);

function UnlinkButton({ id, label, disabled }: { id: string; label: string; disabled: boolean }) {
  const [state, act, pending] = useActionState(unlinkIdentityAction, null);
  return (
    <form action={act} className="shrink-0 text-right">
      <input type="hidden" name="id" value={id} />
      <Button type="submit" variant="secondary" size="md" disabled={pending || disabled} aria-label={`Disconnect ${label}`}>{pending ? "Disconnecting…" : "Disconnect"}</Button>
      {state && !state.ok && <p role="alert" className="mt-1 max-w-52 text-xs text-danger">{state.error}</p>}
    </form>
  );
}

/** Password + linked Apple/Google accounts. The last remaining method can't be removed. */
export function SignInMethodsList({ hasPassword, identities, available }: { hasPassword: boolean; identities: LinkedIdentity[]; available: OAuthUiProvider[] }) {
  const total = identities.length + (hasPassword ? 1 : 0);
  const rows = (["apple", "google"] as const).filter((p) => available.includes(p) || identities.some((i) => i.provider === p));
  return (
    <ul className="divide-y divide-border">
      <li className="flex min-h-16 items-center gap-3 py-3 first:pt-0">
        <span className="flex size-10 shrink-0 items-center justify-center rounded-xl border border-border bg-surface-2 text-muted"><KeyRound className="size-5" /></span>
        <div className="min-w-0 flex-1">
          <p className="font-medium text-text">Email &amp; password</p>
          <p className="text-sm text-muted">{hasPassword ? "Set" : "Not set — add one below to sign in without Apple or Google."}</p>
        </div>
      </li>
      {rows.map((p) => {
        const linked = identities.filter((i) => i.provider === p);
        const label = OAUTH_PROVIDER_LABEL[p];
        if (!linked.length) {
          return (
            <li key={p} className="flex min-h-16 items-center gap-3 py-3 last:pb-0">
              <ProviderIcon p={p} />
              <div className="min-w-0 flex-1"><p className="font-medium text-text">{label}</p><p className="text-sm text-muted">Not connected</p></div>
              {available.includes(p) && <a href={oauthStartHref(p, { link: true })} className={providerButtonClass(p, "compact") + " h-11 flex-none px-4 text-[15px]"}>Connect</a>}
            </li>
          );
        }
        return linked.map((i) => (
          <li key={i.id} className="flex min-h-16 items-center gap-3 py-3 last:pb-0">
            <ProviderIcon p={p} />
            <div className="min-w-0 flex-1">
              <p className="font-medium text-text">{label} <span className="ml-1 inline-flex items-center gap-0.5 text-xs font-medium text-success"><Check className="size-3.5" />Connected</span></p>
              <p className="truncate text-sm text-muted">{i.email ?? "Email hidden"}</p>
            </div>
            <UnlinkButton id={i.id} label={label} disabled={total <= 1} />
          </li>
        ));
      })}
      {total <= 1 && identities.length > 0 && <li className="pt-3 text-sm text-muted">This is your only way to sign in, so it can&apos;t be disconnected. Set a password or connect another account first.</li>}
    </ul>
  );
}
