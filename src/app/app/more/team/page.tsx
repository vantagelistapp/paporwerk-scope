import Link from "next/link";
import { Lock } from "lucide-react";
import { PageHeader } from "@/components/ui";
import { requireCtx } from "@/server/auth/session";
import { teamOverview } from "@/server/services/team";
import { planFor } from "@/lib/plans";
import { ROLE_META } from "@/lib/contracts/domain";
import { TeamManager } from "@/components/settings/team-manager";
import { WebPurchaseOnly } from "@/components/shell/store-gate";

export const metadata = { title: "Team" };

export default async function TeamPage() {
  const ctx = await requireCtx();
  const t = await teamOverview(ctx);
  const now = new Date().getTime();
  const plan = planFor(ctx.plan);
  return (
    <div className="mx-auto max-w-2xl">
      <PageHeader title="Team" back={{ href: "/app/more", label: "More" }} subtitle={`${t.planName} plan · you're ${ROLE_META[ctx.role]?.label ?? ctx.role}`} />
      {!t.canManage && (
        <p className="mb-5 flex gap-2 rounded-xl border border-border bg-surface-2 px-4 py-3 text-sm text-muted">
          <Lock className="mt-0.5 size-4 shrink-0" />
          <span>
            {!plan.features.permissions
              ? <><WebPurchaseOnly inline native="Team roles aren't included in your company's current plan.">Team access with roles is part of the Business plan. <Link href="/app/more/plan" className="font-medium text-brand underline underline-offset-2">Compare plans</Link></WebPurchaseOnly>{t.canTidy ? " You can still remove people, revoke invites, lower roles and create password reset links." : ""}</>
              : "Only owners and admins can manage the team."}
          </span>
        </p>
      )}
      <TeamManager
        members={t.members.map((m) => ({ id: m.id, name: m.name, email: m.email, role: m.role, isSelf: m.userId === ctx.userId }))}
        invites={t.invites.map((i) => ({ id: i.id, email: i.email, role: i.role, daysLeft: Math.max(1, Math.ceil((i.expiresAt.getTime() - now) / 864e5)), invitedByName: i.invitedByName }))}
        canManage={t.canManage}
        canTidy={t.canTidy}
        actorIsOwner={ctx.role === "owner"}
        ownerCount={t.owners}
        seatLimit={t.limit}
      />
    </div>
  );
}
