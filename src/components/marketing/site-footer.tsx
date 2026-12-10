import Link from "next/link";
import { Logo } from "@/components/brand/logo";
import { Container } from "./primitives";
import { isStoreBlockedPath } from "@/lib/store-policy";

const COLS = [
  {
    title: "Product",
    links: [
      { href: "/features", label: "Features" },
      { href: "/examples", label: "Example reports" },
      { href: "/pricing", label: "Pricing" },
      { href: "/faq", label: "FAQ" },
    ],
  },
  {
    title: "Help",
    links: [
      { href: "/support", label: "Support" },
      { href: "/limitations", label: "Limitations" },
      { href: "/login", label: "Log in" },
      { href: "/register", label: "Create account" },
    ],
  },
  {
    title: "Legal",
    links: [
      { href: "/privacy", label: "Privacy" },
      { href: "/terms", label: "Terms" },
    ],
  },
];

export function SiteFooter() {
  return (
    <footer className="border-t border-border bg-surface">
      <Container className="py-14">
        <div className="grid gap-10 sm:grid-cols-2 lg:grid-cols-5">
          <div className="lg:col-span-2">
            <Logo />
            <p className="mt-4 max-w-xs text-sm leading-relaxed text-muted">
              Walk the job. Document the work. Produce the report. Field documentation for people who build, fix and manage property.
            </p>
          </div>
          {COLS.map((c) => (
            <nav key={c.title} aria-label={c.title}>
              <h2 className="text-xs font-semibold tracking-[0.14em] text-muted uppercase">{c.title}</h2>
              <ul className="mt-4 space-y-1">
                {c.links.map((l) => (
                  <li key={l.href} className={isStoreBlockedPath(l.href) ? "store-web" : undefined}>
                    <Link href={l.href} className="inline-flex min-h-9 items-center text-[15px] text-muted hover:text-text">
                      {l.label}
                    </Link>
                  </li>
                ))}
              </ul>
            </nav>
          ))}
        </div>
        <div className="mt-12 flex flex-col gap-2 border-t border-border pt-6 text-sm text-muted sm:flex-row sm:items-center sm:justify-between">
          <p>© {new Date().getFullYear()} PAPORWERK. All rights reserved.</p>
          <p>Scope records observations. It does not certify, inspect or engineer.</p>
        </div>
      </Container>
    </footer>
  );
}
