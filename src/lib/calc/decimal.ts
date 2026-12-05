import Decimal from "decimal.js";

/** Isolated Decimal constructor so global config changes elsewhere can't affect money math. */
export const D = Decimal.clone({ precision: 40, rounding: Decimal.ROUND_HALF_UP });
export type Dec = InstanceType<typeof D>;
export type DecInput = string | number | Dec | null | undefined;

export function dec(v: DecInput, fallback: DecInput = 0): Dec {
  if (v === null || v === undefined || v === "") return new D(fallback ?? 0);
  if (typeof v === "number" && !Number.isFinite(v)) throw new Error("Non-finite number");
  return new D(v as Decimal.Value);
}
export function isDecimalString(s: unknown): s is string {
  return typeof s === "string" && /^-?\d+(\.\d+)?$/.test(s.trim());
}
/** Round to cents (half-up) and return a fixed 2-dp string. */
export function money2(v: Dec): string {
  return v.toDecimalPlaces(2, D.ROUND_HALF_UP).toFixed(2);
}
/** Quantity display: up to 4 dp, trailing zeros trimmed. */
export function qtyStr(v: DecInput): string {
  if (v === null || v === undefined || v === "") return "";
  return dec(v).toDecimalPlaces(4, D.ROUND_HALF_UP).toString();
}
export function formatMoney(v: DecInput, currency = "USD"): string {
  const n = dec(v).toDecimalPlaces(2, D.ROUND_HALF_UP);
  const neg = n.isNegative();
  const [i, f] = n.abs().toFixed(2).split(".");
  const grouped = i.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const sym = currency === "USD" || currency === "CAD" || currency === "AUD" ? "$" : currency === "EUR" ? "€" : currency === "GBP" ? "£" : `${currency} `;
  return `${neg ? "-" : ""}${sym}${grouped}.${f}`;
}
