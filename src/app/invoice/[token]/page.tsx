import type { Metadata } from "next";
import { headers } from "next/headers";
import { CheckCircle2, Download, ExternalLink, FileWarning, Info, Receipt } from "lucide-react";
import { buttonClass } from "@/components/ui/button";
import { InvoicePaper } from "@/components/invoices/invoice-paper";
import { PayNowButton } from "@/components/invoices/pay-button";
import { rateLimit } from "@/server/auth/rate-limit";
import { ipFromHeaders } from "@/server/auth/ip";
import { invoiceLogoUrl, recordInvoiceView } from "@/server/services/invoice-public";
import { formatMoney } from "@/lib/calc/decimal";
import { startInvoicePaymentAction } from "./actions";

export const metadata: Metadata = {
  title: "Invoice",
  robots: { index: false, follow: false, nocache: true, googleBot: { index: false, follow: false } },
  referrer: "no-referrer",
};

function Message({ icon, title, body }: { icon: React.ReactNode; title: string; body: string }) {
  return (
    <main className="hero-backdrop flex min-h-dvh w-full flex-col items-center justify-center px-6 text-center">
      <div className="relative mx-auto w-full max-w-sm rounded-2xl border border-border bg-surface/90 px-6 py-8 shadow-pop">
        <div className="mx-auto mb-4 flex size-14 items-center justify-center rounded-2xl border border-border bg-surface-2 text-muted [&>svg]:size-7">{icon}</div>
        <h1 className="text-xl font-semibold">{title}</h1>
        <p className="mt-2 text-[15px] text-muted">{body}</p>
      </div>
    </main>
  );
}

export default async function PublicInvoicePage({ params, searchParams }: { params: Promise<{ token: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { token } = await params;
  const sp = await searchParams;
  const h = await headers();
  const ip = ipFromHeaders(h);
  if (!(await rateLimit(`invoice-view:${ip ?? "unknown"}`, 60, 60_000))) return <Message icon={<Info />} title="Too many requests" body="Please wait a minute and reload the page." />;
  const r = await recordInvoiceView(token, { ip });
  if (r.state === "not_found") return <Message icon={<FileWarning />} title="Invoice not found" body="This link is not valid. Check that you copied the whole address, or ask the sender for a new link." />;
  if (r.state !== "ok")
    return r.state === "revoked" ? (
      <Message icon={<FileWarning />} title="This link was withdrawn" body={`${r.orgName} has withdrawn this link. Contact them for the current invoice.`} />
    ) : <Message icon={<Info />} title="Invoice being updated" body={`${r.orgName} is updating this invoice. Please check back later or contact them.`} />;

  const d = r.document;
  const open = d.status !== "paid" && d.status !== "void" && d.balanceDue !== "0.00" && !d.balanceDue.startsWith("-");
  const returnedPaid = sp.paid === "1";
  return (
    <div className="min-h-dvh bg-bg">
      <header className="sticky top-0 z-10 border-b border-border bg-bg/90 backdrop-blur">
        <div className="mx-auto flex max-w-[860px] items-center gap-3 px-4 py-3 sm:px-6">
          <span className="flex size-10 shrink-0 items-center justify-center rounded-xl border border-border bg-surface-2 text-brand"><Receipt className="size-5" strokeWidth={1.75} /></span>
          <div className="min-w-0 flex-1">
            <div className="truncate text-[15px] font-semibold">{d.org.name}</div>
            <div className="truncate text-[13px] text-muted">Invoice {d.number}</div>
          </div>
          <a href={`/invoice/${token}/pdf`} className={buttonClass("secondary", "md", "rounded-xl")} data-testid="invoice-pdf">
            <Download className="size-4" /> PDF
          </a>
        </div>
      </header>
      <main className="mx-auto w-full max-w-[860px] space-y-5 px-3 py-5 sm:px-6 sm:py-8">
        {returnedPaid && open ? (
          <p className="flex gap-2 rounded-xl border border-info/30 bg-info-soft px-4 py-3 text-sm" role="status"><Info className="mt-0.5 size-4 shrink-0 text-info" /> Thanks — your payment is being confirmed. This page updates once it has been received.</p>
        ) : null}
        {sp.canceled === "1" && open ? <p className="rounded-xl border border-border bg-surface px-4 py-3 text-sm text-muted" role="status">Payment canceled. Nothing was charged.</p> : null}
        {d.status === "paid" ? (
          <p className="flex items-center gap-2 rounded-xl border border-success/30 bg-success-soft px-4 py-3 text-[15px] font-medium text-success" role="status"><CheckCircle2 className="size-5" /> Paid in full — thank you.</p>
        ) : null}

        {open ? (
          <section className="rounded-2xl border border-border bg-surface p-4 sm:p-5" aria-labelledby="pay-h">
            <h2 id="pay-h" className="text-[15px] font-semibold">Pay {formatMoney(d.balanceDue, d.currency)}</h2>
            {d.payOnline.kind === "stripe" ? (
              <div className="mt-3"><PayNowButton token={token} label="Pay now" action={startInvoicePaymentAction} /><p className="mt-2 text-xs text-muted">Secure payment by card or bank through Stripe, straight to {d.org.name}.</p></div>
            ) : d.payOnline.kind === "link" ? (
              <div className="mt-3">
                <a href={d.payOnline.url} target="_blank" rel="noopener noreferrer nofollow" className={buttonClass("primary", "lg", "w-full")} data-testid="external-pay-link">
                  <ExternalLink className="size-5" /> Pay online
                </a>
                <p className="mt-2 text-xs text-muted">Opens {d.org.name}&apos;s payment page ({new URL(d.payOnline.url).hostname}). Include invoice number {d.number}.</p>
              </div>
            ) : (
              <p className="mt-1 text-sm text-muted">Online payment isn&apos;t available for this invoice. Contact {d.org.name}{d.org.phone ? ` at ${d.org.phone}` : d.org.email ? ` at ${d.org.email}` : ""} to pay, and include invoice number {d.number}.</p>
            )}
            {sp.error ? <p className="mt-2 text-sm text-danger">Payment couldn&apos;t be started. Please try again in a minute.</p> : null}
          </section>
        ) : null}

        <InvoicePaper doc={d} logoUrl={invoiceLogoUrl(d, r.org.id)} className="shadow-pop" />
        <p className="pb-8 text-center text-xs text-subtle">Sent securely by {d.org.name}</p>
      </main>
    </div>
  );
}
