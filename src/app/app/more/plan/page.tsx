import Link from "next/link";
import { Check, Info, Minus } from "lucide-react";
import { Badge, Card, CardBody, CardHeader, PageHeader, Section } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import { requireCtx } from "@/server/auth/session";
import { usageThisMonth } from "@/server/ai/metering";
import { projectLimitStatus } from "@/server/services/projects";
import { listMembers } from "@/server/services/team";
import { PLANS, PLAN_IDS, planFor, type PlanLimits } from "@/lib/plans";
import { UsageMeter } from "@/components/settings/usage-meter";
import { AiSpendMeter } from "@/components/settings/ai-spend-meter";
import { draftingUsage } from "@/server/services/ai-drafting";

export const metadata = { title: "Plan & usage" };

const FEATURE_ROWS: { key: keyof PlanLimits["features"]; label: string }[] = [
  { key: "voiceProcessing", label: "Voice notes & processing" },
  { key: "photoDocumentation", label: "Photo documentation" },
  { key: "brandedDocuments", label: "Branded documents" },
  { key: "changeOrders", label: "Change orders" },
  { key: "documentSharing", label: "Customer share links" },
  { key: "clientSignatures", label: "Client e-signatures" },
  { key: "advancedTemplates", label: "Advanced templates" },
  { key: "orgTemplates", label: "Organization templates" },
  { key: "permissions", label: "Team roles & permissions" },
];

export default async function PlanPage() {
  const ctx = await requireCtx();
  const plan = planFor(ctx.plan);
  const [usage, lim, members, drafting] = await Promise.all([usageThisMonth(ctx.orgId), projectLimitStatus(ctx), listMembers(ctx), draftingUsage(ctx)]);
  return (
    <div className="mx-auto max-w-4xl">
      <PageHeader title="Plan & usage" back={{ href: "/app/more", label: "More" }} />

      <div role="note" className="mb-6 flex gap-3 rounded-2xl border border-info/30 bg-info-soft px-4 py-3 text-[15px] text-info">
        <Info className="mt-0.5 size-5 shrink-0" />
        <p>
          Billing is not active yet, so there is nothing to pay and no card on file. To change plans, <Link href="/support" className="font-semibold underline underline-offset-2">contact support</Link> and
          we&apos;ll switch your organization manually.
        </p>
      </div>

      <div className="grid gap-4 md:grid-cols-3">
        <Card className="md:col-span-1">
          <CardHeader title="Current plan" />
          <CardBody>
            <div className="text-2xl font-semibold">{plan.name}</div>
            <p className="text-sm text-muted">{plan.tagline}</p>
            <p className="mt-2 text-sm text-muted">Listed at ${plan.priceMonthlyUsd}/month once billing launches.</p>
          </CardBody>
        </Card>
        <Card className="md:col-span-2">
          <CardHeader title="Processing this month" description="Transcription, scope extraction and photo-description runs." />
          <CardBody><UsageMeter used={usage.ops} limit={plan.aiOpsMonthly} planName={plan.name} /></CardBody>
        </Card>
        <Card>
          <CardBody>
            <div className="text-sm text-muted">Active projects</div>
            <div className="tabular text-2xl font-semibold">{lim.active}<span className="text-base font-normal text-muted"> / {lim.limit ?? "unlimited"}</span></div>
          </CardBody>
        </Card>
        <Card>
          <CardBody>
            <div className="text-sm text-muted">Team members</div>
            <div className="tabular text-2xl font-semibold">{members.length}<span className="text-base font-normal text-muted"> / {plan.members}</span></div>
          </CardBody>
        </Card>
      </div>

      <div className="mt-4">
        <AiSpendMeter runs={drafting.runs} aiRuns={drafting.aiRuns} spentMicros={drafting.spentMicros} capMicros={drafting.capMicros} />
        <p className="mt-2 px-1 text-sm text-muted">
          AI drafting settings and your monthly cap: <Link href="/app/more/ai" className="font-semibold text-brand underline-offset-2 hover:underline">More → AI drafting</Link>
        </p>
      </div>

      <Section title="Compare plans" className="mt-8">
        <div className="overflow-x-auto rounded-2xl border border-border bg-surface shadow-card">
          <table className="w-full min-w-[640px] text-left text-sm">
            <thead>
              <tr className="border-b border-border">
                <th className="px-4 py-3 font-medium text-muted" scope="col"><span className="sr-only">Feature</span></th>
                {PLAN_IDS.map((id) => (
                  <th key={id} scope="col" className={cn("px-4 py-3", id === plan.id && "bg-brand-soft")}>
                    <div className="flex items-center gap-2 text-[15px] font-semibold">{PLANS[id].name}{id === plan.id && <Badge tone="brand">Current</Badge>}</div>
                    <div className="font-normal text-muted">${PLANS[id].priceMonthlyUsd}/mo</div>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              <Row label="Active projects" cells={PLAN_IDS.map((id) => PLANS[id].activeProjects ?? "Unlimited")} current={plan.id} />
              <Row label="Processing runs / month" cells={PLAN_IDS.map((id) => PLANS[id].aiOpsMonthly.toLocaleString("en-US"))} current={plan.id} />
              <Row label="Team members" cells={PLAN_IDS.map((id) => PLANS[id].members)} current={plan.id} />
              {FEATURE_ROWS.map((f) => (
                <Row key={f.key} label={f.label} current={plan.id}
                  cells={PLAN_IDS.map((id) => PLANS[id].features[f.key] ? <Check key={id} className="size-5 text-success" aria-label="Included" /> : <Minus key={id} className="size-5 text-subtle" aria-label="Not included" />)} />
              ))}
            </tbody>
          </table>
        </div>
        <p className="mt-3 text-sm text-muted">Plans and limits are provisional and may change before billing launches.</p>
      </Section>
    </div>
  );
}

function Row({ label, cells, current }: { label: string; cells: React.ReactNode[]; current: string }) {
  return (
    <tr>
      <th scope="row" className="px-4 py-3 font-medium">{label}</th>
      {cells.map((c, i) => <td key={i} className={cn("tabular px-4 py-3", PLAN_IDS[i] === current && "bg-brand-soft/60")}>{c}</td>)}
    </tr>
  );
}
