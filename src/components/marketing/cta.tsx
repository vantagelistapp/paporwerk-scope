import Link from "next/link";
import { buttonClass } from "@/components/ui/button";
import { Container } from "./primitives";

export function FinalCta({ title = "Your next site visit could end with the report already written.", body = "Start on the Free plan. No card required, and nothing leaves your account until you approve it." }: { title?: string; body?: string }) {
  return (
    <section aria-labelledby="cta-title" className="border-t border-border bg-brand-soft">
      <Container className="py-16 text-center sm:py-24">
        <h2 id="cta-title" className="mx-auto max-w-2xl text-[28px] leading-tight font-semibold tracking-tight text-balance text-text sm:text-4xl">{title}</h2>
        <p className="mx-auto mt-4 max-w-xl text-[17px] text-muted">{body}</p>
        <div className="mt-8 flex flex-col justify-center gap-3 sm:flex-row">
          <Link href="/register" className={buttonClass("primary", "xl")}>Start free</Link>
          <Link href="/examples" className={buttonClass("secondary", "xl")}>See example reports</Link>
        </div>
      </Container>
    </section>
  );
}
