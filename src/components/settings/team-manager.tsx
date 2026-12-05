"use client";
import { useActionState, useState, useTransition } from "react";
import { UserPlus } from "lucide-react";
import { Badge, Button, Field, FormError, Input, Select } from "@/components/ui";
import { addMemberAction, changeRoleAction, removeMemberAction } from "@/app/app/more/team/actions";

type M = { id: string; name: string; email: string; role: string; isSelf: boolean };
const ROLES = [
  { v: "owner", label: "Owner", desc: "Everything, including billing and owners" },
  { v: "admin", label: "Admin", desc: "Company settings and team" },
  { v: "member", label: "Member", desc: "Create and edit projects and documents" },
  { v: "viewer", label: "Viewer", desc: "Read-only" },
] as const;
const roleLabel = (r: string) => ROLES.find((x) => x.v === r)?.label ?? r;

export function TeamManager({ members, canManage, actorIsOwner, ownerCount, seatsLeft }: { members: M[]; canManage: boolean; actorIsOwner: boolean; ownerCount: number; seatsLeft: number }) {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null);
  const [state, act, adding] = useActionState(addMemberAction, null);
  const grantable = ROLES.filter((r) => r.v !== "owner" || actorIsOwner);

  const run = (fn: () => Promise<{ ok: boolean; error?: string }>) => start(async () => {
    setError(null);
    const r = await fn();
    if (!r.ok) setError(r.error ?? "Something went wrong");
    setConfirmRemove(null);
  });

  return (
    <div className="space-y-6">
      <FormError message={error} />
      <ul className="divide-y divide-border rounded-2xl border border-border bg-surface shadow-card">
        {members.map((m) => {
          const lockedOwner = m.role === "owner" && (!actorIsOwner || ownerCount <= 1);
          const editable = canManage && !lockedOwner;
          return (
            <li key={m.id} className="px-4 py-3">
              <div className="flex flex-wrap items-center gap-3">
                <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-brand-soft text-sm font-semibold text-brand" aria-hidden>
                  {m.name.trim().split(/\s+/).map((s) => s[0]).slice(0, 2).join("").toUpperCase()}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[15px] font-medium">{m.name}{m.isSelf && <span className="text-muted"> (you)</span>}</div>
                  <div className="truncate text-sm text-muted">{m.email}</div>
                </div>
                {editable ? (
                  <div className="flex items-center gap-2">
                    <Select aria-label={`Role for ${m.name}`} value={m.role} disabled={pending} className="h-11 w-32"
                      onChange={(e) => { const role = e.target.value; run(() => changeRoleAction(m.id, role)); }}>
                      {(m.role === "owner" ? ROLES : grantable).map((r) => <option key={r.v} value={r.v}>{r.label}</option>)}
                    </Select>
                    {confirmRemove === m.id ? (
                      <>
                        <Button size="md" variant="danger" disabled={pending} onClick={() => run(() => removeMemberAction(m.id))}>Remove</Button>
                        <Button size="md" variant="ghost" onClick={() => setConfirmRemove(null)}>Cancel</Button>
                      </>
                    ) : (
                      <Button size="md" variant="ghost" onClick={() => setConfirmRemove(m.id)}>{m.isSelf ? "Leave" : "Remove"}</Button>
                    )}
                  </div>
                ) : (
                  <Badge tone={m.role === "owner" ? "brand" : "neutral"}>{roleLabel(m.role)}</Badge>
                )}
              </div>
            </li>
          );
        })}
      </ul>

      {canManage && (
        <div className="rounded-2xl border border-border bg-surface p-4 shadow-card sm:p-5">
          <h2 className="flex items-center gap-2 font-semibold"><UserPlus className="size-5" /> Add a team member</h2>
          <p className="mt-0.5 text-sm text-muted">They need a PAPORWERK Scope account first. Invitation emails aren&apos;t available yet.</p>
          {seatsLeft === 0 ? (
            <p className="mt-3 text-sm text-warning">All seats on your plan are in use.</p>
          ) : (
            <form action={act} className="mt-4 space-y-4" key={state?.ok ? "added" : "form"}>
              <FormError message={state && !state.ok ? state.error : null} />
              {state?.ok && <p className="text-sm text-success">Member added.</p>}
              <Field label="Email" htmlFor="tm-email"><Input id="tm-email" name="email" type="email" inputMode="email" required maxLength={200} /></Field>
              <Field label="Role" htmlFor="tm-role" hint={ROLES.map((r) => `${r.label}: ${r.desc}`).join(" · ")}>
                <Select id="tm-role" name="role" defaultValue="member">
                  {grantable.map((r) => <option key={r.v} value={r.v}>{r.label}</option>)}
                </Select>
              </Field>
              <Button type="submit" size="lg" disabled={adding}>{adding ? "Adding…" : "Add member"}</Button>
            </form>
          )}
        </div>
      )}
    </div>
  );
}
