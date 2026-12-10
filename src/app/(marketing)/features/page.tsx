import Link from "next/link";
import type { Metadata } from "next";
import { Calculator, Camera, FileText, LayoutTemplate, ListTree, Mic, ShieldCheck, WifiOff } from "lucide-react";
import { Container, PageIntro } from "@/components/marketing/primitives";
import { CaptureScreen, PhoneFrame, TraceCard } from "@/components/marketing/product-mocks";
import { PhotoTile } from "@/components/marketing/document-page";
import { FinalCta } from "@/components/marketing/cta";
import { pageMeta } from "@/components/marketing/seo";

export const metadata: Metadata = pageMeta(
  "/features",
  "Features",
  "Voice capture, photo documentation, a traceable scope engine, deterministic pricing, branded PDFs, revocable customer links, trade templates and an installable app — in detail.",
);

type Area = { id: string; Icon: typeof Mic; title: string; lead: string; points: string[]; visual?: React.ReactNode };

const AREAS: Area[] = [
  {
    id: "voice",
    Icon: Mic,
    title: "Voice capture",
    lead: "Talk the way you already talk on site. Scope records, transcribes, and separates what you said into individual work items.",
    points: [
      "Record in short bursts or one continuous walkthrough; recordings are kept as originals.",
      "Transcription with timestamps, so every item can point back to the exact sentence.",
      "Automatic separation into work items with trade, location and action.",
      "Uncertain measurements (“about”, “roughly”, “I didn’t measure”) are flagged instead of filled in.",
      "Edit the transcript freely — the original text is always preserved alongside your edits.",
    ],
    visual: (
      <PhoneFrame label="Product illustration: live transcript with highlighted phrases becoming scope items" className="scale-95">
        <CaptureScreen />
      </PhoneFrame>
    ),
  },
  {
    id: "photos",
    Icon: Camera,
    title: "Photo documentation",
    lead: "Photos are evidence, so Scope treats them that way.",
    points: [
      "Capture straight from the phone camera or upload from your library.",
      "Mark up photos with arrows, circles, dimension lines, numbered pins and freehand notes — kept as a separate layer, never burned into the original.",
      "Tag photos as before, during, after or general, and pair them for before/after reports.",
      "Originals preserved byte-for-byte; AI-suggested captions are marked as suggestions until you confirm them.",
      "Link any photo to one or more scope items so it travels with them into documents.",
    ],
    visual: (
      <div aria-hidden className="grid grid-cols-2 gap-4 rounded-2xl border border-border bg-surface p-5 shadow-pop">
        <PhotoTile no={2} phase="Before" caption="Tub surround, cracked grout" />
        <PhotoTile no={7} phase="After" caption="New tile, grouted and sealed" />
        <p className="col-span-2 text-xs text-muted">Illustration: before/after pair. Example pages use neutral placeholders instead of photographs.</p>
      </div>
    ),
  },
  {
    id: "scope",
    Icon: ListTree,
    title: "Scope engine",
    lead: "Structured scope items you can trust, because you can check them.",
    points: [
      "Each item has a description, trade, area, category, quantity, unit and priority.",
      "Traceability: every generated item references its source — transcript span, photo, measurement or your own instruction.",
      "Items needing attention are flagged for review with a specific reason, not a vague warning.",
      "Organize by area, by trade, or by typical work sequence.",
      "Nothing reaches a document until you have reviewed it.",
    ],
    visual: <TraceCard />,
  },
  {
    id: "pricing",
    Icon: Calculator,
    title: "Measurements & pricing",
    lead: "Optional pricing with arithmetic you can audit.",
    points: [
      "Enter or speak measurements; area, linear and volume helpers with waste factors.",
      "Quantity status on every line: confirmed, approximate, needs verification, or missing.",
      "Unit prices, markups and tax computed with exact decimal arithmetic — never floating point, never AI.",
      "Unpriced or unmeasured lines are excluded from totals and called out, not silently zeroed.",
      "Leave pricing off entirely when you only need a scope or condition record.",
    ],
  },
  {
    id: "documents",
    Icon: FileText,
    title: "Documents & sharing",
    lead: "Professional output in the formats your customers and back office expect.",
    points: [
      "Scope of work, condition report, walkthrough report, punch list, change order, progress and before/after reports.",
      "Branded PDFs with your logo, company details and terms.",
      "Every issued document gets a revision ID; earlier revisions remain available.",
      "Revocable customer-view links: send a link, revoke it whenever you like.",
      "Customers can acknowledge a document; Scope records who, when and which revision. Acknowledgments are records of review, not e-signatures.",
      "CSV export of scope items and project data.",
    ],
  },
  {
    id: "templates",
    Icon: LayoutTemplate,
    title: "Trade templates",
    lead: "Consistent wording and units, without starting from a blank page.",
    points: [
      "Built-in templates for roofing, kitchen and bath, painting, flooring, drywall, restoration, plumbing, electrical, HVAC, exteriors, punch lists and more.",
      "Edit line-item wording, default units and categories to match your company's language.",
      "Organization-wide templates and roles on team plans.",
    ],
  },
  {
    id: "offline",
    Icon: WifiOff,
    title: "Installable app & offline capture",
    lead: "Built for basements, crawlspaces and rural sites.",
    points: [
      "Install to your home screen as a Progressive Web App on iOS, Android and desktop.",
      "Capture drafts are kept on the device and upload when you're back in coverage.",
      "Transcription and extraction run once uploaded; you'll see clearly what is still waiting.",
      "Light and dark themes, large touch targets, and one-handed capture controls.",
      "Full editing experience on desktop for review and pricing.",
    ],
  },
  {
    id: "security",
    Icon: ShieldCheck,
    title: "Security & privacy",
    lead: "Your jobs, your customers and your photos stay yours.",
    points: [
      "Tenant isolation: every record is scoped to your organization and checked on every request.",
      "Private media storage; photos and recordings are served only through short-lived signed links.",
      "Audit trail of significant actions: item edits, document issues, share-link creation and revocation, acknowledgments.",
      "Roles for owners, admins, members and read-only viewers.",
      "AI processing only when enabled, metered, and capped by a hard monthly spending limit.",
      "We do not sell your data. See the Privacy page for details.",
    ],
  },
];

export default function FeaturesPage() {
  return (
    <>
      <PageIntro eyebrow="Features" title="Everything between “I'm on site” and “here's your report”">
        <p>Scope is intentionally narrow: capture, structure, document. No scheduling, dispatch or invoicing — just the part of the job that usually eats your evening.</p>
      </PageIntro>

      <Container className="py-10">
        <nav aria-label="Feature areas">
          <ul className="flex flex-wrap gap-2">
            {AREAS.map((a) => (
              <li key={a.id}>
                <a href={`#${a.id}`} className="inline-flex h-10 items-center gap-2 rounded-full border border-border bg-surface px-4 text-sm font-medium text-text hover:bg-surface-2">
                  <a.Icon className="size-4 text-brand" aria-hidden />
                  {a.title}
                </a>
              </li>
            ))}
          </ul>
        </nav>
      </Container>

      {AREAS.map((a, idx) => (
        <section key={a.id} id={a.id} aria-labelledby={`${a.id}-title`} className={idx % 2 === 0 ? "scroll-mt-20 border-t border-border py-16 sm:py-20" : "scroll-mt-20 border-t border-border bg-surface py-16 sm:py-20"}>
          <Container className={a.visual ? "grid items-center gap-12 lg:grid-cols-2" : "grid gap-10 lg:grid-cols-[1fr_1.4fr]"}>
            <div className={a.visual && idx % 2 === 1 ? "lg:order-2" : undefined}>
              <span className="flex size-11 items-center justify-center rounded-xl bg-brand-soft text-brand"><a.Icon className="size-5" aria-hidden /></span>
              <h2 id={`${a.id}-title`} className="mt-5 text-[28px] font-semibold tracking-tight sm:text-3xl">{a.title}</h2>
              <p className="mt-3 text-[17px] leading-relaxed text-muted">{a.lead}</p>
              {a.visual ? <Points points={a.points} /> : null}
            </div>
            {a.visual ? <div className={idx % 2 === 1 ? "lg:order-1" : undefined}>{a.visual}</div> : <Points points={a.points} />}
          </Container>
        </section>
      ))}

      <Container className="border-t border-border py-12 text-sm text-muted">
        <p>
          Scope documents observations; it does not inspect, certify or engineer. Read the{" "}
          <Link href="/limitations" className="font-medium text-brand underline underline-offset-2">limitations</Link> before relying on it for anything safety-critical.
        </p>
      </Container>

      <FinalCta />
    </>
  );
}

function Points({ points }: { points: string[] }) {
  return (
    <ul className="mt-6 space-y-3">
      {points.map((p) => (
        <li key={p} className="flex gap-3 leading-relaxed text-text">
          <span aria-hidden className="mt-2.5 size-1.5 shrink-0 rounded-full bg-brand" />
          <span>{p}</span>
        </li>
      ))}
    </ul>
  );
}
