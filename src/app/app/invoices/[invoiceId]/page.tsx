import Link from "next/link";
import { notFound } from "next/navigation";
import { AlertTriangle, Download, FolderOpen, ListOrdered, Wallet } from "lucide-react";
import { ScreenBar } from "@/components/documents/screen-bar";
import { InvoicePaper } from "@/components/invoices/invoice-paper";
import { DraftLinesEditor, EditDetailsButton, InvoiceManager, PaymentsList } from "@/components/invoices/invoice-manager";
import { requirePermission } from "@/server/auth/session";
import { can } from "@/server/context";
import { AppError } from "@/server/errors";
import { getInvoice, invoicingEnabled } from "@/server/services/invoices";
import { invoiceSyncStatus } from "@/server/services/integrations";
import { getOrgTimeZone } from "@/server/services/schedule";
import { InvoiceSyncCard } from "@/components/integrations/invoice-sync";
import { retryInvoiceSyncAction } from "@/app/app/more/integrations/actions";
import { dayKey, fmtDay, fmtTime } from "@/lib/schedule/time";
import { buildInvoiceDocument, invoiceLogoUrl } from "@/server/services/invoice-public";
import { dec, formatMoney, money2 } from "@/lib/calc/decimal";
import { daysOverdue } from "@/lib/invoicing/math";
import { todayIso } from "@/lib/invoicing/terms";
import {
  addLineAction,
  recordPaymentAction,
  removeLineAction,
  removePaymentAction,
  reopenInvoiceAction,
  revokeLinkAction,
  sendInvoiceAction,
  updateInvoiceAction,
  updateLineAction,
  voidInvoiceAction,
} from "../actions";

export const metadata = { title: "Invoice" };

function Panel({ icon, title, children, action }: { icon: React.ReactNode; title: string; children: React.ReactNode; action?: React.ReactNode }) {
  return (
    <section className="rounded-2xl border border-border bg-surface p-4 sm:p-5">
      <div className="mb-3 flex items-center gap-3">
        <span className="text-muted [&>svg]:size-5">{icon}</span>
        <h2 className="flex-1 text-[15px] font-semibold">{title}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}

export default async function InvoicePage({ params }: { params: Promise<{ invoiceId: string }> }) {
  const { invoiceId } = await params;
  const s = await requirePermission("invoices.view");
  const ctx = s.ctx;
  let v: Awaited<ReturnType<typeof getInvoice>>;
  try {
    v = await getInvoice(ctx, invoiceId);
  } catch (e) {
    if (e instanceof AppError && e.code === "not_found") notFound();
    throw e;
  }
  const { invoice: inv, project } = v;
  const doc = buildInvoiceDocument(s.org, inv, v.lines, v.payments, project, v.property);
  const pid = project.id;
  const today = todayIso();
  const planAllows = invoicingEnabled(ctx);
  const editable = planAllows && can(ctx, "invoices.edit");
  const isDraft = inv.status === "draft";
  const recorded = v.payments.filter((p) => p.status === "recorded");
  const money = (x: string) => formatMoney(x, inv.currency);
  const sync = await invoiceSyncStatus(ctx, inv.id).catch(() => null);
  const tz = sync ? await getOrgTimeZone(ctx) : null;
  const syncWhen = sync?.at && tz ? `${fmtDay(dayKey(sync.at, tz), { month: "short", day: "numeric" })}, ${fmtTime(sync.at, tz)}` : null;

  return (
    <div>
      <ScreenBar
        back={`/app/projects/${pid}/invoices`}
        backLabel={`Back to ${project.name} estimates & invoices`}
        title={inv.number}
        right={
          <a href={`/api/invoices/${inv.id}/pdf`} aria-label="Download PDF" className="-mr-2 flex size-11 items-center justify-center rounded-full text-text hover:bg-surface-2" data-testid="invoice-pdf-download">
            <Download className="size-5" />
          </a>
        }
      />

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_380px] lg:items-start">
        <div className="min-w-0 space-y-4">
          <Link href={`/app/projects/${pid}/invoices`} className="inline-flex min-h-11 items-center gap-2 text-sm text-muted hover:text-text">
            <FolderOpen className="size-4" /> {project.name} <span className="font-mono text-xs">{project.referenceNumber}</span>
          </Link>
          {v.display === "overdue" ? (
            <p className="flex items-center gap-2 rounded-xl border border-danger/30 bg-danger-soft px-4 py-3 text-sm text-danger" role="status">
              <AlertTriangle className="size-4 shrink-0" /> {daysOverdue(inv.dueDate, today)} day{daysOverdue(inv.dueDate, today) === 1 ? "" : "s"} overdue · {money(inv.balanceDue)} unpaid
            </p>
          ) : null}
          {isDraft ? (
            <p className="rounded-xl border border-border bg-surface-2 px-4 py-3 text-sm text-muted">
              Draft — only your team can see it. Check the lines and details, then send it to the client.
            </p>
          ) : null}
          {v.check?.over ? (
            <p className="flex gap-2 rounded-xl border border-warning/40 bg-warning-soft px-4 py-3 text-sm" role="alert">
              <AlertTriangle className="mt-0.5 size-4 shrink-0 text-warning" /> With this invoice the project is billed {money(v.check.overBy)} beyond the contract value ({money(v.check.contractTotal ?? "0")}). You&apos;ll be asked to confirm when sending.
            </p>
          ) : null}
          <InvoicePaper doc={doc} logoUrl={invoiceLogoUrl(doc, ctx.orgId)} />
        </div>

        <aside className="min-w-0 space-y-3">
          <InvoiceManager
            number={inv.number}
            status={inv.status}
            display={v.display}
            currency={inv.currency}
            total={money2(dec(inv.total))}
            balanceDue={money2(dec(inv.balanceDue))}
            hasPayments={recorded.length > 0}
            today={today}
            link={v.link ? { active: v.link.active, createdAt: v.link.createdAt?.toISOString() ?? null, viewCount: v.link.viewCount, lastViewedAt: v.link.lastViewedAt?.toISOString() ?? null } : null}
            can={{ edit: can(ctx, "invoices.edit"), send: can(ctx, "invoices.edit") && can(ctx, "documents.send"), record: can(ctx, "payments.record"), remove: can(ctx, "payments.remove") }}
            planAllows={planAllows}
            actions={{
              send: sendInvoiceAction.bind(null, pid, inv.id),
              revokeLink: revokeLinkAction.bind(null, pid, inv.id),
              reopen: reopenInvoiceAction.bind(null, pid, inv.id),
              void: voidInvoiceAction.bind(null, pid, inv.id),
              recordPayment: recordPaymentAction.bind(null, pid, inv.id),
              removePayment: removePaymentAction.bind(null, pid, inv.id),
              update: updateInvoiceAction.bind(null, pid, inv.id),
              addLine: addLineAction.bind(null, pid, inv.id),
              updateLine: updateLineAction.bind(null, pid, inv.id),
              removeLine: removeLineAction.bind(null, pid, inv.id),
            }}
          />

          {sync ? <InvoiceSyncCard invoiceId={inv.id} v={{ state: sync.state, when: syncWhen, error: sync.error, canRetry: sync.canRetry, sandbox: sync.environment === "sandbox" }} retry={retryInvoiceSyncAction} /> : null}

          {isDraft && editable ? (
            <Panel icon={<ListOrdered />} title="Lines & details">
              <div className="space-y-3">
                <DraftLinesEditor
                  currency={inv.currency}
                  lines={v.lines.map((l) => ({ id: l.id, kind: l.kind, description: l.description, detail: l.detail, quantity: l.quantity, unit: l.unit, unitPrice: money2(dec(l.unitPrice)), amount: money2(dec(l.amount)), taxAmount: money2(dec(l.taxAmount)), taxable: l.taxable }))}
                  actions={{ addLine: addLineAction.bind(null, pid, inv.id), updateLine: updateLineAction.bind(null, pid, inv.id), removeLine: removeLineAction.bind(null, pid, inv.id) }}
                />
                <EditDetailsButton
                  details={{ title: inv.title, terms: inv.terms, issueDate: inv.issueDate, dueDate: inv.dueDate, notes: inv.notes, taxRatePct: inv.taxRatePct, billTo: v.billTo }}
                  action={updateInvoiceAction.bind(null, pid, inv.id)}
                />
              </div>
            </Panel>
          ) : null}

          {!isDraft || v.payments.length ? (
            <Panel icon={<Wallet />} title="Payments" action={recorded.length ? <span className="tabular text-sm font-semibold text-success">{money(inv.amountPaid)}</span> : null}>
              <PaymentsList
                currency={inv.currency}
                canRemove={can(ctx, "payments.remove")}
                removeAction={removePaymentAction.bind(null, pid, inv.id)}
                rows={v.payments.map((p) => ({
                  id: p.id, amount: money2(dec(p.amount)), method: p.method, receivedOn: p.receivedOn, reference: p.reference, note: p.note, source: p.source, status: p.status,
                  createdByName: p.createdByName, removedAt: p.removedAt?.toISOString() ?? null, removedByName: p.removedByName, removeReason: p.removeReason,
                }))}
              />
            </Panel>
          ) : null}
          {inv.status === "void" ? (
            <p className="rounded-xl border border-border bg-surface-2 px-4 py-3 text-sm text-muted">
              Voided{inv.voidedAt ? ` ${inv.voidedAt.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}` : ""}. {inv.voidReason ? ` Reason (internal, not shown to the client): “${inv.voidReason}”.` : ""} It no longer counts toward what the project has been billed.
            </p>
          ) : null}
        </aside>
      </div>
    </div>
  );
}
