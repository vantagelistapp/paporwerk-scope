import Link from "next/link";
import { Receipt, Search } from "lucide-react";
import { EmptyState, Input, cn } from "@/components/ui";
import { ScreenBar } from "@/components/documents/screen-bar";
import { InvoiceRows, InvoicingUpgradeCard } from "@/components/invoices/invoice-rows";
import { requirePermission } from "@/server/auth/session";
import { INVOICE_FILTERS, invoicingEnabled, listInvoices, type InvoiceFilter } from "@/server/services/invoices";
import { formatMoney } from "@/lib/calc/decimal";
import { planFor } from "@/lib/plans";

export const metadata = { title: "Invoices" };

const TABS: { id: InvoiceFilter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "open", label: "Open" },
  { id: "overdue", label: "Overdue" },
  { id: "paid", label: "Paid" },
  { id: "draft", label: "Drafts" },
];

export default async function InvoicesPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = (await requirePermission("invoices.view")).ctx;
  const sp = await searchParams;
  const str = (k: string) => (typeof sp[k] === "string" ? (sp[k] as string).slice(0, 100) : "");
  const q = str("q");
  const f = (INVOICE_FILTERS as readonly string[]).includes(str("filter")) ? (str("filter") as InvoiceFilter) : "all";
  const { rows, summary } = await listInvoices(ctx, { filter: f, q: q || undefined });
  const money = (v: string) => formatMoney(v, summary.currency);
  const href = (filter: string) => {
    const p = new URLSearchParams({ ...(filter !== "all" ? { filter } : {}), ...(q ? { q } : {}) });
    const s = p.toString();
    return s ? `/app/invoices?${s}` : "/app/invoices";
  };
  const tiles = [
    { label: "Outstanding", value: money(summary.outstanding), sub: `${summary.openCount} open`, filter: "open", tone: "" },
    { label: "Overdue", value: money(summary.overdue), sub: `${summary.overdueCount} invoice${summary.overdueCount === 1 ? "" : "s"}`, filter: "overdue", tone: summary.overdueCount ? "text-danger" : "" },
    { label: "Paid this month", value: money(summary.paidThisMonth), sub: "Received", filter: "paid", tone: "text-success" },
  ];

  return (
    <div className="mx-auto max-w-3xl">
      <ScreenBar title="Invoices" back="/app/more" backLabel="Back to More" />
      {!invoicingEnabled(ctx) ? <div className="mb-4"><InvoicingUpgradeCard planName={planFor(ctx.plan).name} /></div> : null}

      <div className="mb-4 grid grid-cols-3 gap-2" data-testid="invoice-totals">
        {tiles.map((t) => (
          <Link key={t.label} href={href(t.filter)} className="rounded-2xl border border-border bg-surface px-3 py-3 shadow-card hover:bg-surface-2/60">
            <p className="truncate text-xs text-muted">{t.label}</p>
            <p className={cn("tabular truncate text-[17px] font-bold tracking-tight sm:text-xl", t.tone)}>{t.value}</p>
            <p className="truncate text-xs text-subtle">{t.sub}</p>
          </Link>
        ))}
      </div>
      {summary.otherCurrencyCount ? (
        <p className="-mt-2 mb-4 text-xs text-muted" data-testid="invoice-other-currency">
          Totals are in {summary.currency}. {summary.otherCurrencyCount} open invoice{summary.otherCurrencyCount === 1 ? " is" : "s are"} in another currency and not included.
        </p>
      ) : null}

      <form method="get" className="mb-3 flex gap-2" role="search">
        {f !== "all" ? <input type="hidden" name="filter" value={f} /> : null}
        <label className="relative flex-1">
          <span className="sr-only">Search invoices</span>
          <Search className="pointer-events-none absolute top-1/2 left-3.5 size-4 -translate-y-1/2 text-subtle" />
          <Input name="q" defaultValue={q} placeholder="Number, project or client" className="pl-10" />
        </label>
        <button type="submit" className="h-12 rounded-xl border border-border bg-surface-2 px-4 text-[15px] font-medium hover:bg-surface-3">Search</button>
      </form>
      <nav aria-label="Filter" className="-mx-1 mb-4 flex gap-2 overflow-x-auto px-1 pb-1">
        {TABS.map((t) => (
          <Link
            key={t.id}
            href={href(t.id)}
            aria-current={f === t.id ? "page" : undefined}
            className={cn("inline-flex h-10 shrink-0 items-center rounded-lg px-3.5 text-sm font-medium", f === t.id ? "bg-brand bg-cta text-brand-fg" : "border border-border bg-surface text-muted hover:text-text")}
          >
            {t.label}
            {t.id === "draft" && summary.draftCount ? <span className="ml-1.5 tabular opacity-80">{summary.draftCount}</span> : null}
            {t.id === "overdue" && summary.overdueCount ? <span className="ml-1.5 tabular opacity-80">{summary.overdueCount}</span> : null}
          </Link>
        ))}
      </nav>

      {rows.length ? (
        <InvoiceRows
          showProject
          rows={rows.map((r) => ({
            id: r.invoice.id, number: r.invoice.number, title: r.invoice.title, billingType: r.invoice.billingType, display: r.display, issueDate: r.invoice.issueDate,
            dueDate: r.invoice.dueDate, currency: r.invoice.currency, total: r.invoice.total, balanceDue: r.invoice.balanceDue, projectName: r.projectName, billToName: r.billToName,
          }))}
        />
      ) : (
        <EmptyState
          icon={<Receipt />}
          title={q || f !== "all" ? "No matching invoices" : "No invoices yet"}
          body={q || f !== "all" ? "Try another filter or search." : "Open a project and choose Estimates & invoices in its menu to bill a deposit, progress or the final balance."}
          action={q || f !== "all" ? <Link href="/app/invoices" className="text-sm font-medium text-brand">Show all</Link> : <Link href="/app/projects" className="text-sm font-medium text-brand">Go to projects</Link>}
        />
      )}
    </div>
  );
}
