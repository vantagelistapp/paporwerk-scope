import { Camera, Link2 } from "lucide-react";
import { cn } from "@/components/ui/cn";
import { dec, formatMoney, qtyStr } from "@/lib/calc/decimal";
import type { ExampleItem, ExampleReport, QtyStatus } from "./examples";
import { FictionalLabel } from "./primitives";

const QTY_FLAG: Record<QtyStatus, { label: string; cls: string } | null> = {
  confirmed: null,
  approximate: { label: "Approx.", cls: "bg-info-soft text-info" },
  needs_verification: { label: "Verify", cls: "bg-warning-soft text-warning" },
  missing: { label: "Missing", cls: "bg-danger-soft text-danger" },
};

const STATUS_CLS: Record<string, string> = {
  Open: "bg-warning-soft text-warning",
  "In progress": "bg-info-soft text-info",
  Done: "bg-brand-soft text-brand",
  Verified: "bg-success-soft text-success",
  Good: "bg-success-soft text-success",
  Fair: "bg-info-soft text-info",
  Poor: "bg-warning-soft text-warning",
  Damaged: "bg-danger-soft text-danger",
  Missing: "bg-danger-soft text-danger",
};

function Pill({ children, cls }: { children: React.ReactNode; cls: string }) {
  return <span className={cn("inline-flex rounded px-1.5 py-0.5 text-[11px] font-semibold whitespace-nowrap", cls)}>{children}</span>;
}

function lineTotal(i: ExampleItem) {
  if (!i.unitPrice || !i.qty) return null;
  return dec(i.qty).times(dec(i.unitPrice));
}

function formatDate(iso: string) {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric", timeZone: "UTC" });
}

/** Photo tile: a neutral patterned placeholder. Example reports deliberately contain no real photographs. */
export function PhotoTile({ no, caption, phase, className }: { no: number; caption: string; phase: string; className?: string }) {
  return (
    <figure className={cn("min-w-0", className)}>
      <div
        className="relative flex aspect-[4/3] items-center justify-center rounded-md border border-border bg-[repeating-linear-gradient(135deg,var(--surface-2)_0_10px,var(--surface-3)_10px_20px)]"
        role="img"
        aria-label={`Placeholder for photo ${no}: ${caption}`}
      >
        <Camera className="size-5 text-subtle" aria-hidden />
        <span className="absolute top-1.5 left-1.5 rounded bg-surface px-1.5 py-0.5 text-[10px] font-semibold text-text shadow-card">{no}</span>
        <span className="absolute right-1.5 bottom-1.5 rounded bg-surface px-1.5 py-0.5 text-[10px] font-medium text-muted">{phase}</span>
      </div>
      <figcaption className="mt-1.5 text-[11px] leading-snug text-muted">{caption}</figcaption>
    </figure>
  );
}

/** Full HTML rendering of a fictional example document, styled like the issued PDF. */
export function DocumentPage({ report, className, level = 2 }: { report: ExampleReport; className?: string; /** Heading level of the document title (sections use level + 1). */ level?: 2 | 3 }) {
  const Title = level === 2 ? "h2" : "h3";
  const Sub = level === 2 ? "h3" : "h4";
  const all = report.sections.flatMap((s) => s.items);
  const subtotal = report.priced ? all.reduce((acc, i) => acc.plus(lineTotal(i) ?? 0), dec(0)) : null;
  const unpriced = report.priced ? all.filter((i) => !lineTotal(i)).length : 0;
  const flagged = all.filter((i) => i.qtyStatus !== "confirmed").length;

  return (
    <article
      aria-label={`${report.docType} ${report.docNumber}, fictional example`}
      className={cn("mx-auto w-full max-w-[860px] rounded-lg border border-border bg-surface text-text shadow-pop", className)}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-surface-2 px-5 py-2.5 sm:px-10">
        <FictionalLabel />
        <span className="text-[11px] text-muted">All names, addresses and companies are invented.</span>
      </div>

      <div className="px-5 py-8 sm:px-10 sm:py-10">
        <header className="flex flex-col gap-6 border-b-2 border-text pb-6 sm:flex-row sm:items-start sm:justify-between">
          <div>
            <div className="flex items-center gap-2.5">
              <span aria-hidden className="flex size-9 items-center justify-center rounded-md bg-text text-sm font-bold text-bg">
                {report.preparedBy.company.slice(0, 1)}
              </span>
              <div>
                <p className="text-sm font-semibold">{report.preparedBy.company}</p>
                <p className="text-xs text-muted">{report.preparedBy.person} · {report.preparedBy.phone}</p>
              </div>
            </div>
          </div>
          <div className="sm:text-right">
            <p className="text-xs font-semibold tracking-[0.14em] text-muted uppercase">{report.docType}</p>
            <p className="mt-1 font-mono text-sm tabular">{report.docNumber} · {report.revision}</p>
            <p className="text-xs text-muted">{formatDate(report.date)}</p>
          </div>
        </header>

        <div className="mt-6 grid gap-6 sm:grid-cols-2">
          <div>
            <p className="text-[11px] font-semibold tracking-[0.12em] text-muted uppercase">Prepared for</p>
            <p className="mt-1 text-sm font-medium">{report.preparedFor.name}</p>
            <p className="text-sm text-muted">{report.preparedFor.address}</p>
          </div>
          <div>
            <p className="text-[11px] font-semibold tracking-[0.12em] text-muted uppercase">Capture</p>
            <p className="mt-1 text-sm">{report.mode} · {all.length} items · {report.photos.length} photos</p>
            {flagged > 0 ? <p className="text-sm text-muted">{flagged} quantity {flagged === 1 ? "flag" : "flags"} shown inline</p> : null}
          </div>
        </div>

        <Title className="mt-8 text-xl font-semibold tracking-tight sm:text-2xl">{report.title.replace(/ — .*$/, "")}</Title>
        <p className="mt-2 text-sm leading-relaxed text-muted">{report.intro}</p>

        {report.sections.map((s) => (
          <section key={s.title} className="mt-8" aria-label={s.title}>
            <Sub className="border-b border-border pb-1.5 text-sm font-semibold tracking-wide uppercase">{s.title}</Sub>
            <ul className="divide-y divide-border">
              {s.items.map((i) => {
                const flag = QTY_FLAG[i.qtyStatus];
                const total = lineTotal(i);
                const tag = report.columns === "punch" ? i.status : report.columns === "condition" ? i.condition : undefined;
                return (
                  <li key={i.ref} className="grid grid-cols-[3.25rem_1fr] gap-x-3 py-3 sm:grid-cols-[3.5rem_1fr_auto]">
                    <span className="pt-0.5 font-mono text-xs text-muted tabular">{i.ref}</span>
                    <div className="min-w-0">
                      <p className="text-sm leading-snug">{i.text}</p>
                      <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-muted">
                        <span>{i.trade}</span>
                        <span aria-hidden>·</span>
                        <span className="inline-flex items-center gap-1">
                          <Link2 className="size-3" aria-hidden />
                          <span className="sr-only">Evidence:</span>
                          {i.evidence.join(", ")}
                        </span>
                      </p>
                      {i.note ? <p className="mt-1 text-xs text-muted italic">{i.note}</p> : null}
                    </div>
                    <div className="col-start-2 mt-2 flex flex-wrap items-center gap-2 text-sm sm:col-start-3 sm:mt-0 sm:flex-col sm:items-end sm:gap-1">
                      {tag ? <Pill cls={STATUS_CLS[tag] ?? "bg-surface-2 text-muted"}>{tag}</Pill> : null}
                      {i.unit ? (
                        <span className="font-mono text-xs tabular">
                          {i.qty ? qtyStr(i.qty) : "—"} {i.unit}
                        </span>
                      ) : null}
                      {flag ? <Pill cls={flag.cls}>{flag.label}</Pill> : null}
                      {report.priced ? (
                        <span className="font-mono text-xs font-medium tabular">{total ? formatMoney(total) : "Not priced"}</span>
                      ) : null}
                    </div>
                  </li>
                );
              })}
            </ul>
          </section>
        ))}

        {report.priced && subtotal ? (
          <div className="mt-6 ml-auto max-w-xs rounded-md border border-border p-4 text-sm">
            <div className="flex justify-between">
              <span className="text-muted">Subtotal (priced items)</span>
              <span className="font-mono font-semibold tabular">{formatMoney(subtotal)}</span>
            </div>
            {unpriced > 0 ? <p className="mt-2 text-xs text-muted">{unpriced} item{unpriced === 1 ? "" : "s"} excluded from total until measured and priced.</p> : null}
            <p className="mt-2 text-xs text-muted">Calculated with exact decimal arithmetic. Tax not included in this example.</p>
          </div>
        ) : null}

        <section className="mt-10" aria-label="Photo documentation">
          <Sub className="border-b border-border pb-1.5 text-sm font-semibold tracking-wide uppercase">Photo documentation</Sub>
          <div className="mt-4 grid grid-cols-2 gap-4 sm:grid-cols-4">
            {report.photos.map((p) => (
              <PhotoTile key={p.no} {...p} />
            ))}
          </div>
        </section>

        <section className="mt-10 grid gap-6 sm:grid-cols-2" aria-label="Notes">
          <div>
            <Sub className="text-sm font-semibold tracking-wide uppercase">Notes</Sub>
            <ul className="mt-2 list-disc space-y-1.5 pl-4 text-sm text-muted">
              {report.notes.map((n) => <li key={n}>{n}</li>)}
            </ul>
          </div>
          {report.exclusions ? (
            <div>
              <Sub className="text-sm font-semibold tracking-wide uppercase">Exclusions</Sub>
              <ul className="mt-2 list-disc space-y-1.5 pl-4 text-sm text-muted">
                {report.exclusions.map((n) => <li key={n}>{n}</li>)}
              </ul>
            </div>
          ) : null}
        </section>

        <footer className="mt-10 border-t border-border pt-4 text-xs leading-relaxed text-muted">
          <p><span className="font-semibold text-text">Acknowledgment record:</span> {report.acknowledgment}</p>
          <p className="mt-2">
            Observations and quantities are as recorded on site. This document does not constitute a structural, engineering, environmental or code-compliance inspection.
          </p>
          <p className="mt-2 font-mono tabular">{report.docNumber} · {report.revision} · Generated with PAPORWERK Scope</p>
        </footer>
      </div>
    </article>
  );
}
