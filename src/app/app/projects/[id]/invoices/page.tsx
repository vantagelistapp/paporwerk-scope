import Link from "next/link";
import { Calculator, ChevronRight, FileText, Lock, Receipt } from "lucide-react";
import { Badge, Card, CardBody, EmptyState } from "@/components/ui";
import { requirePermission } from "@/server/auth/session";
import { can } from "@/server/context";
import { invoicingEnabled, projectBilling, sourceKey } from "@/server/services/invoices";
import { listProjectEstimates } from "@/server/services/estimate-flow";
import { planFor } from "@/lib/plans";
import { formatMoney } from "@/lib/calc/decimal";
import { fmtIsoDate } from "@/lib/invoicing/terms";
import { total2 } from "@/lib/invoicing/math";
import { RESPONSE_METHOD_LABELS, type ResponseMethod } from "@/lib/invoicing/estimate-status";
import { EstimateStatusBadge } from "@/components/invoices/status-badge";
import { EstimateResponseControls } from "@/components/invoices/estimate-response";
import { InvoiceRows, InvoicingUpgradeCard } from "@/components/invoices/invoice-rows";
import { NewInvoiceButton, type SourceOption } from "@/components/invoices/new-invoice-sheet";
import { CreateEstimateButton } from "@/components/invoices/create-estimate-button";
import { loadProject } from "../_data";
import {
  clearEstimateResponseAction,
  createEstimateAction,
  createInvoiceAction,
  markEstimateSentAction,
  previewInvoiceAction,
  recordEstimateResponseAction,
} from "@/app/app/invoices/actions";

export const metadata = { title: "Estimates & invoices" };

const fmtDate = (d: Date | null) => (d ? d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : "");

export default async function ProjectInvoicesPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const s = await requirePermission("invoices.view");
  const { ctx } = await loadProject(id);
  const [billing, estimates] = await Promise.all([projectBilling(ctx, id), listProjectEstimates(ctx, id)]);
  const enabled = invoicingEnabled(ctx);
  const canInvoice = enabled && can(ctx, "invoices.edit");
  const canEstimate = can(ctx, "documents.create");
  const canRespond = can(ctx, "documents.approve");
  const { basis } = billing;
  const currency = basis?.currency ?? billing.summary.currency;
  const money = (v: string) => formatMoney(v, currency);
  const sources: SourceOption[] = basis
    ? [
        ...basis.items.map((x) => ({ x, group: "Contract items" as const })),
        ...basis.changeOrders.map((x) => ({ x, group: "Approved change orders" as const })),
      ].map(({ x, group }) => ({
        key: sourceKey(x),
        description: x.description,
        detail: x.detail,
        total: total2(x),
        billed: billing.billedBySource[sourceKey(x)] ?? null,
        group,
      }))
    : [];
  const estimateActions = { markSent: markEstimateSentAction, record: recordEstimateResponseAction, clear: clearEstimateResponseAction };

  return (
    <div className="mx-auto max-w-3xl space-y-6 pb-4">
      {!enabled ? <InvoicingUpgradeCard planName={planFor(ctx.plan).name} /> : null}

      <Card data-testid="contract-billing">
        <CardBody className="space-y-3">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="text-xs font-semibold tracking-wide text-muted uppercase">Contract</p>
              <p className="mt-0.5 truncate text-[15px] font-medium">{basis ? basis.label : "No approved contract yet"}</p>
            </div>
            {basis ? <p className="tabular text-xl font-bold" data-testid="contract-total">{money(basis.total)}</p> : null}
          </div>
          {basis ? (
            <>
              {basis.changeOrders.length ? (
                <p className="text-xs text-muted">Includes {basis.changeOrders.length} approved change order{basis.changeOrders.length === 1 ? "" : "s"}.</p>
              ) : null}
              <dl className="grid grid-cols-3 gap-2 rounded-xl bg-surface-2 p-3 text-center text-sm">
                <div><dt className="text-xs text-muted">Invoiced</dt><dd className="tabular font-semibold">{money(billing.billed.total)}</dd></div>
                <div><dt className="text-xs text-muted">Paid</dt><dd className="tabular font-semibold text-success">{money(billing.paid)}</dd></div>
                <div><dt className="text-xs text-muted">Left to bill</dt><dd className="tabular font-semibold">{money(billing.remaining ?? "0")}</dd></div>
              </dl>
            </>
          ) : (
            <p className="text-sm text-muted">
              Invoices bill against the approved Scope of Work, or — without one — the estimate your client accepted. Until then you can still bill a fixed deposit or your own lines.
            </p>
          )}
        </CardBody>
      </Card>

      <section className="space-y-3" aria-labelledby="est-h">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="est-h" className="text-sm font-semibold tracking-wide text-muted uppercase">Estimates ({estimates.length})</h2>
          <Link href={`/app/projects/${id}/pricing`} className="inline-flex min-h-11 items-center gap-1.5 rounded-xl px-2 text-sm font-medium text-brand">
            <Calculator className="size-4" /> Pricing
          </Link>
        </div>
        {estimates.length ? (
          <ul className="space-y-3" data-testid="estimate-list">
            {estimates.map((e) => {
              const st = e.state;
              const total = e.pricing?.total ?? e.latestTotal;
              const line = st.status === "accepted" || st.status === "declined"
                ? `${st.status === "accepted" ? "Accepted" : "Declined"} ${fmtDate(st.respondedAt)}${st.responseMethod ? ` · ${RESPONSE_METHOD_LABELS[st.responseMethod as ResponseMethod | "signature"] ?? st.responseMethod}` : ""}`
                : st.status === "expired"
                  ? `Expired ${fmtDate(st.validUntil)}`
                  : st.status === "sent"
                    ? `Sent ${fmtDate(st.issuedAt)}${st.validUntil ? ` · valid until ${fmtDate(st.validUntil)}` : ""}`
                    : e.approved
                      ? `Approved ${e.approved.revisionCode} · not sent yet`
                      : `Draft ${e.latest?.revisionCode ?? ""} · approve it to send`;
              return (
                <li key={e.document.id}>
                  <Card>
                    <Link href={`/app/documents/${e.document.id}`} className="flex min-h-16 items-center gap-3 px-4 pt-3 pb-2 hover:text-brand sm:px-5">
                      <FileText className="size-5 shrink-0 text-muted" />
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono text-xs font-semibold text-muted">{e.document.number}</span>
                          <EstimateStatusBadge status={st.status} ready={st.readyToSend} />
                        </div>
                        <p className="truncate text-[15px] font-medium">{e.document.title}</p>
                        <p className="truncate text-xs text-muted">{line}</p>
                      </div>
                      <div className="text-right">
                        <p className="tabular text-[15px] font-semibold">{total ? formatMoney(total, e.pricing?.currency ?? currency) : <span className="text-sm font-normal text-muted">No prices</span>}</p>
                      </div>
                      <ChevronRight className="size-5 shrink-0 text-subtle" />
                    </Link>
                    {canRespond && st.responseMethod !== "signature" && (!(st.status === "accepted" || st.status === "declined") || e.document.clientResponse) ? (
                      <div className="border-t border-border px-4 py-3 sm:px-5">
                        <EstimateResponseControls
                          projectId={id}
                          documentId={e.document.id}
                          status={st.status}
                          approved={!!e.approved}
                          signed={false}
                          manual={!!e.document.clientResponse}
                          issued={!!st.issuedAt}
                          actions={estimateActions}
                          compact
                        />
                      </div>
                    ) : null}
                  </Card>
                </li>
              );
            })}
          </ul>
        ) : (
          <EmptyState
            icon={<Calculator />}
            title="No estimates yet"
            body="Price the scope on the Pricing screen, then create an estimate: a branded, priced document your client can accept by e-signature, or you record their answer."
          />
        )}
        {canEstimate ? <CreateEstimateButton projectId={id} action={createEstimateAction} /> : null}
      </section>

      <section className="space-y-3" aria-labelledby="inv-h">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="inv-h" className="text-sm font-semibold tracking-wide text-muted uppercase">Invoices ({billing.invoices.length})</h2>
          {billing.summary.outstanding !== "0.00" ? <Badge tone="info">{money(billing.summary.outstanding)} outstanding</Badge> : null}
        </div>
        {billing.invoices.length ? (
          <InvoiceRows
            rows={billing.invoices.map((r) => ({
              id: r.invoice.id, number: r.invoice.number, title: r.invoice.title, billingType: r.invoice.billingType, display: r.display, issueDate: r.invoice.issueDate,
              dueDate: r.invoice.dueDate, currency: r.invoice.currency, total: r.invoice.total, balanceDue: r.invoice.balanceDue, billToName: r.billToName,
            }))}
          />
        ) : (
          <EmptyState icon={<Receipt />} title="No invoices yet" body={enabled ? "Bill a deposit as soon as the client accepts, then progress and final invoices as the work gets done." : undefined} />
        )}
        {billing.invoices.length ? <p className="text-xs text-muted">Last invoice {fmtIsoDate(billing.invoices[0].invoice.issueDate)}.</p> : null}
      </section>

      {canInvoice ? (
        <div className="sticky bottom-[var(--nav-offset)] z-20 lg:bottom-6">
          <NewInvoiceButton
            projectId={id}
            currency={currency}
            basis={basis ? { label: basis.label, total: basis.total } : null}
            billedTotal={billing.billed.total}
            sources={sources}
            defaultTerms={s.org.invoiceDefaultTerms}
            previewAction={previewInvoiceAction}
            createAction={createInvoiceAction}
          />
        </div>
      ) : null}
      {!can(ctx, "invoices.edit") ? <p className="flex items-center gap-2 text-sm text-muted"><Lock className="size-4" /> You have view-only access to estimates and invoices.</p> : null}
    </div>
  );
}

