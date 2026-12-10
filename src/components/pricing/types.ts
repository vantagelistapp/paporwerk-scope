import type { scopeItems, estimates, measurements } from "@/server/db/schema";
import { dec } from "@/lib/calc/decimal";
import type { PricingSettings } from "@/lib/calc/pricing";
import type { SignedPricingLineInput } from "@/lib/calc/signed";

/** Lean, serialisable view of a scope item for the pricing editors. */
export interface ClientItem {
  id: string;
  areaId: string | null;
  locationLabel: string | null;
  trade: string;
  proposedAction: string;
  status: string;
  changeOrderId: string | null;
  needsReview: boolean;
  // editable (decimal strings, "" = not set)
  pricingEnabled: boolean;
  quantity: string;
  unit: string;
  quantityStatus: string;
  quantityNote: string;
  materialUnitCost: string;
  laborUnitCost: string;
  laborHours: string;
  laborRate: string;
  equipmentCost: string;
  wastePct: string;
  markupPct: string;
  taxable: boolean;
  isCredit: boolean;
}
export type EditableKey =
  | "pricingEnabled" | "quantity" | "unit" | "quantityStatus" | "materialUnitCost" | "laborUnitCost" | "laborHours"
  | "laborRate" | "equipmentCost" | "wastePct" | "markupPct" | "taxable" | "isCredit";
export type ItemPatch = Partial<Pick<ClientItem, EditableKey>>;

export interface ClientEstimate {
  taxRatePct: string;
  defaultMarkupPct: string;
  defaultWastePct: string;
  discountType: "none" | "percent" | "amount";
  discountValue: string;
  taxBasis: "taxable_items" | "materials_only";
  validDays: string;
  notes: string;
}

export interface ClientMeasurement {
  id: string;
  label: string;
  value: string;
  unit: string;
  formula: string | null;
  inputs: Record<string, string> | null;
  status: string;
  scopeItemId: string | null;
  areaId: string | null;
  createdBy: string | null;
  /** Photo a markup dimension line was saved from (optional for older callers). */
  photoId?: string | null;
  /** Length as typed on the markup pad, e.g. 12' 4". */
  rawText?: string | null;
}

/** Trim NUMERIC "12.5000" → "12.5"; null → "". */
export const trimDec = (v: string | null | undefined) => (v === null || v === undefined || v === "" ? "" : dec(v).toString());

export function toClientItem(i: typeof scopeItems.$inferSelect): ClientItem {
  return {
    id: i.id,
    areaId: i.areaId,
    locationLabel: i.locationLabel,
    trade: i.trade,
    proposedAction: i.proposedAction,
    status: i.status,
    changeOrderId: i.changeOrderId,
    needsReview: i.needsReview,
    pricingEnabled: i.pricingEnabled,
    quantity: trimDec(i.quantity),
    unit: i.unit ?? "",
    quantityStatus: i.quantityStatus,
    quantityNote: i.quantityNote ?? "",
    materialUnitCost: trimDec(i.materialUnitCost),
    laborUnitCost: trimDec(i.laborUnitCost),
    laborHours: trimDec(i.laborHours),
    laborRate: trimDec(i.laborRate),
    equipmentCost: trimDec(i.equipmentCost),
    wastePct: trimDec(i.wastePct),
    markupPct: trimDec(i.markupPct),
    taxable: i.taxable,
    isCredit: i.isCredit,
  };
}

export function toClientEstimate(e: typeof estimates.$inferSelect): ClientEstimate {
  return {
    taxRatePct: trimDec(e.taxRatePct),
    defaultMarkupPct: trimDec(e.defaultMarkupPct),
    defaultWastePct: trimDec(e.defaultWastePct),
    discountType: (["none", "percent", "amount"].includes(e.discountType) ? e.discountType : "none") as ClientEstimate["discountType"],
    discountValue: trimDec(e.discountValue),
    taxBasis: e.taxBasis === "materials_only" ? "materials_only" : "taxable_items",
    validDays: e.validDays === null ? "" : String(e.validDays),
    notes: e.notes ?? "",
  };
}

export function toClientMeasurement(m: typeof measurements.$inferSelect): ClientMeasurement {
  return {
    id: m.id,
    label: m.label,
    value: trimDec(m.value),
    unit: m.unit,
    formula: m.formula,
    inputs: (m.inputs as Record<string, string> | null) ?? null,
    status: m.status,
    scopeItemId: m.scopeItemId,
    areaId: m.areaId,
    createdBy: m.createdBy,
    photoId: m.photoId,
    rawText: m.source === "photo" ? m.rawText : null,
  };
}

/** Invalid / partially typed numbers are treated as "not set" for live totals. */
const num = (s: string) => (s && /^\d+(\.\d+)?$/.test(s) ? s : null);

export function clientSettings(e: ClientEstimate): PricingSettings {
  return {
    taxRatePct: num(e.taxRatePct) ?? 0,
    defaultMarkupPct: num(e.defaultMarkupPct) ?? 0,
    defaultWastePct: num(e.defaultWastePct) ?? 0,
    discountType: e.discountType,
    discountValue: num(e.discountValue) ?? 0,
    taxBasis: e.taxBasis,
  };
}

export function clientLine(i: ClientItem): SignedPricingLineInput {
  return {
    id: i.id,
    quantity: num(i.quantity),
    unit: i.unit || null,
    materialUnitCost: num(i.materialUnitCost),
    laborUnitCost: num(i.laborUnitCost),
    laborHours: num(i.laborHours),
    laborRate: num(i.laborRate),
    equipmentCost: num(i.equipmentCost),
    wastePct: num(i.wastePct),
    markupPct: num(i.markupPct),
    taxable: i.taxable,
    isCredit: i.isCredit,
  };
}

export const isPricedClient = (i: ClientItem) => i.pricingEnabled && i.status !== "excluded";

/** Same item with every money field blanked — for people without `pricing.view` (field techs). */
export function withoutPricing(i: ClientItem): ClientItem {
  return { ...i, pricingEnabled: false, materialUnitCost: "", laborUnitCost: "", laborHours: "", laborRate: "", equipmentCost: "", wastePct: "", markupPct: "", taxable: false, isCredit: false };
}
