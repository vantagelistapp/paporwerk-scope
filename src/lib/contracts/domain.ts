/** Canonical enumerations shared by UI, server, AI adapters and document generation. */

export const PROJECT_MODES = [
  "quick_scope",
  "walkthrough",
  "condition_report",
  "project_documentation",
  "change_order",
  "punch_list",
] as const;
export type ProjectMode = (typeof PROJECT_MODES)[number];
export const PROJECT_MODE_LABELS: Record<ProjectMode, string> = {
  quick_scope: "Quick Scope",
  walkthrough: "Property Walkthrough",
  condition_report: "Condition Report",
  project_documentation: "Project Documentation",
  change_order: "Change Order",
  punch_list: "Punch List",
};

export const TRADES = [
  "general",
  "demolition",
  "drywall",
  "painting",
  "flooring",
  "carpentry",
  "cabinetry",
  "countertops",
  "tile",
  "roofing",
  "siding",
  "gutters",
  "plumbing",
  "electrical",
  "hvac",
  "doors_windows",
  "insulation",
  "fencing",
  "concrete",
  "masonry",
  "decking",
  "landscaping",
  "appliances",
  "cleaning",
  "pest",
  "restoration",
  "maintenance",
  "turnover",
] as const;
export type Trade = (typeof TRADES)[number];
export const TRADE_LABELS: Record<Trade, string> = {
  general: "General",
  demolition: "Demolition",
  drywall: "Drywall",
  painting: "Painting",
  flooring: "Flooring",
  carpentry: "Carpentry & Trim",
  cabinetry: "Cabinetry",
  countertops: "Countertops",
  tile: "Tile",
  roofing: "Roofing",
  siding: "Siding",
  gutters: "Gutters",
  plumbing: "Plumbing",
  electrical: "Electrical",
  hvac: "HVAC",
  doors_windows: "Doors & Windows",
  insulation: "Insulation",
  fencing: "Fencing",
  concrete: "Concrete",
  masonry: "Masonry",
  decking: "Decking",
  landscaping: "Landscaping",
  appliances: "Appliances",
  cleaning: "Cleaning",
  pest: "Pest Control",
  restoration: "Restoration",
  maintenance: "Property Maintenance",
  turnover: "Property Turnover",
};
/** Typical sequencing for "organize by work sequence". Lower = earlier. */
export const TRADE_SEQUENCE: Record<Trade, number> = {
  demolition: 10, restoration: 15, concrete: 20, masonry: 25, roofing: 30, siding: 35, gutters: 36,
  doors_windows: 40, plumbing: 45, electrical: 46, hvac: 47, insulation: 50, drywall: 55,
  carpentry: 60, cabinetry: 62, countertops: 64, tile: 66, flooring: 70, painting: 75,
  appliances: 80, fencing: 82, decking: 83, landscaping: 85, maintenance: 88, pest: 89,
  general: 90, turnover: 92, cleaning: 95,
};

export const UNITS = ["lf", "sf", "cf", "cy", "sq", "ea", "hr", "ls", "gal", "day"] as const;
export type UnitCode = (typeof UNITS)[number];
export const UNIT_LABELS: Record<UnitCode, { short: string; long: string }> = {
  lf: { short: "LF", long: "linear feet" },
  sf: { short: "SF", long: "square feet" },
  cf: { short: "CF", long: "cubic feet" },
  cy: { short: "CY", long: "cubic yards" },
  sq: { short: "SQ", long: "roofing squares (100 SF)" },
  ea: { short: "EA", long: "each" },
  hr: { short: "HR", long: "labor hours" },
  ls: { short: "LS", long: "lump sum" },
  gal: { short: "GAL", long: "gallons" },
  day: { short: "DAY", long: "days" },
};
/** Units may also be custom strings; this narrows known ones. */
export function isKnownUnit(u: string | null | undefined): u is UnitCode {
  return !!u && (UNITS as readonly string[]).includes(u);
}

export const QUANTITY_STATUSES = ["confirmed", "approximate", "needs_verification", "missing"] as const;
export type QuantityStatus = (typeof QUANTITY_STATUSES)[number];

export const SCOPE_CATEGORIES = [
  "repair", "replace", "install", "remove", "paint", "clean", "inspect", "maintain", "other",
] as const;
export type ScopeCategory = (typeof SCOPE_CATEGORIES)[number];

export const PRIORITIES = ["low", "normal", "high", "urgent"] as const;
export type Priority = (typeof PRIORITIES)[number];

export const SCOPE_STATUSES = ["draft", "proposed", "approved", "in_progress", "completed", "excluded"] as const;
export type ScopeStatus = (typeof SCOPE_STATUSES)[number];

export const OBSERVATION_KINDS = [
  "existing_condition", "damage", "deficiency", "maintenance", "progress", "request", "note",
] as const;
export type ObservationKind = (typeof OBSERVATION_KINDS)[number];

export const PHOTO_PHASES = ["before", "during", "after", "general"] as const;
export type PhotoPhase = (typeof PHOTO_PHASES)[number];

export const PUNCH_STATUSES = ["open", "in_progress", "done", "verified"] as const;
export type PunchStatus = (typeof PUNCH_STATUSES)[number];

/**
 * Team roles. Stored values are stable; contractor-facing names live in ROLE_META:
 *   owner = Owner, admin = Admin / Office manager, member = Estimator, field_tech = Field tech, viewer = Viewer.
 * ROLE_RANK keeps the linear `assertRole(ctx, min)` checks working: field_tech sits between viewer and
 * member, so every existing `assertRole(ctx, "member")` mutation stays closed to field techs by default.
 * Field-tech capture is opened explicitly at the entry points (see `asCapture` in src/server/context.ts);
 * finer distinctions (pricing visibility, sending, approving) go through `can()` / src/lib/permissions.ts.
 */
export const ROLES = ["owner", "admin", "member", "field_tech", "viewer"] as const;
export type Role = (typeof ROLES)[number];
export const ROLE_RANK: Record<Role, number> = { viewer: 0, field_tech: 1, member: 2, admin: 3, owner: 4 };
export const ROLE_META: Record<Role, { label: string; description: string }> = {
  owner: { label: "Owner", description: "Everything, including billing, ownership and the team." },
  admin: { label: "Admin", description: "Office manager: everything except making or removing owners." },
  member: { label: "Estimator", description: "Creates and edits projects, scope, pricing, documents and change orders; sends for signature." },
  field_tech: { label: "Field tech", description: "Captures photos, voice notes, notes and measurements and updates punch lists on assigned projects only. Never sees prices." },
  viewer: { label: "Viewer", description: "Read-only access to every project." },
};
export const isRole = (r: unknown): r is Role => typeof r === "string" && (ROLES as readonly string[]).includes(r);

export const DOCUMENT_KINDS = [
  "scope_of_work",
  "condition_report",
  "walkthrough_report",
  "punch_list",
  "change_order",
  "progress_report",
  "before_after",
  "photo_package",
  "estimate",
] as const;
export type DocumentKind = (typeof DOCUMENT_KINDS)[number];
export const DOCUMENT_KIND_META: Record<DocumentKind, { label: string; prefix: string }> = {
  scope_of_work: { label: "Scope of Work", prefix: "SOW" },
  condition_report: { label: "Condition Report", prefix: "CR" },
  walkthrough_report: { label: "Property Walkthrough Report", prefix: "PWR" },
  punch_list: { label: "Punch List", prefix: "PL" },
  change_order: { label: "Change Order", prefix: "CO" },
  progress_report: { label: "Progress Report", prefix: "PR" },
  before_after: { label: "Before & After Report", prefix: "BA" },
  photo_package: { label: "Photo Documentation Package", prefix: "PDP" },
  estimate: { label: "Preliminary Estimate", prefix: "EST" },
};

export const ORGANIZE_BY = ["area", "trade", "sequence"] as const;
export type OrganizeBy = (typeof ORGANIZE_BY)[number];
