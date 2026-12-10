import Link from "next/link";
import { ChevronRight, Receipt } from "lucide-react";
import { Card, CardBody, LinkButton } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import { formatMoney } from "@/lib/calc/decimal";
import { fmtIsoDate } from "@/lib/invoicing/terms";
import { BILLING_TYPE_LABELS } from "@/lib/invoicing/document";
import type { InvoiceDisplayStatus } from "@/lib/invoicing/math";
import { InvoiceStatusBadge } from "./status-badge";

export interface InvoiceRowView {
  id: string;
  number: string;
  title: string | null;
  billingType: string;
  display: InvoiceDisplayStatus;
  issueDate: string;
  dueDate: string;
  currency: string;
  total: string;
  balanceDue: string;
  projectName?: string;
  billToName?: string | null;
}

/** Invoice list (project section and org-wide list). */
export function InvoiceRows({ rows, showProject }: { rows: InvoiceRowView[]; showProject?: boolean }) {
  return (
    <Card className="divide-y divide-border overflow-hidden" data-testid="invoice-rows">
      {rows.map((r) => {
        const money = (v: string) => formatMoney(v, r.currency);
        const open = r.display === "sent" || r.display === "partially_paid" || r.display === "overdue";
        const sub = [showProject ? r.projectName : null, r.billToName, r.title ?? BILLING_TYPE_LABELS[r.billingType]].filter(Boolean).join(" · ");
        return (
          <Link key={r.id} href={`/app/invoices/${r.id}`} className="flex min-h-18 items-center gap-3 px-4 py-3 hover:bg-surface-2 sm:px-5">
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-mono text-xs font-semibold text-muted">{r.number}</span>
                <InvoiceStatusBadge status={r.display} />
              </div>
              <p className={cn("mt-0.5 truncate text-[15px] font-medium", r.display === "void" && "text-muted line-through decoration-1")}>{sub || "Invoice"}</p>
              <p className={cn("truncate text-xs", r.display === "overdue" ? "font-medium text-danger" : "text-muted")}>
                {r.display === "draft" ? `Created ${fmtIsoDate(r.issueDate)}` : r.display === "paid" || r.display === "void" ? `Issued ${fmtIsoDate(r.issueDate)}` : `Due ${fmtIsoDate(r.dueDate)}`}
              </p>
            </div>
            <div className="text-right">
              <div className={cn("tabular text-[15px] font-semibold", r.display === "void" && "text-subtle")}>{money(open ? r.balanceDue : r.total)}</div>
              {open && r.balanceDue !== r.total ? <div className="text-xs text-subtle tabular">of {money(r.total)}</div> : open ? <div className="text-xs text-subtle">due</div> : null}
            </div>
            <ChevronRight className="size-5 shrink-0 text-subtle" />
          </Link>
        );
      })}
    </Card>
  );
}

/** Honest plan message: invoicing is a Solo+ feature. */
export function InvoicingUpgradeCard({ planName }: { planName: string }) {
  return (
    <Card data-testid="invoicing-upgrade">
      <CardBody className="flex flex-col gap-4 sm:flex-row sm:items-center">
        <div className="flex size-12 shrink-0 items-center justify-center rounded-2xl bg-accent-soft text-accent"><Receipt className="size-6" /></div>
        <div className="min-w-0 flex-1">
          <h2 className="text-base font-semibold">Invoices are part of Solo, Pro and Business</h2>
          <p className="mt-1 text-sm text-muted">
            Your {planName} plan doesn&apos;t include invoicing. With it you turn an approved scope or accepted estimate into deposit, progress and final invoices, record
            payments, and send clients a secure invoice link. Estimates and existing invoices stay viewable.
          </p>
        </div>
        <LinkButton href="/app/more/plan" variant="accent">See plans</LinkButton>
      </CardBody>
    </Card>
  );
}
