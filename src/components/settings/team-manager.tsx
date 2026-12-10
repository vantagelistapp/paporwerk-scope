"use client";
import { useState, useSyncExternalStore, useTransition } from "react";
import { Check, Clock, Copy, KeyRound, Link2, Mail, RotateCw, Share2, ShieldCheck, UserPlus, X } from "lucide-react";
import { Badge, Button, Field, FormError, Input, Select } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import { ROLE_META, ROLE_RANK, isRole, type Role } from "@/lib/contracts/domain";
import { Avatar } from "@/components/team/avatar";
import { Sheet } from "@/components/projects/sheet";
import {
  changeRoleAction, createInviteAction, createResetLinkAction, removeMemberAction, resendInviteAction, revokeInviteAction, type InviteLink, type ResetLink,
} from "@/app/app/more/team/actions";

type M = { id: string; name: string; email: string; role: string; isSelf: boolean };
type I = { id: string; email: string; role: string; daysLeft: number; invitedByName: string | null };

const ORDER: Role[] = ["owner", "admin", "member", "field_tech", "viewer"];
const label = (r: string) => (isRole(r) ? ROLE_META[r].label : r);
const tone = (r: string) => (r === "owner" ? "brand" : r === "field_tech" ? "accent" : "neutral") as "brand" | "accent" | "neutral";
const noopSubscribe = () => () => {};

export function TeamManager({ members, invites, canManage, canTidy = canManage, actorIsOwner, ownerCount, seatLimit }: {
  members: M[]; invites: I[]; canManage: boolean; actorIsOwner: boolean; ownerCount: number; seatLimit: number;
  /** Admin+ on any plan: remove, revoke invites, lower roles, reset links (canManage adds invite/promote). */
  canTidy?: boolean;
}) {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null);
  const [inviteOpen, setInviteOpen] = useState(false);
  const [link, setLink] = useState<InviteLink | null>(null);
  const [resetLink, setResetLink] = useState<ResetLink | null>(null);
  const grantable = ORDER.filter((r) => r !== "owner" || actorIsOwner);
  const used = members.length + invites.length;
  const seatsLeft = Math.max(0, seatLimit - used);

  const run = (fn: () => Promise<{ ok: boolean; error?: string }>) => start(async () => {
    setError(null);
    const r = await fn();
    if (!r.ok) setError(r.error ?? "Something went wrong");
    setConfirmRemove(null);
  });

  return (
    <div className="space-y-6">
      {/* Seats */}
      <section className="rounded-2xl border border-border bg-surface p-4 shadow-card">
        <div className="flex items-baseline justify-between gap-3">
          <h2 className="text-[15px] font-semibold">Seats</h2>
          <span className="tabular text-sm text-muted">{used} of {seatLimit} used</span>
        </div>
        <div className="mt-2 h-2 overflow-hidden rounded-full bg-surface-2" role="meter" aria-valuemin={0} aria-valuemax={seatLimit} aria-valuenow={used} aria-label="Seats used">
          <div className={cn("h-full rounded-full", seatsLeft === 0 ? "bg-warning" : "bg-brand")} style={{ width: `${Math.min(100, (used / Math.max(1, seatLimit)) * 100)}%` }} />
        </div>
        <p className="mt-2 text-sm text-muted">
          {members.length} member{members.length === 1 ? "" : "s"}{invites.length ? ` · ${invites.length} pending invite${invites.length === 1 ? "" : "s"} (they hold a seat until accepted or revoked)` : ""}.
        </p>
        {canManage && (
          <Button size="lg" className="mt-4 w-full" disabled={seatsLeft === 0} onClick={() => { setLink(null); setInviteOpen(true); }}>
            <UserPlus className="size-5" /> {seatsLeft === 0 ? "All seats in use" : "Invite a teammate"}
          </Button>
        )}
      </section>

      <FormError message={error} />

      {/* Members */}
      <section>
        <h2 className="mb-2 px-1 text-xs font-semibold tracking-[0.12em] text-muted uppercase">Members</h2>
        <ul className="divide-y divide-border rounded-2xl border border-border bg-surface shadow-card">
          {members.map((m) => {
            const lastOwner = m.role === "owner" && ownerCount <= 1;
            const editable = canTidy && !(m.role === "owner" && !actorIsOwner);
            // Without the plan feature only demotions are allowed (current role + lower ones).
            const roleOptions = (m.role === "owner" ? ORDER : grantable).filter((r) => canManage || !isRole(m.role) || ROLE_RANK[r] <= ROLE_RANK[m.role]);
            return (
              <li key={m.id} className="px-4 py-3">
                <div className="flex items-center gap-3">
                  <Avatar name={m.name} />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[15px] font-medium">{m.name}{m.isSelf && <span className="text-muted"> (you)</span>}</div>
                    <div className="truncate text-sm text-muted">{m.email}</div>
                  </div>
                  {!editable || lastOwner ? <Badge tone={tone(m.role)}>{label(m.role)}</Badge> : null}
                </div>
                {editable && (
                  <div className="mt-3 flex flex-wrap items-center gap-2 pl-[3.25rem]">
                    {lastOwner ? (
                      <p className="text-sm text-muted">The only owner can&apos;t be changed or removed. Make someone else an owner first.</p>
                    ) : (
                      <>
                        <Select aria-label={`Role for ${m.name}`} value={m.role} disabled={pending} className="h-11 w-40"
                          onChange={(e) => { const role = e.target.value; run(() => changeRoleAction(m.id, role)); }}>
                          {roleOptions.map((r) => <option key={r} value={r}>{ROLE_META[r].label}</option>)}
                        </Select>
                        {!m.isSelf && (
                          <Button size="md" variant="ghost" disabled={pending} onClick={() => start(async () => {
                            setError(null);
                            const r = await createResetLinkAction(m.id);
                            if (!r.ok) setError(r.error);
                            else setResetLink(r.data);
                          })}><KeyRound className="size-4" /> Reset link</Button>
                        )}
                        {confirmRemove === m.id ? (
                          <>
                            <Button size="md" variant="danger" disabled={pending} onClick={() => run(() => removeMemberAction(m.id))}>{m.isSelf ? "Leave team" : "Remove"}</Button>
                            <Button size="md" variant="ghost" onClick={() => setConfirmRemove(null)}>Cancel</Button>
                          </>
                        ) : (
                          <Button size="md" variant="ghost" onClick={() => setConfirmRemove(m.id)}>{m.isSelf ? "Leave" : "Remove"}</Button>
                        )}
                      </>
                    )}
                  </div>
                )}
                {confirmRemove === m.id && <p className="mt-2 pl-[3.25rem] text-sm text-muted">They&apos;ll be signed out of this team right away and taken off every project crew.</p>}
              </li>
            );
          })}
        </ul>
      </section>

      {/* Pending invitations */}
      {canTidy && invites.length > 0 && (
        <section>
          <h2 className="mb-2 px-1 text-xs font-semibold tracking-[0.12em] text-muted uppercase">Pending invitations</h2>
          <ul className="divide-y divide-border rounded-2xl border border-border bg-surface shadow-card">
            {invites.map((i) => (
              <li key={i.id} className="px-4 py-3">
                <div className="flex items-center gap-3">
                  <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-surface-2 text-muted"><Mail className="size-5" /></span>
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[15px] font-medium">{i.email}</div>
                    <div className="flex items-center gap-1 truncate text-sm text-muted"><Clock className="size-3.5" /> Expires in {i.daysLeft} day{i.daysLeft === 1 ? "" : "s"}</div>
                  </div>
                  <Badge tone={tone(i.role)}>{label(i.role)}</Badge>
                </div>
                <div className="mt-3 flex flex-wrap gap-2 pl-[3.25rem]">
                  {canManage && <Button size="md" variant="secondary" disabled={pending} onClick={() => start(async () => {
                    setError(null);
                    const r = await resendInviteAction(i.id);
                    if (!r.ok) setError(r.error);
                    else { setLink(r.data); setInviteOpen(true); }
                  })}><RotateCw className="size-4" /> New link</Button>}
                  <Button size="md" variant="ghost" disabled={pending} onClick={() => run(() => revokeInviteAction(i.id))}><X className="size-4" /> Revoke</Button>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* Roles explained */}
      <section>
        <h2 className="mb-2 px-1 text-xs font-semibold tracking-[0.12em] text-muted uppercase">What each role can do</h2>
        <ul className="divide-y divide-border rounded-2xl border border-border bg-surface shadow-card">
          {ORDER.map((r) => (
            <li key={r} className="flex gap-3 px-4 py-3">
              <ShieldCheck className={cn("mt-0.5 size-5 shrink-0", r === "field_tech" ? "text-accent" : "text-brand")} />
              <div>
                <p className="text-[15px] font-medium">{ROLE_META[r].label}</p>
                <p className="text-sm text-muted">{ROLE_META[r].description}</p>
              </div>
            </li>
          ))}
        </ul>
      </section>

      <ResetLinkSheet link={resetLink} onClose={() => setResetLink(null)} />
      <InviteSheet open={inviteOpen} onClose={() => setInviteOpen(false)} grantable={grantable.filter((r) => r !== "owner")} link={link} onLink={setLink} />
    </div>
  );
}

function ResetLinkSheet({ link, onClose }: { link: ResetLink | null; onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const canShare = useSyncExternalStore(noopSubscribe, () => typeof navigator.share === "function", () => false);
  const close = () => { setCopied(false); setError(null); onClose(); };
  return (
    <Sheet open={!!link} onClose={close} title="Password reset link">
      {link ? (
        <div className="space-y-4">
          <p className="text-sm text-muted">
            Send this link to <span className="font-medium text-text">{link.email}</span> yourself (text, chat or email). It lets them choose a new password,
            works once, expires in 1 hour and signs them out everywhere. We don&apos;t email it for you. Anyone with the link can set the password — share it only with them.
          </p>
          <div className="flex items-center gap-2 rounded-xl border border-border bg-surface-2 px-3 py-3">
            <Link2 className="size-4 shrink-0 text-muted" />
            <input readOnly value={link.url} aria-label="Reset link" onFocus={(e) => e.currentTarget.select()} className="min-w-0 flex-1 bg-transparent font-mono text-[13px] text-text outline-none" />
          </div>
          <FormError message={error} />
          <div className="grid gap-2 sm:grid-cols-2">
            {canShare && <Button size="lg" onClick={async () => { try { await navigator.share({ title: "Reset your PAPORWERK Scope password", url: link.url }); } catch { /* dismissed */ } }}><Share2 className="size-5" /> Share…</Button>}
            <Button size="lg" variant={canShare ? "secondary" : "primary"} onClick={async () => {
              try { await navigator.clipboard.writeText(link.url); setCopied(true); } catch { setError("Couldn't copy. Press and hold the link to copy it."); }
            }}>{copied ? <><Check className="size-5" /> Copied</> : <><Copy className="size-5" /> Copy link</>}</Button>
          </div>
          <Button size="lg" variant="ghost" className="w-full" onClick={close}>Done</Button>
        </div>
      ) : null}
    </Sheet>
  );
}

function InviteSheet({ open, onClose, grantable, link, onLink }: { open: boolean; onClose: () => void; grantable: Role[]; link: InviteLink | null; onLink: (l: InviteLink) => void }) {
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<Role>("field_tech");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const [copied, setCopied] = useState(false);
  // Native share sheet where the browser has one (iOS/Android); server render assumes none.
  const canShare = useSyncExternalStore(noopSubscribe, () => typeof navigator.share === "function", () => false);

  const close = () => { setEmail(""); setError(null); setCopied(false); onClose(); };
  const copy = async () => {
    if (!link) return;
    try { await navigator.clipboard.writeText(link.url); setCopied(true); } catch { setError("Couldn't copy. Press and hold the link to copy it."); }
  };
  const share = async () => {
    if (!link) return;
    try {
      await navigator.share({ title: "Join our team on PAPORWERK Scope", text: `You're invited to join our team as ${label(link.role)}. This link works once and expires in 7 days.`, url: link.url });
    } catch { /* dismissed */ }
  };

  return (
    <Sheet open={open} onClose={close} title={link ? "Share the invite link" : "Invite a teammate"}>
      {link ? (
        <div className="space-y-4">
          <p className="text-sm text-muted">
            Send this link to <span className="font-medium text-text">{link.email}</span> by text, email or any app. It works once, expires in 7 days,
            and makes them <span className="font-medium text-text">{label(link.role)}</span>. We don&apos;t email it for you.
          </p>
          <div className="flex items-center gap-2 rounded-xl border border-border bg-surface-2 px-3 py-3">
            <Link2 className="size-4 shrink-0 text-muted" />
            <input readOnly value={link.url} aria-label="Invite link" onFocus={(e) => e.currentTarget.select()} className="min-w-0 flex-1 bg-transparent font-mono text-[13px] text-text outline-none" />
          </div>
          <FormError message={error} />
          <div className="grid gap-2 sm:grid-cols-2">
            {canShare && <Button size="lg" onClick={share}><Share2 className="size-5" /> Share…</Button>}
            <Button size="lg" variant={canShare ? "secondary" : "primary"} onClick={copy}>{copied ? <><Check className="size-5" /> Copied</> : <><Copy className="size-5" /> Copy link</>}</Button>
          </div>
          <Button size="lg" variant="ghost" className="w-full" onClick={close}>Done</Button>
        </div>
      ) : (
        <form className="space-y-4" onSubmit={(e) => {
          e.preventDefault();
          start(async () => {
            setError(null);
            const r = await createInviteAction(email, role);
            if (!r.ok) setError(r.error);
            else onLink(r.data);
          });
        }}>
          <FormError message={error} />
          <Field label="Their email" htmlFor="inv-email" hint="They'll use it to sign up, or sign in if they already have an account.">
            <Input id="inv-email" type="email" inputMode="email" autoComplete="off" required maxLength={200} value={email} onChange={(e) => setEmail(e.target.value)} />
          </Field>
          <fieldset>
            <legend className="mb-2 text-sm font-medium">Role</legend>
            <div className="space-y-2">
              {grantable.map((r) => (
                <label key={r} className={cn("flex min-h-14 cursor-pointer items-start gap-3 rounded-xl border px-3.5 py-3", role === r ? "border-brand bg-brand-soft/40" : "border-border bg-surface hover:bg-surface-2")}>
                  <input type="radio" name="role" value={r} checked={role === r} onChange={() => setRole(r)} className="mt-1 size-5 shrink-0 accent-[var(--brand)]" />
                  <span>
                    <span className="block text-[15px] font-medium">{ROLE_META[r].label}</span>
                    <span className="block text-sm text-muted">{ROLE_META[r].description}</span>
                  </span>
                </label>
              ))}
            </div>
          </fieldset>
          <Button type="submit" size="lg" className="w-full" disabled={pending}>{pending ? "Creating link…" : "Create invite link"}</Button>
        </form>
      )}
    </Sheet>
  );
}
