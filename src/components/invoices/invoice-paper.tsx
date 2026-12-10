import { cn } from "@/components/ui/cn";
import { formatMoney, qtyStr } from "@/lib/calc/decimal";
import { fmtIsoDate } from "@/lib/invoicing/terms";
import type { InvoiceDocument } from "@/lib/invoicing/document";
import { InvoiceStatusBadge } from "./status-badge";
import paper from "@/components/documents/paper.module.css";

/**
 * HTML rendering of an invoice (same content as the PDF): company header, amount due, bill-to,
 * lines, totals, payments. Used by the contractor's invoice screen and the client page.
 */
export function InvoicePaper({ doc, logoUrl, className }: { doc: InvoiceDocument; logoUrl?: string | null; className?: string }) {
  const money = (v: string) => formatMoney(v, doc.currency);
  const brand = doc.org.brandColor;
  const amountLabel = doc.status === "paid" ? "Paid in full" : doc.status === "void" ? "Void" : "Amount due";
  return (
    <article className={cn(paper.paper, "overflow-hidden rounded-2xl border border-border bg-surface text-text", className)} style={{ ["--doc-brand" as string]: brand }} data-testid="invoice-paper">
      <div className="h-1.5 bg-[var(--doc-brand)]" />
      <div className="space-y-6 p-5 sm:p-8">
        <header className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            {logoUrl ? (
              // eslint-disable-next-line @next/next/no-img-element -- signed private media URL
              <img src={logoUrl} alt={doc.org.name} className="mb-2 max-h-12 max-w-[180px] object-contain" />
            ) : (
              <p className="text-lg font-bold" style={doc.org.branded ? { color: brand } : undefined}>{doc.org.name}</p>
            )}
            <p className="text-xs leading-relaxed whitespace-pre-line text-muted">
              {[...doc.org.addressLines, [doc.org.phone, doc.org.email].filter(Boolean).join(" · "), doc.org.website].filter(Boolean).join("\n")}
            </p>
          </div>
          <div className="sm:text-right">
            <p className="text-xs font-semibold tracking-[0.14em] text-[var(--doc-brand)] uppercase">Invoice</p>
            <p className="font-mono text-xl font-bold">{doc.number}</p>
            {doc.title ? <p className="text-sm text-muted">{doc.title}</p> : null}
          </div>
        </header>

        <div className="grid gap-4 rounded-xl bg-surface-2 p-4 sm:grid-cols-[1fr_auto] sm:items-center">
          <div>
            <p className="text-xs font-semibold tracking-wide text-muted uppercase">{amountLabel}</p>
            <p className={cn("tabular text-3xl font-bold tracking-tight", doc.status === "void" && "text-subtle line-through")} data-testid="amount-due">
              {money(doc.status === "paid" ? doc.total : doc.balanceDue)}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-sm sm:justify-end">
            <InvoiceStatusBadge status={doc.status} />
            {doc.status !== "void" && doc.status !== "paid" ? <span className="text-muted">Due {fmtIsoDate(doc.dueDate)}</span> : null}
          </div>
        </div>

        <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-sm sm:grid-cols-4">
          <div><dt className="text-xs text-muted">Invoice date</dt><dd className="font-medium">{fmtIsoDate(doc.issueDate)}</dd></div>
          <div><dt className="text-xs text-muted">Terms</dt><dd className="font-medium">{doc.termsLabel}</dd></div>
          <div><dt className="text-xs text-muted">Due date</dt><dd className="font-medium">{fmtIsoDate(doc.dueDate)}</dd></div>
          <div><dt className="text-xs text-muted">Project</dt><dd className="truncate font-medium">{doc.project.referenceNumber}</dd></div>
        </dl>

        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <p className="text-xs font-semibold tracking-wide text-muted uppercase">Bill to</p>
            {doc.billTo ? (
              <p className="mt-1 text-sm leading-relaxed whitespace-pre-line">
                {[doc.billTo.name, doc.billTo.company, ...doc.billTo.addressLines, doc.billTo.email, doc.billTo.phone].filter(Boolean).join("\n")}
              </p>
            ) : (
              <p className="mt-1 text-sm text-muted">No customer on this project</p>
            )}
          </div>
          <div>
            <p className="text-xs font-semibold tracking-wide text-muted uppercase">Property / project</p>
            <p className="mt-1 text-sm leading-relaxed whitespace-pre-line">{[...doc.project.siteLines, doc.project.name].filter(Boolean).join("\n")}</p>
          </div>
        </div>

        <div>
          <ul className="divide-y divide-border border-y border-border">
            {doc.lines.map((l, i) => (
              <li key={i} className="flex items-start gap-3 py-3">
                <div className="min-w-0 flex-1">
                  <p className="text-[15px] font-medium">{l.description}</p>
                  {l.detail ? <p className="text-xs text-muted">{l.detail}</p> : null}
                  {l.kind === "custom" ? <p className="text-xs text-muted tabular">{qtyStr(l.quantity)}{l.unit ? ` ${l.unit}` : ""} × {money(l.unitPrice)}</p> : null}
                </div>
                <div className="text-right">
                  <p className={cn("tabular text-[15px] font-semibold", l.amount.startsWith("-") && "text-muted")}>{money(l.amount)}</p>
                  {l.taxAmount !== "0.00" ? <p className="text-xs text-subtle tabular">tax {money(l.taxAmount)}</p> : null}
                </div>
              </li>
            ))}
          </ul>
          <dl className="mt-3 ml-auto w-full max-w-xs space-y-1.5 text-sm tabular">
            <div className="flex justify-between text-muted"><dt>Subtotal</dt><dd>{money(doc.subtotal)}</dd></div>
            {doc.tax !== "0.00" ? <div className="flex justify-between text-muted"><dt>Tax</dt><dd>{money(doc.tax)}</dd></div> : null}
            <div className="flex justify-between border-t border-text pt-1.5 text-base font-semibold"><dt>Total</dt><dd>{money(doc.total)}</dd></div>
            {doc.amountPaid !== "0.00" ? <div className="flex justify-between text-success"><dt>Paid</dt><dd>−{money(doc.amountPaid)}</dd></div> : null}
            {doc.status !== "void" ? <div className="flex justify-between text-base font-bold"><dt>Balance due</dt><dd data-testid="balance-due">{money(doc.balanceDue)}</dd></div> : null}
          </dl>
        </div>

        {doc.payments.length ? (
          <section>
            <h3 className="mb-2 text-sm font-semibold text-[var(--doc-brand)]">Payments received</h3>
            <ul className="space-y-1 text-sm">
              {doc.payments.map((p, i) => (
                <li key={i} className="flex justify-between gap-3">
                  <span className="text-muted">{fmtIsoDate(p.receivedOn)} · {p.method}{p.reference ? ` · ${p.reference}` : ""}</span>
                  <span className="tabular font-medium">{money(p.amount)}</span>
                </li>
              ))}
            </ul>
          </section>
        ) : null}
        {doc.notes ? (
          <section>
            <h3 className="mb-1 text-sm font-semibold text-[var(--doc-brand)]">Notes</h3>
            <p className="text-sm whitespace-pre-line text-muted">{doc.notes}</p>
          </section>
        ) : null}
        {doc.status === "void" ? <p className="rounded-xl bg-warning-soft px-4 py-3 text-sm">This invoice is void{doc.voidReason ? ` — ${doc.voidReason}` : ""}. No payment is due.</p> : null}
        {doc.org.footer ? <p className="border-t border-border pt-3 text-xs text-subtle">{doc.org.footer}</p> : null}
      </div>
    </article>
  );
}
