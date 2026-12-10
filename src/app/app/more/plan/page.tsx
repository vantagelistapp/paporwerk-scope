import Link from "next/link";
import { AlertTriangle, Check, CheckCircle2, Info, Minus, XCircle } from "lucide-react";
import { Badge, Card, CardBody, CardHeader, PageHeader, Section } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import { requirePermission } from "@/server/auth/session";
import { usageThisMonth } from "@/server/ai/metering";
import { projectLimitStatus } from "@/server/services/projects";
import { listMembers } from "@/server/services/team";
import { PLANS, PLAN_IDS, planFor, type PlanLimits } from "@/lib/plans";
import { UsageMeter } from "@/components/settings/usage-meter";
import { AiSpendMeter } from "@/components/settings/ai-spend-meter";
import { draftingUsage } from "@/server/services/ai-drafting";
import { billingOverview } from "@/server/billing";
import { ManageBillingButtons, UpgradeChooser } from "@/components/billing/billing-buttons";
import { purchaseUiAllowedForRequest } from "@/server/native/request";
import { STORE_PLAN_NOTE } from "@/lib/store-policy";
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
  { key: "invoicing", label: "Estimates & invoices" },
  { key: "onlinePayments", label: "Online invoice payments" },
  { key: "accountingSync", label: "QuickBooks Online sync" },
  { key: "reports", label: "Business reports" },
];

const STATUS: Record<string, { label: string; tone: "success" | "info" | "warning" | "danger" | "neutral" }> = {
  active: { label: "Active", tone: "success" },
  trialing: { label: "Trial", tone: "info" },
  past_due: { label: "Past due", tone: "warning" },
  unpaid: { label: "Unpaid", tone: "danger" },
  canceled: { label: "Canceled", tone: "neutral" },
  incomplete: { label: "Awaiting payment", tone: "warning" },
  incomplete_expired: { label: "Checkout expired", tone: "neutral" },
  paused: { label: "Paused", tone: "neutral" },
};
const fmtDate = (d: Date) => d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });

export default async function PlanPage({ searchParams }: { searchParams: Promise<{ checkout?: string }> }) {
  const ctx = (await requirePermission("org.view")).ctx;
  const sp = await searchParams;
  const plan = planFor(ctx.plan);
  const [usage, lim, members, drafting, billing, purchaseUi] = await Promise.all([usageThisMonth(ctx.orgId), projectLimitStatus(ctx), listMembers(ctx), draftingUsage(ctx), billingOverview(ctx), purchaseUiAllowedForRequest()]);
  const managed = billing.planSource === "subscription" && !!billing.status;
  const status = managed ? STATUS[billing.status!] ?? { label: billing.status!, tone: "neutral" as const } : null;
  const subPlan = billing.subscriptionPlan ? planFor(billing.subscriptionPlan) : plan;
  const overProjects = lim.limit !== null && lim.active > lim.limit;
  const overMembers = members.length > plan.members;
  const purchasable = billing.purchasable.map((p) => ({
    plan: p.plan, name: PLANS[p.plan].name, monthlyUsd: PLANS[p.plan].priceMonthlyUsd, tagline: PLANS[p.plan].tagline,
    monthly: p.monthly, annual: p.annual, highlights: PLANS[p.plan].highlights, current: p.plan === plan.id,
  }));
  return (
    <div className="mx-auto max-w-4xl">
      <PageHeader title="Plan & usage" back={{ href: "/app/more", label: "More" }} />

      {!purchaseUi && (
        <Notice tone="info" icon={<Info className="mt-0.5 size-5 shrink-0" />} testId="store-plan-note">
          {STORE_PLAN_NOTE}
        </Notice>
      )}

      {purchaseUi && sp.checkout === "success" && (
        <Notice tone="success" icon={<CheckCircle2 className="mt-0.5 size-5 shrink-0" />} testId="checkout-success">
          Thanks — Stripe has your checkout. Your plan changes here as soon as Stripe confirms the payment, usually within a few seconds. Refresh if it hasn&apos;t updated yet.
        </Notice>
      )}
      {purchaseUi && sp.checkout === "canceled" && (
        <Notice tone="info" icon={<XCircle className="mt-0.5 size-5 shrink-0" />}>Checkout was canceled. Nothing was charged.</Notice>
      )}

      {purchaseUi && !billing.enabled && !billing.requested && (
        <Notice tone="info" icon={<Info className="mt-0.5 size-5 shrink-0" />} testId="billing-off">
          <strong className="font-semibold">Billing isn&apos;t switched on yet.</strong> Nothing is charged and there&apos;s no card on file. You&apos;re on the {plan.name} plan
          {billing.planSource === "operator" && plan.id !== "free" ? " (complimentary)" : ""}. To change plans, <Link href="/support" className="font-semibold underline underline-offset-2">contact support</Link> and
          we&apos;ll switch your organization manually.
        </Notice>
      )}
      {purchaseUi && !billing.enabled && billing.requested && (
        <Notice tone="warning" icon={<AlertTriangle className="mt-0.5 size-5 shrink-0" />} testId="billing-setup">
          <strong className="font-semibold">Billing is being set up</strong>, so checkout isn&apos;t available yet. Nothing is charged.
          {billing.setupIssue ? <span className="mt-1 block text-sm">Setup issue (visible to owners and admins): {billing.setupIssue}. See docs/BILLING_SETUP.md.</span> : null}
        </Notice>
      )}

      {managed && (billing.status === "past_due" || billing.status === "unpaid") && billing.graceEndsAt && (
        <Notice tone="danger" icon={<AlertTriangle className="mt-0.5 size-5 shrink-0" />} testId="past-due">
          {!purchaseUi ? (
            <>Your company&apos;s subscription payment is overdue. {plan.id !== "free" ? <>{subPlan.name} features stay on until <strong className="font-semibold">{fmtDate(billing.graceEndsAt)}</strong>, then the company moves to Free.</> : "The company is on Free for now."} Nothing is deleted.</>
          ) : plan.id !== "free" ? (
            <>Your last payment didn&apos;t go through. Update your card by <strong className="font-semibold">{fmtDate(billing.graceEndsAt)}</strong> to keep {subPlan.name} features. After that your organization moves to Free — nothing is deleted.</>
          ) : (
            <>Your payment is overdue, so your organization is on Free for now. Update your card to restore {subPlan.name} — all your projects and documents are still here.</>
          )}
        </Notice>
      )}

      <Card className="mb-4">
        <CardHeader
          title="Current plan"
          action={
            <div className="flex flex-wrap justify-end gap-1.5">
              {billing.enabled && billing.mode === "test" ? <Badge tone="accent">Test mode</Badge> : null}
              {status ? <Badge tone={status.tone}>{status.label}</Badge> : billing.planSource === "operator" && plan.id !== "free" ? <Badge tone="brand">Complimentary</Badge> : null}
            </div>
          }
        />
        <CardBody className="space-y-4">
          <div>
            <div className="text-2xl font-semibold" data-testid="current-plan">{plan.name}</div>
            <p className="text-sm text-muted">{plan.tagline}</p>
            <p className="mt-2 text-[15px] text-muted" data-testid="renewal">
              {managed && billing.currentPeriodEnd && (billing.status === "active" || billing.status === "trialing" || billing.status === "past_due")
                ? billing.cancelAtPeriodEnd
                  ? <>Cancels on <strong className="font-semibold text-text">{fmtDate(billing.currentPeriodEnd)}</strong>. You keep {subPlan.name} until then, then move to Free.</>
                  : <>{billing.status === "trialing" ? "Trial ends" : billing.status === "past_due" ? "Current period ends" : "Renews"} on <strong className="font-semibold text-text">{fmtDate(billing.currentPeriodEnd)}</strong>{purchaseUi ? <> · ${subPlan.priceMonthlyUsd}/month{billing.interval === "year" ? " (billed annually)" : ""}</> : null}</>
                : managed && billing.status === "canceled"
                  ? "Your subscription has ended. Everything you created is still here."
                  : billing.planSource === "operator" && plan.id !== "free"
                    ? "Set up for you by PAPORWERK — there's nothing to pay."
                    : !purchaseUi
                      ? `Your company is on the ${plan.name} plan.`
                      : plan.priceMonthlyUsd === 0
                        ? "Free — no card required."
                        : billing.enabled ? `$${plan.priceMonthlyUsd}/month` : `Listed at $${plan.priceMonthlyUsd}/month once billing launches.`}
            </p>
          </div>
          {purchaseUi && billing.enabled && billing.canManage && billing.hasCustomer && <ManageBillingButtons />}
          {purchaseUi && billing.enabled && !billing.canManage && <p className="text-sm text-muted">Only owners and admins can change the plan or billing details.</p>}
        </CardBody>
      </Card>

      {(overProjects || overMembers) && (
        <Notice tone="warning" icon={<AlertTriangle className="mt-0.5 size-5 shrink-0" />} testId="over-limit">
          {overProjects ? `You have ${lim.active} active projects; ${plan.name} includes ${lim.limit}. ` : ""}
          {overMembers ? `You have ${members.length} team members; ${plan.name} includes ${plan.members}. ` : ""}
          Nothing has been removed — existing projects stay open and exportable. To start new ones, complete or archive some{billing.enabled && purchaseUi ? ", or upgrade" : ""}.
        </Notice>
      )}

      <div className="grid gap-4 grid-cols-2">
        <Card className="col-span-2">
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

      {purchaseUi && billing.enabled && billing.complimentary && (
        <Notice tone="info" icon={<Info className="mt-0.5 size-5 shrink-0" />} testId="complimentary">
          <strong className="font-semibold">Your plan is complimentary.</strong> There&apos;s nothing to buy here. If you&apos;d like to switch to a paid plan,{" "}
          <Link href="/support" className="font-semibold underline underline-offset-2">contact support</Link>.
        </Notice>
      )}

      {purchaseUi && billing.enabled && billing.canManage && !billing.hasLiveSubscription && !billing.complimentary && purchasable.length > 0 && (
        <Section title="Upgrade" className="mt-8">
          <UpgradeChooser plans={purchasable} trialDays={billing.trialDays} />
        </Section>
      )}

      {!purchaseUi ? (
        <Section title={`Included in ${plan.name}`} className="mt-8">
          <Card data-testid="plan-included">
            <ul className="divide-y divide-border">
              {FEATURE_ROWS.map((f) => (
                <li key={f.key} className="flex min-h-12 items-center justify-between gap-3 px-4 py-2.5 text-[15px]">
                  <span>{f.label}</span>
                  {plan.features[f.key] ? <Check className="size-5 shrink-0 text-success" aria-label="Included" /> : <Minus className="size-5 shrink-0 text-subtle" aria-label="Not included" />}
                </li>
              ))}
            </ul>
          </Card>
        </Section>
      ) : (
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
        <p className="mt-3 text-sm text-muted">{billing.enabled ? "Prices in USD. Moving to a smaller plan never deletes data; limits only apply to new work." : "Plans and limits are provisional and may change before billing launches."}</p>
      </Section>
      )}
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

const NOTICE_TONES = {
  info: "border-info/30 bg-info-soft text-info",
  success: "border-success/30 bg-success-soft text-success",
  warning: "border-warning/30 bg-warning-soft text-text",
  danger: "border-danger/30 bg-danger-soft text-danger",
} as const;
function Notice({ tone, icon, children, testId }: { tone: keyof typeof NOTICE_TONES; icon: React.ReactNode; children: React.ReactNode; testId?: string }) {
  return (
    <div role="note" data-testid={testId} className={cn("mb-4 flex gap-3 rounded-2xl border px-4 py-3 text-[15px]", NOTICE_TONES[tone])}>
      {icon}
      <div>{children}</div>
    </div>
  );
}
