import {
  Bath, Brush, Building2, DoorOpen, Droplets, Fan, Fence, Hammer, Home, Layers, LayoutGrid, Leaf, PaintRoller, Plug, Refrigerator,
  ShieldCheck, Sparkles, SquareStack, Wrench, type LucideIcon,
} from "lucide-react";
import { TRADE_LABELS, UNITS, type Trade, type UnitCode } from "@/lib/contracts/domain";

/** Field-friendly unit labels used on the mobile project/item screens ("sq ft", "lf", "ea"). */
export const UNIT_DISPLAY: Record<UnitCode, string> = {
  lf: "lf", sf: "sq ft", cf: "cu ft", cy: "cu yd", sq: "squares", ea: "ea", hr: "hr", ls: "lump sum", gal: "gal", day: "days",
};
export const UNIT_OPTIONS = UNITS.map((u) => ({ value: u, label: UNIT_DISPLAY[u] }));

export function unitDisplay(u: string | null | undefined): string {
  if (!u) return "";
  return (UNITS as readonly string[]).includes(u) ? UNIT_DISPLAY[u as UnitCode] : u;
}

const trimNum = (q: string) => (q.includes(".") ? q.replace(/0+$/, "").replace(/\.$/, "") : q);

/** "~ 32 sq ft" for approximate/unverified quantities, "1 ea" for confirmed ones, null when not stated. */
export function qtyDisplay(q: string | null, u: string | null, status: string): string | null {
  if (q === null || q === "") return null;
  const approx = status === "approximate" || status === "needs_verification";
  return `${approx ? "~ " : ""}${trimNum(q)}${u ? ` ${unitDisplay(u)}` : ""}`;
}

export const tradeLabel = (t: string) => TRADE_LABELS[t as Trade] ?? t;

const TRADE_ICONS: Partial<Record<Trade, LucideIcon>> = {
  drywall: SquareStack, painting: PaintRoller, flooring: LayoutGrid, carpentry: Hammer, cabinetry: Layers, countertops: Layers, tile: LayoutGrid,
  roofing: Home, siding: Building2, gutters: Droplets, plumbing: Droplets, electrical: Plug, hvac: Fan, doors_windows: DoorOpen,
  insulation: Layers, fencing: Fence, concrete: Building2, masonry: Building2, decking: Hammer, landscaping: Leaf, appliances: Refrigerator,
  cleaning: Sparkles, pest: ShieldCheck, restoration: Brush, demolition: Hammer, maintenance: Wrench, turnover: Bath,
};
export const tradeIcon = (t: string): LucideIcon => TRADE_ICONS[t as Trade] ?? Wrench;

export const PRIORITY_DOT: Record<string, string> = {
  low: "bg-info",
  normal: "bg-warning",
  high: "bg-danger/70",
  urgent: "bg-danger",
};
