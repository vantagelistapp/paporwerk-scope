import type { ReviewFlag, ReviewFlagCode } from "@/lib/contracts/trace";
import { QUANTITY_STATUSES, SCOPE_CATEGORIES, SCOPE_STATUSES, UNIT_LABELS, isKnownUnit, type QuantityStatus, type ScopeStatus } from "@/lib/contracts/domain";

/** Serializable scope item shape for client components (no pricing fields). */
export interface ClientScopeItem {
  id: string;
  areaId: string | null;
  areaName: string | null;
  locationLabel: string | null;
  trade: string;
  category: string | null;
  proposedAction: string;
  quantity: string | null;
  unit: string | null;
  quantityStatus: QuantityStatus;
  quantityNote: string | null;
  priority: string;
  status: ScopeStatus;
  sequence: number;
  sortOrder: number;
  origin: string;
  needsReview: boolean;
  confirmed: boolean;
  flags: ReviewFlag[];
  photoCount: number;
  photos: { id: string; thumbUrl: string }[];
}

/** Full editable text fields for the item editor. */
export interface ClientScopeItemFull extends ClientScopeItem {
  existingCondition: string | null;
  requestedWork: string | null;
  materialSpec: string | null;
  laborDescription: string | null;
  exclusions: string | null;
  assumptions: string | null;
  dependencies: string | null;
  notes: string | null;
  projectId: string;
}

type ItemLike = {
  id: string; areaId: string | null; locationLabel: string | null; trade: string; category: string | null; proposedAction: string;
  quantity: string | null; unit: string | null; quantityStatus: string; quantityNote: string | null; priority: string; status: string;
  sequence: number; sortOrder: number; origin: string; needsReview: boolean; userConfirmedAt: Date | null;
};

const asQty = (s: string): QuantityStatus => ((QUANTITY_STATUSES as readonly string[]).includes(s) ? (s as QuantityStatus) : "missing");
const asStatus = (s: string): ScopeStatus => ((SCOPE_STATUSES as readonly string[]).includes(s) ? (s as ScopeStatus) : "draft");

export function toClientScopeItem(r: { item: ItemLike; areaName: string | null; photoCount: number; photos: { id: string; thumbUrl: string }[]; flags: ReviewFlag[] }): ClientScopeItem {
  const i = r.item;
  return {
    id: i.id, areaId: i.areaId, areaName: r.areaName, locationLabel: i.locationLabel, trade: i.trade, category: i.category, proposedAction: i.proposedAction,
    quantity: i.quantity, unit: i.unit, quantityStatus: asQty(i.quantityStatus), quantityNote: i.quantityNote, priority: i.priority, status: asStatus(i.status),
    sequence: i.sequence, sortOrder: i.sortOrder, origin: i.origin, needsReview: i.needsReview, confirmed: !!i.userConfirmedAt,
    flags: r.flags, photoCount: r.photoCount, photos: r.photos,
  };
}

export const QTY_STATUS_META: Record<QuantityStatus, { label: string; tone: "success" | "warning" | "danger" | "info" }> = {
  confirmed: { label: "Confirmed", tone: "success" },
  approximate: { label: "Approximate", tone: "warning" },
  needs_verification: { label: "Verify on site", tone: "info" },
  missing: { label: "Qty missing", tone: "danger" },
};
export const SCOPE_STATUS_LABELS: Record<ScopeStatus, string> = {
  draft: "Draft", proposed: "Proposed", approved: "Approved", in_progress: "In progress", completed: "Completed", excluded: "Excluded",
};
export const CATEGORY_LABELS: Record<(typeof SCOPE_CATEGORIES)[number], string> = {
  repair: "Repair", replace: "Replace", install: "Install", remove: "Remove", paint: "Paint", clean: "Clean", inspect: "Inspect / evaluate", maintain: "Maintain", other: "Other",
};
export const PRIORITY_LABELS: Record<string, string> = { low: "Low", normal: "Normal", high: "High", urgent: "Urgent" };
export const ORIGIN_LABELS: Record<string, string> = { manual: "Added by you", template: "From template", rules: "Drafted from your notes", ai: "Drafted by AI from your notes" };

export function unitShort(u: string | null | undefined) {
  if (!u) return "";
  return isKnownUnit(u) ? UNIT_LABELS[u].short : u;
}
export function formatQty(q: string | null, u: string | null) {
  if (q === null || q === "") return null;
  const trimmed = q.includes(".") ? q.replace(/0+$/, "").replace(/\.$/, "") : q;
  return `${trimmed}${u ? ` ${unitShort(u)}` : ""}`;
}
export const FLAG_LABELS: Record<ReviewFlagCode, string> = {
  quantity_missing: "Quantity missing",
  quantity_uncertain: "Quantity uncertain",
  unit_ambiguous: "Unit unclear",
  location_unknown: "Location unclear",
  trade_uncertain: "Trade unclear",
  multiple_interpretations: "Ambiguous",
  safety_or_specialist: "Specialist review",
  low_confidence: "Low confidence",
  field_check: "Field check",
};
