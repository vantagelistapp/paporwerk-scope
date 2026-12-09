/**
 * Pure review-flag bookkeeping for scope items: which flags a user edit resolves.
 * Safety/specialist flags are never cleared implicitly — only by an explicit resolveFlag.
 */
import type { ReviewFlag, ReviewFlagCode } from "@/lib/contracts/trace";

export interface ReviewPatch {
  quantity?: string | null;
  unit?: string | null;
  quantityStatus?: string | null;
  areaId?: string | null;
  locationLabel?: string | null;
  trade?: string | null;
  proposedAction?: string | null;
}

export function asFlags(v: unknown): ReviewFlag[] {
  return Array.isArray(v) ? (v.filter((f) => f && typeof f === "object" && typeof (f as ReviewFlag).code === "string") as ReviewFlag[]) : [];
}

/** Flags remaining after applying a user edit. `nextQuantityStatus` is the status after the edit. */
export function resolveFlagsForPatch(flags: ReviewFlag[], patch: ReviewPatch, nextQuantityStatus: string): ReviewFlag[] {
  const drop = new Set<ReviewFlagCode>();
  const hasQty = patch.quantity !== undefined && patch.quantity !== null && patch.quantity !== "";
  if (hasQty) {
    drop.add("quantity_missing");
    if (nextQuantityStatus === "confirmed") drop.add("quantity_uncertain");
  }
  if (patch.quantityStatus === "confirmed" && patch.quantity !== null) drop.add("quantity_uncertain");
  if (patch.unit) drop.add("unit_ambiguous");
  if (patch.areaId || (patch.locationLabel && patch.locationLabel.trim())) drop.add("location_unknown");
  if (patch.trade) drop.add("trade_uncertain");
  if (patch.proposedAction && patch.proposedAction.trim()) {
    drop.add("multiple_interpretations");
    drop.add("low_confidence");
  }
  return flags.filter((f) => !drop.has(f.code));
}

/** Confirming an item accepts everything except safety/specialist and field-check flags (those need an explicit resolve). */
export function flagsAfterConfirm(flags: ReviewFlag[]): ReviewFlag[] {
  return flags.filter((f) => f.code === "safety_or_specialist" || f.code === "field_check");
}
