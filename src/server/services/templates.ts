import "server-only";
import { and, asc, desc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { z } from "zod";
import { db, type DbOrTx, type Tx } from "@/server/db";
import { areas, auditEvents, projects, savedPhrases, scopeItems, templates, templateUsage } from "@/server/db/schema";
import { syncSystemTemplates, systemTemplatesCurrent } from "@/server/db/system-templates";
import type { OrgContext } from "@/server/context";
import { assertCan, assertRole, can } from "@/server/context";
import { inOrg, owned } from "@/server/tenancy";
import { forbidden, limitReached, notFound } from "@/server/errors";
import { audit } from "@/server/audit";
import { findOrCreateArea, touchProject } from "@/server/services/projects";
import { zDecimal } from "@/server/services/estimates";
import { MONEY_RULE } from "@/lib/calc/validate";
import { planFor } from "@/lib/plans";
import { SCOPE_CATEGORIES, TRADES, UNIT_LABELS, isKnownUnit } from "@/lib/contracts/domain";
import type { ReviewFlag, TraceRef } from "@/lib/contracts/trace";
import { SYSTEM_TEMPLATES, templateGroup, unitNeedsQuantity, type TemplateGroup, type TemplateItem } from "@/lib/templates/system";

export type TemplateRow = typeof templates.$inferSelect;
export interface TemplateView {
  id: string;
  name: string;
  trade: string;
  /** Library group (trade chip) — see TEMPLATE_GROUPS. */
  group: TemplateGroup;
  description: string | null;
  system: boolean;
  systemKey: string | null;
  sourceSystemKey: string | null;
  items: TemplateItem[];
  /** True when at least one item carries a default unit price (only ever true for viewers with pricing.view). */
  hasPricing: boolean;
  useCount: number;
  lastUsedAt: Date | null;
  updatedAt: Date;
}

const opt = (max = 2000) => z.string().trim().max(max).optional().nullable().transform((v) => (v ? v : undefined));
export const TemplateItemSchema = z.object({
  key: z.string().trim().min(1).max(60),
  proposedAction: z.string().trim().min(1, "Describe the work").max(1000),
  trade: z.enum(TRADES),
  category: z.enum(SCOPE_CATEGORIES),
  unit: z.string().trim().max(40).nullable().optional().transform((v) => v || null),
  materialSpec: opt(),
  laborDescription: opt(),
  exclusions: opt(),
  assumptions: opt(),
  notes: opt(),
  materialUnitCost: zDecimal({ ...MONEY_RULE, label: "Default material unit cost" }),
  laborUnitCost: zDecimal({ ...MONEY_RULE, label: "Default labor unit cost" }),
});

const PRICE_KEYS = ["materialUnitCost", "laborUnitCost"] as const;
const itemHasPrice = (i: TemplateItem) => PRICE_KEYS.some((k) => i[k] !== undefined && i[k] !== null && i[k] !== "");
/** Normalises stored items: drops empty optional fields, and removes prices unless `withPrices`. */
function cleanItems(raw: unknown, withPrices: boolean): TemplateItem[] {
  const list = (Array.isArray(raw) ? raw : []) as TemplateItem[];
  return list.map((i) => {
    const out = { ...i } as Record<string, unknown>;
    for (const [k, v] of Object.entries(out)) if (v === undefined || v === null || v === "") if (k !== "unit") delete out[k];
    if (!withPrices) for (const k of PRICE_KEYS) delete out[k];
    if (!("unit" in out)) out.unit = null;
    return out as unknown as TemplateItem;
  });
}

function view(ctx: Pick<OrgContext, "role" | "actualRole">, t: TemplateRow, usage?: { useCount: number; lastUsedAt: Date } | null): TemplateView {
  const items = cleanItems(t.items, t.orgId !== null && can(ctx, "pricing.view"));
  return {
    id: t.id, name: t.name, trade: t.trade, group: templateGroup(t), description: t.description, system: t.orgId === null, systemKey: t.systemKey,
    sourceSystemKey: t.sourceSystemKey, items, hasPricing: items.some(itemHasPrice), useCount: usage?.useCount ?? 0, lastUsedAt: usage?.lastUsedAt ?? null, updatedAt: t.updatedAt,
  };
}

/** Input form for the template item editor (all optional strings as the client sends them). */
function validateItems(raw: unknown, max = 60): z.output<typeof TemplateItemSchema>[] {
  const items = z.array(TemplateItemSchema).min(1, "A template needs at least one item").max(max).parse(raw);
  const keys = new Set<string>();
  for (const i of items) {
    if (keys.has(i.key)) throw new z.ZodError([{ code: "custom", path: ["items"], message: "Item keys must be unique", input: i.key }]);
    keys.add(i.key);
  }
  return items;
}
/**
 * Stored JSON for org template items. Default prices are kept as sent: anyone who may edit templates
 * (estimator+) also holds `pricing.edit`; a caller without it never stores prices.
 */
function toStored(ctx: OrgContext, items: z.output<typeof TemplateItemSchema>[]): TemplateItem[] {
  const mayPrice = can(ctx, "pricing.edit");
  return items.map((i) => {
    const out: Record<string, unknown> = { key: i.key, proposedAction: i.proposedAction, trade: i.trade, category: i.category, unit: i.unit ?? null };
    for (const k of ["materialSpec", "laborDescription", "exclusions", "assumptions", "notes"] as const) if (i[k]) out[k] = i[k];
    if (mayPrice) for (const k of PRICE_KEYS) if (i[k]) out[k] = i[k];
    return out as unknown as TemplateItem;
  });
}

/* ─────────── System templates ─────────── */

let systemCheck: Promise<void> | null = null;
/**
 * System templates are seeded on deploy (Dockerfile → `npm run db:seed` → syncSystemTemplates).
 * This is only a cheap once-per-process guard for databases that were never seeded (dev, tests):
 * one light query (keys + versions, no item payloads), and a versioned sync only when a key is
 * missing or older than CATALOGUE_VERSION. `force` runs the full sync (also repairs drifted content
 * at the current version). Never overwrites rows written by a newer catalogue version.
 */
export function ensureSystemTemplates(force = false): Promise<void> {
  if (force) return syncSystemTemplates(db).then(() => undefined);
  systemCheck ??= (async () => {
    if (!(await systemTemplatesCurrent(db))) await syncSystemTemplates(db);
  })().catch((e) => {
    systemCheck = null; // retry on the next request
    throw e;
  });
  return systemCheck;
}

/** Saving, editing and duplicating your own templates (Pro: advancedTemplates; Business: orgTemplates). */
export function orgTemplatesAllowed(ctx: Pick<OrgContext, "plan">) {
  const f = planFor(ctx.plan).features;
  return f.advancedTemplates || f.orgTemplates;
}

/** Library list entry: everything but the items (load those with getTemplate when one is opened). */
export interface TemplateSummary extends Omit<TemplateView, "items"> {
  itemCount: number;
  /** Item wording (truncated) so the library search can match line items without loading them. */
  searchText: string;
}

export interface TemplateLibrary {
  system: TemplateSummary[];
  org: TemplateSummary[];
  /** Up to 5 templates this org used most recently. */
  recent: TemplateSummary[];
  /** Plan allows own templates. */
  canCreate: boolean;
  /** Role may edit templates (estimator+). */
  canEdit: boolean;
  /** Role may see default prices. */
  canSeePrices: boolean;
}

const isArr = sql`jsonb_typeof(${templates.items}) = 'array'`;
const SUMMARY_COLS = {
  id: templates.id, orgId: templates.orgId, name: templates.name, trade: templates.trade, description: templates.description, systemKey: templates.systemKey,
  sourceSystemKey: templates.sourceSystemKey, updatedAt: templates.updatedAt,
  itemCount: sql<number>`case when ${isArr} then jsonb_array_length(${templates.items}) else 0 end`.mapWith(Number),
  searchText: sql<string>`case when ${isArr} then coalesce(left((select string_agg(e->>'proposedAction', ' ') from jsonb_array_elements(${templates.items}) e), 2000), '') else '' end`,
  priced: sql<boolean>`case when ${isArr} then exists(select 1 from jsonb_array_elements(${templates.items}) e where coalesce(e->>'materialUnitCost', '') <> '' or coalesce(e->>'laborUnitCost', '') <> '') else false end`,
};

/** Library lists (summaries only). Office roles (`templates.view`); field techs never load templates. */
export async function listTemplates(ctx: OrgContext): Promise<TemplateLibrary> {
  assertCan(ctx, "templates.view");
  await ensureSystemTemplates();
  const [rows, usage] = await Promise.all([
    db.select(SUMMARY_COLS).from(templates).where(or(isNull(templates.orgId), eq(templates.orgId, ctx.orgId))).orderBy(asc(templates.name)),
    db.select().from(templateUsage).where(eq(templateUsage.orgId, ctx.orgId)),
  ]);
  const u = new Map(usage.map((x) => [x.templateId, x]));
  const seePrices = can(ctx, "pricing.view");
  const summary = (r: (typeof rows)[number]): TemplateSummary => ({
    id: r.id, name: r.name, trade: r.trade, group: templateGroup(r), description: r.description, system: r.orgId === null, systemKey: r.systemKey, sourceSystemKey: r.sourceSystemKey,
    itemCount: r.itemCount, searchText: r.searchText, hasPricing: r.orgId !== null && seePrices && !!r.priced,
    useCount: u.get(r.id)?.useCount ?? 0, lastUsedAt: u.get(r.id)?.lastUsedAt ?? null, updatedAt: r.updatedAt,
  });
  const order = new Map(SYSTEM_TEMPLATES.map((t, i) => [t.systemKey, i]));
  const system = rows.filter((r) => r.orgId === null && order.has(r.systemKey ?? "")).map(summary).sort((a, b) => (order.get(a.systemKey ?? "") ?? 99) - (order.get(b.systemKey ?? "") ?? 99));
  const org = rows.filter((r) => r.orgId === ctx.orgId).map(summary);
  const recent = [...system, ...org].filter((t) => t.lastUsedAt).sort((a, b) => b.lastUsedAt!.getTime() - a.lastUsedAt!.getTime()).slice(0, 5);
  return { system, org, recent, canCreate: orgTemplatesAllowed(ctx), canEdit: can(ctx, "templates.edit"), canSeePrices: seePrices };
}

/** System template or one of the caller's org templates (full items); foreign org templates 404. */
export async function getTemplate(ctx: OrgContext, id: string): Promise<TemplateView> {
  assertCan(ctx, "templates.view");
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw notFound("Template");
  await ensureSystemTemplates();
  const [t] = await db.select().from(templates).where(and(eq(templates.id, id), or(isNull(templates.orgId), eq(templates.orgId, ctx.orgId)))).limit(1);
  if (!t) throw notFound("Template");
  const [u] = await db.select().from(templateUsage).where(and(eq(templateUsage.orgId, ctx.orgId), eq(templateUsage.templateId, id))).limit(1);
  return view(ctx, t, u);
}

/* ─────────── Apply ─────────── */

interface TemplatePick { row: TemplateRow; chosen: TemplateItem[] }
/**
 * Validates a template choice before anything is written: the template must be visible to this
 * org, and unknown item keys are dropped (an item removed since the picker loaded); none left → 404.
 */
async function resolvePick(ctx: OrgContext, templateId: string, itemKeys: unknown, tx: DbOrTx = db): Promise<TemplatePick> {
  if (!/^[0-9a-f-]{36}$/i.test(templateId)) throw notFound("Template");
  const keys = new Set(z.array(z.string().max(60)).min(1, "Choose at least one item").max(200).parse(itemKeys));
  const [row] = await tx.select().from(templates).where(and(eq(templates.id, templateId), or(isNull(templates.orgId), eq(templates.orgId, ctx.orgId)))).limit(1);
  if (!row) throw notFound("Template");
  // Read prices straight from the row (the caller holds scope.edit ⇒ pricing.edit).
  const chosen = cleanItems(row.items, row.orgId !== null).filter((i) => keys.has(i.key));
  if (!chosen.length) throw notFound("Template item");
  return { row, chosen };
}

/**
 * Inserts the picked items inside `tx`. Locks the project row first, so concurrent applies get
 * consecutive sort orders, and replays a request already done (same `requestId`) instead of
 * duplicating its items.
 */
async function applyPick(ctx: OrgContext, tx: Tx, projectId: string, pick: TemplatePick, area: typeof areas.$inferSelect | null, requestId?: string | null): Promise<string[]> {
  const [locked] = await tx.select({ id: projects.id }).from(projects).where(inOrg(ctx, projects, eq(projects.id, projectId))).for("update");
  if (!locked) throw notFound("Project");
  if (requestId) {
    const [done] = await tx
      .select({ metadata: auditEvents.metadata })
      .from(auditEvents)
      .where(and(eq(auditEvents.orgId, ctx.orgId), eq(auditEvents.projectId, projectId), eq(auditEvents.action, "template.apply"), sql`${auditEvents.metadata}->>'requestId' = ${requestId}`))
      .limit(1);
    if (done) return ((done.metadata as { itemIds?: string[] } | null)?.itemIds ?? []).slice();
  }
  const { row, chosen } = pick;
  const [{ m }] = await tx.select({ m: sql<number | null>`max(${scopeItems.sortOrder})` }).from(scopeItems).where(inOrg(ctx, scopeItems, eq(scopeItems.projectId, projectId)));
  let order = (m ?? -1) + 1;
  const out: string[] = [];
  for (const it of chosen) {
    const flags: ReviewFlag[] = [];
    if (unitNeedsQuantity(it.unit)) {
      const unitLong = isKnownUnit(it.unit) ? UNIT_LABELS[it.unit].long : it.unit;
      flags.push({ code: "quantity_missing", message: "Template items never include quantities — enter what applies to this job.", question: `How many ${unitLong} for "${it.proposedAction}"?` });
    }
    if (!area) flags.push({ code: "location_unknown", message: "No room or area chosen.", question: "Which room or area is this work in?" });
    const trace: TraceRef[] = [{ kind: "template", templateId: row.id, itemKey: it.key }];
    const priced = itemHasPrice(it);
    const [r] = await tx
      .insert(scopeItems)
      .values({
        orgId: ctx.orgId, projectId, areaId: area?.id ?? null, locationLabel: area?.name ?? null, trade: it.trade, category: it.category, proposedAction: it.proposedAction,
        unit: it.unit, quantity: null, quantityStatus: "missing", materialSpec: it.materialSpec ?? null, laborDescription: it.laborDescription ?? null,
        exclusions: it.exclusions ?? null, assumptions: it.assumptions ?? null, notes: it.notes ?? null, origin: "template", needsReview: flags.length > 0, reviewFlags: flags, trace,
        pricingEnabled: priced, materialUnitCost: it.materialUnitCost || null, laborUnitCost: it.laborUnitCost || null,
        sortOrder: order, sequence: order, createdBy: ctx.userId,
      })
      .returning({ id: scopeItems.id });
    order++;
    out.push(r.id);
  }
  await tx
    .insert(templateUsage)
    .values({ orgId: ctx.orgId, templateId: row.id, useCount: 1, lastUsedAt: new Date() })
    .onConflictDoUpdate({ target: [templateUsage.orgId, templateUsage.templateId], set: { useCount: sql`${templateUsage.useCount} + 1`, lastUsedAt: new Date() } });
  await audit(ctx, "template.apply", { type: "template", id: row.id }, { projectId, items: out.length, templateName: row.name, ...(requestId ? { requestId, itemIds: out } : {}) }, tx);
  await touchProject(ctx, projectId, tx);
  return out;
}

const zRequestId = z.string().uuid().optional().nullable();

/**
 * Adds the chosen template items to a project as draft scope items (quantities never pre-filled;
 * org-template default unit prices are copied and pricing is turned on for those items).
 * Estimator+ only (`scope.edit`): field techs never apply templates. `opts.requestId` (a client
 * nonce) makes a double-submitted apply return the first call's items instead of adding them twice.
 */
export async function applyTemplate(ctx: OrgContext, projectId: string, templateId: string, itemKeys: string[], areaId?: string | null, opts: { requestId?: string | null } = {}): Promise<string[]> {
  assertRole(ctx, "member");
  assertCan(ctx, "scope.edit");
  const requestId = zRequestId.parse(opts.requestId);
  await owned(ctx, projects, projectId, "Project");
  const pick = await resolvePick(ctx, templateId, itemKeys);
  let area: typeof areas.$inferSelect | null = null;
  if (areaId) {
    area = await owned(ctx, areas, areaId, "Area");
    if (area.projectId !== projectId) throw notFound("Area");
  }
  return db.transaction((tx) => applyPick(ctx, tx, projectId, pick, area, requestId));
}

export const StartFromTemplateInput = z.object({
  templateId: z.string().uuid(),
  itemKeys: z.array(z.string().max(60)).min(1, "Choose at least one item").max(200),
  areaName: z.string().trim().max(120).optional().nullable().transform((v) => v || null),
});

/** Validates a "Start from template" choice up front (nothing is written). */
export async function prepareStartFromTemplate(ctx: OrgContext, input: z.input<typeof StartFromTemplateInput>): Promise<TemplatePick & { areaName: string | null }> {
  assertCan(ctx, "scope.edit");
  const d = StartFromTemplateInput.parse(input);
  return { ...(await resolvePick(ctx, d.templateId, d.itemKeys)), areaName: d.areaName };
}

/**
 * "Start from template" step of the new-project flow: optionally creates the named room/area, then
 * applies the chosen items to the (just created) project. Pass `tx` to run inside the caller's
 * transaction (the new-project flow creates the project and its items atomically).
 */
export async function startProjectFromTemplate(
  ctx: OrgContext, projectId: string, input: z.input<typeof StartFromTemplateInput> | Awaited<ReturnType<typeof prepareStartFromTemplate>>, tx?: Tx,
): Promise<{ itemIds: string[]; areaId: string | null }> {
  assertRole(ctx, "member");
  const pick = "row" in input ? input : await prepareStartFromTemplate(ctx, input); // 404 before creating anything
  const run = async (t: Tx) => {
    const area = pick.areaName ? await findOrCreateArea(ctx, projectId, pick.areaName, t) : null;
    const itemIds = await applyPick(ctx, t, projectId, pick, area);
    return { itemIds, areaId: area?.id ?? null };
  };
  return tx ? run(tx) : db.transaction(run);
}

/* ─────────── Org templates ─────────── */

export const OrgTemplateInput = z.object({
  name: z.string().trim().min(1, "Name is required").max(120),
  trade: z.enum(TRADES),
  description: z.string().trim().max(1000).optional().nullable().transform((v) => v || null),
});

const UPGRADE_MSG = "Saving your own templates is included in the Pro and Business plans.";
/** Most company templates one organization can keep (the library ships every template's summary). */
export const MAX_ORG_TEMPLATES = 200;

/**
 * Inserts an org template under the per-org cap. A transaction-scoped advisory lock on the org
 * serialises concurrent creates, so the cap can't be overshot by parallel requests.
 */
async function insertOrgTemplate(ctx: OrgContext, values: Omit<typeof templates.$inferInsert, "orgId" | "createdBy">, action: string, meta: Record<string, unknown>): Promise<TemplateRow> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`org_templates:${ctx.orgId}`}))`);
    const [{ n }] = await tx.select({ n: sql<number>`count(*)`.mapWith(Number) }).from(templates).where(eq(templates.orgId, ctx.orgId));
    if (n >= MAX_ORG_TEMPLATES) throw limitReached(`Your company can keep up to ${MAX_ORG_TEMPLATES} templates. Delete one you no longer use to add another.`);
    const [t] = await tx.insert(templates).values({ ...values, orgId: ctx.orgId, createdBy: ctx.userId }).returning();
    await audit(ctx, action, { type: "template", id: t.id }, meta, tx);
    return t;
  });
}
function assertOrgTemplates(ctx: OrgContext) {
  assertRole(ctx, "member");
  assertCan(ctx, "templates.edit");
  if (!orgTemplatesAllowed(ctx)) throw forbidden(UPGRADE_MSG);
}

export async function createTemplateFromItems(ctx: OrgContext, input: z.input<typeof OrgTemplateInput> & { scopeItemIds: string[] }): Promise<TemplateView> {
  assertOrgTemplates(ctx);
  const d = OrgTemplateInput.parse(input);
  const ids = [...new Set(z.array(z.string().uuid()).min(1, "Select at least one item").max(100).parse(input.scopeItemIds))];
  const rows = await db.select().from(scopeItems).where(inOrg(ctx, scopeItems, inArray(scopeItems.id, ids))).orderBy(asc(scopeItems.sortOrder));
  if (rows.length !== ids.length) throw notFound("Scope item");
  // Saved: wording, trade, unit and notes. Never quantities, locations or prices.
  const items: TemplateItem[] = rows.map((r, i) => ({
    key: `i${i + 1}`,
    proposedAction: r.proposedAction,
    trade: (TRADES as readonly string[]).includes(r.trade) ? (r.trade as TemplateItem["trade"]) : "general",
    category: (SCOPE_CATEGORIES as readonly string[]).includes(r.category ?? "") ? (r.category as TemplateItem["category"]) : "other",
    unit: r.unit ?? null,
    ...(r.materialSpec ? { materialSpec: r.materialSpec } : {}),
    ...(r.laborDescription ? { laborDescription: r.laborDescription } : {}),
    ...(r.exclusions ? { exclusions: r.exclusions } : {}),
    ...(r.assumptions ? { assumptions: r.assumptions } : {}),
  }));
  const t = await insertOrgTemplate(ctx, { name: d.name, trade: d.trade, description: d.description, items }, "template.create", { items: items.length, fromScopeItems: true });
  return view(ctx, t);
}

export async function createOrgTemplate(ctx: OrgContext, input: z.input<typeof OrgTemplateInput> & { items: z.input<typeof TemplateItemSchema>[] }): Promise<TemplateView> {
  assertOrgTemplates(ctx);
  const d = OrgTemplateInput.parse(input);
  const items = toStored(ctx, validateItems(input.items));
  const t = await insertOrgTemplate(ctx, { name: d.name, trade: d.trade, description: d.description, items }, "template.create", { items: items.length });
  return view(ctx, t);
}

/** Copies a built-in (or one of your own) template into a new, editable company template. */
export async function duplicateTemplate(ctx: OrgContext, id: string, name?: string | null): Promise<TemplateView> {
  assertOrgTemplates(ctx);
  const src = await getTemplate(ctx, id);
  const [raw] = await db.select({ items: templates.items }).from(templates).where(eq(templates.id, src.id)).limit(1);
  const items = cleanItems(raw.items, !src.system); // keep own default prices when copying an own template
  const newName = z.string().trim().min(1).max(120).parse(name?.trim() || `${src.name} (copy)`.slice(0, 120));
  const t = await insertOrgTemplate(
    ctx, { name: newName, trade: src.trade, description: src.description, items, sourceSystemKey: src.systemKey ?? src.sourceSystemKey }, "template.duplicate", { sourceId: src.id, system: src.system },
  );
  return view(ctx, t);
}

async function ownOrgTemplate(ctx: OrgContext, id: string) {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw notFound("Template");
  const [t] = await db.select().from(templates).where(and(eq(templates.id, id), eq(templates.orgId, ctx.orgId))).limit(1);
  if (!t) throw notFound("Template"); // system templates are read-only; foreign ones don't exist for this org
  return t;
}

export async function updateOrgTemplate(ctx: OrgContext, id: string, input: Partial<z.input<typeof OrgTemplateInput>> & { items?: z.input<typeof TemplateItemSchema>[] }): Promise<TemplateView> {
  assertOrgTemplates(ctx);
  await ownOrgTemplate(ctx, id);
  const d = OrgTemplateInput.partial().parse({ name: input.name, trade: input.trade, description: input.description });
  const patch = Object.fromEntries(Object.entries(d).filter(([k]) => (input as Record<string, unknown>)[k] !== undefined));
  const items = input.items !== undefined ? toStored(ctx, validateItems(input.items)) : undefined;
  const [t] = await db
    .update(templates)
    .set({ ...patch, ...(items ? { items } : {}), updatedAt: new Date() })
    .where(and(eq(templates.id, id), eq(templates.orgId, ctx.orgId)))
    .returning();
  await audit(ctx, "template.update", { type: "template", id }, { fields: Object.keys(input) });
  return view(ctx, t);
}

export async function deleteOrgTemplate(ctx: OrgContext, id: string): Promise<void> {
  assertRole(ctx, "member");
  assertCan(ctx, "templates.edit");
  await ownOrgTemplate(ctx, id);
  await db.delete(templates).where(and(eq(templates.id, id), eq(templates.orgId, ctx.orgId)));
  await audit(ctx, "template.delete", { type: "template", id });
}

/* ─────────── Saved phrases ─────────── */

export const PHRASE_KINDS = ["proposed_action", "exclusion", "assumption", "material", "note"] as const;
export type PhraseKind = (typeof PHRASE_KINDS)[number];
export const SavedPhraseInput = z.object({
  kind: z.enum(PHRASE_KINDS),
  text: z.string().trim().min(1, "Enter the phrase").max(1000),
  trade: z.enum(TRADES).nullable().optional(),
});
export type SavedPhrase = typeof savedPhrases.$inferSelect;

export async function listSavedPhrases(ctx: OrgContext, kind?: PhraseKind): Promise<SavedPhrase[]> {
  return db
    .select()
    .from(savedPhrases)
    .where(inOrg(ctx, savedPhrases, kind ? eq(savedPhrases.kind, kind) : undefined))
    .orderBy(desc(savedPhrases.useCount), asc(savedPhrases.text))
    .limit(500);
}

export async function addSavedPhrase(ctx: OrgContext, input: z.input<typeof SavedPhraseInput>): Promise<SavedPhrase> {
  assertRole(ctx, "member");
  const d = SavedPhraseInput.parse(input);
  const [dup] = await db
    .select()
    .from(savedPhrases)
    .where(inOrg(ctx, savedPhrases, eq(savedPhrases.kind, d.kind), sql`lower(${savedPhrases.text}) = lower(${d.text})`))
    .limit(1);
  if (dup) return dup;
  const [p] = await db.insert(savedPhrases).values({ orgId: ctx.orgId, kind: d.kind, text: d.text, trade: d.trade ?? null }).returning();
  await audit(ctx, "saved_phrase.create", { type: "saved_phrase", id: p.id }, { kind: d.kind });
  return p;
}

export async function recordSavedPhraseUse(ctx: OrgContext, id: string): Promise<SavedPhrase> {
  assertRole(ctx, "member");
  await owned(ctx, savedPhrases, id, "Saved phrase");
  const [p] = await db.update(savedPhrases).set({ useCount: sql`${savedPhrases.useCount} + 1` }).where(inOrg(ctx, savedPhrases, eq(savedPhrases.id, id))).returning();
  return p;
}

export async function deleteSavedPhrase(ctx: OrgContext, id: string): Promise<void> {
  assertRole(ctx, "member");
  await owned(ctx, savedPhrases, id, "Saved phrase");
  await db.delete(savedPhrases).where(inOrg(ctx, savedPhrases, eq(savedPhrases.id, id)));
  await audit(ctx, "saved_phrase.delete", { type: "saved_phrase", id });
}
