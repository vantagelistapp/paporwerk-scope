import { D, dec, money2, type Dec, type DecInput } from "./decimal";

/**
 * Deterministic pricing engine. Pure functions, decimal arithmetic only.
 *
 * Per line:
 *   material  = qty × materialUnitCost × (1 + waste%)
 *   labor     = laborUnitCost ? qty × laborUnitCost : laborHours × laborRate
 *   equipment = equipmentCost (flat)
 *   direct    = material + labor + equipment
 *   markup    = direct × markup%            (line markup, else estimate default)
 *   lineTotal = round2(direct + markup)
 *
 * Document:
 *   subtotal  = Σ lineTotal                (sum of ROUNDED lines → rows always add up)
 *   discount  = percent: round2(subtotal × d%) | amount: min(d, subtotal)
 *   taxBase   = taxable_items: Σ taxable lineTotal × (1 − discount/subtotal)
 *               materials_only: Σ taxable material(+waste, +proportional markup) × (1 − discount/subtotal)
 *   tax       = round2(taxBase × tax%)
 *   total     = subtotal − discount + tax
 */

export interface PricingLineInput {
  id: string;
  quantity: DecInput; // null → treated as 1 when unit is "ls", otherwise 0 and flagged
  unit?: string | null;
  materialUnitCost?: DecInput;
  laborUnitCost?: DecInput;
  laborHours?: DecInput;
  laborRate?: DecInput;
  equipmentCost?: DecInput;
  wastePct?: DecInput; // null → estimate default
  markupPct?: DecInput; // null → estimate default
  taxable?: boolean;
}

export interface PricingSettings {
  taxRatePct: DecInput;
  defaultMarkupPct?: DecInput;
  defaultWastePct?: DecInput;
  discountType?: "none" | "percent" | "amount";
  discountValue?: DecInput;
  taxBasis?: "taxable_items" | "materials_only";
  /**
   * Change orders only (priceSignedDocument): percent discount applied to CREDIT lines, i.e. the
   * contract's discount ratio, so removed work is credited at the price the client actually agreed to.
   */
  creditDiscountPct?: DecInput;
}

export interface PricedLine {
  id: string;
  quantity: string;
  material: string;
  waste: string;
  labor: string;
  equipment: string;
  direct: string;
  markup: string;
  total: string; // rounded to cents
  unitPrice: string | null; // total / qty, informational
  warnings: string[];
}

export interface PricingResult {
  lines: PricedLine[];
  subtotal: string;
  discount: string;
  taxableBase: string;
  tax: string;
  total: string;
  materialTotal: string;
  laborTotal: string;
  equipmentTotal: string;
  markupTotal: string;
  assumptions: string[]; // human-readable calculation assumptions for documents
}

const isSet = (v: DecInput) => v !== null && v !== undefined && v !== "";

export function priceLine(line: PricingLineInput, s: PricingSettings): PricedLine & { _materialWithMarkup: Dec; _total: Dec } {
  const warnings: string[] = [];
  let q: Dec;
  if (isSet(line.quantity)) q = dec(line.quantity);
  else if (line.unit === "ls") q = new D(1);
  else {
    q = new D(0);
    if (isSet(line.materialUnitCost) || isSet(line.laborUnitCost)) warnings.push("Quantity missing — per-unit costs not applied");
  }
  if (q.isNegative()) throw new Error(`Negative quantity on line ${line.id}`);

  const wastePct = isSet(line.wastePct) ? dec(line.wastePct) : dec(s.defaultWastePct);
  const markupPct = isSet(line.markupPct) ? dec(line.markupPct) : dec(s.defaultMarkupPct);

  const materialBase = q.times(dec(line.materialUnitCost));
  const waste = materialBase.times(wastePct).dividedBy(100);
  const material = materialBase.plus(waste);

  let labor: Dec;
  if (isSet(line.laborUnitCost)) labor = q.times(dec(line.laborUnitCost));
  else labor = dec(line.laborHours).times(dec(line.laborRate));
  if (isSet(line.laborHours) !== isSet(line.laborRate) && !isSet(line.laborUnitCost))
    warnings.push("Labor hours and rate must both be set");

  const equipment = dec(line.equipmentCost);
  const direct = material.plus(labor).plus(equipment);
  const markup = direct.times(markupPct).dividedBy(100);
  const totalExact = direct.plus(markup);
  const total = totalExact.toDecimalPlaces(2, D.ROUND_HALF_UP);
  const materialWithMarkup = material.plus(material.times(markupPct).dividedBy(100));

  return {
    id: line.id,
    quantity: q.toString(),
    material: money2(material),
    waste: money2(waste),
    labor: money2(labor),
    equipment: money2(equipment),
    direct: money2(direct),
    markup: money2(markup),
    total: total.toFixed(2),
    unitPrice: q.isZero() ? null : money2(total.dividedBy(q)),
    warnings,
    _materialWithMarkup: materialWithMarkup,
    _total: total,
  };
}

export function priceDocument(lines: PricingLineInput[], s: PricingSettings): PricingResult {
  const priced = lines.map((l) => ({ input: l, out: priceLine(l, s) }));
  const subtotal = priced.reduce((a, p) => a.plus(p.out._total), new D(0));

  let discount = new D(0);
  const dt = s.discountType ?? "none";
  if (dt === "percent") discount = subtotal.times(dec(s.discountValue)).dividedBy(100).toDecimalPlaces(2, D.ROUND_HALF_UP);
  else if (dt === "amount") discount = D.min(dec(s.discountValue), subtotal).toDecimalPlaces(2, D.ROUND_HALF_UP);
  if (discount.isNegative()) throw new Error("Discount cannot be negative");
  const keepRatio = subtotal.isZero() ? new D(1) : subtotal.minus(discount).dividedBy(subtotal);

  const basis = s.taxBasis ?? "taxable_items";
  const rawTaxBase = priced
    .filter((p) => p.input.taxable !== false)
    .reduce((a, p) => a.plus(basis === "materials_only" ? p.out._materialWithMarkup : p.out._total), new D(0));
  const taxableBase = rawTaxBase.times(keepRatio).toDecimalPlaces(2, D.ROUND_HALF_UP);
  const tax = taxableBase.times(dec(s.taxRatePct)).dividedBy(100).toDecimalPlaces(2, D.ROUND_HALF_UP);
  const total = subtotal.minus(discount).plus(tax);

  const sum = (k: "material" | "labor" | "equipment" | "markup") =>
    priced.reduce((a, p) => a.plus(dec(p.out[k])), new D(0));

  const assumptions: string[] = [];
  if (!dec(s.defaultWastePct).isZero()) assumptions.push(`Default material waste allowance ${dec(s.defaultWastePct).toString()}% unless stated per line.`);
  if (!dec(s.defaultMarkupPct).isZero()) assumptions.push(`Default markup ${dec(s.defaultMarkupPct).toString()}% unless stated per line.`);
  if (!dec(s.taxRatePct).isZero())
    assumptions.push(`Tax ${dec(s.taxRatePct).toString()}% applied to ${basis === "materials_only" ? "taxable materials" : "taxable line items"}${discount.isZero() ? "" : " after discount"}.`);
  assumptions.push("Line totals are rounded to the cent; the subtotal is the sum of rounded line totals.");

  return {
    lines: priced.map(({ out }) => {
      const { _materialWithMarkup, _total, ...rest } = out;
      void _materialWithMarkup; void _total;
      return rest;
    }),
    subtotal: subtotal.toFixed(2),
    discount: discount.toFixed(2),
    taxableBase: taxableBase.toFixed(2),
    tax: tax.toFixed(2),
    total: total.toFixed(2),
    materialTotal: money2(sum("material")),
    laborTotal: money2(sum("labor")),
    equipmentTotal: money2(sum("equipment")),
    markupTotal: money2(sum("markup")),
    assumptions,
  };
}
