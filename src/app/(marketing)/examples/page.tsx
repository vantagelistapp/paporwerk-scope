import Link from "next/link";
import type { Metadata } from "next";
import { ArrowRight } from "lucide-react";
import { Container, FictionalLabel, PageIntro } from "@/components/marketing/primitives";
import { DocThumb } from "@/components/marketing/product-mocks";
import { EXAMPLES } from "@/components/marketing/examples";
import { FinalCta } from "@/components/marketing/cta";
import { pageMeta } from "@/components/marketing/seo";

export const metadata: Metadata = pageMeta(
  "/examples",
  "Example reports",
  "See what PAPORWERK Scope produces: a scope of work, a move-out condition report and a punch list, rendered from fictional example data.",
);

export default function ExamplesPage() {
  return (
    <>
      <PageIntro eyebrow="Examples" title="Example reports">
        <p>Three documents of the kind Scope produces, rendered in full. Every name, address, company and figure on these pages is invented.</p>
        <FictionalLabel className="mt-5" />
      </PageIntro>
      <Container className="py-14 sm:py-20">
        <ul className="grid gap-6 md:grid-cols-3">
          {EXAMPLES.map((e) => (
            <li key={e.slug}>
              <Link href={`/examples/${e.slug}`} className="group flex h-full flex-col rounded-2xl border border-border bg-surface p-5 shadow-card transition-colors hover:border-border-strong">
                <DocThumb title={e.docType} number={`${e.docNumber} · ${e.revision}`} lines={6} />
                <p className="mt-5 text-xs font-semibold tracking-wider text-muted uppercase">{e.mode}</p>
                <h2 className="mt-1 text-lg font-semibold tracking-tight text-text">{e.title}</h2>
                <p className="mt-2 flex-1 text-[15px] leading-relaxed text-muted">{e.summary}</p>
                <span className="mt-5 inline-flex items-center gap-1.5 text-sm font-medium text-brand">
                  View example <ArrowRight className="size-4 transition-transform motion-safe:group-hover:translate-x-0.5" aria-hidden />
                </span>
              </Link>
            </li>
          ))}
        </ul>
      </Container>
      <FinalCta title="Make your own in one site visit." />
    </>
  );
}
