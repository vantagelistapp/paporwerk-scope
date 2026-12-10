"use client";
import { useActionState, useEffect, useState, type ReactNode } from "react";
import { AlertTriangle, Building2, Loader2, LogOut, Trash2, UserRoundCheck } from "lucide-react";
import { Badge, Button, Card, CardBody, CardHeader, Field, FormError, Input, Select } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import { ROLE_META, isRole } from "@/lib/contracts/domain";
import { companyNameMatches, isDeleteConfirmation, type OrgDeletionOutcome } from "@/lib/account-deletion";
import { deleteAccountAction, transferOwnershipAction } from "@/app/app/more/account/delete/actions";
import { logoutAction } from "@/app/(auth)/actions";

export interface ImpactOrg {
  orgId: string;
  name: string;
  role: string;
  memberCount: number;
  outcome: OrgDeletionOutcome;
  otherMembers: { membershipId: string; name: string; email: string; role: string }[];
  counts: { projects: number; photos: number; recordings: number; documents: number; invoices: number } | null;
  hasSubscription: boolean;
}

const roleLabel = (r: string) => (isRole(r) ? ROLE_META[r].label : r);
const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

const OUTCOME: Record<OrgDeletionOutcome, { label: string; tone: "danger" | "neutral" | "warning" }> = {
  delete_company: { label: "Deleted with your account", tone: "danger" },
  leave: { label: "You'll leave", tone: "neutral" },
  blocked: { label: "Action needed", tone: "warning" },
};

/**
 * The whole "Delete account" flow: what happens to each company (with "make someone else the owner"
 * or "delete the company too" for companies where the person is the only owner), the server-rendered
 * deleted / kept explanation (`info`), then re-authentication and the typed confirmation.
 */
export function DeleteAccountFlow({ orgs, hasPassword, recentSignIn, confirmWord, info }: { orgs: ImpactOrg[]; hasPassword: boolean; recentSignIn: boolean; confirmWord: string; info: ReactNode }) {
  // Blocked companies the person chose to delete too → typed company name.
  const [deleteToo, setDeleteToo] = useState<Record<string, string | undefined>>({});
  const [typed, setTyped] = useState("");
  const [password, setPassword] = useState("");
  const [state, act, pending] = useActionState(deleteAccountAction, null);

  const blocked = orgs.filter((o) => o.outcome === "blocked");
  const unresolved = blocked.filter((o) => deleteToo[o.orgId] === undefined || !companyNameMatches(deleteToo[o.orgId], o.name));
  const canReauth = hasPassword ? password.length > 0 : recentSignIn;
  const ready = unresolved.length === 0 && isDeleteConfirmation(typed) && canReauth;

  // Deleted: clear this device (offline drafts, push registration), then the public confirmation page.
  useEffect(() => {
    if (!state?.ok) return;
    const target = `/account-deletion?deleted=${state.data.deletedCompanies > 0 ? "company" : "1"}`;
    void (async () => {
      try {
        const [{ discardMine }, { clearDeviceUserData }, { forgetPushOnThisDevice }] = await Promise.all([import("@/lib/offline/queue"), import("@/lib/offline/device-data"), import("@/lib/push/client")]);
        await discardMine().catch(() => 0);
        await clearDeviceUserData().catch(() => undefined);
        await forgetPushOnThisDevice().catch(() => undefined);
      } catch {
        /* storage unavailable */
      }
      // Full page load: nothing of the deleted session stays in memory.
      window.location.replace(new URL(target, window.location.origin).href);
    })();
  }, [state]);

  return (
    <>
      <section className="space-y-3" aria-labelledby="orgs-title">
        <h2 id="orgs-title" className="px-1 text-xs font-semibold tracking-[0.12em] text-muted uppercase">Your companies</h2>
        {orgs.map((o) => (
          <OrgCard key={o.orgId} org={o} deleteToo={deleteToo[o.orgId]} onDeleteToo={(v) => setDeleteToo((d) => ({ ...d, [o.orgId]: v }))} />
        ))}
      </section>

      {info}

      <Card className="border-danger/40">
        <CardHeader title="Confirm" description={hasPassword ? "Enter your password and type the word below." : "Type the word below to confirm."} />
        <CardBody>
          <form action={act} className="space-y-4" data-testid="delete-account-form">
            <FormError message={state && !state.ok ? state.error : null} />
            {Object.entries(deleteToo).map(([orgId, name]) =>
              name === undefined ? null : (
                <span key={orgId} hidden>
                  <input type="hidden" name="deleteOrg" value={orgId} />
                  <input type="hidden" name={`confirmName:${orgId}`} value={name} />
                </span>
              ),
            )}
            {hasPassword ? (
              <Field label="Your password" htmlFor="del-pw">
                <Input id="del-pw" name="password" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
              </Field>
            ) : recentSignIn ? (
              <p className="rounded-xl bg-surface-2 px-4 py-3 text-sm text-muted">You signed in a few minutes ago, so no password is needed.</p>
            ) : (
              <div className="space-y-3 rounded-xl border border-warning/40 bg-warning-soft px-4 py-3 text-[15px] text-text" data-testid="reauth-needed">
                <p>For your security, deleting an account that signs in with Apple or Google needs a fresh sign-in. Sign out, sign in again, then come back here within 15 minutes.</p>
                <Button type="button" variant="secondary" onClick={() => void logoutAction()}>
                  <LogOut className="size-4" /> Sign out
                </Button>
              </div>
            )}
            <Field label={<>Type <span className="font-mono font-semibold">{confirmWord}</span> to confirm</>} htmlFor="del-confirm">
              <Input id="del-confirm" name="confirm" autoComplete="off" autoCapitalize="characters" spellCheck={false} value={typed} onChange={(e) => setTyped(e.target.value)} required />
            </Field>
            {unresolved.length > 0 && (
              <p className="flex gap-2 text-sm text-warning" data-testid="blocked-hint">
                <AlertTriangle className="mt-0.5 size-4 shrink-0" />
                <span>First choose what happens to {unresolved.map((o) => `“${o.name}”`).join(", ")} above.</span>
              </p>
            )}
            <Button type="submit" variant="danger" size="lg" className="w-full" disabled={!ready || pending || !!state?.ok} data-testid="delete-account-submit">
              {pending || state?.ok ? <Loader2 className="size-5 animate-spin" /> : <Trash2 className="size-5" />} Delete my account
            </Button>
          </form>
        </CardBody>
      </Card>
    </>
  );
}

function OrgCard({ org: o, deleteToo, onDeleteToo }: { org: ImpactOrg; deleteToo: string | undefined; onDeleteToo: (v: string | undefined) => void }) {
  const meta = OUTCOME[o.outcome];
  const chosenDelete = deleteToo !== undefined;
  return (
    <Card data-testid={`org-impact-${o.outcome}`}>
      <CardBody className="space-y-3">
        <div className="flex items-start gap-3">
          <span className="flex size-11 shrink-0 items-center justify-center rounded-xl bg-surface-2 text-muted"><Building2 className="size-5" /></span>
          <div className="min-w-0 flex-1">
            <p className="truncate text-[16px] font-semibold">{o.name}</p>
            <p className="text-sm text-muted">{roleLabel(o.role)} · {plural(o.memberCount, "member")}</p>
            <Badge tone={chosenDelete ? "danger" : meta.tone} className="mt-1.5">{chosenDelete ? "Deleted with your account" : meta.label}</Badge>
          </div>
        </div>
        {o.outcome === "delete_company" && o.counts && (
          <p className="text-[15px] text-muted">
            You&apos;re its only member, so the company and everything in it is deleted:{" "}
            <span className="text-text">
              {plural(o.counts.projects, "project")}, {plural(o.counts.photos, "photo")}, {plural(o.counts.recordings, "voice note")}, {plural(o.counts.documents, "document")} and{" "}
              {plural(o.counts.invoices, "invoice")}
            </span>
            . Client links to its documents and invoices stop working.{o.hasSubscription ? " Its subscription is cancelled." : ""}
          </p>
        )}
        {o.outcome === "leave" && <p className="text-[15px] text-muted">You&apos;re removed from the team. {o.name} keeps its projects, documents and invoices.</p>}
        {o.outcome === "blocked" && <BlockedChoices org={o} deleteToo={deleteToo} onDeleteToo={onDeleteToo} />}
      </CardBody>
    </Card>
  );
}

function BlockedChoices({ org: o, deleteToo, onDeleteToo }: { org: ImpactOrg; deleteToo: string | undefined; onDeleteToo: (v: string | undefined) => void }) {
  const [state, act, pending] = useActionState(transferOwnershipAction, null);
  const others = o.memberCount - 1;
  const chosenDelete = deleteToo !== undefined;
  return (
    <div className="space-y-3">
      <p className="text-[15px] text-muted">
        You&apos;re the only owner and {plural(others, "other person", "other people")} {others === 1 ? "works" : "work"} here. Choose one:
      </p>
      <form action={act} className={cn("space-y-3 rounded-xl border border-border p-3.5", chosenDelete && "opacity-50")}>
        <p className="flex items-center gap-2 text-[15px] font-medium"><UserRoundCheck className="size-4 text-brand" /> Make someone else the owner</p>
        <input type="hidden" name="orgId" value={o.orgId} />
        <Select name="membershipId" aria-label={`New owner of ${o.name}`} disabled={chosenDelete} required defaultValue="">
          <option value="" disabled>Choose a team member</option>
          {o.otherMembers.map((m) => <option key={m.membershipId} value={m.membershipId}>{m.name} · {roleLabel(m.role)}</option>)}
        </Select>
        <p className="text-sm text-muted">They become the owner and you become an admin. The company and its data stay; you leave when your account is deleted.</p>
        <FormError message={state && !state.ok ? state.error : null} />
        <Button type="submit" variant="secondary" className="w-full sm:w-auto" disabled={pending || chosenDelete}>
          {pending ? <Loader2 className="size-4 animate-spin" /> : null} Make owner
        </Button>
      </form>
      <div className={cn("space-y-3 rounded-xl border p-3.5", chosenDelete ? "border-danger/50 bg-danger-soft/40" : "border-border")}>
        <label className="flex min-h-11 cursor-pointer items-center gap-3 text-[15px] font-medium">
          <input type="checkbox" className="size-5 accent-[var(--danger)]" checked={chosenDelete} onChange={(e) => onDeleteToo(e.target.checked ? "" : undefined)} />
          Delete {o.name} and all its data too
        </label>
        {chosenDelete && (
          <>
            <p className="text-sm text-muted">Everyone else in the company loses access, and its projects, photos, documents and invoices are deleted.</p>
            <Field label="Type the company name" htmlFor={`cn-${o.orgId}`}>
              <Input id={`cn-${o.orgId}`} autoComplete="off" value={deleteToo} onChange={(e) => onDeleteToo(e.target.value)} placeholder={o.name} />
            </Field>
          </>
        )}
      </div>
    </div>
  );
}
