import { D, dec } from "./decimal";
import { priceDocument, type PricedLine, type PricingLineInput, type PricingResult, type PricingSettings } from "./pricing";

/**
 * Signed pricing for change orders. Credit lines (work removed from the contract) are
 * priced by the SAME engine as positive work, then subtracted:
 *
 *   adds     = priceDocument(non-credit lines, settings)
 *   credits  = priceDocument(credit lines, settings with NO discount)
 *   subtotal = adds.subtotal − credits.subtotal       (may be negative = net credit)
 *   discount = adds.discount                          (discounts apply to added work only)
 *   tax      = adds.tax − credits.tax                 (tax on removed taxable work is credited)
 *   total    = adds.total − credits.total
 *
 * Credit lines appear in `lines` with negated money fields so rows still add up to the
 * subtotal. Without credit lines the result is identical to `priceDocument`.
 */
export interface SignedPricingLineInput extends PricingLineInput {
  isCredit?: boolean | null;
}
export interface SignedPricingResult extends PricingResult {
  addsSubtotal: string;
  creditsSubtotal: string; // positive amount being credited (before tax)
  creditsTotal: string; // positive amount being credited (incl. tax)
  hasCredits: boolean;
}

const neg = (s: string) => {
  const v = dec(s);
  return v.isZero() ? v.toFixed(2) : v.negated().toFixed(2);
};

export function negatePricedLine(l: PricedLine): PricedLine {
  return {
    ...l,
    material: neg(l.material),
    waste: neg(l.waste),
    labor: neg(l.labor),
    equipment: neg(l.equipment),
    direct: neg(l.direct),
    markup: neg(l.markup),
    total: neg(l.total),
    unitPrice: l.unitPrice === null ? null : neg(l.unitPrice),
  };
}

export function priceSignedDocument(lines: SignedPricingLineInput[], s: PricingSettings): SignedPricingResult {
  const addLines = lines.filter((l) => !l.isCredit);
  const creditLines = lines.filter((l) => !!l.isCredit);
  const adds = priceDocument(addLines, s);
  if (creditLines.length === 0) {
    return { ...adds, addsSubtotal: adds.subtotal, creditsSubtotal: "0.00", creditsTotal: "0.00", hasCredits: false };
  }
  const credits = priceDocument(creditLines, { ...s, discountType: "none", discountValue: 0 });
  const byId = new Map<string, PricedLine>();
  for (const l of adds.lines) byId.set(l.id, l);
  for (const l of credits.lines) byId.set(l.id, negatePricedLine(l));
  const minus = (a: string, b: string) => dec(a).minus(dec(b)).toDecimalPlaces(2, D.ROUND_HALF_UP).toFixed(2);
  return {
    lines: lines.map((l) => byId.get(l.id)!),
    subtotal: minus(adds.subtotal, credits.subtotal),
    discount: adds.discount,
    taxableBase: minus(adds.taxableBase, credits.taxableBase),
    tax: minus(adds.tax, credits.tax),
    total: minus(adds.total, credits.total),
    materialTotal: minus(adds.materialTotal, credits.materialTotal),
    laborTotal: minus(adds.laborTotal, credits.laborTotal),
    equipmentTotal: minus(adds.equipmentTotal, credits.equipmentTotal),
    markupTotal: minus(adds.markupTotal, credits.markupTotal),
    assumptions: [
      ...adds.assumptions,
      `Credit lines (work removed from scope) are priced on the same basis and subtracted${dec(s.taxRatePct).isZero() ? "" : ", including their tax"}; discounts apply to added work only.`,
    ],
    addsSubtotal: adds.subtotal,
    creditsSubtotal: credits.subtotal,
    creditsTotal: credits.total,
    hasCredits: true,
  };
}
