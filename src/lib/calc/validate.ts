import { D } from "./decimal";

/**
 * Pure validation for decimal form fields (money, percentages, quantities). Shared by
 * server zod schemas and client inline validation so both give the same message.
 * Returns an error message, or null when valid. Empty input is valid (= not set).
 */
export interface DecimalRule {
  min?: string | number;
  max?: string | number;
  maxDp?: number; // default 4
  label?: string;
}

export const PERCENT_RULE: DecimalRule = { min: 0, max: 100, maxDp: 4 };
export const MARKUP_RULE: DecimalRule = { min: 0, max: 500, maxDp: 4 };
export const MONEY_RULE: DecimalRule = { min: 0, max: "9999999999.9999", maxDp: 4 };
export const QTY_RULE: DecimalRule = { min: 0, max: "9999999999.9999", maxDp: 4 };

const DEC_RE = /^\d+(\.\d+)?$/;

/** Normalise user typing: trims, strips thousands separators / currency symbols / %. */
export function normalizeDecimalInput(s: string | null | undefined): string {
  if (s === null || s === undefined) return "";
  return String(s).trim().replace(/[,$€£%\s]/g, "").replace(/^\./, "0.");
}

export function checkDecimal(raw: string | null | undefined, rule: DecimalRule): string | null {
  const s = normalizeDecimalInput(raw);
  const label = rule.label ?? "Value";
  if (s === "") return null;
  if (s.startsWith("-")) return `${label} cannot be negative`;
  if (!DEC_RE.test(s)) return `${label} must be a number`;
  const dp = s.includes(".") ? s.split(".")[1].length : 0;
  const maxDp = rule.maxDp ?? 4;
  if (dp > maxDp) return `${label} allows at most ${maxDp} decimal places`;
  const v = new D(s);
  if (rule.min !== undefined && v.lessThan(rule.min)) return `${label} must be at least ${rule.min}`;
  if (rule.max !== undefined && v.greaterThan(rule.max)) return `${label} must be at most ${new D(rule.max).toString()}`;
  return null;
}
