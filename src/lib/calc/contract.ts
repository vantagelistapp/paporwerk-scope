import { D, dec, money2, qtyStr, type DecInput } from "./decimal";
import { priceSignedDocument, type SignedPricingLineInput, type SignedPricingResult } from "./signed";
import type { PricingSettings } from "./pricing";

/**
 * Contract math for change orders. Pure + isomorphic, decimal-only.
 *
 *   original   = baseline total (approved / signed Scope of Work price snapshot, incl. tax)
 *   approved   = Σ approved change orders' LOCKED totals (adds positive, credits negative)
 *   pending    = Σ sent / client-reviewed change orders' current totals (not yet in the contract)
 *   revised    = original + approved
 *
 * Drafts, declined and void change orders never count.
 */

/** One item of the contract baseline (price snapshot of an approved Scope of Work item). */
export interface BaselineItem {
  id: string; // base scope item id
  ref: string | null; // "1.2" in the approved revision
  proposedAction: string;
  location: string | null;
  areaId: string | null;
  trade: string;
  category: string | null;
  quantity: string | null;
  unit: string | null;
  pricingEnabled: boolean;
  materialUnitCost: string | null;
  laborUnitCost: string | null;
  laborHours: string | null;
  laborRate: string | null;
  equipmentCost: string | null;
  wastePct: string | null;
  markupPct: string | null;
  taxable: boolean;
  lineTotal: string | null; // engine line total when priced (before document discount/tax)
}

export type ContractCoStatus = "draft" | "issued" | "acknowledged" | "approved" | "declined" | "void";
export const PENDING_CO_STATUSES: readonly ContractCoStatus[] = ["issued", "acknowledged"];

export interface ContractCoInput {
  status: string;
  /** Locked total for approved COs; current computed total otherwise. */
  total: DecInput;
  scheduleImpactDays?: number | null;
}

export interface ContractSummary {
  original: string;
  approvedNet: string;
  approvedAdds: string; // Σ positive approved totals
  approvedCredits: string; // Σ negative approved totals (≤ 0)
  pending: string;
  revised: string;
  revisedWithPending: string;
  approvedCount: number;
  pendingCount: number;
  draftCount: number;
  declinedCount: number;
  voidCount: number;
  approvedScheduleDays: number;
  pendingScheduleDays: number;
}

export function summarizeContract(originalTotal: DecInput, cos: ContractCoInput[]): ContractSummary {
  const original = dec(originalTotal);
  let adds = new D(0);
  let credits = new D(0);
  let pending = new D(0);
  const n = { approved: 0, pending: 0, draft: 0, declined: 0, void: 0 };
  let aDays = 0;
  let pDays = 0;
  for (const co of cos) {
    const t = dec(co.total).toDecimalPlaces(2, D.ROUND_HALF_UP);
    if (co.status === "approved") {
      n.approved++;
      if (t.isNegative()) credits = credits.plus(t);
      else adds = adds.plus(t);
      aDays += co.scheduleImpactDays ?? 0;
    } else if ((PENDING_CO_STATUSES as readonly string[]).includes(co.status)) {
      n.pending++;
      pending = pending.plus(t);
      pDays += co.scheduleImpactDays ?? 0;
    } else if (co.status === "draft") n.draft++;
    else if (co.status === "declined") n.declined++;
    else if (co.status === "void") n.void++;
  }
  const approved = adds.plus(credits);
  const revised = original.plus(approved);
  return {
    original: money2(original),
    approvedNet: money2(approved),
    approvedAdds: money2(adds),
    approvedCredits: money2(credits),
    pending: money2(pending),
    revised: money2(revised),
    revisedWithPending: money2(revised.plus(pending)),
    approvedCount: n.approved,
    pendingCount: n.pending,
    draftCount: n.draft,
    declinedCount: n.declined,
    voidCount: n.void,
    approvedScheduleDays: aDays,
    pendingScheduleDays: pDays,
  };
}

/**
 * Quantity change relative to the baseline. The change-order line carries |delta| as its
 * quantity and is a credit when the new quantity is lower.
 */
export function quantityDelta(baselineQty: DecInput, newQty: DecInput): { delta: string; quantity: string; isCredit: boolean; zero: boolean } {
  const b = dec(baselineQty);
  const n = dec(newQty);
  if (n.isNegative()) throw new Error("New quantity cannot be negative");
  const d = n.minus(b);
  return { delta: qtyStr(d), quantity: qtyStr(d.abs()), isCredit: d.isNegative(), zero: d.isZero() };
}

/** New quantity of a modify line = baseline ± line quantity. */
export function modifiedQuantity(baselineQty: DecInput, lineQty: DecInput, isCredit: boolean): string {
  const b = dec(baselineQty);
  const q = dec(lineQty);
  return qtyStr(isCredit ? b.minus(q) : b.plus(q));
}

/** Engine input for a change-order line built from a baseline item (same unit costs as the contract). */
export function baselineLineInput(id: string, b: BaselineItem, quantity: string | null, isCredit: boolean): SignedPricingLineInput {
  return {
    id,
    quantity,
    unit: b.unit,
    materialUnitCost: b.materialUnitCost,
    laborUnitCost: b.laborUnitCost,
    laborHours: b.laborHours,
    laborRate: b.laborRate,
    equipmentCost: b.equipmentCost,
    wastePct: b.wastePct,
    markupPct: b.markupPct,
    taxable: b.taxable,
    isCredit,
  };
}

/** Prices a change order with the project's pricing engine: per-line signed deltas + totals with tax/markup. */
export function priceChangeOrder(lines: SignedPricingLineInput[], settings: PricingSettings): SignedPricingResult & { deltas: Record<string, string> } {
  const r = priceSignedDocument(lines, settings);
  const deltas: Record<string, string> = {};
  for (const l of r.lines) deltas[l.id] = l.total; // credit lines already negated
  return { ...r, deltas };
}

/** "+$1,234.00" / "-$200.00" / "$0.00". */
export function signedMoney(v: DecInput, format: (v: DecInput) => string): string {
  const d = dec(v).toDecimalPlaces(2, D.ROUND_HALF_UP);
  if (d.isZero()) return format(d);
  return d.isNegative() ? `−${format(d.abs())}` : `+${format(d)}`;
}

/** CO-001, CO-012, CO-1234. */
export const formatCoNumber = (n: number) => `CO-${String(n).padStart(3, "0")}`;

/** Basic CSV cell escaping (RFC 4180) + spreadsheet formula-injection guard. */
export function csvCell(v: unknown): string {
  let s = v === null || v === undefined ? "" : String(v);
  if (/^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
