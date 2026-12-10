import { Info, Lock } from "lucide-react";
import { PageHeader } from "@/components/ui";
import { requirePermission } from "@/server/auth/session";
import { ROLE_RANK } from "@/lib/contracts/domain";
import { getAiSettings, draftingUsage } from "@/server/services/ai-drafting";
import { AiDraftingForm } from "@/components/settings/ai-drafting-form";
import { AiSpendMeter } from "@/components/settings/ai-spend-meter";

export const metadata = { title: "AI drafting" };

export default async function AiSettingsPage() {
  const ctx = (await requirePermission("org.view")).ctx;
  const [s, usage] = await Promise.all([getAiSettings(ctx), draftingUsage(ctx)]);
  const isAdmin = ROLE_RANK[ctx.role] >= ROLE_RANK.admin;
  const installOff = !s.status.globalEnabled || !s.status.providerConfigured;
  return (
    <div className="mx-auto max-w-2xl space-y-5">
      <PageHeader title="AI drafting" back={{ href: "/app/more", label: "More" }} subtitle="Turn voice notes, typed notes and photos into draft scope items you review and approve." />
      {!isAdmin && (
        <p className="flex items-center gap-2 rounded-xl border border-border bg-surface-2 px-4 py-3 text-sm text-muted">
          <Lock className="size-4 shrink-0" /> Only owners and admins can change AI settings.
        </p>
      )}
      {installOff && (
        <div role="note" className="flex gap-3 rounded-2xl border border-info/30 bg-info-soft px-4 py-3 text-[15px] text-info" data-testid="ai-install-off">
          <Info className="mt-0.5 size-5 shrink-0" />
          <p>
            Paid AI is not set up on this installation yet, so drafting uses the free built-in engine whatever you choose here. Your choice is saved and takes effect once AI is
            enabled.
          </p>
        </div>
      )}
      <AiDraftingForm
        canEdit={isAdmin}
        enabled={s.enabled}
        capUsd={s.orgCapMicros === null ? "" : (s.orgCapMicros / 1_000_000).toFixed(2)}
        maxCapUsd={(s.maxCapMicros / 1_000_000).toFixed(2)}
        planCapUsd={(s.status.planCapMicros / 1_000_000).toFixed(2)}
        notice={s.status.notice}
        mode={s.status.mode}
      />
      <AiSpendMeter runs={usage.runs} aiRuns={usage.aiRuns} spentMicros={usage.spentMicros} capMicros={usage.capMicros} />
    </div>
  );
}
