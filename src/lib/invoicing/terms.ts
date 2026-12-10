/**
 * Invoice payment terms + calendar-date helpers (pure, isomorphic). Dates are ISO "YYYY-MM-DD"
 * strings (Postgres `date`), computed in UTC so the same input always gives the same due date.
 */
export const PAYMENT_TERMS = ["due_on_receipt", "net_7", "net_15", "net_30", "net_45", "net_60"] as const;
export type PaymentTerms = (typeof PAYMENT_TERMS)[number];

export const PAYMENT_TERMS_META: Record<PaymentTerms, { label: string; days: number }> = {
  due_on_receipt: { label: "Due on receipt", days: 0 },
  net_7: { label: "Net 7", days: 7 },
  net_15: { label: "Net 15", days: 15 },
  net_30: { label: "Net 30", days: 30 },
  net_45: { label: "Net 45", days: 45 },
  net_60: { label: "Net 60", days: 60 },
};

export const isPaymentTerms = (v: unknown): v is PaymentTerms => typeof v === "string" && (PAYMENT_TERMS as readonly string[]).includes(v);
export const termsLabel = (t: string | null | undefined) => (isPaymentTerms(t) ? PAYMENT_TERMS_META[t].label : t || "—");

export const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Today's calendar date (UTC) as YYYY-MM-DD. */
export function todayIso(now: Date = new Date()): string {
  return now.toISOString().slice(0, 10);
}

export function addDaysIso(iso: string, days: number): string {
  if (!ISO_DATE.test(iso)) throw new Error(`Bad date ${iso}`);
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function dueDateFor(issueDate: string, terms: PaymentTerms): string {
  return addDaysIso(issueDate, PAYMENT_TERMS_META[terms].days);
}

/** Whole days from `a` to `b` (b − a). */
export function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 864e5);
}

/** "Dec 10, 2026" for an ISO date (no timezone shift). */
export function fmtIsoDate(iso: string | null | undefined): string {
  if (!iso || !ISO_DATE.test(iso)) return "—";
  return new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
}
