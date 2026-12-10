import { CircleSlash, CreditCard, FileText, Link2, Lock } from "lucide-react";
import { Badge, LinkButton, PageHeader } from "@/components/ui";
import { requirePermission } from "@/server/auth/session";
import { can } from "@/server/context";
import { paymentsOverview, refreshConnectAccount } from "@/server/payments";
import { invoicingEnabled } from "@/server/services/invoices";
import { planFor } from "@/lib/plans";
import { ConnectControls, InvoiceDefaultsForm, PaymentLinkForm } from "@/components/invoices/payments-settings";
import { InvoicingUpgradeCard } from "@/components/invoices/invoice-rows";
import { disconnectConnectAction, refreshConnectAction, saveInvoiceDefaultsAction, savePaymentLinkAction, startConnectAction } from "./actions";
import { WebOnly, WebPurchaseOnly } from "@/components/shell/store-gate";

export const metadata = { title: "Payments & invoices" };

function Panel({ icon, title, description, children, badge }: { icon: React.ReactNode; title: string; description?: string; children: React.ReactNode; badge?: React.ReactNode }) {
  return (
    <section className="rounded-2xl border border-border bg-surface p-4 shadow-card sm:p-5">
      <div className="mb-4 flex items-start gap-3">
        <span className="mt-0.5 text-muted [&>svg]:size-5">{icon}</span>
        <div className="min-w-0 flex-1">
          <h2 className="text-[15px] font-semibold">{title}</h2>
          {description ? <p className="mt-0.5 text-sm text-muted">{description}</p> : null}
        </div>
        {badge ? <div className="shrink-0">{badge}</div> : null}
      </div>
      {children}
    </section>
  );
}

const CONNECT_STATUS: Record<string, { label: string; tone: "success" | "warning" | "info" | "neutral" }> = {
  active: { label: "Ready for payments", tone: "success" },
  pending: { label: "Setup not finished", tone: "warning" },
  restricted: { label: "Stripe needs more info", tone: "warning" },
};

export default async function PaymentsSettingsPage({ searchParams }: { searchParams: Promise<{ connect?: string }> }) {
  const s = await requirePermission("invoices.view");
  const ctx = s.ctx;
  const sp = await searchParams;
  let o = await paymentsOverview(ctx);
  if (sp.connect === "return" && o.enabled && o.planAllows && o.canManage && o.connect) {
    await refreshConnectAccount(ctx).catch(() => null);
    o = await paymentsOverview(ctx);
  }
  const plan = planFor(ctx.plan);
  const isAdmin = can(ctx, "org.settings");
  const st = o.connect ? (CONNECT_STATUS[o.connect.status] ?? CONNECT_STATUS.pending) : null;

  return (
    <div className="mx-auto max-w-2xl space-y-4">
      <PageHeader title="Payments & invoices" back={{ href: "/app/more", label: "More" }} subtitle="Invoice defaults and how clients can pay you." />
      {!invoicingEnabled(ctx) ? <InvoicingUpgradeCard planName={plan.name} /> : null}
      {!isAdmin ? (
        <p className="flex items-center gap-2 rounded-xl border border-border bg-surface-2 px-4 py-3 text-sm text-muted">
          <Lock className="size-4 shrink-0" /> Only owners and admins can change these settings.
        </p>
      ) : null}

      <Panel icon={<FileText />} title="Invoice defaults">
        <InvoiceDefaultsForm terms={o.invoiceDefaultTerms} notes={o.invoiceNotes} canEdit={isAdmin} action={saveInvoiceDefaultsAction} />
      </Panel>

      <Panel
        icon={<CreditCard />}
        title="Online payments"
        description="Clients pay invoices by card or bank through your own Stripe account. Money goes straight to you."
        badge={o.activeMode === "stripe" ? <Badge tone="success">On</Badge> : <Badge>Off</Badge>}
      >
        {!o.enabled ? (
          <div className="space-y-2" data-testid="online-payments-off">
            <p className="flex items-start gap-2 rounded-xl bg-surface-2 px-3.5 py-3 text-sm">
              <CircleSlash className="mt-0.5 size-4 shrink-0 text-muted" />
              <span>
                <span className="font-medium">Online payments aren&apos;t switched on yet.</span>{" "}
                <span className="text-muted">They need a Stripe platform account to be set up for PAPORWERK Scope first. Until then, add your own payment page below, or record payments by hand.</span>
              </span>
            </p>
            {o.setupIssue ? <p className="text-xs text-muted">Setup detail for your administrator: {o.setupIssue}.</p> : null}
          </div>
        ) : !o.planAllows ? (
          <div className="space-y-3">
            <WebPurchaseOnly native={<p className="text-sm text-muted">Online invoice payments aren&apos;t included in your company&apos;s current plan.</p>}>
              <div className="space-y-3">
              <p className="text-sm text-muted">Online invoice payments are part of the Pro and Business plans (you&apos;re on {plan.name}).</p>
              <LinkButton href="/app/more/plan" variant="accent">See plans</LinkButton>
              </div>
            </WebPurchaseOnly>
          </div>
        ) : !o.currencySupported ? (
          <p className="text-sm text-muted">Online payments are available for USD, CAD, AUD, EUR, GBP and NZD. Change your currency in Company profile to use them.</p>
        ) : (
          <div className="space-y-3">
            {o.mode === "test" ? <Badge tone="info">Test mode — no real money moves</Badge> : null}
            {o.connect && st ? (
              <p className="flex flex-wrap items-center gap-2 text-sm">
                <Badge tone={st.tone}>{st.label}</Badge>
                <span className="font-mono text-xs text-muted">{o.connect.accountId}</span>
              </p>
            ) : (
              <p className="text-sm text-muted">Connect a Stripe account (or create one in a few minutes). Stripe asks for your business and bank details; we never see them.</p>
            )}
            <WebOnly
              native={<p className="rounded-xl bg-surface-2 px-3.5 py-3 text-sm text-muted" data-testid="connect-in-browser">To set up or change online payments, open Scope in a web browser on your computer or phone (More → Payments &amp; invoices). Stripe&apos;s onboarding can&apos;t be completed inside the app.</p>}
            >
              <ConnectControls connected={!!o.connect} canManage={o.canManage} start={startConnectAction} refresh={refreshConnectAction} disconnect={disconnectConnectAction} />
            </WebOnly>
          </div>
        )}
      </Panel>

      <Panel
        icon={<Link2 />}
        title="Your own payment link"
        description={o.activeMode === "stripe" ? "Not shown while Stripe payments are on." : o.paymentLinkUrl ? "Shown as “Pay online” on your invoices and the client invoice page." : "Shown on invoices and the client invoice page while online payments are off."}
        badge={o.paymentLinkUrl && o.activeMode === "link" ? <Badge tone="success">On</Badge> : null}
      >
        <PaymentLinkForm url={o.paymentLinkUrl} canEdit={o.canManage} action={savePaymentLinkAction} />
      </Panel>
    </div>
  );
}
