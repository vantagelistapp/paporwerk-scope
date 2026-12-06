import { cn } from "@/components/ui/cn";
import { createElement } from "react";
import { tradeIcon, tradeLabel } from "./format";

/** Small uppercase cyan-outlined trade pill (e.g. DRYWALL), as in the mockup. */
export function TradeChip({ trade, className }: { trade: string; className?: string }) {
  return (
    <span className={cn("inline-flex h-5 items-center rounded-md border border-brand/70 px-1.5 text-[10.5px] font-semibold tracking-wider text-brand uppercase", className)}>
      {tradeLabel(trade)}
    </span>
  );
}

/** Neutral outline icon for a trade (used when an item has no photo). */
export function TradeIcon({ trade, className }: { trade: string; className?: string }) {
  return createElement(tradeIcon(trade), { className, "aria-hidden": true });
}
