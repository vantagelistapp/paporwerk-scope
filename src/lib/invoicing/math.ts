import { D, dec, money2, type Dec, type DecInput } from "@/lib/calc/decimal";
import { priceLine, type PricingSettings } from "@/lib/calc/pricing";
import type { BaselineItem } from "@/lib/calc/contract";
import { daysBetween } from "./terms";

/**
 * Invoice math (pure, isomorphic, decimal-only).
 *
 * Every invoice line carries a pre-tax `amount` and its own `taxAmount`:
 *   - custom lines:   amount = round2(qty × unitPrice); tax = taxable ? round2(amount × rate%) : 0
 *   - contract lines: amount and tax are the line's exact share of the contract (base contract and
 *                     approved change orders already include their own tax), so billing 40 % of a
 *                     contract bills exactly 40 % of its tax, and a final invoice + all earlier ones
 *                     add up to the contract total to the cent.
 *   subtotal = Σ amount, tax = Σ taxAmount, total = subtotal + tax.
 */

export const r2 = (v: Dec) => v.toDecimalPlaces(2, D.ROUND_HALF_UP);

export const INVOICE_STATUSES = ["draft", "sent", "partially_paid", "paid", "void"] as const;
export type InvoiceStatus = (typeof INVOICE_STATUSES)[number];
/** Status shown to people: stored status, or "overdue" for an unpaid sent invoice past its due date. */
export type InvoiceDisplayStatus = InvoiceStatus | "overdue";

export const BILLING_TYPES = ["full", "deposit", "progress", "lines"] as const;
export type BillingType = (typeof BILLING_TYPES)[number];

export const PAYMENT_METHODS = ["cash", "check", "ach", "card", "other"] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number] | "stripe";
export const PAYMENT_METHOD_LABELS: Record<PaymentMethod, string> = {
  cash: "Cash",
  check: "Check",
  ach: "ACH / bank transfer",
  card: "Card (in person)",
  other: "Other",
  stripe: "Online (card / bank)",
};

export type LineKind = "contract" | "change_order" | "item" | "deposit" | "progress" | "previous" | "custom";
export type SourceType = "contract" | "baseline_item" | "change_order" | "estimate_line" | "previous";

export interface DraftLine {
  kind: LineKind;
  description: string;
  detail?: string | null;
  quantity: string;
  unit?: string | null;
  unitPrice: string;
  amount: string;
  taxable: boolean;
  taxAmount: string;
  sourceType?: SourceType | null;
  sourceId?: string | null;
}

export function lineAmount(quantity: DecInput, unitPrice: DecInput): string {
  return money2(dec(quantity).times(dec(unitPrice)));
}
export function customLineTax(amount: DecInput, taxable: boolean, ratePct: DecInput): string {
  if (!taxable) return "0.00";
  return money2(dec(amount).times(dec(ratePct)).dividedBy(100));
}

/** A custom (manually entered) line, priced with the invoice's tax rate. */
export function customLine(input: { description: string; detail?: string | null; quantity: DecInput; unit?: string | null; unitPrice: DecInput; taxable: boolean }, ratePct: DecInput): DraftLine {
  const quantity = dec(input.quantity, 1);
  if (quantity.isNegative()) throw new Error("Quantity cannot be negative");
  const amount = lineAmount(quantity, input.unitPrice);
  return {
    kind: "custom",
    description: input.description,
    detail: input.detail ?? null,
    quantity: quantity.toString(),
    unit: input.unit ?? null,
    unitPrice: money2(dec(input.unitPrice)),
    amount,
    taxable: input.taxable,
    taxAmount: customLineTax(amount, input.taxable, ratePct),
  };
}

export interface InvoiceTotals {
  subtotal: string;
  tax: string;
  total: string;
}
export function invoiceTotals(lines: { amount: DecInput; taxAmount: DecInput }[]): InvoiceTotals {
  const sub = lines.reduce((a, l) => a.plus(dec(l.amount)), new D(0));
  const tax = lines.reduce((a, l) => a.plus(dec(l.taxAmount)), new D(0));
  return { subtotal: money2(sub), tax: money2(tax), total: money2(sub.plus(tax)) };
}

/* ───────────────────────── Allocation ───────────────────────── */

/**
 * Splits `target` across weights so the parts are rounded to cents and add up EXACTLY to target
 * (largest-remainder method; ties go to the earlier entry). Zero total weight → all on the first
 * entry with weight 0 … i.e. target goes to entry 0.
 */
export function allocate(target: DecInput, weights: DecInput[]): string[] {
  const t = r2(dec(target));
  if (!weights.length) return [];
  const w = weights.map((x) => dec(x).abs());
  const sum = w.reduce((a, x) => a.plus(x), new D(0));
  if (sum.isZero()) return w.map((_, i) => (i === 0 ? t.toFixed(2) : "0.00"));
  const cents = t.times(100);
  const raw = w.map((x) => cents.times(x).dividedBy(sum));
  const floor = raw.map((x) => x.toDecimalPlaces(0, D.ROUND_DOWN));
  let rest = cents.minus(floor.reduce((a, x) => a.plus(x), new D(0)));
  const order = raw.map((x, i) => ({ i, frac: x.minus(floor[i]).abs() })).sort((a, b) => b.frac.comparedTo(a.frac) || a.i - b.i);
  const out = [...floor];
  const step = rest.isNegative() ? -1 : 1;
  for (let k = 0; !rest.isZero() && k < order.length * 2; k++) {
    const { i } = order[k % order.length];
    out[i] = out[i].plus(step);
    rest = rest.minus(step);
  }
  return out.map((c) => c.dividedBy(100).toFixed(2));
}

/* ───────────────────────── Contract basis ───────────────────────── */

/** One billable piece of the contract: pre-tax amount (after discount) + its tax. total = amount + tax. */
export interface BasisSource {
  sourceType: SourceType;
  sourceId: string;
  description: string;
  detail: string | null;
  quantity: string | null;
  unit: string | null;
  amount: string;
  tax: string;
}

export interface ContractBasis {
  /** baseline = approved / signed Scope of Work; estimate = accepted estimate (no SOW baseline). */
  source: "baseline" | "estimate";
  label: string;
  documentId: string | null;
  revisionId: string | null;
  revisionCode: string | null;
  currency: string;
  /** The base contract as one source (sourceType "contract"). */
  base: BasisSource;
  /** The base contract itemized (amounts/taxes add up exactly to `base`). */
  items: BasisSource[];
  /** Approved change orders (locked totals). Credits are negative. */
  changeOrders: BasisSource[];
  amount: string;
  tax: string;
  total: string;
}

const total = (s: { amount: DecInput; tax: DecInput }) => dec(s.amount).plus(dec(s.tax));

/** Itemizes a contract baseline: line totals scaled by the contract discount, tax split by each item's taxable base. */
export function itemizeBaseline(items: BaselineItem[], settings: PricingSettings, base: { amount: DecInput; tax: DecInput }): BasisSource[] {
  const priced = items.filter((i) => i.pricingEnabled && i.lineTotal !== null && !dec(i.lineTotal).isZero());
  if (!priced.length) return [];
  const amounts = allocate(base.amount, priced.map((i) => i.lineTotal));
  const taxWeights = priced.map((i) => {
    if (!i.taxable) return "0";
    if (settings.taxBasis !== "materials_only") return i.lineTotal;
    const p = priceLine(
      { id: i.id, quantity: i.quantity, unit: i.unit, materialUnitCost: i.materialUnitCost, laborUnitCost: i.laborUnitCost, laborHours: i.laborHours, laborRate: i.laborRate, equipmentCost: i.equipmentCost, wastePct: i.wastePct, markupPct: i.markupPct, taxable: i.taxable },
      settings,
    );
    return p._materialWithMarkup.toString();
  });
  const anyTaxWeight = taxWeights.some((w) => !dec(w).isZero());
  const taxes = anyTaxWeight ? allocate(base.tax, taxWeights) : allocate(base.tax, priced.map((i) => i.lineTotal));
  return priced.map((i, k) => ({
    sourceType: "baseline_item" as const,
    sourceId: i.id,
    description: i.proposedAction,
    detail: [i.ref ? `Item ${i.ref}` : null, i.location].filter(Boolean).join(" · ") || null,
    quantity: i.quantity,
    unit: i.unit,
    amount: amounts[k],
    tax: taxes[k],
  }));
}

/** Itemizes an accepted estimate from its frozen pricing lines (tax split pro rata). */
export function itemizeEstimate(revisionId: string, lines: { ref: string; description: string; location: string | null; quantity: string | null; unitLabel: string | null; total: string }[], base: { amount: DecInput; tax: DecInput }): BasisSource[] {
  const priced = lines.filter((l) => !dec(l.total).isZero());
  if (!priced.length) return [];
  const amounts = allocate(base.amount, priced.map((l) => l.total));
  const taxes = allocate(base.tax, priced.map((l) => l.total));
  return priced.map((l, k) => ({
    sourceType: "estimate_line" as const,
    sourceId: `${revisionId}:${l.ref}`,
    description: l.description,
    detail: [`Item ${l.ref}`, l.location].filter(Boolean).join(" · "),
    quantity: l.quantity,
    unit: l.unitLabel,
    amount: amounts[k],
    tax: taxes[k],
  }));
}

export function basisTotals(base: { amount: DecInput; tax: DecInput }, cos: { amount: DecInput; tax: DecInput }[]) {
  const amount = cos.reduce((a, c) => a.plus(dec(c.amount)), dec(base.amount));
  const tax = cos.reduce((a, c) => a.plus(dec(c.tax)), dec(base.tax));
  return { amount: money2(amount), tax: money2(tax), total: money2(amount.plus(tax)) };
}

/* ───────────────────────── Billing builders ───────────────────────── */

/** What earlier (non-void) invoices of the project already billed. */
export interface BilledToDate {
  amount: string; // Σ subtotal
  tax: string; // Σ tax
  total: string;
  numbers: string[];
}
export const NOTHING_BILLED: BilledToDate = { amount: "0.00", tax: "0.00", total: "0.00", numbers: [] };

function previousLine(billed: BilledToDate): DraftLine | null {
  if (dec(billed.total).isZero() && dec(billed.amount).isZero()) return null;
  const amount = money2(dec(billed.amount).negated());
  return {
    kind: "previous",
    description: "Less previously invoiced",
    detail: billed.numbers.length ? billed.numbers.join(", ") : null,
    quantity: "1",
    unit: null,
    unitPrice: amount,
    amount,
    taxable: false,
    taxAmount: money2(dec(billed.tax).negated()),
    sourceType: "previous",
    sourceId: null,
  };
}

const sourceLine = (s: BasisSource, kind: LineKind): DraftLine => ({
  kind,
  description: s.description,
  detail: s.detail,
  quantity: "1",
  unit: null,
  unitPrice: s.amount,
  amount: s.amount,
  taxable: !dec(s.tax).isZero(),
  taxAmount: s.tax,
  sourceType: s.sourceType,
  sourceId: s.sourceId,
});

/** Full contract (final / balance) invoice: base contract + approved change orders − earlier invoices. */
export function fullContractLines(basis: ContractBasis, billed: BilledToDate): DraftLine[] {
  const lines: DraftLine[] = [sourceLine(basis.base, "contract"), ...basis.changeOrders.map((c) => sourceLine(c, "change_order"))];
  const prev = previousLine(billed);
  if (prev) lines.push(prev);
  return lines;
}

const pctLabel = (p: DecInput) => `${dec(p).toDecimalPlaces(2, D.ROUND_HALF_UP).toString()}%`;

/**
 * Deposit: a percent of the contract total, or a fixed amount. With a contract, the deposit carries
 * its proportional share of the contract's tax (so later invoices stay exact); without one it is a
 * single untaxed line (fixed amount only).
 */
export function depositLines(basis: ContractBasis | null, d: { percent?: DecInput; amount?: DecInput }, formatMoney: (v: DecInput) => string): DraftLine[] {
  const hasPct = d.percent !== undefined && d.percent !== null && d.percent !== "";
  if (hasPct && !basis) throw new Error("A percentage deposit needs an approved contract or accepted estimate.");
  const contractTotal = basis ? dec(basis.total) : null;
  const target = hasPct ? r2(contractTotal!.times(dec(d.percent)).dividedBy(100)) : r2(dec(d.amount));
  if (!target.greaterThan(0)) throw new Error("The deposit must be more than zero.");
  const description = hasPct ? `Deposit — ${pctLabel(d.percent)} of contract` : "Deposit";
  const detail = basis ? `${basis.label} · contract total ${formatMoney(basis.total)}` : null;
  let amount = target;
  let tax = new D(0);
  if (basis && contractTotal && contractTotal.greaterThan(0)) {
    amount = r2(target.times(dec(basis.amount)).dividedBy(contractTotal));
    tax = target.minus(amount);
  }
  return [{ kind: "deposit", description, detail, quantity: "1", unit: null, unitPrice: amount.toFixed(2), amount: amount.toFixed(2), taxable: !tax.isZero(), taxAmount: tax.toFixed(2), sourceType: "contract", sourceId: null }];
}

/**
 * Progress (percent complete): bills the contract × percent, less everything already invoiced
 * (deposits included). Throws when that is nothing.
 */
export function progressLines(basis: ContractBasis, percent: DecInput, billed: BilledToDate, formatMoney: (v: DecInput) => string): DraftLine[] {
  const p = dec(percent);
  if (!p.greaterThan(0) || p.greaterThan(100)) throw new Error("Percent complete must be between 0 and 100.");
  const target = r2(dec(basis.total).times(p).dividedBy(100));
  if (!target.greaterThan(dec(billed.total)))
    throw new Error(`${formatMoney(billed.total)} is already invoiced — that's at least ${pctLabel(p)} of the contract. Choose a higher percent complete.`);
  const amount = r2(dec(basis.amount).times(p).dividedBy(100));
  const tax = target.minus(amount);
  const lines: DraftLine[] = [
    {
      kind: "progress",
      description: `Work completed to date — ${pctLabel(p)} of contract`,
      detail: `${basis.label} · contract total ${formatMoney(basis.total)}`,
      quantity: "1",
      unit: null,
      unitPrice: amount.toFixed(2),
      amount: amount.toFixed(2),
      taxable: !tax.isZero(),
      taxAmount: tax.toFixed(2),
      sourceType: "contract",
      sourceId: null,
    },
  ];
  const prev = previousLine(billed);
  if (prev) lines.push(prev);
  return lines;
}

/** Lines for selected contract pieces (items / change orders), each billed in full. */
export function selectedSourceLines(sources: BasisSource[]): DraftLine[] {
  return sources.map((s) => sourceLine(s, s.sourceType === "change_order" ? "change_order" : "item"));
}

/* ───────────────────────── Over-billing guard ───────────────────────── */

export interface OverContractCheck {
  over: boolean;
  /** How much the project would be billed beyond the contract value (0 when within). */
  overBy: string;
  contractTotal: string | null;
  billedIncludingThis: string;
}
/** Compares (already billed + this invoice) to the contract value. No contract → never "over". */
export function checkOverContract(contractTotal: DecInput | null, billedBefore: DecInput, thisTotal: DecInput): OverContractCheck {
  const after = dec(billedBefore).plus(dec(thisTotal));
  if (contractTotal === null || contractTotal === undefined) return { over: false, overBy: "0.00", contractTotal: null, billedIncludingThis: money2(after) };
  const overBy = after.minus(dec(contractTotal));
  return { over: overBy.greaterThan(0), overBy: money2(D.max(overBy, 0)), contractTotal: money2(dec(contractTotal)), billedIncludingThis: money2(after) };
}

/* ───────────────────────── Payments & status ───────────────────────── */

/** Stored status after payments change (void and draft-without-payments are kept). */
export function statusAfterPayments(current: InvoiceStatus, totalIn: DecInput, paidIn: DecInput): InvoiceStatus {
  if (current === "void") return "void";
  const paid = dec(paidIn);
  const t = dec(totalIn);
  if (paid.isZero() || paid.isNegative()) return current === "draft" ? "draft" : "sent";
  if (paid.greaterThanOrEqualTo(t)) return "paid";
  return "partially_paid";
}

export function balanceOf(totalIn: DecInput, paidIn: DecInput): string {
  return money2(dec(totalIn).minus(dec(paidIn)));
}

/** A manual payment must be > 0 and ≤ the balance due. Returns an error message or null. */
export function paymentProblem(amountIn: DecInput, balanceIn: DecInput, formatMoney: (v: DecInput) => string): string | null {
  const a = dec(amountIn);
  if (!a.greaterThan(0)) return "Enter an amount greater than zero.";
  if (a.decimalPlaces() > 2) return "Use at most 2 decimal places.";
  const b = dec(balanceIn);
  if (!b.greaterThan(0)) return "This invoice has no balance due.";
  if (a.greaterThan(b)) return `That's more than the balance due (${formatMoney(b)}).`;
  return null;
}

export function isOverdue(status: string, dueDate: string | null, today: string): boolean {
  return (status === "sent" || status === "partially_paid") && !!dueDate && dueDate < today;
}
export function displayStatus(status: string, dueDate: string | null, today: string): InvoiceDisplayStatus {
  if (isOverdue(status, dueDate, today)) return "overdue";
  return ((INVOICE_STATUSES as readonly string[]).includes(status) ? status : "draft") as InvoiceStatus;
}
export function daysOverdue(dueDate: string, today: string): number {
  return Math.max(0, daysBetween(dueDate, today));
}

/** Allowed manual transitions (payments move sent ↔ partially_paid ↔ paid automatically). */
export function canTransition(from: InvoiceStatus, to: "sent" | "draft" | "void", ctx: { paid: DecInput; lineCount: number; total: DecInput }): string | null {
  if (from === "void") return "This invoice is void.";
  if (to === "sent") {
    if (from !== "draft") return null; // already out
    if (!ctx.lineCount) return "Add at least one line before sending.";
    if (!dec(ctx.total).greaterThan(0)) return "The invoice total must be more than zero.";
    return null;
  }
  if (to === "draft") {
    if (from === "draft") return null;
    if (dec(ctx.paid).greaterThan(0)) return "Remove the recorded payments before editing this invoice.";
    return null;
  }
  // void
  if (dec(ctx.paid).greaterThan(0)) return "Remove the recorded payments before voiding this invoice.";
  return null;
}

/** Integer minor units for Stripe (2-decimal currencies only). */
export function toCents(v: DecInput): number {
  const c = dec(v).times(100);
  if (!c.isInteger()) throw new Error("Amount has more than 2 decimal places");
  return c.toNumber();
}
export function fromCents(cents: number): string {
  return money2(new D(cents).dividedBy(100));
}
export const total2 = (s: { amount: DecInput; tax: DecInput }) => money2(total(s));
