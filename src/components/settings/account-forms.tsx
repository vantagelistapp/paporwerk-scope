"use client";
import { useActionState, useState, useTransition } from "react";
import { Check } from "lucide-react";
import { Button, Field, FormError, Input, Select } from "@/components/ui";
import { changePasswordAction, switchOrgAction, updateNameAction } from "@/app/app/more/account/actions";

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
          {orgs.map((o) => <option key={o.id} value={o.id}>{o.name} ({o.role})</option>)}
        </Select>
        <Button size="lg" variant="secondary" disabled={pending || value === current}
          onClick={() => start(async () => { const r = await switchOrgAction(value); if (r && !r.ok) setError(r.error); })}>
          {pending ? "Switching…" : "Switch"}
        </Button>
      </div>
    </div>
  );
}
