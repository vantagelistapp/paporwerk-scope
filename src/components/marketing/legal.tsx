import Link from "next/link";
import type { ReactNode } from "react";
import { Container, PageIntro, Prose } from "./primitives";

export const LEGAL_LAST_UPDATED = "December 10, 2026";

/** Shared shell for long-form policy pages: intro, table of contents, draft notice, body. */
export function LegalPage({ eyebrow, title, intro, toc, children }: { eyebrow: string; title: string; intro: ReactNode; toc: { id: string; label: string }[]; children: ReactNode }) {
  return (
    <>
      <PageIntro eyebrow={eyebrow} title={title}>
        {intro}
        <p className="mt-4 text-sm">Last updated: {LEGAL_LAST_UPDATED}</p>
      </PageIntro>
      <Container className="grid gap-12 py-14 sm:py-20 lg:grid-cols-[240px_1fr]">
        <nav aria-label="On this page" className="lg:sticky lg:top-24 lg:self-start">
          <p className="text-xs font-semibold tracking-[0.14em] text-muted uppercase">On this page</p>
          <ol className="mt-3 space-y-1 text-[15px]">
            {toc.map((t) => (
              <li key={t.id}>
                <a href={`#${t.id}`} className="inline-flex min-h-9 items-center text-muted hover:text-text">{t.label}</a>
              </li>
            ))}
          </ol>
        </nav>
        <div>
          <p role="note" className="max-w-3xl rounded-xl border border-border bg-surface-2 p-4 text-sm text-muted">
            This is a plain-English draft provided during early access. It describes how the product actually works today and may be revised before general availability. Questions? See{" "}
            <Link href="/support" className="font-medium text-brand underline underline-offset-2">Support</Link>.
          </p>
          <Prose className="mt-4">{children}</Prose>
        </div>
      </Container>
    </>
  );
}
