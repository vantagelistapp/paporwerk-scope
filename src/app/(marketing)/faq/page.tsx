import Link from "next/link";
import type { Metadata } from "next";
import { ChevronDown } from "lucide-react";
import { Container, PageIntro } from "@/components/marketing/primitives";
import { FAQS } from "@/components/marketing/content";
import { FinalCta } from "@/components/marketing/cta";
import { pageMeta } from "@/components/marketing/seo";

export const metadata: Metadata = pageMeta(
  "/faq",
  "Frequently asked questions",
  "How PAPORWERK Scope handles AI, accuracy, measurements, pricing, customer acknowledgments, data storage, privacy and plan limits.",
);

function slug(s: string) {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "");
}

export default function FaqPage() {
  return (
    <>
      <PageIntro eyebrow="FAQ" title="Frequently asked questions">
        <p>
          Can&apos;t find an answer? Visit <Link href="/support" className="font-medium text-brand underline underline-offset-2">Support</Link>, or read what Scope{" "}
          <Link href="/limitations" className="font-medium text-brand underline underline-offset-2">does not do</Link>.
        </p>
      </PageIntro>
      <Container className="grid gap-12 py-14 sm:py-20 lg:grid-cols-[220px_1fr]">
        <nav aria-label="FAQ topics" className="lg:sticky lg:top-24 lg:self-start">
          <ul className="flex flex-wrap gap-2 lg:flex-col lg:gap-1">
            {FAQS.map((g) => (
              <li key={g.group}>
                <a href={`#${slug(g.group)}`} className="inline-flex h-10 items-center rounded-lg px-3 text-[15px] text-muted hover:bg-surface-2 hover:text-text">{g.group}</a>
              </li>
            ))}
          </ul>
        </nav>
        <div className="space-y-14">
          {FAQS.map((g) => (
            <section key={g.group} id={slug(g.group)} aria-labelledby={`${slug(g.group)}-title`} className="scroll-mt-24">
              <h2 id={`${slug(g.group)}-title`} className="text-2xl font-semibold tracking-tight">{g.group}</h2>
              <div className="mt-5 divide-y divide-border rounded-2xl border border-border bg-surface">
                {g.items.map((f) => (
                  <details key={f.q} className="group px-5">
                    <summary className="flex min-h-14 cursor-pointer list-none items-center justify-between gap-4 py-4 font-medium text-text [&::-webkit-details-marker]:hidden">
                      <span className="text-[16px]">{f.q}</span>
                      <ChevronDown className="size-5 shrink-0 text-muted transition-transform group-open:rotate-180 motion-reduce:transition-none" aria-hidden />
                    </summary>
                    <p className="pb-5 leading-relaxed text-muted">{f.a}</p>
                  </details>
                ))}
              </div>
            </section>
          ))}
        </div>
      </Container>
      <FinalCta />
    </>
  );
}
