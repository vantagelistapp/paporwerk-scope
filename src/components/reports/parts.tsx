import type { ReactNode } from "react";
import { ArrowDownRight, ArrowUpRight, Download, Minus } from "lucide-react";
import { Card } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import type { Delta } from "@/lib/reports/metrics";

/** Stat tile: label · value · optional delta vs the previous period (for every KPI here, up is good). */
export function KpiTile({ label, value, delta, sub, prevLabel, testId }: { label: string; value: string; delta?: Delta | null; sub?: ReactNode; prevLabel: string; testId?: string }) {
  const Icon = delta?.direction === "up" ? ArrowUpRight : delta?.direction === "down" ? ArrowDownRight : Minus;
  return (
    <div className="min-w-0 rounded-2xl border border-border bg-surface px-3.5 py-3 shadow-card" data-testid={testId}>
      <p className="truncate text-xs font-medium text-muted">{label}</p>
      <p className="mt-0.5 truncate text-[22px] leading-tight font-bold tracking-tight text-text sm:text-2xl">{value}</p>
      <div className="mt-1 flex min-h-5 flex-wrap items-center gap-x-1.5 text-xs">
        {delta ? (
          <span
            className={cn("inline-flex items-center gap-0.5 font-semibold", delta.direction === "up" ? "text-success" : delta.direction === "down" ? "text-danger" : "text-muted")}
            title={`Compared with ${prevLabel}`}
          >
            <Icon className="size-3.5" aria-hidden />
            <span className="sr-only">{delta.direction === "up" ? "Up" : delta.direction === "down" ? "Down" : "No change"}, </span>
            {delta.text}
          </span>
        ) : null}
        {sub ? <span className="truncate text-subtle">{sub}</span> : null}
      </div>
    </div>
  );
}

/** A report section: title, short description, CSV export, body. */
export function ReportSection({ id, title, description, csvHref, children, testId, className }: { id: string; title: string; description?: ReactNode; csvHref?: string; children: ReactNode; testId?: string; className?: string }) {
  return (
    <Card id={id} className={cn("min-w-0 scroll-mt-4", className)} data-testid={testId}>
      <div className="flex items-start justify-between gap-3 px-4 pt-4 sm:px-5 sm:pt-5">
        <div className="min-w-0">
          <h2 className="text-[17px] font-semibold text-text">{title}</h2>
          {description ? <p className="mt-0.5 text-sm text-muted">{description}</p> : null}
        </div>
        {csvHref ? (
          <a
            href={csvHref}
            download
            className="-mt-1 -mr-1 inline-flex h-11 shrink-0 items-center gap-1.5 rounded-xl border border-border bg-surface-2 px-3 text-sm font-medium text-text hover:bg-surface-3"
            aria-label={`Export ${title} as CSV`}
          >
            <Download className="size-4" aria-hidden /> CSV
          </a>
        ) : null}
      </div>
      <div className="space-y-5 p-4 sm:p-5">{children}</div>
    </Card>
  );
}

/** Small label/value grid inside a section. */
export function StatGrid({ items, wide = false }: { items: { label: string; value: string; hint?: string; tone?: "danger" | "warning" | "success" }[]; wide?: boolean }) {
  return (
    <dl className={cn("grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-4", !wide && "lg:grid-cols-2")}>
      {items.map((it) => (
        <div key={it.label} className="min-w-0">
          <dt className="truncate text-xs text-muted">{it.label}</dt>
          <dd className={cn("tabular truncate text-[17px] font-semibold", it.tone === "danger" ? "text-danger" : it.tone === "warning" ? "text-warning" : it.tone === "success" ? "text-success" : "text-text")}>{it.value}</dd>
          {it.hint ? <dd className="truncate text-xs text-subtle">{it.hint}</dd> : null}
        </div>
      ))}
    </dl>
  );
}

/**
 * Horizontal bars with the value at the tip (one series → one color). Every value is printed, so the
 * list is its own table view; the bars only add the comparison.
 */
export function BarList({ title, rows, testId }: { title: string; rows: { key: string; label: ReactNode; value: string; amount: number; note?: string }[]; testId?: string }) {
  const max = Math.max(0, ...rows.map((r) => Math.abs(r.amount)));
  return (
    <figure className="min-w-0" data-testid={testId}>
      <figcaption className="mb-2 text-sm font-semibold text-text">{title}</figcaption>
      <ul className="space-y-2.5">
        {rows.map((r) => (
          <li key={r.key} className="min-w-0">
            <div className="flex items-baseline justify-between gap-3 text-sm">
              <span className="min-w-0 truncate text-text">{r.label}</span>
              <span className="tabular shrink-0 font-semibold text-text">
                {r.value}
                {r.note ? <span className="ml-1.5 font-normal text-subtle">{r.note}</span> : null}
              </span>
            </div>
            <div className="mt-1 h-2 rounded-full bg-surface-2" aria-hidden>
              {r.amount !== 0 && max > 0 ? (
                <div className="h-2 rounded-full" style={{ width: `${Math.max(2, (Math.abs(r.amount) / max) * 100)}%`, background: r.amount < 0 ? "var(--chart-2)" : "var(--chart-1)" }} />
              ) : null}
            </div>
          </li>
        ))}
      </ul>
    </figure>
  );
}

/** "How this is calculated" disclosure. */
export function HowCalculated({ children }: { children: ReactNode }) {
  return (
    <details className="group rounded-xl border border-border bg-surface-2/50 px-3.5">
      <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 text-sm font-medium text-muted hover:text-text">
        How this is calculated
        <span className="text-subtle transition group-open:rotate-45" aria-hidden>+</span>
      </summary>
      <div className="space-y-2 pb-3.5 text-sm leading-relaxed text-muted">{children}</div>
    </details>
  );
}

/** Calm, explanatory empty state inside a section. */
export function SectionEmpty({ icon, title, children }: { icon: ReactNode; title: string; children: ReactNode }) {
  return (
    <div className="flex gap-3 rounded-xl border border-dashed border-border-strong bg-surface/50 px-4 py-4">
      <span className="mt-0.5 shrink-0 text-subtle [&>svg]:size-5">{icon}</span>
      <div className="min-w-0">
        <p className="text-sm font-semibold text-text">{title}</p>
        <div className="mt-0.5 text-sm text-muted">{children}</div>
      </div>
    </div>
  );
}
