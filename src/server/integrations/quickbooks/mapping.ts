/**
 * QuickBooks Online payload builders — pure, unit-tested (tests/unit/qbo-mapping.test.ts).
 *
 * Money: our NUMERIC columns arrive as decimal strings. QBO wants JSON numbers; we never pass them
 * through JS floats: `QboNumber` holds the exact decimal text and `qboJson()` writes it verbatim as a
 * JSON number literal (e.g. "1234.50" → 1234.50, "0.10" → 0.10).
 *
 * Tax (US QuickBooks, the supported edition): lines carry TaxCodeRef "TAX" / "NON" (QBO US
 * pseudo-codes). Mode "send_total" (default) also sends TxnTaxDetail.TotalTax = our computed tax so
 * the QBO invoice total matches ours (with Automated Sales Tax this overrides QBO's own
 * calculation). Mode "qbo_calculates" sends no tax amount and lets QuickBooks compute it from its
 * own rates; totals can then differ and the sync is logged as a warning. Non-US QBO editions need
 * real tax-code ids per line; invoices WITH tax aren't synced there (clear error), untaxed ones are.
 */
import { dec, money2 } from "@/lib/calc/decimal";

export class QboNumber {
  constructor(public readonly raw: string) {
    if (!/^-?\d+(\.\d+)?$/.test(raw)) throw new Error(`Not a decimal: ${raw}`);
  }
}
/** Money → exactly two decimals. */
export const qboMoney = (v: string | null | undefined) => new QboNumber(money2(dec(v ?? "0")));
/** Quantity / unit price → up to 4 decimals, trailing zeros trimmed (NUMERIC(14,4) source). */
export const qboQty = (v: string | null | undefined) => {
  const d = dec(v ?? "0").toDecimalPlaces(4);
  return new QboNumber(d.isZero() ? "0" : d.toFixed().replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, ""));
};

const MARK = "\u0000qbonum:";
/** JSON.stringify that writes QboNumber values as exact numeric literals. */
export function qboJson(o: unknown): string {
  const s = JSON.stringify(o, (_k, v) => (v instanceof QboNumber ? `${MARK}${v.raw}` : v));
  return s.replace(/"\\u0000qbonum:(-?\d+(?:\.\d+)?)"/g, "$1");
}

/** QBO query literal: backslash-escape quotes and backslashes. */
export const qboQuote = (s: string) => `'${s.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;

const clip = (s: string | null | undefined, n: number) => (s ? s.replace(/\s+/g, " ").trim().slice(0, n) : "");

/**
 * DisplayName rules: unique across customers/vendors/employees, max 500 chars, no colon
 * (QBO uses ":" for sub-customer paths) and no tabs/newlines.
 */
export function qboDisplayName(name: string, suffix?: string): string {
  const base = clip(name.replace(/[:\t\r\n]/g, " - ").replace(/\s+-\s+-\s+/g, " - "), 100) || "Customer";
  return suffix ? `${base} (${suffix})`.slice(0, 500) : base;
}

export interface CustomerSource {
  name: string;
  company?: string | null;
  email?: string | null;
  phone?: string | null;
  addressLine1?: string | null;
  city?: string | null;
  region?: string | null;
  postalCode?: string | null;
}

export function buildCustomerPayload(c: CustomerSource, opts: { displayName?: string } = {}) {
  const email = c.email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(c.email.trim()) ? c.email.trim().slice(0, 100) : null;
  const addr = c.addressLine1 || c.city || c.region || c.postalCode;
  return {
    DisplayName: opts.displayName ?? qboDisplayName(c.name),
    ...(c.company ? { CompanyName: clip(c.company, 100) } : {}),
    ...(email ? { PrimaryEmailAddr: { Address: email } } : {}),
    ...(c.phone ? { PrimaryPhone: { FreeFormNumber: clip(c.phone, 30) } } : {}),
    ...(addr
      ? { BillAddr: { ...(c.addressLine1 ? { Line1: clip(c.addressLine1, 500) } : {}), ...(c.city ? { City: clip(c.city, 255) } : {}), ...(c.region ? { CountrySubDivisionCode: clip(c.region, 255) } : {}), ...(c.postalCode ? { PostalCode: clip(c.postalCode, 30) } : {}) } }
      : {}),
  };
}

export type QboTaxMode = "send_total" | "qbo_calculates";

export interface InvoiceSource {
  number: string;
  issueDate: string;
  dueDate: string;
  currency: string;
  notes: string | null;
  title: string | null;
  projectName: string;
  subtotal: string;
  taxTotal: string;
  total: string;
  lines: { description: string; detail: string | null; quantity: string; unit: string | null; unitPrice: string; amount: string; taxable: boolean; taxAmount: string }[];
}

export interface InvoiceMapOptions {
  customerId: string;
  itemId: string;
  taxMode: QboTaxMode;
  /** QBO company country (CompanyInfo.Country), e.g. "US". */
  companyCountry: string | null;
  /** QBO home currency; null = unknown (not checked). */
  homeCurrency?: string | null;
}

export class MappingError extends Error {}

/**
 * Invoice body (create; add Id + SyncToken + sparse for update). Throws MappingError for things a
 * person has to fix (no lines, unsupported tax edition, currency mismatch).
 */
export function buildInvoicePayload(inv: InvoiceSource, o: InvoiceMapOptions) {
  if (!inv.lines.length) throw new MappingError("The invoice has no lines.");
  if (o.homeCurrency && o.homeCurrency.toUpperCase() !== inv.currency.toUpperCase())
    throw new MappingError(`This invoice is in ${inv.currency} but the QuickBooks company uses ${o.homeCurrency}. Multi-currency invoices aren't synced.`);
  const hasTax = !dec(inv.taxTotal).isZero();
  const us = !o.companyCountry || o.companyCountry.toUpperCase() === "US";
  if (hasTax && !us) throw new MappingError("QuickBooks companies outside the US need a tax code on every line; invoices with tax can't be synced there yet. Invoices without tax sync normally.");
  const Line = inv.lines.map((l) => {
    const desc = [l.description, l.detail].filter(Boolean).join(" — ") + (l.unit ? ` (${l.unit})` : "");
    // QBO checks Amount ≈ Qty × UnitPrice. Our amount is round2(qty × unitPrice), which QBO accepts.
    return {
      DetailType: "SalesItemLineDetail",
      Amount: qboMoney(l.amount),
      Description: desc.slice(0, 4000),
      SalesItemLineDetail: {
        ItemRef: { value: o.itemId },
        Qty: qboQty(l.quantity),
        UnitPrice: qboQty(l.unitPrice),
        ...(us ? { TaxCodeRef: { value: l.taxable || !dec(l.taxAmount).isZero() ? "TAX" : "NON" } } : {}),
      },
    };
  });
  const memo = [inv.title, inv.notes].filter(Boolean).join("\n\n");
  return {
    DocNumber: inv.number.slice(0, 21),
    TxnDate: inv.issueDate,
    DueDate: inv.dueDate,
    CustomerRef: { value: o.customerId },
    Line,
    ...(memo ? { CustomerMemo: { value: memo.slice(0, 1000) } } : {}),
    PrivateNote: `From Paporwerk Scope · ${inv.number} · ${clip(inv.projectName, 200)}`.slice(0, 4000),
    ...(us && hasTax && o.taxMode === "send_total" ? { TxnTaxDetail: { TotalTax: qboMoney(inv.taxTotal) } } : {}),
  };
}

/** True when QBO's TotalAmt differs from ours (e.g. QuickBooks computed its own sales tax). */
export function totalsDiffer(ours: string, qboTotal: unknown): boolean {
  if (typeof qboTotal !== "number" && typeof qboTotal !== "string") return false;
  return !dec(String(qboTotal)).toDecimalPlaces(2).equals(dec(ours).toDecimalPlaces(2));
}

export interface PaymentSource {
  amount: string;
  receivedOn: string;
  method: string;
  reference: string | null;
  note: string | null;
  invoiceNumber: string;
}

export function buildPaymentPayload(p: PaymentSource, o: { customerId: string; invoiceExternalId: string }) {
  if (dec(p.amount).lte(0)) throw new MappingError("Only positive payments can be synced.");
  const note = [`Paporwerk Scope payment on ${p.invoiceNumber} (${p.method})`, p.note].filter(Boolean).join(" — ");
  return {
    CustomerRef: { value: o.customerId },
    TotalAmt: qboMoney(p.amount),
    TxnDate: p.receivedOn,
    ...(p.reference ? { PaymentRefNum: clip(p.reference, 21) } : {}),
    PrivateNote: note.slice(0, 4000),
    Line: [{ Amount: qboMoney(p.amount), LinkedTxn: [{ TxnId: o.invoiceExternalId, TxnType: "Invoice" }] }],
  };
}

/** Body for POST /invoice?operation=void. */
export const buildInvoiceVoidPayload = (id: string, syncToken: string) => ({ Id: id, SyncToken: syncToken });
/** Body for POST /payment?operation=update&include=void. */
export const buildPaymentVoidPayload = (id: string, syncToken: string) => ({ Id: id, SyncToken: syncToken, sparse: true });

/**
 * QBO's requestid (idempotency, ≤ 50 chars, query parameter): the same id within Intuit's window
 * returns the original response instead of repeating the operation.
 */
export function qboRequestId(parts: string[], hash: (s: string) => string): string {
  return `pw-${hash(parts.join("|")).slice(0, 44)}`;
}

/** Items usable on invoice lines (services and non-inventory products). */
export interface QboItem { id: string; name: string; type: string; incomeAccount: string | null }
export function usableItems(raw: unknown): QboItem[] {
  const items = (raw as { QueryResponse?: { Item?: { Id?: string; Name?: string; FullyQualifiedName?: string; Type?: string; Active?: boolean; IncomeAccountRef?: { name?: string } }[] } })?.QueryResponse?.Item ?? [];
  return items
    .filter((i) => i.Id && i.Active !== false && (i.Type === "Service" || i.Type === "NonInventory"))
    .map((i) => ({ id: String(i.Id), name: String(i.FullyQualifiedName ?? i.Name ?? i.Id), type: String(i.Type), incomeAccount: i.IncomeAccountRef?.name ?? null }))
    .sort((a, b) => a.name.localeCompare(b.name));
}
