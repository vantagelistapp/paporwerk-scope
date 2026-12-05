import "server-only";
import { and, asc, desc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/server/db";
import { areas, projects, savedPhrases, scopeItems, templates } from "@/server/db/schema";
import type { OrgContext } from "@/server/context";
import { assertRole } from "@/server/context";
import { inOrg, owned } from "@/server/tenancy";
import { forbidden, notFound } from "@/server/errors";
import { audit } from "@/server/audit";
import { touchProject } from "@/server/services/projects";
import { planFor } from "@/lib/plans";
import { SCOPE_CATEGORIES, TRADES, UNIT_LABELS, isKnownUnit } from "@/lib/contracts/domain";
import type { ReviewFlag, TraceRef } from "@/lib/contracts/trace";
import { SYSTEM_TEMPLATES, unitNeedsQuantity, type TemplateItem } from "@/lib/templates/system";

export type TemplateRow = typeof templates.$inferSelect;
export interface TemplateView {
  id: string;
  name: string;
  trade: string;
  description: string | null;
  system: boolean;
  systemKey: string | null;
  items: TemplateItem[];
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
});

function view(t: TemplateRow): TemplateView {
  return { id: t.id, name: t.name, trade: t.trade, description: t.description, system: t.orgId === null, systemKey: t.systemKey, items: (Array.isArray(t.items) ? t.items : []) as TemplateItem[], updatedAt: t.updatedAt };
}

/* ─────────── System templates ─────────── */

let systemChecked = false;
/** Self-healing seed: upserts system templates if any are missing (same as scripts/seed.ts). */
export async function ensureSystemTemplates(force = false) {
  if (systemChecked && !force) return;
  const [{ n }] = await db.select({ n: sql<number>`count(*)`.mapWith(Number) }).from(templates).where(isNull(templates.orgId));
  if (n < SYSTEM_TEMPLATES.length || force) {
    for (const t of SYSTEM_TEMPLATES) {
      await db
        .insert(templates)
        .values({ orgId: null, systemKey: t.systemKey, trade: t.trade, name: t.name, description: t.description, items: t.items })
        .onConflictDoUpdate({ target: templates.systemKey, set: { trade: t.trade, name: t.name, description: t.description, items: t.items, updatedAt: new Date() } });
    }
  }
  systemChecked = true;
}

export function orgTemplatesAllowed(ctx: Pick<OrgContext, "plan">) {
  const f = planFor(ctx.plan).features;
  return f.advancedTemplates || f.orgTemplates;
}

export async function listTemplates(ctx: OrgContext): Promise<{ system: TemplateView[]; org: TemplateView[]; canCreate: boolean }> {
  await ensureSystemTemplates();
  const rows = await db
    .select()
    .from(templates)
    .where(or(isNull(templates.orgId), eq(templates.orgId, ctx.orgId)))
    .orderBy(asc(templates.name));
  const order = new Map(SYSTEM_TEMPLATES.map((t, i) => [t.systemKey, i]));
  const system = rows.filter((r) => r.orgId === null).map(view).sort((a, b) => (order.get(a.systemKey ?? "") ?? 99) - (order.get(b.systemKey ?? "") ?? 99));
  const org = rows.filter((r) => r.orgId === ctx.orgId).map(view);
  return { system, org, canCreate: orgTemplatesAllowed(ctx) };
}

/** System template or one of the caller's org templates; foreign org templates 404. */
export async function getTemplate(ctx: OrgContext, id: string): Promise<TemplateView> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw notFound("Template");
  const [t] = await db.select().from(templates).where(and(eq(templates.id, id), or(isNull(templates.orgId), eq(templates.orgId, ctx.orgId)))).limit(1);
  if (!t) throw notFound("Template");
  return view(t);
}

/* ─────────── Apply ─────────── */

export async function applyTemplate(ctx: OrgContext, projectId: string, templateId: string, itemKeys: string[], areaId?: string | null): Promise<string[]> {
  assertRole(ctx, "member");
  await owned(ctx, projects, projectId, "Project");
  const tpl = await getTemplate(ctx, templateId);
  const keys = z.array(z.string()).min(1, "Choose at least one item").parse(itemKeys);
  const chosen = tpl.items.filter((i) => keys.includes(i.key));
  if (!chosen.length) throw notFound("Template item");
  let area: typeof areas.$inferSelect | null = null;
  if (areaId) {
    area = await owned(ctx, areas, areaId, "Area");
    if (area.projectId !== projectId) throw notFound("Area");
  }
  const ids = await db.transaction(async (tx) => {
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
      const trace: TraceRef[] = [{ kind: "template", templateId: tpl.id, itemKey: it.key }];
      const [row] = await tx
        .insert(scopeItems)
        .values({
          orgId: ctx.orgId, projectId, areaId: area?.id ?? null, locationLabel: area?.name ?? null, trade: it.trade, category: it.category, proposedAction: it.proposedAction,
          unit: it.unit, quantity: null, quantityStatus: "missing", materialSpec: it.materialSpec ?? null, laborDescription: it.laborDescription ?? null,
          exclusions: it.exclusions ?? null, assumptions: it.assumptions ?? null, origin: "template", needsReview: flags.length > 0, reviewFlags: flags, trace,
          sortOrder: order, sequence: order, createdBy: ctx.userId,
        })
        .returning({ id: scopeItems.id });
      order++;
      out.push(row.id);
    }
    await audit(ctx, "template.apply", { type: "template", id: tpl.id }, { projectId, items: out.length, templateName: tpl.name }, tx);
    return out;
  });
  await touchProject(ctx, projectId);
  return ids;
}

/* ─────────── Org templates ─────────── */

export const OrgTemplateInput = z.object({
  name: z.string().trim().min(1, "Name is required").max(120),
  trade: z.enum(TRADES),
  description: z.string().trim().max(1000).optional().nullable().transform((v) => v || null),
});

function assertOrgTemplates(ctx: OrgContext) {
  if (!orgTemplatesAllowed(ctx)) throw forbidden("Saving your own templates is included in the Pro and Business plans.");
}

export async function createTemplateFromItems(ctx: OrgContext, input: z.input<typeof OrgTemplateInput> & { scopeItemIds: string[] }): Promise<TemplateView> {
  assertRole(ctx, "member");
  assertOrgTemplates(ctx);
  const d = OrgTemplateInput.parse(input);
  const ids = [...new Set(z.array(z.string().uuid()).min(1, "Select at least one item").max(100).parse(input.scopeItemIds))];
  const rows = await db.select().from(scopeItems).where(inOrg(ctx, scopeItems, inArray(scopeItems.id, ids))).orderBy(asc(scopeItems.sortOrder));
  if (rows.length !== ids.length) throw notFound("Scope item");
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
  const [t] = await db.insert(templates).values({ orgId: ctx.orgId, name: d.name, trade: d.trade, description: d.description, items }).returning();
  await audit(ctx, "template.create", { type: "template", id: t.id }, { items: items.length, fromScopeItems: true });
  return view(t);
}

export async function createOrgTemplate(ctx: OrgContext, input: z.input<typeof OrgTemplateInput> & { items: z.input<typeof TemplateItemSchema>[] }): Promise<TemplateView> {
  assertRole(ctx, "member");
  assertOrgTemplates(ctx);
  const d = OrgTemplateInput.parse(input);
  const items = z.array(TemplateItemSchema).min(1).max(60).parse(input.items);
  const [t] = await db.insert(templates).values({ orgId: ctx.orgId, name: d.name, trade: d.trade, description: d.description, items }).returning();
  await audit(ctx, "template.create", { type: "template", id: t.id }, { items: items.length });
  return view(t);
}

async function ownOrgTemplate(ctx: OrgContext, id: string) {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw notFound("Template");
  const [t] = await db.select().from(templates).where(and(eq(templates.id, id), eq(templates.orgId, ctx.orgId))).limit(1);
  if (!t) throw notFound("Template"); // system templates are read-only; foreign ones don't exist for this org
  return t;
}

export async function updateOrgTemplate(ctx: OrgContext, id: string, input: Partial<z.input<typeof OrgTemplateInput>> & { items?: z.input<typeof TemplateItemSchema>[] }): Promise<TemplateView> {
  assertRole(ctx, "member");
  assertOrgTemplates(ctx);
  await ownOrgTemplate(ctx, id);
  const d = OrgTemplateInput.partial().parse(input);
  const items = input.items !== undefined ? z.array(TemplateItemSchema).min(1, "A template needs at least one item").max(60).parse(input.items) : undefined;
  if (items) {
    const keys = new Set<string>();
    for (const i of items) {
      if (keys.has(i.key)) throw new z.ZodError([{ code: "custom", path: ["items"], message: "Item keys must be unique", input: i.key }]);
      keys.add(i.key);
    }
  }
  const [t] = await db
    .update(templates)
    .set({ ...d, ...(items ? { items } : {}), updatedAt: new Date() })
    .where(and(eq(templates.id, id), eq(templates.orgId, ctx.orgId)))
    .returning();
  await audit(ctx, "template.update", { type: "template", id }, { fields: Object.keys(input) });
  return view(t);
}

export async function deleteOrgTemplate(ctx: OrgContext, id: string): Promise<void> {
  assertRole(ctx, "member");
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
