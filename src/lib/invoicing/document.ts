/**
 * The resolved, render-ready content of one invoice (pure data). Built on the server from the
 * invoice rows + company branding; rendered by the PDF renderer (src/server/pdf/invoice.ts) and the
 * HTML view (src/components/invoices/invoice-paper.tsx). Money as decimal strings.
 */
import type { SnapshotBranding } from "@/lib/contracts/document";
import type { InvoiceDisplayStatus } from "./math";

export interface InvoicePartyView {
  name: string;
  company: string | null;
  email: string | null;
  phone: string | null;
  addressLines: string[];
}

export interface InvoiceDocument {
  org: SnapshotBranding;
  number: string;
  title: string | null;
  status: InvoiceDisplayStatus;
  issueDate: string;
  dueDate: string;
  termsLabel: string;
  currency: string;
  billTo: InvoicePartyView | null;
  project: { name: string; referenceNumber: string; siteLines: string[] };
  lines: { description: string; detail: string | null; quantity: string; unit: string | null; unitPrice: string; amount: string; taxAmount: string; kind: string }[];
  taxRatePct: string;
  subtotal: string;
  tax: string;
  total: string;
  amountPaid: string;
  balanceDue: string;
  payments: { receivedOn: string; method: string; amount: string; reference: string | null }[];
  notes: string | null;
  /** How the client can pay online (shown on the PDF / page). */
  payOnline: { kind: "stripe" } | { kind: "link"; url: string } | { kind: "none" };
  // No void reason here: it is an internal note (shown only on the contractor's invoice screen).
}

export const INVOICE_STATUS_META: Record<InvoiceDisplayStatus, { label: string; tone: "neutral" | "info" | "success" | "danger" | "warning" | "brand" }> = {
  draft: { label: "Draft", tone: "neutral" },
  sent: { label: "Sent", tone: "info" },
  partially_paid: { label: "Partially paid", tone: "brand" },
  paid: { label: "Paid", tone: "success" },
  void: { label: "Void", tone: "neutral" },
  overdue: { label: "Overdue", tone: "danger" },
};

export const BILLING_TYPE_LABELS: Record<string, string> = {
  full: "Full contract",
  deposit: "Deposit",
  progress: "Progress billing",
  lines: "Selected lines",
};
