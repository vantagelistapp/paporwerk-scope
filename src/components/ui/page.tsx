import { cn } from "./cn";
import type { ReactNode } from "react";
import Link from "next/link";
import { ChevronLeft } from "lucide-react";

export function PageHeader({ title, subtitle, back, actions, className }: { title: ReactNode; subtitle?: ReactNode; back?: { href: string; label?: string }; actions?: ReactNode; className?: string }) {
  return (
    <header className={cn("mb-5 sm:mb-6", className)}>
      {back ? (
        <Link href={back.href} className="-ml-1 mb-2 inline-flex h-9 items-center gap-1 rounded-lg pr-2 text-sm text-muted hover:text-text">
          <ChevronLeft className="size-4" /> {back.label ?? "Back"}
        </Link>
      ) : null}
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold tracking-tight text-text sm:text-[28px]">{title}</h1>
          {subtitle ? <div className="mt-1 text-[15px] text-muted">{subtitle}</div> : null}
        </div>
        {actions ? <div className="flex flex-wrap gap-2">{actions}</div> : null}
      </div>
    </header>
  );
}
export function EmptyState({ icon, title, body, action }: { icon?: ReactNode; title: ReactNode; body?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center rounded-2xl border border-dashed border-border-strong bg-surface/50 px-6 py-12 text-center">
      {icon ? <div className="mb-3 text-subtle [&>svg]:size-8">{icon}</div> : null}
      <h3 className="text-base font-semibold">{title}</h3>
      {body ? <p className="mt-1 max-w-sm text-sm text-muted">{body}</p> : null}
      {action ? <div className="mt-5">{action}</div> : null}
    </div>
  );
}
export function Section({ title, action, children, className }: { title?: ReactNode; action?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={cn("mb-8", className)}>
      {title ? (
        <div className="mb-3 flex items-center justify-between gap-3">
          <h2 className="text-sm font-semibold tracking-wide text-muted uppercase">{title}</h2>
          {action}
        </div>
      ) : null}
      {children}
    </section>
  );
}
