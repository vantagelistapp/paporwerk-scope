import "server-only";
import { groupScopeItems } from "@/lib/scope/group";
import { and, asc, desc, eq, ilike, inArray, isNull, or, type SQL } from "drizzle-orm";
import { z } from "zod";
import { db, type DbOrTx } from "@/server/db";
import {
  annotations,
  areas,
  changeOrders,
  customers,
  documentRevisions,
  documents,
  measurements,
  observations,
  organizations,
  photos,
  projects,
  properties,
  punchItemPhotos,
  punchItems,
  scopeItemPhotos,
  scopeItems,
  users,
  walkthroughs,
} from "@/server/db/schema";
import type { OrgContext } from "@/server/context";
import { markupLegend, readStoredShapes } from "@/components/photos/annotation-geometry";
import { assertRole } from "@/server/context";
import { inOrg, owned, ownedOrNull } from "@/server/tenancy";
import { nextCounter } from "@/server/counters";
import { audit } from "@/server/audit";
import { AppError, invalid, notFound } from "@/server/errors";
import { sha256 } from "@/server/auth/crypto";
import { orgKey, signedMediaUrl, storage } from "@/server/storage";
import { planFor } from "@/lib/plans";
import { dec } from "@/lib/calc/decimal";
import type { PricedLine } from "@/lib/calc/pricing";
import { priceSignedDocument } from "@/lib/calc/signed";
import { computeProjectPricing, itemToPricingLine } from "./estimates";
import {
  DOCUMENT_KIND_META,
  PROJECT_MODE_LABELS,
  TRADE_LABELS,
  UNIT_LABELS,
  isKnownUnit,
  type DocumentKind,
  type PhotoPhase,
  type ProjectMode,
  type QuantityStatus,
  type Trade,
} from "@/lib/contracts/domain";
import type { ReviewFlag, TraceRef } from "@/lib/contracts/trace";
import {
  CreateDocumentSchema,
  DOCUMENT_DISCLAIMER,
  DOCUMENT_KIND_DEFAULTS,
  DOCUMENT_SNAPSHOT_VERSION,
  DocumentOptionsSchema,
  EVIDENCE_NOTE,
  STANDARD_LIMITATIONS,
  acknowledgmentStatementFor,
  quantityMarkerFor,
  type DocumentOptions,
  type DocumentOptionsInput,
  type DocumentSnapshot,
  type SnapshotBlock,
  type SnapshotBranding,
  type SnapshotObservation,
  type SnapshotPhoto,
  type SnapshotPricing,
  type SnapshotPunchItem,
  type SnapshotScopeGroup,
  type SnapshotScopeItem,
  type SnapshotSection,
} from "@/lib/contracts/document";
import { renderDocumentPdf } from "@/server/pdf/render";
import { prepareImages } from "@/server/pdf/images";

/* ═══════════════════════ Canonical JSON & hashing ═══════════════════════ */

/** Deterministic JSON: object keys sorted recursively, undefined dropped. */
export function canonicalJson(value: unknown): string {
  const norm = (v: unknown): unknown => {
    if (v === null || typeof v !== "object") return v;
    if (v instanceof Date) return v.toISOString();
    if (Array.isArray(v)) return v.map((x) => (x === undefined ? null : norm(x)));
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(v as Record<string, unknown>).sort()) {
      const x = (v as Record<string, unknown>)[k];
      if (x !== undefined) out[k] = norm(x);
    }
    return out;
  };
  return JSON.stringify(norm(value));
}
export function snapshotHash(s: DocumentSnapshot | unknown): string {
  return sha256(canonicalJson(s));
}

/* ═══════════════════════ Dependencies (Lane G / Lane H) ═══════════════════════
 * Lane H pricing (computeProjectPricing) is imported. Lane G's groupScopeItems
 * (src/lib/scope/group.ts) did not exist when this was written; this local function has
 * the same contract signature and is deterministic — swap for the import 1:1.
 */
type ScopeItemRow = typeof scopeItems.$inferSelect;

/* ═══════════════════════ Labels ═══════════════════════ */

const OBS_KIND_LABELS: Record<string, string> = {
  existing_condition: "Existing condition", damage: "Damage", deficiency: "Deficiency", maintenance: "Maintenance", progress: "Progress", request: "Request", note: "Note",
};
const CO_REASON_LABELS: Record<string, string> = {
  customer_request: "Customer request", hidden_condition: "Concealed condition discovered", design_change: "Design change", code_requirement: "Code requirement", other: "Other",
};
const CONDITION_CONTEXT_LABELS: Record<string, string> = {
  move_in: "Move-in", move_out: "Move-out", turnover: "Turnover", routine: "Routine", pre_work: "Pre-work", post_work: "Post-work",
};

const GENERAL_EXCLUSIONS = [
  "Work not specifically described in this document.",
  "Correction of concealed conditions discovered during work; these will be documented separately.",
  "Permits, engineering, testing and inspection fees unless listed as a line item.",
  "Testing for or abatement of hazardous materials (e.g. asbestos, lead, mold).",
];
const SCOPE_ASSUMPTIONS = [
  "Quantities are based on field observations and measurements recorded on the date shown. Items marked ≈, “to be verified” or “not stated” require field verification.",
  "Work areas will be accessible and cleared of personal property before work begins.",
];

export function addressLines(a: { addressLine1?: string | null; addressLine2?: string | null; city?: string | null; region?: string | null; postalCode?: string | null; country?: string | null }) {
  const cityLine = [a.city, [a.region, a.postalCode].filter(Boolean).join(" ")].filter(Boolean).join(", ");
  return [a.addressLine1, a.addressLine2, cityLine, a.country].filter((x): x is string => !!x && !!x.trim());
}
const HEX = /^#[0-9a-fA-F]{6}$/;

/**
 * Company header used by documents and invoices. `branded` = plan feature brandedDocuments AND the
 * document's own useBranding option.
 */
export function orgBranding(org: typeof organizations.$inferSelect, branded: boolean): SnapshotBranding {
  return {
    name: org.name,
    legalName: org.legalName,
    email: org.email,
    phone: org.phone,
    website: org.website,
    addressLines: addressLines(org),
    licenseText: org.licenseText,
    brandColor: branded && org.brandColor && HEX.test(org.brandColor) ? org.brandColor : "#1F3A5F",
    footer: branded ? org.documentFooter : null,
    logoKey: branded ? org.logoStorageKey : null,
    branded,
    poweredBy: !planFor(org.plan).features.brandedDocuments,
  };
}

/* ═══════════════════════ Snapshot builder ═══════════════════════ */

export interface SnapshotMeta {
  number: string;
  revision: number;
  title: string;
  generatedAt: Date;
  changeOrderId?: string | null;
}

function dayStart(d: string) {
  return new Date(`${d}T00:00:00Z`);
}
function dayAfter(d: string) {
  return new Date(dayStart(d).getTime() + 864e5);
}

/**
 * Builds the frozen snapshot for one revision from CURRENT project data.
 * Pure function of (database state, kind, options, meta) — no clocks or randomness inside.
 */
export async function buildSnapshot(ctx: OrgContext, projectId: string, kind: DocumentKind, optionsIn: DocumentOptionsInput, meta: SnapshotMeta, tx: DbOrTx = db): Promise<DocumentSnapshot> {
  const options: DocumentOptions = DocumentOptionsSchema.parse(optionsIn);
  const project = await owned(ctx, projects, projectId, "Project", tx);
  const [org] = await tx.select().from(organizations).where(eq(organizations.id, ctx.orgId));
  const plan = planFor(org.plan);
  const [property, customer] = await Promise.all([
    ownedOrNull(ctx, properties, project.propertyId, "Property", tx),
    ownedOrNull(ctx, customers, project.customerId, "Customer", tx),
  ]);
  const [preparer] = await tx.select({ name: users.name }).from(users).where(eq(users.id, ctx.userId));

  const changeOrderId = kind === "change_order" ? (meta.changeOrderId ?? options.changeOrderId) : null;
  if (kind === "change_order" && !changeOrderId) throw invalid("A change order document requires a change order.");
  const co = changeOrderId ? await owned(ctx, changeOrders, changeOrderId, "Change order", tx) : null;
  if (co && co.projectId !== projectId) throw notFound("Change order");

  const walkthrough = options.walkthroughId ? await owned(ctx, walkthroughs, options.walkthroughId, "Walkthrough", tx) : null;
  if (walkthrough && walkthrough.projectId !== projectId) throw notFound("Walkthrough");

  const areaRows = await tx.select().from(areas).where(inOrg(ctx, areas, eq(areas.projectId, projectId))).orderBy(asc(areas.sortOrder), asc(areas.createdAt), asc(areas.id));
  const areaById = new Map(areaRows.map((a) => [a.id, a]));
  const areaFilter = options.areaIds ? new Set(options.areaIds) : null;
  const inArea = (areaId: string | null) => !areaFilter || (!!areaId && areaFilter.has(areaId));
  const from = options.dateFrom ? dayStart(options.dateFrom) : null;
  const to = options.dateTo ? dayAfter(options.dateTo) : null;
  const inRange = (d: Date | null) => !d || ((!from || d >= from) && (!to || d < to));

  // Observations (needed for walkthrough filtering and reports)
  const obsRows = await tx
    .select()
    .from(observations)
    .where(inOrg(ctx, observations, eq(observations.projectId, projectId)))
    .orderBy(asc(observations.createdAt), asc(observations.id));
  const obsInWalkthrough = new Set(obsRows.filter((o) => !walkthrough || o.walkthroughId === walkthrough.id).map((o) => o.id));
  const obsIncluded = obsRows.filter((o) => obsInWalkthrough.has(o.id) && inArea(o.areaId) && inRange(o.createdAt));

  // Scope items
  const allItems = await tx
    .select()
    .from(scopeItems)
    .where(inOrg(ctx, scopeItems, eq(scopeItems.projectId, projectId), co ? eq(scopeItems.changeOrderId, co.id) : isNull(scopeItems.changeOrderId)))
    .orderBy(asc(scopeItems.sortOrder), asc(scopeItems.createdAt), asc(scopeItems.id));
  // Drafted suggestions ("Draft scope") stay out of documents until the user accepts them.
  const itemsFiltered = allItems.filter(
    (i) => !(i.draftRunId && !i.userConfirmedAt) && inArea(i.areaId) && (!walkthrough || (i.observationId !== null && obsInWalkthrough.has(i.observationId))),
  );
  const activeItems = itemsFiltered.filter((i) => i.status !== "excluded");
  const excludedItems = itemsFiltered.filter((i) => i.status === "excluded");

  // Photos (+ annotations)
  const photoRows = await tx
    .select({ p: photos, renderedKey: annotations.renderedKey, shapes: annotations.shapes })
    .from(photos)
    .leftJoin(annotations, and(eq(annotations.photoId, photos.id), eq(annotations.orgId, ctx.orgId)))
    .where(inOrg(ctx, photos, eq(photos.projectId, projectId), isNull(photos.duplicateOfId)))
    .orderBy(asc(photos.capturedAt), asc(photos.id));
  const photoById = new Map(photoRows.map((r) => [r.p.id, r]));
  const photoTime = (p: typeof photos.$inferSelect) => p.takenAt ?? p.capturedAt;
  const photoEligible = (r: (typeof photoRows)[number]) =>
    inArea(r.p.areaId) && (!walkthrough || r.p.walkthroughId === walkthrough.id) && inRange(photoTime(r.p));

  const itemIds = allItems.map((i) => i.id);
  const links = itemIds.length
    ? await tx.select().from(scopeItemPhotos).where(inOrg(ctx, scopeItemPhotos, inArray(scopeItemPhotos.scopeItemId, itemIds)))
    : [];
  const itemPhotoIds = new Map<string, string[]>();
  for (const l of links) itemPhotoIds.set(l.scopeItemId, [...(itemPhotoIds.get(l.scopeItemId) ?? []), l.photoId]);
  const obsPhotoIds = new Map<string, string[]>();
  for (const r of photoRows) if (r.p.observationId) obsPhotoIds.set(r.p.observationId, [...(obsPhotoIds.get(r.p.observationId) ?? []), r.p.id]);

  const measRows = await tx.select().from(measurements).where(inOrg(ctx, measurements, eq(measurements.projectId, projectId)));
  const measById = new Map(measRows.map((m) => [m.id, m]));

  // Photo registry: photos appear in snapshot.photos in order of first reference.
  const usedPhotos: string[] = [];
  const usedSet = new Set<string>();
  let unconfirmedAi = 0;
  const referencePhotos = (ids: string[]): string[] => {
    if (!options.includePhotos) return [];
    const sorted = [...new Set(ids)]
      .filter((id) => photoById.has(id))
      .sort((a, b) => photoById.get(a)!.p.capturedAt.getTime() - photoById.get(b)!.p.capturedAt.getTime() || a.localeCompare(b));
    for (const id of sorted)
      if (!usedSet.has(id)) {
        usedSet.add(id);
        usedPhotos.push(id);
      }
    return sorted;
  };
  const photoIdsForItem = (i: ScopeItemRow) => [...(itemPhotoIds.get(i.id) ?? []), ...(i.observationId ? (obsPhotoIds.get(i.observationId) ?? []) : [])];

  // Pricing
  const wantPricing = kind === "estimate" || (options.includePricing && ["scope_of_work", "change_order", "condition_report", "walkthrough_report"].includes(kind));
  let pricing: SnapshotPricing | null = null;
  const lineTotals = new Map<string, PricedLine>();
  if (wantPricing) {
    const pc = await computeProjectPricing(ctx, projectId, { changeOrderId: co?.id ?? null });
    const included = new Set(activeItems.map((i) => i.id));
    const pricedItems = pc.items.filter((x) => x.priced && included.has(x.item.id)).map((x) => x.item);
    const allPricedIncluded = pc.items.filter((x) => x.priced).every((x) => included.has(x.item.id));
    // Area/walkthrough filters: re-price just the included lines with the same settings.
    const result = allPricedIncluded ? pc.result : priceSignedDocument(pricedItems.map((i) => ({ ...itemToPricingLine(i), isCredit: co ? i.isCredit : false })), pc.settings);
    for (const l of result.lines) lineTotals.set(l.id, l);
    if (kind === "estimate" && result.lines.length === 0)
      throw invalid("An estimate needs at least one priced scope item. Add pricing on the Pricing tab first.");
    if (result.lines.length) {
      const s = pc.settings;
      pricing = {
        currency: pc.currency,
        lines: [],
        subtotal: result.subtotal,
        discount: result.discount,
        discountLabel: s.discountType === "percent" ? `Discount (${dec(s.discountValue).toString()}%)` : s.discountType === "amount" ? "Discount" : null,
        taxableBase: result.taxableBase,
        taxRatePct: dec(s.taxRatePct).toString(),
        tax: result.tax,
        total: result.total,
        assumptions: result.assumptions,
        validDays: pc.estimate?.validDays ?? null,
        notes: pc.estimate?.notes ?? null,
      };
    }
  }

  // Scope groups
  const traceText = (t: TraceRef): string => {
    switch (t.kind) {
      case "transcript":
        return `Voice note: “${t.quote}”`;
      case "observation": {
        const o = obsRows.find((x) => x.id === t.observationId);
        return `Observation: “${t.quote ?? o?.text ?? ""}”`;
      }
      case "photo":
        return t.quote ? `Photo note: “${t.quote}”` : "Photo evidence";
      case "project_notes":
        return `Project notes: “${t.quote}”`;
      case "measurement": {
        const m = measById.get(t.measurementId);
        return m ? `Measurement: ${m.label} ${dec(m.value).toString()} ${m.unit}` : "Measurement";
      }
      case "user_instruction":
        return "Entered by user";
      case "template":
        return "Template item";
    }
  };
  const toSnapItem = (i: ScopeItemRow, ref: string): SnapshotScopeItem => {
    const unitLabel = i.unit ? (isKnownUnit(i.unit) ? UNIT_LABELS[i.unit].short : i.unit) : null;
    const pl = lineTotals.get(i.id);
    const area = i.areaId ? areaById.get(i.areaId) : undefined;
    return {
      id: i.id,
      ref,
      location: area?.name ?? i.locationLabel ?? null,
      trade: i.trade,
      tradeLabel: TRADE_LABELS[i.trade as Trade] ?? i.trade,
      category: i.category,
      existingCondition: i.existingCondition,
      proposedAction: i.proposedAction,
      quantity: i.quantity !== null ? dec(i.quantity).toString() : null,
      unit: i.unit,
      unitLabel,
      quantityStatus: i.quantityStatus as QuantityStatus,
      quantityMarker: quantityMarkerFor(i.quantityStatus),
      quantityNote: i.quantityNote,
      materials: i.materialSpec,
      labor: i.laborDescription,
      exclusions: i.exclusions,
      assumptions: i.assumptions,
      dependencies: i.dependencies,
      notes: i.notes,
      priority: i.priority,
      status: i.status,
      needsReview: i.needsReview,
      reviewMessages: ((i.reviewFlags as ReviewFlag[] | null) ?? []).map((f) => f.message),
      photoIds: referencePhotos(photoIdsForItem(i)),
      traceRefs: ((i.trace as TraceRef[] | null) ?? []).map(traceText).filter(Boolean),
      lineTotal: pl ? pl.total : null,
      pricingWarnings: pl ? pl.warnings : [],
    };
  };
  const buildGroups = (items: ScopeItemRow[]): SnapshotScopeGroup[] =>
    groupScopeItems(items, options.organizeBy, areaRows).map((g, gi) => ({
      key: g.key,
      label: g.label,
      items: g.items.map((it, ii) => toSnapItem(it, `${gi + 1}.${ii + 1}`)),
    }));

  // Only kinds that show scope items reference their photos (photo numbering depends on it).
  const showsScope = ["scope_of_work", "estimate", "change_order", "condition_report", "walkthrough_report"].includes(kind);
  const scopeGroups = showsScope ? buildGroups(activeItems) : [];
  if (pricing) {
    pricing.lines = scopeGroups.flatMap((g) =>
      g.items
        .filter((i) => i.lineTotal !== null)
        .map((i) => ({ ref: i.ref, description: i.proposedAction, location: i.location, quantity: i.quantity, quantityMarker: i.quantityMarker, unitLabel: i.unitLabel, total: i.lineTotal! })),
    );
  }

  const snapObs = (o: (typeof obsRows)[number]): SnapshotObservation => ({
    id: o.id,
    text: o.text,
    kind: o.kind,
    kindLabel: OBS_KIND_LABELS[o.kind] ?? o.kind,
    trade: o.trade ? (TRADE_LABELS[o.trade as Trade] ?? o.trade) : null,
    severity: o.severity,
    areaName: o.areaId ? (areaById.get(o.areaId)?.name ?? null) : null,
    recordedAt: o.createdAt.toISOString(),
    source: o.source,
    photoIds: referencePhotos(obsPhotoIds.get(o.id) ?? []),
  });
  const groupObsByArea = (rows: typeof obsRows) => {
    const byArea = new Map<string, { label: string; order: number; items: SnapshotObservation[] }>();
    for (const o of rows) {
      const a = o.areaId ? areaById.get(o.areaId) : undefined;
      const key = a?.id ?? "none";
      const g = byArea.get(key) ?? { label: a?.name ?? "General", order: a ? a.sortOrder : Number.MAX_SAFE_INTEGER, items: [] };
      g.items.push(snapObs(o));
      byArea.set(key, g);
    }
    return [...byArea.values()].sort((a, b) => a.order - b.order || a.label.localeCompare(b.label)).map(({ label, items }) => ({ label, items }));
  };
  const photoGroupsByArea = (ids: string[]) => {
    const byArea = new Map<string, { label: string; order: number; ids: string[] }>();
    for (const id of ids) {
      const p = photoById.get(id)!.p;
      const a = p.areaId ? areaById.get(p.areaId) : undefined;
      const key = a?.id ?? "none";
      const g = byArea.get(key) ?? { label: a?.name ?? "General", order: a ? a.sortOrder : Number.MAX_SAFE_INTEGER, ids: [] };
      g.ids.push(id);
      byArea.set(key, g);
    }
    return [...byArea.values()].sort((a, b) => a.order - b.order || a.label.localeCompare(b.label));
  };

  const sections: SnapshotSection[] = [];
  const add = (id: string, title: string, blocks: SnapshotBlock[]) => {
    const b = blocks.filter(Boolean);
    if (b.length) sections.push({ id, title, blocks: b });
  };
  if (options.intro) add("intro", "Introduction", [{ type: "paragraph", text: options.intro, tone: "normal" }]);
  if (walkthrough || from || to || areaFilter) {
    const kv: { label: string; value: string }[] = [];
    if (walkthrough) kv.push({ label: "Visit", value: walkthrough.title });
    if (walkthrough?.conditionContext) kv.push({ label: "Context", value: CONDITION_CONTEXT_LABELS[walkthrough.conditionContext] ?? walkthrough.conditionContext });
    if (from || to) kv.push({ label: "Period", value: `${options.dateFrom ?? "start"} to ${options.dateTo ?? "present"}` });
    if (areaFilter) kv.push({ label: "Areas included", value: areaRows.filter((a) => areaFilter.has(a.id)).map((a) => a.name).join(", ") || "—" });
    add("context", "Document scope", [{ type: "keyValues", items: kv }]);
  }

  const scopeBlock = (groups: SnapshotScopeGroup[]): SnapshotBlock => ({ type: "scope", groups, showPricing: !!pricing, showTrace: options.showTraceRefs, showQuantities: options.includeQuantities });
  const excludedList = (): SnapshotBlock[] =>
    excludedItems.length
      ? [{ type: "list", title: "Excluded from this scope", items: excludedItems.map((i) => [i.locationLabel ?? (i.areaId ? areaById.get(i.areaId)?.name : null), i.proposedAction].filter(Boolean).join(" — ")) }]
      : [];
  const linkedPhotoBlock = (title: string): SnapshotBlock[] =>
    options.includePhotos && usedPhotos.length ? [{ type: "photos", title, size: options.photoSize, photoIds: [...usedPhotos] }] : [];

  let generalExclusions: string[] = [];
  let generalAssumptions: string[] = [];

  switch (kind) {
    case "scope_of_work":
    case "estimate": {
      if (!activeItems.length) add("scope", kind === "estimate" ? "Priced scope" : "Scope of work", [{ type: "paragraph", text: "No scope items have been recorded for the selected areas yet.", tone: "muted" }]);
      else add("scope", kind === "estimate" ? "Priced scope" : "Scope of work", [scopeBlock(scopeGroups), ...excludedList()]);
      if (pricing) add("pricing", kind === "estimate" ? "Estimate summary" : "Pricing", [{ type: "pricing", pricing }]);
      add("photos", "Photo references", linkedPhotoBlock("Photos referenced in this scope"));
      generalExclusions = GENERAL_EXCLUSIONS;
      generalAssumptions = SCOPE_ASSUMPTIONS;
      break;
    }
    case "change_order": {
      add("change", "Change order", [
        {
          type: "changeOrder",
          number: co!.number,
          title: co!.title,
          reasonLabel: co!.reason ? (CO_REASON_LABELS[co!.reason] ?? co!.reason) : null,
          reasonDetail: co!.reasonDetail,
          description: co!.description,
          scheduleImpactDays: co!.scheduleImpactDays,
          status: co!.status,
        },
      ]);
      add("scope", "Changed work", activeItems.length ? [scopeBlock(scopeGroups), ...excludedList()] : [{ type: "paragraph", text: "No line items are attached to this change order.", tone: "muted" }]);
      if (pricing) add("pricing", "Pricing for this change", [{ type: "pricing", pricing }]);
      add("photos", "Photo references", linkedPhotoBlock("Photos referenced in this change order"));
      generalExclusions = GENERAL_EXCLUSIONS;
      generalAssumptions = [SCOPE_ASSUMPTIONS[0]];
      break;
    }
    case "condition_report":
    case "walkthrough_report": {
      const groups = groupObsByArea(obsIncluded);
      add("observations", kind === "condition_report" ? "Observed conditions" : "Observations", groups.length ? [{ type: "observations", groups }] : [{ type: "paragraph", text: "No observations were recorded for the selected scope.", tone: "muted" }]);
      if (activeItems.length) add("scope", kind === "condition_report" ? "Noted follow-up items" : "Recommended work", [scopeBlock(scopeGroups)]);
      if (pricing) add("pricing", "Pricing", [{ type: "pricing", pricing }]);
      if (options.includePhotos) {
        // Every eligible photo, grouped by area (condition records rely on complete photo coverage).
        const ids = photoRows.filter(photoEligible).map((r) => r.p.id);
        referencePhotos(ids);
        const blocks: SnapshotBlock[] = photoGroupsByArea(ids).map((g) => ({ type: "photos", title: g.label, size: options.photoSize, photoIds: g.ids }));
        add("photos", "Photographs", blocks);
      }
      generalAssumptions = ["Conditions are recorded as observed on the date of the visit and may change over time."];
      break;
    }
    case "punch_list": {
      const pRows = await tx
        .select()
        .from(punchItems)
        .where(inOrg(ctx, punchItems, eq(punchItems.projectId, projectId)))
        .orderBy(asc(punchItems.sortOrder), asc(punchItems.createdAt), asc(punchItems.id));
      const pFiltered = pRows.filter((p) => inArea(p.areaId));
      const pLinks = pFiltered.length
        ? await tx.select().from(punchItemPhotos).where(inOrg(ctx, punchItemPhotos, inArray(punchItemPhotos.punchItemId, pFiltered.map((p) => p.id))))
        : [];
      const ord = (p: (typeof pRows)[number]) => (p.areaId ? (areaById.get(p.areaId)?.sortOrder ?? 9999) : 99999);
      const sorted = [...pFiltered].sort((a, b) => ord(a) - ord(b) || a.sortOrder - b.sortOrder || a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id));
      const items: SnapshotPunchItem[] = sorted.map((p, i) => ({
        id: p.id,
        ref: String(i + 1),
        title: p.title,
        description: p.description,
        areaName: p.areaId ? (areaById.get(p.areaId)?.name ?? null) : null,
        trade: p.trade ? (TRADE_LABELS[p.trade as Trade] ?? p.trade) : null,
        priority: p.priority,
        status: p.status,
        assignee: p.assignee,
        dueDate: p.dueDate,
        completedAt: p.completedAt ? p.completedAt.toISOString() : null,
        photoIds: referencePhotos(pLinks.filter((l) => l.punchItemId === p.id).map((l) => l.photoId)),
      }));
      const count = (s: string) => items.filter((i) => i.status === s).length;
      add("summary", "Summary", [
        { type: "keyValues", items: [
          { label: "Total items", value: String(items.length) },
          { label: "Open", value: String(count("open")) },
          { label: "In progress", value: String(count("in_progress")) },
          { label: "Done", value: String(count("done")) },
          { label: "Verified", value: String(count("verified")) },
        ] },
      ]);
      add("punch", "Punch items", items.length ? [{ type: "punch", items }] : [{ type: "paragraph", text: "No punch items recorded.", tone: "muted" }]);
      add("photos", "Photo references", linkedPhotoBlock("Photos referenced by punch items"));
      break;
    }
    case "progress_report": {
      const groups = groupObsByArea(obsIncluded);
      const statusCount = (s: string) => allItems.filter((i) => i.status === s && inArea(i.areaId)).length;
      add("summary", "Progress summary", [
        { type: "keyValues", items: [
          { label: "Period", value: options.dateFrom || options.dateTo ? `${options.dateFrom ?? "start"} to ${options.dateTo ?? "present"}` : "All recorded activity" },
          { label: "Observations", value: String(obsIncluded.length) },
          { label: "Scope items completed", value: String(statusCount("completed")) },
          { label: "Scope items in progress", value: String(statusCount("in_progress")) },
        ] },
      ]);
      add("observations", "Site observations", groups.length ? [{ type: "observations", groups }] : [{ type: "paragraph", text: "No observations were recorded in this period.", tone: "muted" }]);
      if (options.includePhotos) {
        const ids = photoRows.filter(photoEligible).map((r) => r.p.id);
        referencePhotos(ids);
        add("photos", "Progress photographs", photoGroupsByArea(ids).map((g) => ({ type: "photos", title: g.label, size: options.photoSize, photoIds: g.ids }) as SnapshotBlock));
      }
      break;
    }
    case "before_after": {
      const seen = new Set<string>();
      const pairs: { beforeId: string; afterId: string; areaName: string | null; order: number; t: number }[] = [];
      for (const r of photoRows) {
        const p = r.p;
        if (!p.pairedPhotoId || seen.has(p.id)) continue;
        const other = photoById.get(p.pairedPhotoId);
        if (!other) continue;
        seen.add(p.id);
        seen.add(other.p.id);
        const [b, a] = p.phase === "after" || other.p.phase === "before" ? [other, r] : [r, other];
        if (!photoEligible(b) && !photoEligible(a)) continue;
        const area = b.p.areaId ? areaById.get(b.p.areaId) : a.p.areaId ? areaById.get(a.p.areaId) : undefined;
        pairs.push({ beforeId: b.p.id, afterId: a.p.id, areaName: area?.name ?? null, order: area?.sortOrder ?? 99999, t: b.p.capturedAt.getTime() });
      }
      pairs.sort((x, y) => x.order - y.order || x.t - y.t || x.beforeId.localeCompare(y.beforeId));
      for (const p of pairs) {
        usedSet.add(p.beforeId); usedPhotos.push(p.beforeId);
        usedSet.add(p.afterId); usedPhotos.push(p.afterId);
      }
      add("pairs", "Before & after", pairs.length ? [{ type: "beforeAfter", pairs: pairs.map(({ beforeId, afterId, areaName }) => ({ beforeId, afterId, areaName })) }] : [{ type: "paragraph", text: "No paired before/after photos were found. Pair photos on the Photos tab.", tone: "muted" }]);
      break;
    }
    case "photo_package": {
      const ids = photoRows.filter(photoEligible).map((r) => r.p.id);
      for (const id of ids) if (!usedSet.has(id)) { usedSet.add(id); usedPhotos.push(id); }
      add("photos", "Photographs", ids.length ? photoGroupsByArea(ids).map((g) => ({ type: "photos", title: g.label, size: options.photoSize, photoIds: g.ids }) as SnapshotBlock) : [{ type: "paragraph", text: "No photos match the selected filters.", tone: "muted" }]);
      break;
    }
  }
  // Every referenced photo must be visible in a grid; number photos in grid order.
  const gridOrder: string[] = [];
  for (const sec of sections)
    for (const b of sec.blocks) {
      if (b.type === "photos") gridOrder.push(...b.photoIds);
      if (b.type === "beforeAfter") for (const p of b.pairs) gridOrder.push(p.beforeId, p.afterId);
    }
  const inGrid = new Set(gridOrder);
  const orphans = usedPhotos.filter((id) => !inGrid.has(id));
  if (orphans.length) {
    add("photos-other", "Other referenced photos", [{ type: "photos", title: null, size: options.photoSize, photoIds: orphans }]);
    gridOrder.push(...orphans);
  }
  usedPhotos.splice(0, usedPhotos.length, ...[...new Set(gridOrder)]);
  if (options.includeMeasurements && !["photo_package", "before_after"].includes(kind)) {
    // Recorded measurements, verbatim (value + unit + status), grouped by area. Change orders list
    // only measurements tied to their own line items.
    const coItemIds = co ? new Set(activeItems.map((i) => i.id)) : null;
    const rows = measRows
      .filter((m) => inArea(m.areaId) && (!coItemIds || (!!m.scopeItemId && coItemIds.has(m.scopeItemId))))
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id));
    const byArea = new Map<string, { label: string; order: number; items: string[] }>();
    for (const m of rows) {
      const a = m.areaId ? areaById.get(m.areaId) : undefined;
      const key = a?.id ?? "none";
      const g = byArea.get(key) ?? { label: a?.name ?? "General", order: a ? a.sortOrder : Number.MAX_SAFE_INTEGER, items: [] };
      const unit = isKnownUnit(m.unit) ? UNIT_LABELS[m.unit].short : m.unit;
      const marker = m.status === "approximate" ? "≈ " : "";
      const note = m.status === "needs_verification" ? " (to be verified)" : "";
      const typed = m.source === "photo" && m.rawText && m.rawText !== `${dec(m.value).toString()} ${m.unit}` ? ` (${m.rawText}, from photo markup)` : m.source === "photo" ? " (from photo markup)" : "";
      g.items.push(`${m.label}: ${marker}${dec(m.value).toString()} ${unit}${typed}${note}`);
      byArea.set(key, g);
    }
    const groups = [...byArea.values()].sort((a, b) => a.order - b.order || a.label.localeCompare(b.label));
    if (groups.length) add("measurements", "Measurements", groups.map((g) => ({ type: "list", title: g.label, items: g.items }) as SnapshotBlock));
  }
  if (options.notes) add("notes", "Notes", [{ type: "paragraph", text: options.notes, tone: "normal" }]);

  const snapPhotos: SnapshotPhoto[] = usedPhotos.map((id) => {
    const { p, renderedKey, shapes } = photoById.get(id)!;
    const legend = renderedKey ? markupLegend(readStoredShapes(shapes)) : null;
    if (p.aiDescriptionStatus === "suggested") unconfirmedAi++;
    return {
      id: p.id,
      key: renderedKey ?? p.displayKey,
      thumbKey: p.thumbKey,
      annotated: !!renderedKey,
      markup: legend && (legend.pins.length || legend.dimensions.length) ? legend : null,
      caption: p.caption,
      confirmedDescription: p.aiDescriptionStatus === "confirmed" ? p.aiDescription : null,
      phase: (p.phase as PhotoPhase) ?? "general",
      takenAt: photoTime(p).toISOString(),
      timeSource: p.takenAt ? "exif" : "capture",
      areaName: p.areaId ? (areaById.get(p.areaId)?.name ?? null) : null,
      width: p.width,
      height: p.height,
    };
  });

  const allSnapItems = scopeGroups.flatMap((g) => g.items);
  const revisionCode = `${meta.number} Rev ${meta.revision}`;
  const branded = plan.features.brandedDocuments && options.useBranding;
  const snapshot: DocumentSnapshot = {
    schemaVersion: DOCUMENT_SNAPSHOT_VERSION,
    kind,
    kindLabel: DOCUMENT_KIND_META[kind].label,
    number: meta.number,
    revision: meta.revision,
    revisionCode,
    title: meta.title,
    generatedAt: meta.generatedAt.toISOString(),
    preparedBy: preparer?.name ?? null,
    org: orgBranding(org, branded),
    customer: customer
      ? { name: customer.name, company: customer.company, email: customer.email, phone: customer.phone, addressLines: addressLines(customer) }
      : null,
    property: property ? { name: property.name, propertyType: property.propertyType, addressLines: addressLines(property) } : null,
    project: {
      id: project.id,
      name: project.name,
      referenceNumber: project.referenceNumber,
      mode: project.mode as ProjectMode,
      modeLabel: PROJECT_MODE_LABELS[project.mode as ProjectMode] ?? project.mode,
    },
    options: { ...options, changeOrderId: co?.id ?? null },
    sections,
    photos: snapPhotos,
    generalExclusions,
    generalAssumptions: pricing
      ? [
          ...generalAssumptions,
          kind === "estimate"
            ? "Pricing is based on the quantities above. Work not described is excluded; changes after acceptance are handled by written change order."
            : "Pricing shown is preliminary, based on the quantities above, and is not an offer, contract or guaranteed price.",
        ]
      : generalAssumptions,
    limitations: STANDARD_LIMITATIONS,
    disclaimer: DOCUMENT_DISCLAIMER,
    acknowledgmentStatement: acknowledgmentStatementFor(revisionCode),
    evidenceNote: EVIDENCE_NOTE,
    review: {
      itemsNeedingReview: allSnapItems.filter((i) => i.needsReview).length,
      quantitiesToVerify: allSnapItems.filter((i) => i.quantityStatus !== "confirmed" && i.unit !== "ls").length,
      unconfirmedAiDescriptionsOmitted: unconfirmedAi,
    },
  };
  return snapshot;
}

/** Warnings that must be confirmed before approval. */
export function approvalWarnings(s: DocumentSnapshot): string[] {
  const w: string[] = [];
  if (s.review.itemsNeedingReview) w.push(`${s.review.itemsNeedingReview} item${s.review.itemsNeedingReview === 1 ? "" : "s"} still flagged “needs review”.`);
  if (s.review.quantitiesToVerify) w.push(`${s.review.quantitiesToVerify} quantit${s.review.quantitiesToVerify === 1 ? "y is" : "ies are"} approximate, to be verified or not stated.`);
  return w;
}

/* ═══════════════════════ PDF ═══════════════════════ */

type RevisionRow = typeof documentRevisions.$inferSelect;

export async function renderRevisionPdf(rev: Pick<RevisionRow, "snapshot" | "snapshotSha256" | "status">): Promise<Buffer> {
  const snapshot = rev.snapshot as DocumentSnapshot;
  const images = await prepareImages(snapshot);
  return renderDocumentPdf(snapshot, { status: rev.status as "draft" | "approved" | "superseded", snapshotSha256: rev.snapshotSha256, images });
}

async function storePdf(orgId: string, rev: Pick<RevisionRow, "snapshot" | "snapshotSha256" | "status" | "revision">, number: string) {
  const pdf = await renderRevisionPdf(rev);
  const pdfSha256 = sha256(pdf);
  const key = orgKey(orgId, "documents", `${number}-rev${rev.revision}-${rev.status === "draft" ? "draft" : "final"}-${pdfSha256.slice(0, 12)}.pdf`);
  await storage().put(key, pdf, "application/pdf");
  return { pdf, pdfKey: key, pdfSha256 };
}

/** Returns the stored PDF for a revision, rendering (and storing) it if missing. */
export async function getRevisionPdf(ctx: OrgContext, revisionId: string): Promise<{ pdf: Buffer; filename: string; revision: RevisionRow }> {
  const rev = await owned(ctx, documentRevisions, revisionId, "Document revision");
  const doc = await owned(ctx, documents, rev.documentId, "Document");
  const filename = `${rev.revisionCode.replace(/\s+/g, "-")}${rev.status === "draft" ? "-DRAFT" : ""}.pdf`;
  if (rev.pdfKey) {
    try {
      return { pdf: await storage().get(rev.pdfKey), filename, revision: rev };
    } catch {
      /* fall through: re-render from the frozen snapshot */
    }
  }
  const stored = await storePdf(ctx.orgId, rev, doc.number);
  await db.update(documentRevisions).set({ pdfKey: stored.pdfKey, pdfSha256: stored.pdfSha256 }).where(inOrg(ctx, documentRevisions, eq(documentRevisions.id, rev.id)));
  return { pdf: stored.pdf, filename, revision: { ...rev, pdfKey: stored.pdfKey, pdfSha256: stored.pdfSha256 } };
}

/* ═══════════════════════ Lifecycle ═══════════════════════ */

function defaultTitle(kind: DocumentKind, projectName: string, co?: { number: number; title: string } | null) {
  if (kind === "change_order" && co) return `Change Order #${co.number} — ${co.title}`;
  return `${DOCUMENT_KIND_META[kind].label} — ${projectName}`;
}

/** Scope of Work revisions keep their items' pricing inputs (the contract baseline is built from them). */
async function sowPricingInputs(ctx: OrgContext, projectId: string, kind: DocumentKind, snapshot: DocumentSnapshot, tx: DbOrTx) {
  if (kind !== "scope_of_work") return null;
  const { buildRevisionPricingInputs } = await import("./contract");
  return buildRevisionPricingInputs(ctx, projectId, snapshot, tx);
}

export async function createDocument(ctx: OrgContext, projectId: string, input: z.input<typeof CreateDocumentSchema>) {
  assertRole(ctx, "member");
  const d = CreateDocumentSchema.parse(input);
  const project = await owned(ctx, projects, projectId, "Project");
  const options = DocumentOptionsSchema.parse({ ...DOCUMENT_KIND_DEFAULTS[d.kind], ...stripNullish(input.options ?? {}) });
  if (d.kind === "change_order" && !options.changeOrderId) throw invalid("Choose a change order for this document.");
  if (d.kind !== "change_order") options.changeOrderId = null;
  if (d.kind === "estimate") options.includePricing = true;
  const co = options.changeOrderId ? await owned(ctx, changeOrders, options.changeOrderId, "Change order") : null;
  if (co && co.projectId !== projectId) throw notFound("Change order");
  const prefix = DOCUMENT_KIND_META[d.kind].prefix;
  const title = d.title ?? defaultTitle(d.kind, project.name, co);

  const { doc, rev } = await db.transaction(async (tx) => {
    const n = await nextCounter(tx, ctx.orgId, `doc:${prefix}`);
    const number = `${prefix}-${String(n).padStart(4, "0")}`;
    const snapshot = await buildSnapshot(ctx, projectId, d.kind, options, { number, revision: 1, title, generatedAt: new Date(), changeOrderId: co?.id }, tx);
    const pricingInputs = await sowPricingInputs(ctx, projectId, d.kind, snapshot, tx);
    const [doc] = await tx
      .insert(documents)
      .values({ orgId: ctx.orgId, projectId, changeOrderId: co?.id ?? null, kind: d.kind, number, title, options, createdBy: ctx.userId })
      .returning();
    const [rev] = await tx
      .insert(documentRevisions)
      .values({ orgId: ctx.orgId, documentId: doc.id, revision: 1, revisionCode: snapshot.revisionCode, snapshot, snapshotSha256: snapshotHash(snapshot), pricingInputs, status: "draft", changeSummary: "Initial revision", createdBy: ctx.userId })
      .returning();
    await audit(ctx, "document.create", { type: "document", id: doc.id }, { projectId, kind: d.kind, number, revisionId: rev.id }, tx);
    return { doc, rev };
  });
  const stored = await storePdf(ctx.orgId, rev, doc.number).catch((e) => {
    console.error("PDF render failed (will retry on download)", e);
    return null;
  });
  if (stored) await db.update(documentRevisions).set({ pdfKey: stored.pdfKey, pdfSha256: stored.pdfSha256 }).where(inOrg(ctx, documentRevisions, eq(documentRevisions.id, rev.id)));
  return { document: doc, revision: { ...rev, pdfKey: stored?.pdfKey ?? null, pdfSha256: stored?.pdfSha256 ?? null } };
}

function stripNullish(o: object) {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));
}

/** Creates the next revision from CURRENT project data. Earlier revisions are never modified. */
export async function regenerate(ctx: OrgContext, documentId: string, changeSummary: string) {
  assertRole(ctx, "member");
  const summary = z.string().trim().min(1, "Describe what changed").max(1000).parse(changeSummary);
  const doc = await owned(ctx, documents, documentId, "Document");
  const rev = await db.transaction(async (tx) => {
    // Serialize concurrent regenerations of the same document.
    await tx.select({ id: documents.id }).from(documents).where(inOrg(ctx, documents, eq(documents.id, doc.id))).for("update");
    const [last] = await tx.select({ revision: documentRevisions.revision }).from(documentRevisions).where(inOrg(ctx, documentRevisions, eq(documentRevisions.documentId, doc.id))).orderBy(desc(documentRevisions.revision)).limit(1);
    const revision = (last?.revision ?? 0) + 1;
    const snapshot = await buildSnapshot(ctx, doc.projectId, doc.kind as DocumentKind, (doc.options ?? {}) as DocumentOptionsInput, { number: doc.number, revision, title: doc.title, generatedAt: new Date(), changeOrderId: doc.changeOrderId }, tx);
    const pricingInputs = await sowPricingInputs(ctx, doc.projectId, doc.kind as DocumentKind, snapshot, tx);
    const [r] = await tx
      .insert(documentRevisions)
      .values({ orgId: ctx.orgId, documentId: doc.id, revision, revisionCode: snapshot.revisionCode, snapshot, snapshotSha256: snapshotHash(snapshot), pricingInputs, status: "draft", changeSummary: summary, createdBy: ctx.userId })
      .returning();
    await tx.update(documents).set({ updatedAt: new Date() }).where(inOrg(ctx, documents, eq(documents.id, doc.id)));
    await audit(ctx, "document.regenerate", { type: "document_revision", id: r.id }, { projectId: doc.projectId, documentId: doc.id, revision, changeSummary: summary }, tx);
    return r;
  });
  const stored = await storePdf(ctx.orgId, rev, doc.number).catch(() => null);
  if (stored) await db.update(documentRevisions).set({ pdfKey: stored.pdfKey, pdfSha256: stored.pdfSha256 }).where(inOrg(ctx, documentRevisions, eq(documentRevisions.id, rev.id)));
  return { ...rev, pdfKey: stored?.pdfKey ?? null, pdfSha256: stored?.pdfSha256 ?? null };
}

/** Update options (and title) used by FUTURE revisions. Existing revisions are untouched. */
export async function updateDocumentSettings(ctx: OrgContext, documentId: string, input: { title?: string | null; options?: DocumentOptionsInput }) {
  assertRole(ctx, "member");
  const doc = await owned(ctx, documents, documentId, "Document");
  const title = input.title !== undefined && input.title !== null ? z.string().trim().min(1).max(200).parse(input.title) : doc.title;
  const options = DocumentOptionsSchema.parse({ ...((doc.options ?? {}) as object), ...stripNullish(input.options ?? {}), changeOrderId: doc.changeOrderId });
  if (doc.kind === "estimate") options.includePricing = true;
  const [u] = await db.update(documents).set({ title, options, updatedAt: new Date() }).where(inOrg(ctx, documents, eq(documents.id, doc.id))).returning();
  await audit(ctx, "document.update_settings", { type: "document", id: doc.id }, { projectId: doc.projectId });
  return u;
}

export async function approveRevision(ctx: OrgContext, revisionId: string, opts: { confirmWarnings?: boolean } = {}) {
  assertRole(ctx, "member");
  const rev = await owned(ctx, documentRevisions, revisionId, "Document revision");
  const doc = await owned(ctx, documents, rev.documentId, "Document");
  if (rev.status !== "draft") throw new AppError("conflict", "Only a draft revision can be approved.");
  const [latest] = await db.select({ id: documentRevisions.id }).from(documentRevisions).where(inOrg(ctx, documentRevisions, eq(documentRevisions.documentId, doc.id))).orderBy(desc(documentRevisions.revision)).limit(1);
  if (latest?.id !== rev.id) throw new AppError("conflict", "A newer revision exists. Approve the latest revision instead.");
  const warnings = approvalWarnings(rev.snapshot as DocumentSnapshot);
  const reviewWarning = (rev.snapshot as DocumentSnapshot).review.itemsNeedingReview > 0;
  if (reviewWarning && !opts.confirmWarnings) throw new AppError("conflict", `${warnings[0]} Review them, or confirm to approve anyway.`);

  // Render the final (unwatermarked) PDF first; the snapshot itself is never changed.
  const stored = await storePdf(ctx.orgId, { ...rev, status: "approved" }, doc.number);
  const now = new Date();
  const approved = await db.transaction(async (tx) => {
    const [cur] = await tx.select({ status: documentRevisions.status }).from(documentRevisions).where(inOrg(ctx, documentRevisions, eq(documentRevisions.id, rev.id))).for("update");
    if (cur?.status !== "draft") throw new AppError("conflict", "This revision was already approved.");
    const superseded = await tx
      .update(documentRevisions)
      .set({ status: "superseded" })
      .where(inOrg(ctx, documentRevisions, eq(documentRevisions.documentId, doc.id), eq(documentRevisions.status, "approved")))
      .returning({ id: documentRevisions.id, revisionCode: documentRevisions.revisionCode });
    const [a] = await tx
      .update(documentRevisions)
      .set({ status: "approved", approvedBy: ctx.userId, approvedAt: now, pdfKey: stored.pdfKey, pdfSha256: stored.pdfSha256 })
      .where(inOrg(ctx, documentRevisions, eq(documentRevisions.id, rev.id)))
      .returning();
    await tx.update(documents).set({ updatedAt: now }).where(inOrg(ctx, documents, eq(documents.id, doc.id)));
    await audit(ctx, "document.approve", { type: "document_revision", id: rev.id }, {
      projectId: doc.projectId, documentId: doc.id, revisionCode: rev.revisionCode, snapshotSha256: rev.snapshotSha256,
      warningsConfirmed: warnings.length ? warnings : undefined, superseded: superseded.map((s) => s.revisionCode),
    }, tx);
    return a;
  });
  if (doc.kind === "scope_of_work") {
    // Approved Scope of Work = contract baseline (approved items + price snapshot) for change orders.
    try {
      const { captureBaselineForRevision } = await import("./contract");
      await captureBaselineForRevision(ctx, approved.id);
    } catch (e) {
      console.error("Contract baseline capture failed (will retry on next read)", e);
    }
  }
  return approved;
}

/* ═══════════════════════ Queries ═══════════════════════ */

export const DOC_STATUS_FILTERS = ["draft", "approved", "superseded"] as const;

export async function listDocuments(ctx: OrgContext, opts: { projectId?: string; kind?: string; status?: string; q?: string } = {}) {
  if (opts.projectId) await owned(ctx, projects, opts.projectId, "Project");
  const conds: (SQL | undefined)[] = [];
  if (opts.projectId) conds.push(eq(documents.projectId, opts.projectId));
  if (opts.kind && (Object.keys(DOCUMENT_KIND_META) as string[]).includes(opts.kind)) conds.push(eq(documents.kind, opts.kind));
  if (opts.q?.trim()) {
    const q = `%${opts.q.trim().replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
    conds.push(or(ilike(documents.title, q), ilike(documents.number, q), ilike(projects.name, q), ilike(projects.referenceNumber, q)));
  }
  const rows = await db
    .select({ document: documents, projectName: projects.name, projectRef: projects.referenceNumber })
    .from(documents)
    .innerJoin(projects, and(eq(projects.id, documents.projectId), eq(projects.orgId, ctx.orgId)))
    .where(inOrg(ctx, documents, ...conds))
    .orderBy(desc(documents.updatedAt))
    .limit(300);
  const ids = rows.map((r) => r.document.id);
  const revs = ids.length
    ? await db
        .select({
          id: documentRevisions.id, documentId: documentRevisions.documentId, revision: documentRevisions.revision, revisionCode: documentRevisions.revisionCode,
          status: documentRevisions.status, createdAt: documentRevisions.createdAt, approvedAt: documentRevisions.approvedAt,
        })
        .from(documentRevisions)
        .where(inOrg(ctx, documentRevisions, inArray(documentRevisions.documentId, ids)))
        .orderBy(desc(documentRevisions.revision))
    : [];
  const out = rows.map((r) => {
    const mine = revs.filter((v) => v.documentId === r.document.id);
    return { ...r, latest: mine[0] ?? null, approved: mine.find((v) => v.status === "approved") ?? null, revisionCount: mine.length };
  });
  if (opts.status && (DOC_STATUS_FILTERS as readonly string[]).includes(opts.status)) return out.filter((r) => r.latest?.status === opts.status);
  return out;
}

export async function getDocument(ctx: OrgContext, documentId: string) {
  const document = await owned(ctx, documents, documentId, "Document");
  const project = await owned(ctx, projects, document.projectId, "Project");
  const revisions = await db
    .select({
      id: documentRevisions.id, revision: documentRevisions.revision, revisionCode: documentRevisions.revisionCode, status: documentRevisions.status,
      snapshotSha256: documentRevisions.snapshotSha256, pdfKey: documentRevisions.pdfKey, pdfSha256: documentRevisions.pdfSha256,
      approvedAt: documentRevisions.approvedAt, approvedBy: documentRevisions.approvedBy, approvedByName: users.name,
      changeSummary: documentRevisions.changeSummary, createdAt: documentRevisions.createdAt, clientSignedAt: documentRevisions.clientSignedAt,
    })
    .from(documentRevisions)
    .leftJoin(users, eq(users.id, documentRevisions.approvedBy))
    .where(inOrg(ctx, documentRevisions, eq(documentRevisions.documentId, documentId)))
    .orderBy(desc(documentRevisions.revision));
  return { document, project, revisions };
}

/** A revision with its snapshot. `rev` = revision number; default latest. */
export async function getRevision(ctx: OrgContext, documentId: string, rev?: number | null) {
  const doc = await owned(ctx, documents, documentId, "Document");
  const where = rev ? inOrg(ctx, documentRevisions, eq(documentRevisions.documentId, doc.id), eq(documentRevisions.revision, rev)) : inOrg(ctx, documentRevisions, eq(documentRevisions.documentId, doc.id));
  const [r] = await db.select().from(documentRevisions).where(where).orderBy(desc(documentRevisions.revision)).limit(1);
  if (!r) throw notFound("Document revision");
  return { document: doc, revision: r, snapshot: r.snapshot as DocumentSnapshot };
}

export async function getRevisionById(ctx: OrgContext, revisionId: string) {
  const r = await owned(ctx, documentRevisions, revisionId, "Document revision");
  const doc = await owned(ctx, documents, r.documentId, "Document");
  return { document: doc, revision: r, snapshot: r.snapshot as DocumentSnapshot };
}

/** For the generate form: walkthroughs, areas, change orders of a project. */
export async function documentFormData(ctx: OrgContext, projectId: string) {
  const project = await owned(ctx, projects, projectId, "Project");
  const [a, w, c] = await Promise.all([
    db.select({ id: areas.id, name: areas.name }).from(areas).where(inOrg(ctx, areas, eq(areas.projectId, projectId))).orderBy(asc(areas.sortOrder), asc(areas.createdAt)),
    db.select({ id: walkthroughs.id, title: walkthroughs.title, startedAt: walkthroughs.startedAt }).from(walkthroughs).where(inOrg(ctx, walkthroughs, eq(walkthroughs.projectId, projectId))).orderBy(desc(walkthroughs.startedAt)),
    db.select({ id: changeOrders.id, number: changeOrders.number, title: changeOrders.title, status: changeOrders.status }).from(changeOrders).where(inOrg(ctx, changeOrders, eq(changeOrders.projectId, projectId))).orderBy(asc(changeOrders.number)),
  ]);
  return { project, areas: a, walkthroughs: w, changeOrders: c };
}

/**
 * Signed, expiring media URLs for a snapshot's photos and logo. Call ONLY after the caller
 * was authorized for this revision (tenant-checked lookup or a valid share token).
 */
export function signSnapshotMedia(s: DocumentSnapshot, orgId: string, ttlSec = 3600): { photos: Record<string, string>; logo: string | null } {
  const mine = (k: string | null) => !!k && k.startsWith(`org/${orgId}/`);
  const photosOut: Record<string, string> = {};
  for (const p of s.photos) if (mine(p.key)) photosOut[p.id] = signedMediaUrl(p.key, { ttlSec });
  return { photos: photosOut, logo: s.org.branded && mine(s.org.logoKey) ? signedMediaUrl(s.org.logoKey!, { ttlSec }) : null };
}

/* ═══════════════════════ Export settings ═══════════════════════ */

/** Options the Export screen toggles. */
export const EXPORT_TOGGLE_KEYS = ["includePhotos", "includeMeasurements", "includeQuantities", "useBranding"] as const;
export type ExportToggleKey = (typeof EXPORT_TOGGLE_KEYS)[number];
export type ExportToggles = Record<ExportToggleKey, boolean>;
const ExportTogglesSchema = z.object({ includePhotos: z.boolean(), includeMeasurements: z.boolean(), includeQuantities: z.boolean(), useBranding: z.boolean() });
const EXPORT_TOGGLE_LABELS: Record<ExportToggleKey, string> = { includePhotos: "photos", includeMeasurements: "measurements", includeQuantities: "quantities", useBranding: "branded template" };

/** Toggle values a snapshot was built with (older snapshots lack the newer keys → schema defaults). */
export function exportTogglesOf(options: Partial<DocumentOptions> | null | undefined): ExportToggles {
  const o = options ?? {};
  return { includePhotos: o.includePhotos ?? true, includeMeasurements: o.includeMeasurements ?? false, includeQuantities: o.includeQuantities ?? true, useBranding: o.useBranding ?? true };
}

/**
 * Resolves the revision to export with the requested toggles. When they match the revision's
 * own options, that revision is returned unchanged. Otherwise the document settings are updated
 * and a NEW draft revision is generated from current project data (earlier revisions stay frozen).
 * Branding is ignored on plans without branded documents.
 */
export async function prepareExportRevision(ctx: OrgContext, documentId: string, revisionId: string, togglesIn: ExportToggles) {
  const toggles = ExportTogglesSchema.parse(togglesIn);
  const rev = await owned(ctx, documentRevisions, revisionId, "Document revision");
  if (rev.documentId !== documentId) throw notFound("Document revision");
  const current = exportTogglesOf((rev.snapshot as DocumentSnapshot).options);
  if (!planFor(ctx.plan).features.brandedDocuments) toggles.useBranding = current.useBranding;
  const changed = EXPORT_TOGGLE_KEYS.filter((k) => toggles[k] !== current[k]);
  if (!changed.length) return { revisionId: rev.id, revision: rev.revision, status: rev.status, created: false };
  assertRole(ctx, "member");
  await updateDocumentSettings(ctx, documentId, { options: toggles });
  const summary = `Export settings changed: ${changed.map((k) => `${EXPORT_TOGGLE_LABELS[k]} ${toggles[k] ? "on" : "off"}`).join(", ")}.`;
  const r = await regenerate(ctx, documentId, summary);
  return { revisionId: r.id, revision: r.revision, status: r.status, created: true };
}
