import Link from "next/link";
import type { Metadata } from "next";
import { ArrowRight, Camera, Check, ClipboardList, FileCheck2, FileText, Footprints, Hammer, ListChecks, Mic, Receipt, Search } from "lucide-react";
import { buttonClass } from "@/components/ui/button";
import { PLANS, PLAN_IDS } from "@/lib/plans";
import { Container, Eyebrow, FictionalLabel, MSection } from "@/components/marketing/primitives";
import { CaptureScreen, PhoneFrame, TraceCard } from "@/components/marketing/product-mocks";
import { AUDIENCES, FAQS, MODES, PRINCIPLES } from "@/components/marketing/content";
import { EXAMPLES } from "@/components/marketing/examples";
import { DocumentPage } from "@/components/marketing/document-page";
import { FinalCta } from "@/components/marketing/cta";
import { pageMeta } from "@/components/marketing/seo";
import { formatMoney } from "@/lib/calc/decimal";

export const metadata: Metadata = {
  ...pageMeta(
    "/about",
    "Field documentation for contractors and property teams",
    "Walk the job, speak what you see, take photos — and leave with a traceable scope of work, condition report or punch list as a branded PDF. Not a CRM.",
  ),
  title: { absolute: "PAPORWERK Scope — Walk the job. Document the work. Produce the report." },
};

const MODE_ICONS = { quick_scope: Search, walkthrough: Footprints, condition_report: ClipboardList, project_documentation: Camera, change_order: Receipt, punch_list: ListChecks } as const;

const TEASER_FAQ = ["Is PAPORWERK Scope a CRM", "Will the AI make things up", "Can I use Scope for a home inspection", "What happens if I hit"];

const STEPS = [
  { n: "01", title: "Walk", Icon: Mic, body: "Talk through what you see, room by room. Snap photos and call out measurements as you go. Works one-handed on a phone." },
  { n: "02", title: "Document", Icon: Hammer, body: "Your words become separate work items with trade, location and quantity. Anything uncertain is flagged — never guessed." },
  { n: "03", title: "Report", Icon: FileText, body: "Review, adjust, optionally price, then issue a branded PDF or a revocable customer link. You approve before anything is sent." },
];

export default function HomePage() {
  const featured = EXAMPLES[0];
  return (
    <>
      {/* Hero */}
      <section aria-labelledby="hero-title" className="overflow-hidden">
        <Container className="grid items-center gap-14 pt-14 pb-16 sm:pt-20 lg:grid-cols-[1.1fr_1fr] lg:gap-10 lg:pt-24 lg:pb-24">
          <div>
            <Eyebrow>Field intelligence & documentation</Eyebrow>
            <h1 id="hero-title" className="mt-4 text-[40px] leading-[1.05] font-semibold tracking-tight text-balance text-text sm:text-6xl">
              Walk the job.<br />Document the work.<br /><span className="text-brand">Produce the report.</span>
            </h1>
            <p className="mt-6 max-w-xl text-lg leading-relaxed text-pretty text-muted">
              Speak what you see, take photos, call out measurements. PAPORWERK Scope turns a site visit into a traceable scope of work, condition report or punch list — before you&apos;re back in the truck.
            </p>
            <div className="mt-8 flex flex-col gap-3 sm:flex-row">
              <Link href="/register" className={buttonClass("primary", "xl")}>Start free</Link>
              <Link href="/examples" className={buttonClass("secondary", "xl")}>See example reports</Link>
            </div>
            <ul className="mt-8 flex flex-wrap gap-x-6 gap-y-2 text-sm text-muted">
              {["No card required", "Phone & desktop", "Not a CRM — just the documentation"].map((t) => (
                <li key={t} className="inline-flex items-center gap-1.5"><Check className="size-4 text-success" aria-hidden />{t}</li>
              ))}
            </ul>
          </div>
          <div className="relative">
            <PhoneFrame label="Product illustration: a phone recording a bathroom walkthrough. The live transcript highlights phrases, which appear below as separate scope items with quantities, source timestamps, and flags on an approximate and a missing measurement.">
              <CaptureScreen />
            </PhoneFrame>
            <p className="mt-4 text-center text-xs text-muted">Illustration with fictional data</p>
          </div>
        </Container>
      </section>

      {/* How it works */}
      <MSection id="how" tone="surface" eyebrow="How it works" title="Three steps from site visit to sendable document" intro="No forms to fill in on a ladder. Capture first, structure second, review last.">
        <ol className="grid gap-5 md:grid-cols-3">
          {STEPS.map(({ n, title, Icon, body }) => (
            <li key={n} className="rounded-2xl border border-border bg-bg p-6">
              <div className="flex items-center justify-between">
                <span className="flex size-11 items-center justify-center rounded-xl bg-brand-soft text-brand"><Icon className="size-5" aria-hidden /></span>
                <span className="font-mono text-sm text-muted">{n}</span>
              </div>
              <h3 className="mt-5 text-xl font-semibold tracking-tight">{title}</h3>
              <p className="mt-2 leading-relaxed text-muted">{body}</p>
            </li>
          ))}
        </ol>
      </MSection>

      {/* Modes */}
      <MSection id="modes" eyebrow="Six capture modes" title="One workflow, shaped to the job in front of you" intro="Each mode sets sensible defaults for what you capture and which document you produce.">
        <ul className="grid gap-px overflow-hidden rounded-2xl border border-border bg-border sm:grid-cols-2 lg:grid-cols-3">
          {MODES.map((m) => {
            const Icon = MODE_ICONS[m.mode];
            return (
              <li key={m.mode} className="bg-surface p-6">
                <Icon className="size-5 text-brand" aria-hidden />
                <h3 className="mt-4 text-lg font-semibold">{m.name}</h3>
                <p className="mt-1.5 text-[15px] leading-relaxed text-muted">{m.summary}</p>
                <p className="mt-4 inline-flex items-center gap-1.5 text-sm font-medium text-text"><FileCheck2 className="size-4 text-muted" aria-hidden />{m.output}</p>
              </li>
            );
          })}
        </ul>
      </MSection>

      {/* Trust */}
      <MSection id="trust" tone="surface" eyebrow="Traceability & trust" title="Every line can show where it came from">
        <div className="grid items-start gap-12 lg:grid-cols-2">
          <ul className="space-y-8">
            {PRINCIPLES.map((p) => (
              <li key={p.title} className="flex gap-4">
                <span className="mt-1 flex size-7 shrink-0 items-center justify-center rounded-full bg-success-soft text-success"><Check className="size-4" aria-hidden /></span>
                <div>
                  <h3 className="text-lg font-semibold">{p.title}</h3>
                  <p className="mt-1 leading-relaxed text-muted">{p.body}</p>
                </div>
              </li>
            ))}
          </ul>
          <div className="lg:sticky lg:top-24">
            <TraceCard />
            <p className="mt-3 text-center text-xs text-muted">Illustration with fictional data</p>
          </div>
        </div>
      </MSection>

      {/* Audience */}
      <MSection id="who" eyebrow="Who it's for" title="For the people who walk properties for a living" intro="If your work starts with looking at something and ends with writing it up, Scope removes the writing-up.">
        <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {AUDIENCES.map((a) => (
            <li key={a.name} className="rounded-2xl border border-border bg-surface p-5">
              <h3 className="font-semibold">{a.name}</h3>
              <p className="mt-1.5 text-[15px] leading-relaxed text-muted">{a.line}</p>
            </li>
          ))}
        </ul>
      </MSection>

      {/* Example teaser */}
      <MSection id="example" tone="surface" eyebrow="Example output" title="What your customer actually receives" intro="A clean, branded document with quantities, flags, photo references and a revision ID. Rendered here from fictional data.">
        <div className="relative">
          <div className="max-h-[560px] overflow-hidden [mask-image:linear-gradient(to_bottom,black_75%,transparent)]">
            <DocumentPage report={featured} level={3} />
          </div>
          <div className="mt-6 flex flex-col items-center gap-3 sm:flex-row sm:justify-center">
            <Link href={`/examples/${featured.slug}`} className={buttonClass("primary", "lg")}>Open the full example <ArrowRight className="size-4" aria-hidden /></Link>
            <Link href="/examples" className={buttonClass("ghost", "lg")}>All examples</Link>
          </div>
          <div className="mt-4 flex justify-center"><FictionalLabel /></div>
        </div>
      </MSection>

      {/* Pricing teaser */}
      <MSection id="pricing" eyebrow="Pricing" title="Start free. Upgrade when it earns its keep." intro="Early access: paid plans are not yet billed — prices are provisional and may change.">
        <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {PLAN_IDS.map((id) => {
            const p = PLANS[id];
            return (
              <li key={id} className="rounded-2xl border border-border bg-surface p-5">
                <h3 className="font-semibold">{p.name}</h3>
                <p className="mt-2 text-3xl font-semibold tracking-tight tabular">
                  {p.priceMonthlyUsd === 0 ? "$0" : formatMoney(String(p.priceMonthlyUsd)).replace(/\.00$/, "")}
                  <span className="text-sm font-normal text-muted"> / month</span>
                </p>
                <p className="mt-1 text-sm text-muted">{p.tagline}</p>
              </li>
            );
          })}
        </ul>
        <Link href="/pricing" className="mt-6 inline-flex min-h-11 items-center gap-1.5 font-medium text-brand hover:underline">Compare plans <ArrowRight className="size-4" aria-hidden /></Link>
      </MSection>

      {/* FAQ teaser */}
      <MSection id="faq" tone="surface" eyebrow="Questions" title="Straight answers">
        <div className="grid gap-x-12 gap-y-8 md:grid-cols-2">
          {FAQS.flatMap((g) => g.items).filter((f) => TEASER_FAQ.some((t) => f.q.startsWith(t))).map((f) => (
            <div key={f.q}>
              <h3 className="font-semibold">{f.q}</h3>
              <p className="mt-2 leading-relaxed text-muted">{f.a}</p>
            </div>
          ))}
        </div>
        <Link href="/faq" className="mt-8 inline-flex min-h-11 items-center gap-1.5 font-medium text-brand hover:underline">Read the full FAQ <ArrowRight className="size-4" aria-hidden /></Link>
      </MSection>

      <FinalCta />
    </>
  );
}
