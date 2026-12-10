import { AlertCircle, CheckCircle2 } from "lucide-react";
import { Badge } from "@/components/ui";
import { INVOICE_STATUS_META } from "@/lib/invoicing/document";
import type { InvoiceDisplayStatus } from "@/lib/invoicing/math";
import { ESTIMATE_STATUS_META, type EstimateStatus } from "@/lib/invoicing/estimate-status";

export function InvoiceStatusBadge({ status }: { status: InvoiceDisplayStatus }) {
  const m = INVOICE_STATUS_META[status] ?? INVOICE_STATUS_META.draft;
  return (
    <Badge tone={m.tone} className={status === "void" ? "line-through" : undefined}>
      {status === "paid" ? <CheckCircle2 className="size-3" /> : status === "overdue" ? <AlertCircle className="size-3" /> : null}
      {m.label}
    </Badge>
  );
}

export function EstimateStatusBadge({ status, ready }: { status: EstimateStatus; ready?: boolean }) {
  const m = ESTIMATE_STATUS_META[status];
  if (status === "draft" && ready) return <Badge tone="brand">Approved · not sent</Badge>;
  return <Badge tone={m.tone}>{status === "accepted" ? <CheckCircle2 className="size-3" /> : null}{m.label}</Badge>;
}
