/**
 * Document snapshot contract — version 1.0.0 (Lane I).
 *
 * A DocumentSnapshot is the fully resolved, frozen content of ONE document revision.
 * It is stored as JSON in `document_revisions.snapshot` and hashed (canonical JSON,
 * sha256) into `snapshotSha256`. Renderers (PDF, HTML DocumentView, CSV) read ONLY the
 * snapshot, never live project data, so an approved revision renders identically forever.
 *
 * Rules:
 *  - Money/quantities are decimal strings (never floats).
 *  - AI photo descriptions appear only when the user confirmed them.
 *  - Photo storage keys are org-scoped private keys; consumers must mint signed URLs
 *    only after a tenant-checked (or share-token-checked) lookup of the revision.
 */
import { z } from "zod";
import type { DocumentKind, OrganizeBy, PhotoPhase, ProjectMode, QuantityStatus } from "./domain";
import { DOCUMENT_KINDS, ORGANIZE_BY } from "./domain";
import type { MarkupLegend } from "./annotation";

export const DOCUMENT_SNAPSHOT_VERSION = "1.0.0";

/* ─────────── Options ─────────── */

export const PHOTO_SIZES = ["small", "large"] as const;
export type PhotoSize = (typeof PHOTO_SIZES)[number];

const optStr = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .optional()
    .nullable()
    .transform((v) => (v ? v : null));
const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD")
  .optional()
  .nullable()
  .or(z.literal(""))
  .transform((v) => (v ? v : null));

export const DocumentOptionsSchema = z.object({
  organizeBy: z.enum(ORGANIZE_BY).default("area"),
  includePricing: z.boolean().default(false),
  includePhotos: z.boolean().default(true),
  photoSize: z.enum(PHOTO_SIZES).default("small"),
  areaIds: z.array(z.string().uuid()).max(500).optional().nullable().transform((v) => (v && v.length ? [...v].sort() : null)),
  walkthroughId: z.string().uuid().optional().nullable().or(z.literal("")).transform((v) => v || null),
  dateFrom: isoDate,
  dateTo: isoDate,
  intro: optStr(4000),
  notes: optStr(8000),
  showTraceRefs: z.boolean().default(false),
  changeOrderId: z.string().uuid().optional().nullable().or(z.literal("")).transform((v) => v || null),
  /** Show the quantity column for scope items (export screen toggle). */
  includeQuantities: z.boolean().default(true),
  /** Add a "Measurements" section listing recorded project measurements (export screen toggle). */
  includeMeasurements: z.boolean().default(false),
  /** Use the organization's logo/colour/footer — only effective with plan feature brandedDocuments. */
  useBranding: z.boolean().default(true),
});
export type DocumentOptions = z.output<typeof DocumentOptionsSchema>;
export type DocumentOptionsInput = z.input<typeof DocumentOptionsSchema>;

export const CreateDocumentSchema = z.object({
  kind: z.enum(DOCUMENT_KINDS),
  title: optStr(200),
  options: DocumentOptionsSchema.prefault({}),
});

/** Sensible defaults per document kind (UI pre-fills; server applies when absent). */
export const DOCUMENT_KIND_DEFAULTS: Record<DocumentKind, Partial<DocumentOptions>> = {
  scope_of_work: { organizeBy: "area", includePricing: false, includePhotos: true, photoSize: "small" },
  condition_report: { organizeBy: "area", includePricing: false, includePhotos: true, photoSize: "large" },
  walkthrough_report: { organizeBy: "area", includePricing: false, includePhotos: true, photoSize: "small" },
  punch_list: { organizeBy: "area", includePricing: false, includePhotos: true, photoSize: "small" },
  change_order: { organizeBy: "trade", includePricing: true, includePhotos: true, photoSize: "small" },
  progress_report: { organizeBy: "area", includePricing: false, includePhotos: true, photoSize: "large" },
  before_after: { organizeBy: "area", includePricing: false, includePhotos: true, photoSize: "large" },
  photo_package: { organizeBy: "area", includePricing: false, includePhotos: true, photoSize: "large" },
  estimate: { organizeBy: "trade", includePricing: true, includePhotos: false, photoSize: "small" },
};

export const DOCUMENT_KIND_DESCRIPTIONS: Record<DocumentKind, string> = {
  scope_of_work: "Requested work by location or trade, with quantities, materials, exclusions and assumptions.",
  condition_report: "Observed existing conditions with photos — move-in/move-out, turnover, pre-work records.",
  walkthrough_report: "Everything recorded on a property walkthrough: observations, recommended work, photos.",
  punch_list: "Open and completed punch items with locations, assignees and due dates.",
  change_order: "One change order: reason, added/changed work, schedule impact and optional pricing.",
  progress_report: "Progress observations and photos for a date range.",
  before_after: "Paired before and after photos, by location.",
  photo_package: "Photo documentation with captions, phases and capture times.",
  estimate: "Priced scope for the client to accept, with totals, tax and validity. Requires pricing.",
};

/* ─────────── Snapshot ─────────── */

export interface SnapshotBranding {
  name: string;
  legalName: string | null;
  email: string | null;
  phone: string | null;
  website: string | null;
  addressLines: string[];
  licenseText: string | null;
  brandColor: string; // #RRGGBB
  footer: string | null;
  logoKey: string | null; // only set when branded
  branded: boolean; // plan feature brandedDocuments AND options.useBranding
  /** "Prepared with PAPORWERK Scope" line (plans without branded documents). Absent in older snapshots = !branded. */
  poweredBy?: boolean;
}

export interface SnapshotCustomer {
  name: string;
  company: string | null;
  email: string | null;
  phone: string | null;
  addressLines: string[];
}
export interface SnapshotProperty {
  name: string;
  propertyType: string | null;
  addressLines: string[];
}
export interface SnapshotProject {
  id: string;
  name: string;
  referenceNumber: string;
  mode: ProjectMode;
  modeLabel: string;
}

export interface SnapshotPhoto {
  id: string;
  /** Key of the image to show: the flattened annotated render when present, else the display image. */
  key: string;
  thumbKey: string;
  annotated: boolean;
  /** Numbered pin notes + dimension labels of the markup (absent in snapshots made before Dec 2026). */
  markup?: MarkupLegend | null;
  caption: string | null;
  /** Only present when aiDescriptionStatus === "confirmed". */
  confirmedDescription: string | null;
  phase: PhotoPhase;
  takenAt: string | null; // ISO; EXIF time when available, else capture time
  timeSource: "exif" | "capture";
  areaName: string | null;
  width: number | null;
  height: number | null;
}

/** "" confirmed · "≈" approximate · "to be verified" · "not stated" */
export type QuantityMarker = "" | "≈" | "to be verified" | "not stated";

export interface SnapshotScopeItem {
  id: string;
  ref: string; // "1.2" — stable within this revision
  location: string | null;
  trade: string;
  tradeLabel: string;
  category: string | null;
  existingCondition: string | null;
  proposedAction: string;
  quantity: string | null;
  unit: string | null;
  unitLabel: string | null;
  quantityStatus: QuantityStatus;
  quantityMarker: QuantityMarker;
  quantityNote: string | null;
  materials: string | null;
  labor: string | null;
  exclusions: string | null;
  assumptions: string | null;
  dependencies: string | null;
  notes: string | null;
  priority: string;
  status: string;
  needsReview: boolean;
  reviewMessages: string[];
  photoIds: string[];
  traceRefs: string[]; // human-readable ("Voice note: “…”"); shown only when options.showTraceRefs
  lineTotal: string | null; // when priced
  pricingWarnings: string[];
}

export interface SnapshotScopeGroup {
  key: string;
  label: string;
  items: SnapshotScopeItem[];
}

export interface SnapshotObservation {
  id: string;
  text: string;
  kind: string;
  kindLabel: string;
  trade: string | null;
  severity: string | null;
  areaName: string | null;
  recordedAt: string;
  source: string;
  photoIds: string[];
}

export interface SnapshotPunchItem {
  id: string;
  ref: string;
  title: string;
  description: string | null;
  areaName: string | null;
  trade: string | null;
  priority: string;
  status: string;
  assignee: string | null;
  dueDate: string | null;
  completedAt: string | null;
  photoIds: string[];
}

export interface SnapshotPricingLine {
  ref: string;
  description: string;
  location: string | null;
  quantity: string | null;
  quantityMarker: QuantityMarker;
  unitLabel: string | null;
  total: string;
}

export interface SnapshotPricing {
  currency: string;
  lines: SnapshotPricingLine[];
  subtotal: string;
  discount: string;
  discountLabel: string | null;
  taxableBase: string;
  taxRatePct: string;
  tax: string;
  total: string;
  assumptions: string[];
  validDays: number | null;
  notes: string | null;
}

export type SnapshotBlock =
  | { type: "heading"; text: string }
  | { type: "paragraph"; text: string; tone: "normal" | "muted" | "notice" }
  | { type: "keyValues"; items: { label: string; value: string }[] }
  | { type: "list"; title: string | null; items: string[] }
  | { type: "scope"; groups: SnapshotScopeGroup[]; showPricing: boolean; showTrace: boolean; /** absent in older snapshots = true */ showQuantities?: boolean }
  | { type: "observations"; groups: { label: string; items: SnapshotObservation[] }[] }
  | { type: "punch"; items: SnapshotPunchItem[] }
  | {
      type: "changeOrder";
      number: number;
      title: string;
      reasonLabel: string | null;
      reasonDetail: string | null;
      description: string | null;
      scheduleImpactDays: number | null;
      status: string;
    }
  | { type: "photos"; title: string | null; size: PhotoSize; photoIds: string[] }
  | { type: "beforeAfter"; pairs: { beforeId: string; afterId: string; areaName: string | null }[] }
  | { type: "pricing"; pricing: SnapshotPricing };

export interface SnapshotSection {
  id: string;
  title: string;
  blocks: SnapshotBlock[];
}

export interface SnapshotReviewSummary {
  itemsNeedingReview: number;
  quantitiesToVerify: number;
  unconfirmedAiDescriptionsOmitted: number;
}

export interface DocumentSnapshot {
  schemaVersion: string;
  kind: DocumentKind;
  kindLabel: string;
  number: string;
  revision: number;
  revisionCode: string;
  title: string;
  generatedAt: string; // ISO
  preparedBy: string | null;
  org: SnapshotBranding;
  customer: SnapshotCustomer | null;
  property: SnapshotProperty | null;
  project: SnapshotProject;
  options: DocumentOptions;
  sections: SnapshotSection[];
  photos: SnapshotPhoto[];
  generalExclusions: string[];
  generalAssumptions: string[];
  limitations: string[];
  disclaimer: string;
  acknowledgmentStatement: string;
  evidenceNote: string;
  review: SnapshotReviewSummary;
}

/* ─────────── Fixed wording ─────────── */

export const DOCUMENT_DISCLAIMER =
  "This document records observed conditions and requested work. It is not an engineering, structural, environmental or code-compliance inspection or certification.";

export const EVIDENCE_NOTE = "Photographs are unaltered originals unless marked 'annotated'.";

export const STANDARD_LIMITATIONS = [
  "Observations are limited to visible, accessible areas at the time of the visit. Concealed conditions (inside walls, under floors, above ceilings) were not observed.",
  "Quantities marked ≈ are approximate; quantities marked “to be verified” or “not stated” must be field-verified before ordering materials or pricing.",
  "Conditions that may involve structural, electrical, gas, mold, asbestos, lead or other hazards require evaluation by an appropriately licensed professional.",
];

export const ACK_RESPONSES = ["acknowledged", "declined", "questions"] as const;
export type AckResponse = (typeof ACK_RESPONSES)[number];
export const ACK_RESPONSE_LABELS: Record<AckResponse, string> = {
  acknowledged: "Acknowledge",
  declined: "Decline",
  questions: "I have questions",
};

/** The base acknowledgment statement printed in the document. */
export function acknowledgmentStatementFor(revisionCode: string): string {
  return `I acknowledge that I have received and reviewed ${revisionCode}. This acknowledgment is a record of review and is not a contract signature or certification.`;
}

/**
 * The EXACT statement shown to the customer for a given response. The server recomputes
 * this from the response (never trusts client text) and stores it in `statementShown`.
 * Wording never claims acceptance of price or contract terms.
 */
export function acknowledgmentStatementForResponse(revisionCode: string, response: AckResponse): string {
  switch (response) {
    case "acknowledged":
      return acknowledgmentStatementFor(revisionCode);
    case "declined":
      return `I have received and reviewed ${revisionCode} and decline to acknowledge it as presented. This response is a record of review and is not a contract signature or certification.`;
    case "questions":
      return `I have received ${revisionCode} and have questions before acknowledging it. This response is a record of review and is not a contract signature or certification.`;
  }
}

/** Validity line under an estimate's pricing (estimates are offers; other kinds are for review only). */
export function pricingValidityNote(kind: DocumentKind, validDays: number | null | undefined): string | null {
  if (!validDays) return null;
  return kind === "estimate" ? `This estimate is valid for ${validDays} days from the date it is issued.` : `Prepared for review; figures may need to be revisited after ${validDays} days.`;
}

export const QUANTITY_STATUS_LABELS: Record<QuantityStatus, string> = {
  confirmed: "Confirmed",
  approximate: "Approximate",
  needs_verification: "To be verified",
  missing: "Not stated",
};

export function quantityMarkerFor(status: string): QuantityMarker {
  if (status === "approximate") return "≈";
  if (status === "needs_verification") return "to be verified";
  if (status === "missing") return "not stated";
  return "";
}

export type DocumentRevisionStatus = "draft" | "approved" | "superseded";
export type { DocumentKind, OrganizeBy };
