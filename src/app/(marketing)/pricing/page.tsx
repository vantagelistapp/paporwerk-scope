import Link from "next/link";
import type { Metadata } from "next";
import { connection } from "next/server";
import { resolveBillingConfig } from "@/server/billing/core";
import { Check, Info, Minus } from "lucide-react";
import { buttonClass } from "@/components/ui/button";
import { cn } from "@/components/ui/cn";
import { PLANS, PLAN_IDS, type PlanLimits } from "@/lib/plans";
import { dec, formatMoney } from "@/lib/calc/decimal";
import { Container, MSection, PageIntro } from "@/components/marketing/primitives";
import { FinalCta } from "@/components/marketing/cta";
import { pageMeta } from "@/components/marketing/seo";

export const metadata: Metadata = pageMeta(
  "/pricing",
  "Pricing",
  "Free, Solo, Pro and Business plans for PAPORWERK Scope, with limits you can see and hard monthly caps on AI spending.",
);

const FEATURE_LABELS: Record<keyof PlanLimits["features"], string> = {
  voiceProcessing: "Voice capture & processing",
  photoDocumentation: "Photo documentation",
  brandedDocuments: "Branded documents",
  changeOrders: "Change orders",
  documentSharing: "Customer share links & acknowledgments",
  clientSignatures: "Client e-signatures on approved documents",
  advancedTemplates: "Advanced trade templates",
  orgTemplates: "Organization templates",
  permissions: "Roles & permissions",
  invoicing: "Estimates, invoices & payment tracking",
  onlinePayments: "Online invoice payments (your own Stripe account)",
  accountingSync: "QuickBooks Online sync (invoices & payments)",
  reports: "Business reports: win rate, job value, cash & crew activity",
};

const RECOMMENDED = "pro";

function price(p: PlanLimits) {
  return p.priceMonthlyUsd === 0 ? "$0" : formatMoney(String(p.priceMonthlyUsd)).replace(/\.00$/, "");
}
function spendCap(p: PlanLimits) {
  if (p.aiSpendMicrosMonthly <= 0) return "No paid AI processing";
  return `${formatMoney(dec(p.aiSpendMicrosMonthly).div(1_000_000))} / month hard cap`;
}
function n(v: number | null, unit: string) {
  return v === null ? `Unlimited ${unit}` : `${v.toLocaleString("en-US")} ${unit}`;
}

const PRICING_FAQ = [
  { q: "What counts as a processing run?", a: "One automated task on your content: transcribing a recording, extracting scope items from a transcript, or suggesting a photo description. Capturing, editing, pricing, generating PDFs and sharing are not processing runs and are not metered." },
  { q: "What happens when I reach my monthly processing limit?", a: "Automated processing pauses until the start of your next monthly period. You can keep capturing, add and edit items manually, and issue documents. Nothing is deleted, and you are never charged overage." },
  { q: "What is the AI spending cap?", a: "Where a paid AI provider is enabled, each plan has a fixed monthly ceiling on provider spend. When it is reached, paid processing stops for the rest of the period — it cannot run up a surprise bill. The Free plan uses only non-paid processing." },
  { q: "Is AI processing required?", a: "No. Scope works with built-in speech recognition (where your browser supports it) and a rules-based extractor. Paid AI providers, where enabled, improve accuracy on long or messy recordings." },
  { q: "Can I change plans or cancel?", a: "Yes. You can move between plans at any time. If you move to a plan with lower limits, nothing is deleted: existing projects remain readable and exportable, and limits only apply to new work." },
];
const FAQ_BILLING_OFF = { q: "When will billing start?", a: "Not yet. During early access paid plans are not billed. Before billing begins, we will announce final prices in advance and you will choose whether to continue on a paid plan." };
const FAQ_BILLING_ON = { q: "How do payments work?", a: "Paid plans are billed monthly by card through Stripe. Owners and admins can upgrade, change card, download invoices or cancel from Settings → Plan & usage. If a payment fails, you keep your plan for a 7-day grace period while you update your card." };

export default async function PricingPage() {
  // Rendered per request so the billing notice matches the live BILLING_ENABLED setting.
  await connection();
  const billingOn = resolveBillingConfig(process.env).enabled;
  const faq = [...PRICING_FAQ.slice(0, 4), billingOn ? FAQ_BILLING_ON : FAQ_BILLING_OFF, ...PRICING_FAQ.slice(4)];
  return (
    <>
      <PageIntro eyebrow="Pricing" title="Simple monthly plans, with limits you can see">
        <p>Start free and upgrade when Scope is saving you real hours.</p>
      </PageIntro>

      {!billingOn && <Container className="pt-10">
        <p role="note" className="flex items-start gap-3 rounded-2xl border border-warning/30 bg-warning-soft p-4 text-[15px] text-text">
          <Info className="mt-0.5 size-5 shrink-0 text-warning" aria-hidden />
          <span><strong className="font-semibold">Early access:</strong> paid plans are not yet billed — prices are provisional and may change.</span>
        </p>
      </Container>}

      <Container className="py-10 sm:py-14">
        <ul className="grid gap-5 md:grid-cols-2 xl:grid-cols-4">
          {PLAN_IDS.map((id) => {
            const p = PLANS[id];
            const rec = id === RECOMMENDED;
            return (
              <li key={id} className={cn("flex flex-col rounded-2xl border bg-surface p-6", rec ? "border-brand shadow-pop" : "border-border shadow-card")}>
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-lg font-semibold">{p.name}</h2>
                  {rec ? <span className="rounded-full bg-brand-soft px-2.5 py-0.5 text-xs font-semibold text-brand">Most complete</span> : null}
                </div>
                <p className="mt-1 text-sm text-muted">{p.tagline}</p>
                <p className="mt-5">
                  <span className="text-4xl font-semibold tracking-tight tabular">{price(p)}</span>
                  <span className="text-sm text-muted"> / month</span>
                </p>
                <p className="mt-1 text-xs text-muted">{p.priceMonthlyUsd === 0 ? "No card required" : billingOn ? "Billed monthly · cancel anytime" : "Provisional · not yet billed"}</p>
                <ul className="mt-6 flex-1 space-y-2.5 text-[15px]">
                  {p.highlights.map((h) => (
                    <li key={h} className="flex gap-2.5"><Check className="mt-0.5 size-4 shrink-0 text-success" aria-hidden />{h}</li>
                  ))}
                </ul>
                <Link href="/register" className={buttonClass(rec ? "primary" : "secondary", "lg", "mt-8 w-full")}>
                  {p.priceMonthlyUsd === 0 ? "Start free" : `Start with ${p.name}`}
                </Link>
              </li>
            );
          })}
        </ul>
      </Container>

      <MSection id="compare" tone="surface" eyebrow="Compare" title="Plan limits & features">
        <div className="overflow-x-auto rounded-2xl border border-border">
          <table className="w-full min-w-[640px] border-collapse text-left text-[15px]">
            <caption className="sr-only">Comparison of plan limits and features</caption>
            <thead className="bg-surface-2">
              <tr>
                <th scope="col" className="px-4 py-3 font-semibold">&nbsp;<span className="sr-only">Feature</span></th>
                {PLAN_IDS.map((id) => <th key={id} scope="col" className="px-4 py-3 font-semibold">{PLANS[id].name}</th>)}
              </tr>
            </thead>
            <tbody className="divide-y divide-border bg-bg">
              <Row label="Monthly price">{PLAN_IDS.map((id) => price(PLANS[id]))}</Row>
              <Row label="Active projects">{PLAN_IDS.map((id) => n(PLANS[id].activeProjects, ""))}</Row>
              <Row label="Processing runs / month">{PLAN_IDS.map((id) => PLANS[id].aiOpsMonthly.toLocaleString("en-US"))}</Row>
              <Row label="AI provider spending cap">{PLAN_IDS.map((id) => spendCap(PLANS[id]))}</Row>
              <Row label="Team members">{PLAN_IDS.map((id) => String(PLANS[id].members))}</Row>
              {(Object.keys(FEATURE_LABELS) as (keyof PlanLimits["features"])[]).map((k) => (
                <Row key={k} label={FEATURE_LABELS[k]}>
                  {PLAN_IDS.map((id) => PLANS[id].features[k])}
                </Row>
              ))}
            </tbody>
          </table>
        </div>
      </MSection>

      <MSection id="pricing-faq" eyebrow="Usage & limits" title="Pricing questions">
        <dl className="grid gap-x-12 gap-y-8 md:grid-cols-2">
          {faq.map((f) => (
            <div key={f.q}>
              <dt className="font-semibold">{f.q}</dt>
              <dd className="mt-2 leading-relaxed text-muted">{f.a}</dd>
            </div>
          ))}
        </dl>
      </MSection>

      <FinalCta />
    </>
  );
}

function Row({ label, children }: { label: string; children: (string | boolean)[] }) {
  return (
    <tr>
      <th scope="row" className="px-4 py-3 font-medium text-text">{label}</th>
      {children.map((v, i) => (
        <td key={i} className="px-4 py-3 text-muted tabular">
          {typeof v === "boolean" ? (
            v ? <><Check className="size-4 text-success" aria-hidden /><span className="sr-only">Included</span></> : <><Minus className="size-4 text-subtle" aria-hidden /><span className="sr-only">Not included</span></>
          ) : (
            v.trim()
          )}
        </td>
      ))}
    </tr>
  );
}
