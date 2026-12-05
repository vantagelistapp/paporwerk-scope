"use client";
import { useState } from "react";
import { AlertTriangle, ChevronUp } from "lucide-react";
import { Card } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import { dec, formatMoney } from "@/lib/calc/decimal";
import type { SignedPricingResult } from "@/lib/calc/signed";
import { Sheet } from "./sheet";

function Row({ label, value, strong, muted, className }: { label: string; value: string; strong?: boolean; muted?: boolean; className?: string }) {
  return (
    <div className={cn("flex items-baseline justify-between gap-3 py-1", className)}>
      <dt className={cn("text-sm", muted ? "text-muted" : "text-text", strong && "font-semibold")}>{label}</dt>
      <dd className={cn("tabular text-sm", strong ? "text-lg font-semibold" : muted ? "text-muted" : "text-text")}>{value}</dd>
    </div>
  );
}

export function TotalsList({ result, currency, discountLabel, taxLabel }: { result: SignedPricingResult; currency: string; discountLabel?: string; taxLabel?: string }) {
  const m = (v: string) => formatMoney(v, currency);
  return (
    <dl className="divide-y divide-border/60">
      <div className="pb-1">
        <Row label="Materials (incl. waste)" value={m(result.materialTotal)} muted />
        <Row label="Labor" value={m(result.laborTotal)} muted />
        <Row label="Equipment" value={m(result.equipmentTotal)} muted />
        <Row label="Markup" value={m(result.markupTotal)} muted />
      </div>
      <div className="py-1">
        {result.hasCredits ? (
          <>
            <Row label="Added work" value={m(result.addsSubtotal)} muted />
            <Row label="Credits" value={m(dec(result.creditsSubtotal).negated().toFixed(2))} muted />
          </>
        ) : null}
        <Row label="Subtotal" value={m(result.subtotal)} />
        {!dec(result.discount).isZero() ? <Row label={discountLabel ?? "Discount"} value={`−${m(result.discount)}`} /> : null}
        <Row label={taxLabel ?? "Tax"} value={m(result.tax)} />
      </div>
      <div className="pt-1">
        <Row label={dec(result.total).isNegative() ? "Net credit" : "Total"} value={m(result.total)} strong />
      </div>
    </dl>
  );
}

/** Sticky summary card on desktop; compact bottom bar + detail sheet on mobile. */
export function PricingSummary({
  result, currency, pricedCount, itemCount, warningCount, discountLabel, taxLabel, title = "Estimate summary", footer,
}: {
  result: SignedPricingResult; currency: string; pricedCount: number; itemCount: number; warningCount: number;
  discountLabel?: string; taxLabel?: string; title?: string; footer?: React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const meta = (
    <div className="space-y-1.5 text-xs text-muted">
      <p>{pricedCount} of {itemCount} item{itemCount === 1 ? "" : "s"} priced</p>
      {warningCount > 0 ? (
        <p className="flex items-center gap-1.5 text-warning"><AlertTriangle className="size-3.5" /> {warningCount} line warning{warningCount === 1 ? "" : "s"} — check lines marked below</p>
      ) : null}
    </div>
  );
  return (
    <>
      <Card className="hidden lg:block">
        <div className="space-y-3 p-5">
          <h2 className="text-base font-semibold">{title}</h2>
          <TotalsList result={result} currency={currency} discountLabel={discountLabel} taxLabel={taxLabel} />
          {meta}
          {footer}
        </div>
      </Card>
      <div className="no-print fixed inset-x-0 bottom-[calc(4rem+env(safe-area-inset-bottom))] z-30 border-t border-border bg-surface/95 px-4 py-2 shadow-pop backdrop-blur lg:hidden">
        <button type="button" onClick={() => setOpen(true)} className="mx-auto flex min-h-11 w-full max-w-lg items-center justify-between gap-3 text-left" aria-haspopup="dialog">
          <span className="min-w-0">
            <span className="block text-xs text-muted">
              {pricedCount}/{itemCount} priced{warningCount > 0 ? ` · ${warningCount} warning${warningCount === 1 ? "" : "s"}` : ""}
            </span>
            <span className="tabular block text-lg font-semibold">{formatMoney(result.total, currency)}</span>
          </span>
          <span className="inline-flex items-center gap-1 text-sm font-medium text-brand">Breakdown <ChevronUp className="size-4" /></span>
        </button>
      </div>
      <Sheet open={open} onClose={() => setOpen(false)} title={title}>
        <div className="space-y-3">
          <TotalsList result={result} currency={currency} discountLabel={discountLabel} taxLabel={taxLabel} />
          {meta}
          {footer}
        </div>
      </Sheet>
    </>
  );
}
