/**
 * Isomorphic formatting helpers shared by the HTML DocumentView and the PDF renderer,
 * so both outputs present a snapshot identically. Pure: no DB, no server-only.
 */
import { formatMoney, qtyStr } from "@/lib/calc/decimal";
import type { DocumentSnapshot, QuantityMarker, SnapshotPhoto, SnapshotScopeItem } from "@/lib/contracts/document";

export const PHASE_LABELS: Record<string, string> = { before: "Before", during: "During", after: "After", general: "General" };
export const PRIORITY_LABELS: Record<string, string> = { low: "Low", normal: "Normal", high: "High", urgent: "Urgent" };
export const SCOPE_STATUS_LABELS: Record<string, string> = {
  draft: "Draft", proposed: "Proposed", approved: "Approved", in_progress: "In progress", completed: "Completed", excluded: "Excluded",
};
export const PUNCH_STATUS_LABELS: Record<string, string> = { open: "Open", in_progress: "In progress", done: "Done", verified: "Verified" };
export const CATEGORY_LABELS: Record<string, string> = {
  repair: "Repair", replace: "Replace", install: "Install", remove: "Remove", paint: "Paint", clean: "Clean", inspect: "Inspect", maintain: "Maintain", other: "Other",
};
export const SEVERITY_LABELS: Record<string, string> = { info: "Info", minor: "Minor", moderate: "Moderate", major: "Major" };

export function fmtDate(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso.length === 10 ? `${iso}T00:00:00Z` : iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric", timeZone: "UTC" });
}
export function fmtDateTime(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return `${d.toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric", timeZone: "UTC" })}, ${d.toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "UTC" })} UTC`;
}

/** Quantity cell text, e.g. "≈ 12 LF", "to be verified", "120 SF". */
export function quantityText(q: string | null, unitLabel: string | null, marker: QuantityMarker): string {
  const n = q ? qtyStr(q) : "";
  if (!n) return marker === "" ? "" : marker === "≈" ? "≈" : marker;
  const base = `${n}${unitLabel ? ` ${unitLabel}` : ""}`;
  if (marker === "≈") return `≈ ${base}`;
  if (marker === "to be verified") return `${base} (to be verified)`;
  return base;
}
export function itemQuantityText(i: Pick<SnapshotScopeItem, "quantity" | "unitLabel" | "quantityMarker">) {
  return quantityText(i.quantity, i.unitLabel, i.quantityMarker);
}

export function money(v: string | null | undefined, currency: string) {
  return v === null || v === undefined || v === "" ? "" : formatMoney(v, currency);
}

/** "Photo 3" numbering = position in snapshot.photos (1-based). */
export function photoNumbers(s: Pick<DocumentSnapshot, "photos">): Map<string, number> {
  return new Map(s.photos.map((p, i) => [p.id, i + 1]));
}
export function photoRefText(ids: string[], nums: Map<string, number>): string {
  const ns = ids.map((id) => nums.get(id)).filter((n): n is number => !!n);
  if (!ns.length) return "";
  return `${ns.length === 1 ? "Photo" : "Photos"} ${ns.join(", ")}`;
}
export function photoMetaLine(p: SnapshotPhoto, n: number | undefined): string {
  return [n ? `Photo ${n}` : null, p.areaName, p.phase !== "general" ? PHASE_LABELS[p.phase] : null, p.takenAt ? fmtDateTime(p.takenAt) : null]
    .filter(Boolean)
    .join(" · ");
}

/** Detail lines for a scope item, in display order. */
export function scopeItemDetails(i: SnapshotScopeItem, showTrace: boolean, nums: Map<string, number>): { label: string; value: string; tone?: "muted" | "warning" }[] {
  const out: { label: string; value: string; tone?: "muted" | "warning" }[] = [];
  if (i.existingCondition) out.push({ label: "Existing condition", value: i.existingCondition });
  if (i.materials) out.push({ label: "Materials", value: i.materials });
  if (i.labor) out.push({ label: "Labor", value: i.labor });
  if (i.quantityNote) out.push({ label: "Quantity note", value: i.quantityNote, tone: "muted" });
  if (i.dependencies) out.push({ label: "Dependencies", value: i.dependencies });
  if (i.exclusions) out.push({ label: "Exclusions", value: i.exclusions });
  if (i.assumptions) out.push({ label: "Assumptions", value: i.assumptions });
  if (i.notes) out.push({ label: "Notes", value: i.notes });
  const photos = photoRefText(i.photoIds, nums);
  if (photos) out.push({ label: "Photos", value: photos, tone: "muted" });
  if (showTrace && i.traceRefs.length) out.push({ label: "Based on", value: i.traceRefs.join("; "), tone: "muted" });
  if (i.needsReview) out.push({ label: "Needs review", value: i.reviewMessages.join(" ") || "Flagged for review before delivery.", tone: "warning" });
  return out;
}
export function scopeItemMetaLine(i: SnapshotScopeItem, groupedBy: string): string {
  return [
    groupedBy !== "area" ? i.location : null,
    groupedBy === "area" ? i.tradeLabel : null,
    i.category ? CATEGORY_LABELS[i.category] ?? i.category : null,
    i.priority !== "normal" ? `${PRIORITY_LABELS[i.priority] ?? i.priority} priority` : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

export function addressBlock(lines: string[]) {
  return lines.filter(Boolean).join("\n");
}
