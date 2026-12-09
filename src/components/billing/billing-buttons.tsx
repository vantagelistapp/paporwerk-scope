"use client";
import { useActionState, useState } from "react";
import { CreditCard, ExternalLink, Loader2, ReceiptText } from "lucide-react";
import { Button, FormError } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import { openBillingPortalAction, startCheckoutAction } from "@/app/app/more/plan/actions";

export interface PurchasablePlan {
  plan: string;
  name: string;
  monthlyUsd: number;
  tagline: string;
  monthly: boolean;
  annual: boolean;
  highlights: string[];
  current: boolean;
}

/** Plan picker → Stripe Checkout (owners/admins only; rendered only when billing is enabled). */
export function UpgradeChooser({ plans, trialDays }: { plans: PurchasablePlan[]; trialDays: number }) {
  const [state, act, pending] = useActionState(startCheckoutAction, null);
  const anyAnnual = plans.some((p) => p.annual);
  const [interval, setBillingInterval] = useState<"month" | "year">("month");
  return (
    <form action={act} className="space-y-4" data-testid="upgrade-chooser">
      {anyAnnual && (
        <div role="radiogroup" aria-label="Billing period" className="grid max-w-xs grid-cols-2 gap-1 rounded-xl border border-border bg-surface-2 p-1">
          {(["month", "year"] as const).map((v) => (
            <label key={v} className={cn("flex min-h-11 cursor-pointer items-center justify-center rounded-lg text-[15px] font-medium", interval === v ? "bg-surface text-text shadow-card" : "text-muted")}>
              <input type="radio" className="sr-only" name="interval" value={v} checked={interval === v} onChange={() => setBillingInterval(v)} />
              {v === "month" ? "Monthly" : "Annual"}
            </label>
          ))}
        </div>
      )}
      <ul className="grid gap-3 sm:grid-cols-3">
        {plans.map((p) => {
          const available = interval === "month" ? p.monthly : p.annual;
          return (
            <li key={p.plan} className={cn("flex flex-col rounded-2xl border bg-surface p-4", p.plan === "pro" ? "border-brand shadow-pop" : "border-border shadow-card")}>
              <div className="flex items-baseline justify-between gap-2">
                <h3 className="text-base font-semibold">{p.name}</h3>
                <span className="tabular text-sm text-muted"><span className="text-xl font-semibold text-text">${p.monthlyUsd}</span>/mo</span>
              </div>
              <p className="mt-0.5 text-sm text-muted">{p.tagline}</p>
              <ul className="mt-3 flex-1 space-y-1 text-sm text-muted">
                {p.highlights.slice(0, 3).map((h) => <li key={h}>· {h}</li>)}
              </ul>
              <Button
                type="submit"
                name="plan"
                value={p.plan}
                variant={p.plan === "pro" ? "primary" : "secondary"}
                disabled={pending || !available || p.current}
                className="mt-4 w-full"
                data-testid={`checkout-${p.plan}`}
              >
                {pending ? <Loader2 className="size-4 animate-spin" /> : <CreditCard className="size-4" />}
                {p.current ? "Current plan" : available ? `Choose ${p.name}` : "Not offered yet"}
              </Button>
            </li>
          );
        })}
      </ul>
      <p className="text-sm text-muted">
        You&apos;ll finish on Stripe&apos;s secure checkout page{trialDays > 0 ? `, starting with a ${trialDays}-day free trial` : ""}. Cancel anytime from “Manage billing”.
      </p>
      <FormError message={state && !state.ok ? state.error : null} />
    </form>
  );
}

/** Opens the Stripe Customer Portal (manage plan, card, cancel, invoices). */
export function ManageBillingButtons() {
  const [state, act, pending] = useActionState(openBillingPortalAction, null);
  return (
    <form action={act} className="space-y-3">
      <div className="flex flex-col gap-2 sm:flex-row">
        <Button type="submit" disabled={pending} className="w-full sm:w-auto" data-testid="manage-billing">
          {pending ? <Loader2 className="size-4 animate-spin" /> : <ExternalLink className="size-4" />} Manage billing
        </Button>
        <Button type="submit" variant="secondary" disabled={pending} className="w-full sm:w-auto">
          <ReceiptText className="size-4" /> Invoices & receipts
        </Button>
      </div>
      <FormError message={state && !state.ok ? state.error : null} />
    </form>
  );
}
