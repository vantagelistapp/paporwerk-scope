import Link from "next/link";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { ChevronLeft } from "lucide-react";
import { Container, FictionalLabel } from "@/components/marketing/primitives";
import { DocumentPage } from "@/components/marketing/document-page";
import { EXAMPLES, getExample } from "@/components/marketing/examples";
import { FinalCta } from "@/components/marketing/cta";
import { pageMeta } from "@/components/marketing/seo";

export const dynamicParams = false;

export function generateStaticParams() {
  return EXAMPLES.map((e) => ({ slug: e.slug }));
}

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params;
  const e = getExample(slug);
  if (!e) return {};
  return pageMeta(`/examples/${e.slug}`, `${e.title} (fictional example)`, `${e.summary} Rendered from fictional example data.`);
}

export default async function ExamplePage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const e = getExample(slug);
  if (!e) notFound();
  const others = EXAMPLES.filter((x) => x.slug !== e.slug);
  return (
    <>
      <Container className="pt-8 pb-6 sm:pt-12">
        <Link href="/examples" className="-ml-1 inline-flex h-10 items-center gap-1 rounded-lg pr-2 text-sm text-muted hover:text-text">
          <ChevronLeft className="size-4" aria-hidden /> All examples
        </Link>
        <div className="mt-4 flex flex-wrap items-center gap-3">
          <FictionalLabel />
          <span className="text-sm text-muted">{e.mode} mode</span>
        </div>
        <h1 className="mt-3 max-w-3xl text-[30px] leading-tight font-semibold tracking-tight text-balance sm:text-4xl">{e.title}</h1>
        <p className="mt-3 max-w-2xl text-[17px] leading-relaxed text-muted">{e.summary}</p>
        <p className="mt-3 max-w-2xl text-sm text-muted">
          This is an HTML rendering of the issued document. Line references marked with a link icon show the evidence each item was traced to; quantity flags show what still needs confirming.
        </p>
      </Container>
      <div className="bg-surface-2/60 px-3 py-8 sm:px-8 sm:py-12">
        <DocumentPage report={e} />
      </div>
      <Container className="py-14">
        <h2 className="text-xl font-semibold tracking-tight">More examples</h2>
        <ul className="mt-4 grid gap-3 sm:grid-cols-2">
          {others.map((o) => (
            <li key={o.slug}>
              <Link href={`/examples/${o.slug}`} className="flex min-h-11 flex-col rounded-xl border border-border bg-surface px-4 py-3 hover:border-border-strong">
                <span className="font-medium text-text">{o.title}</span>
                <span className="text-sm text-muted">{o.docType} · fictional</span>
              </Link>
            </li>
          ))}
        </ul>
      </Container>
      <FinalCta title="Make your own in one site visit." />
    </>
  );
}
