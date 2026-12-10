import "server-only";
import { and, asc, count, desc, eq, ilike, ne, or, sql } from "drizzle-orm";
import { z } from "zod";
import { db, type DbOrTx } from "@/server/db";
import { areas, auditEvents, customers, documents, photos, projects, properties, users, walkthroughs } from "@/server/db/schema";
import type { OrgContext } from "@/server/context";
import { assertRole, can } from "@/server/context";
import { inOrg, owned, ownedOrNull, projectScopeSql } from "@/server/tenancy";
import { nextCounter } from "@/server/counters";
import { audit } from "@/server/audit";
import { planFor } from "@/lib/plans";
import { limitReached, notFound } from "@/server/errors";
import { PROJECT_MODES } from "@/lib/contracts/domain";

const opt = (max = 500) => z.string().trim().max(max).optional().nullable().transform((v) => (v ? v : null));

/* ─────────── Customers ─────────── */
export const CustomerInput = z.object({
  name: z.string().trim().min(1, "Name is required").max(160),
  company: opt(160), email: z.string().trim().toLowerCase().email().optional().nullable().or(z.literal("")).transform((v) => v || null),
  phone: opt(60), addressLine1: opt(200), city: opt(100), region: opt(100), postalCode: opt(20), notes: opt(4000),
});
export async function listCustomers(ctx: OrgContext, q?: string) {
  return db.select().from(customers).where(inOrg(ctx, customers, q ? or(ilike(customers.name, `%${q}%`), ilike(customers.company, `%${q}%`)) : undefined)).orderBy(asc(customers.name)).limit(200);
}
export async function createCustomer(ctx: OrgContext, input: z.input<typeof CustomerInput>, tx: DbOrTx = db) {
  assertRole(ctx, "member");
  const d = CustomerInput.parse(input);
  const [c] = await tx.insert(customers).values({ ...d, orgId: ctx.orgId }).returning();
  await audit(ctx, "customer.create", { type: "customer", id: c.id }, undefined, tx);
  return c;
}
export async function updateCustomer(ctx: OrgContext, id: string, input: z.input<typeof CustomerInput>) {
  assertRole(ctx, "member");
  await owned(ctx, customers, id, "Customer");
  const d = CustomerInput.parse(input);
  const [c] = await db.update(customers).set({ ...d, updatedAt: new Date() }).where(inOrg(ctx, customers, eq(customers.id, id))).returning();
  await audit(ctx, "customer.update", { type: "customer", id });
  return c;
}

/* ─────────── Properties ─────────── */
export const PropertyInput = z.object({
  name: z.string().trim().min(1, "Name is required").max(200),
  customerId: z.string().uuid().optional().nullable().or(z.literal("")).transform((v) => v || null),
  propertyType: opt(40), addressLine1: opt(200), addressLine2: opt(200), city: opt(100), region: opt(100),
  postalCode: opt(20), country: opt(60), notes: opt(4000),
});
export async function listProperties(ctx: OrgContext, q?: string) {
  return db
    .select({ p: properties, customerName: customers.name, projectCount: sql<number>`(select count(*) from projects pr where pr.property_id = ${properties.id})`.mapWith(Number) })
    .from(properties)
    .leftJoin(customers, eq(customers.id, properties.customerId))
    .where(inOrg(ctx, properties, q ? or(ilike(properties.name, `%${q}%`), ilike(properties.addressLine1, `%${q}%`)) : undefined))
    .orderBy(desc(properties.updatedAt))
    .limit(200);
}
export async function getProperty(ctx: OrgContext, id: string) {
  const p = await owned(ctx, properties, id, "Property");
  const projs = await db.select().from(projects).where(inOrg(ctx, projects, eq(projects.propertyId, id))).orderBy(desc(projects.updatedAt));
  const customer = await ownedOrNull(ctx, customers, p.customerId);
  return { property: p, projects: projs, customer };
}
export async function createProperty(ctx: OrgContext, input: z.input<typeof PropertyInput>, tx: DbOrTx = db) {
  assertRole(ctx, "member");
  const d = PropertyInput.parse(input);
  await ownedOrNull(ctx, customers, d.customerId, "Customer", tx);
  const [p] = await tx.insert(properties).values({ ...d, orgId: ctx.orgId }).returning();
  await audit(ctx, "property.create", { type: "property", id: p.id }, undefined, tx);
  return p;
}
export async function updateProperty(ctx: OrgContext, id: string, input: z.input<typeof PropertyInput>) {
  assertRole(ctx, "member");
  await owned(ctx, properties, id, "Property");
  const d = PropertyInput.parse(input);
  await ownedOrNull(ctx, customers, d.customerId, "Customer");
  const [p] = await db.update(properties).set({ ...d, updatedAt: new Date() }).where(inOrg(ctx, properties, eq(properties.id, id))).returning();
  await audit(ctx, "property.update", { type: "property", id });
  return p;
}

/* ─────────── Projects ─────────── */
export const ProjectInput = z.object({
  name: z.string().trim().min(1, "Project name is required").max(200),
  mode: z.enum(PROJECT_MODES).default("quick_scope"),
  propertyId: z.string().uuid().optional().nullable().or(z.literal("")).transform((v) => v || null),
  customerId: z.string().uuid().optional().nullable().or(z.literal("")).transform((v) => v || null),
  description: opt(4000),
  notes: opt(8000),
});

/** Update schema: no defaults, so omitted fields are left untouched (zod 4 applies defaults inside partial). */
const ProjectUpdateInput = ProjectInput.extend({ mode: z.enum(PROJECT_MODES) }).partial();

export async function activeProjectCount(ctx: OrgContext, tx: DbOrTx = db) {
  const [r] = await tx.select({ n: count() }).from(projects).where(inOrg(ctx, projects, eq(projects.status, "active")));
  return r.n;
}

/**
 * `opts.tx` runs everything inside the caller's transaction (savepoint); `opts.auditMeta` is merged
 * into the project.create audit event (e.g. a client request id for idempotent creation).
 */
export async function createProject(ctx: OrgContext, input: z.input<typeof ProjectInput>, opts: { tx?: DbOrTx; auditMeta?: Record<string, unknown> } = {}) {
  assertRole(ctx, "member");
  const d = ProjectInput.parse(input);
  const plan = planFor(ctx.plan);
  const outer = opts.tx ?? db;
  if (plan.activeProjects !== null && (await activeProjectCount(ctx, outer)) >= plan.activeProjects)
    throw limitReached(`The ${plan.name} plan includes ${plan.activeProjects} active projects. Complete or archive one to start another.`);
  const prop = await ownedOrNull(ctx, properties, d.propertyId, "Property", outer);
  await ownedOrNull(ctx, customers, d.customerId, "Customer", outer);
  return outer.transaction(async (tx) => {
    const n = await nextCounter(tx, ctx.orgId, "project");
    const ref = `P-${new Date().getFullYear()}-${String(n).padStart(4, "0")}`;
    const [p] = await tx
      .insert(projects)
      .values({ ...d, customerId: d.customerId ?? prop?.customerId ?? null, orgId: ctx.orgId, referenceNumber: ref, createdBy: ctx.userId, status: "active" })
      .returning();
    await audit(ctx, "project.create", { type: "project", id: p.id }, { ...opts.auditMeta, mode: d.mode, projectId: p.id }, tx);
    return p;
  });
}

/** Whether the org may create (or re-activate) another active project under its plan. */
export async function projectLimitStatus(ctx: OrgContext) {
  const plan = planFor(ctx.plan);
  const active = await activeProjectCount(ctx);
  return { active, limit: plan.activeProjects, planName: plan.name, allowed: plan.activeProjects === null || active < plan.activeProjects };
}

export async function listProjects(ctx: OrgContext, opts: { q?: string; status?: string; propertyId?: string; limit?: number } = {}) {
  return db
    .select({
      project: projects,
      propertyName: properties.name,
      propertyAddress: properties.addressLine1,
      customerName: customers.name,
      itemCount: sql<number>`(select count(*) from scope_items si where si.project_id = ${projects.id} and si.change_order_id is null)`.mapWith(Number),
      photoCount: sql<number>`(select count(*) from photos ph where ph.project_id = ${projects.id})`.mapWith(Number),
    })
    .from(projects)
    .leftJoin(properties, eq(properties.id, projects.propertyId))
    .leftJoin(customers, eq(customers.id, projects.customerId))
    .where(
      inOrg(
        ctx,
        projects,
        opts.status ? eq(projects.status, opts.status) : ne(projects.status, "archived"),
        opts.propertyId ? eq(projects.propertyId, opts.propertyId) : undefined,
        opts.q ? or(ilike(projects.name, `%${opts.q}%`), ilike(projects.referenceNumber, `%${opts.q}%`), ilike(properties.name, `%${opts.q}%`)) : undefined,
      ),
    )
    .orderBy(desc(projects.updatedAt))
    .limit(Math.min(Math.max(opts.limit ?? 200, 1), 200));
}

export async function getProject(ctx: OrgContext, id: string) {
  const project = await owned(ctx, projects, id, "Project");
  const [property, customer, projectAreas, wts] = await Promise.all([
    ownedOrNull(ctx, properties, project.propertyId),
    ownedOrNull(ctx, customers, project.customerId),
    db.select().from(areas).where(inOrg(ctx, areas, eq(areas.projectId, id))).orderBy(asc(areas.sortOrder), asc(areas.createdAt)),
    db.select().from(walkthroughs).where(inOrg(ctx, walkthroughs, eq(walkthroughs.projectId, id))).orderBy(desc(walkthroughs.startedAt)),
  ]);
  return { project, property, customer, areas: projectAreas, walkthroughs: wts };
}

export async function updateProject(ctx: OrgContext, id: string, input: Partial<z.input<typeof ProjectInput>> & { status?: string; organizeBy?: string }) {
  assertRole(ctx, "member");
  const cur = await owned(ctx, projects, id, "Project");
  const d = ProjectUpdateInput.parse(input);
  const status = input.status && ["draft", "active", "completed", "archived"].includes(input.status) ? input.status : undefined;
  const organizeBy = input.organizeBy && ["area", "trade", "sequence"].includes(input.organizeBy) ? input.organizeBy : undefined;
  if (status === "active" && cur.status !== "active") {
    const plan = planFor(ctx.plan);
    if (plan.activeProjects !== null && (await activeProjectCount(ctx)) >= plan.activeProjects) throw limitReached(`Active project limit reached for the ${plan.name} plan.`);
  }
  if (d.propertyId) await owned(ctx, properties, d.propertyId, "Property");
  if (d.customerId) await owned(ctx, customers, d.customerId, "Customer");
  const [p] = await db.update(projects).set({ ...d, ...(status ? { status } : {}), ...(organizeBy ? { organizeBy } : {}), updatedAt: new Date() }).where(inOrg(ctx, projects, eq(projects.id, id))).returning();
  await audit(ctx, "project.update", { type: "project", id }, { fields: Object.keys(input), projectId: id });
  return p;
}

/**
 * Sets (or clears) the project's cover photo. The photo must belong to this project in this org.
 */
export async function setProjectCoverPhoto(ctx: OrgContext, projectId: string, photoId: string | null) {
  assertRole(ctx, "member");
  await owned(ctx, projects, projectId, "Project");
  if (photoId !== null) {
    const id = z.string().uuid().safeParse(photoId);
    if (!id.success) throw notFound("Photo");
    const ph = await owned(ctx, photos, id.data, "Photo");
    if (ph.projectId !== projectId) throw notFound("Photo");
  }
  const [p] = await db.update(projects).set({ coverPhotoId: photoId, updatedAt: new Date() }).where(inOrg(ctx, projects, eq(projects.id, projectId))).returning();
  await audit(ctx, "project.cover_photo", { type: "project", id: projectId }, { projectId, photoId });
  return p;
}

export async function touchProject(ctx: OrgContext, id: string, tx: DbOrTx = db) {
  await tx.update(projects).set({ updatedAt: new Date() }).where(inOrg(ctx, projects, eq(projects.id, id)));
}

/* ─────────── Areas ─────────── */
const normalizeAreaName = (s: string) => s.trim().replace(/\s+/g, " ").replace(/^\w/, (c) => c.toUpperCase());
export async function createArea(ctx: OrgContext, projectId: string, input: { name: string; kind?: string; floor?: string | null }, tx: DbOrTx = db) {
  assertRole(ctx, "member");
  await owned(ctx, projects, projectId, "Project", tx);
  const name = normalizeAreaName(z.string().min(1).max(120).parse(input.name));
  const [{ n }] = await tx.select({ n: count() }).from(areas).where(inOrg(ctx, areas, eq(areas.projectId, projectId)));
  const [a] = await tx.insert(areas).values({ orgId: ctx.orgId, projectId, name, kind: input.kind ?? "room", floor: input.floor ?? null, sortOrder: n }).returning();
  await audit(ctx, "area.create", { type: "area", id: a.id }, { projectId, name }, tx);
  return a;
}
/** Find an area by case-insensitive name or create it — used by voice location recognition. */
export async function findOrCreateArea(ctx: OrgContext, projectId: string, name: string, tx: DbOrTx = db) {
  const norm = normalizeAreaName(name);
  const [hit] = await tx.select().from(areas).where(inOrg(ctx, areas, eq(areas.projectId, projectId), sql`lower(${areas.name}) = lower(${norm})`)).limit(1);
  return hit ?? createArea(ctx, projectId, { name: norm, kind: /exterior|roof|yard|driveway|fence|deck|patio|garage|siding/i.test(norm) ? "exterior" : "room" }, tx);
}
export async function renameArea(ctx: OrgContext, id: string, name: string) {
  assertRole(ctx, "member");
  const cur = await owned(ctx, areas, id, "Area");
  const next = normalizeAreaName(z.string().trim().min(1, "Area name is required").max(120).parse(name));
  const [a] = await db.update(areas).set({ name: next }).where(inOrg(ctx, areas, eq(areas.id, id))).returning();
  await audit(ctx, "area.rename", { type: "area", id }, { projectId: cur.projectId, from: cur.name, name: next });
  return a;
}
export async function deleteArea(ctx: OrgContext, id: string) {
  assertRole(ctx, "member");
  const cur = await owned(ctx, areas, id, "Area");
  await db.delete(areas).where(inOrg(ctx, areas, eq(areas.id, id)));
  await audit(ctx, "area.delete", { type: "area", id }, { projectId: cur.projectId, name: cur.name });
}
export async function reorderAreas(ctx: OrgContext, projectId: string, orderedIds: string[]) {
  assertRole(ctx, "member");
  await owned(ctx, projects, projectId, "Project");
  orderedIds = z.array(z.string().uuid()).max(500).parse(orderedIds);
  await db.transaction(async (tx) => {
    for (let i = 0; i < orderedIds.length; i++)
      await tx.update(areas).set({ sortOrder: i }).where(and(eq(areas.id, orderedIds[i]), eq(areas.orgId, ctx.orgId), eq(areas.projectId, projectId)));
  });
  await audit(ctx, "area.reorder", { type: "project", id: projectId }, { projectId });
}

/* ─────────── Walkthroughs ─────────── */
export async function startWalkthrough(ctx: OrgContext, projectId: string, input: { kind?: string; title?: string; conditionContext?: string | null }) {
  assertRole(ctx, "member");
  const p = await owned(ctx, projects, projectId, "Project");
  const kind = input.kind ?? (p.mode === "condition_report" ? "condition" : p.mode === "punch_list" ? "punch" : p.mode === "project_documentation" ? "progress" : "walkthrough");
  const title = input.title?.trim() || `${kind === "condition" ? "Condition survey" : kind === "progress" ? "Site visit" : "Walkthrough"} — ${new Date().toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}`;
  const [w] = await db.insert(walkthroughs).values({ orgId: ctx.orgId, projectId, kind, title, conditionContext: input.conditionContext ?? null, createdBy: ctx.userId }).returning();
  await audit(ctx, "walkthrough.start", { type: "walkthrough", id: w.id }, { projectId });
  return w;
}
export async function completeWalkthrough(ctx: OrgContext, id: string) {
  assertRole(ctx, "member");
  const cur = await owned(ctx, walkthroughs, id, "Walkthrough");
  const [w] = await db.update(walkthroughs).set({ status: "completed", completedAt: new Date() }).where(inOrg(ctx, walkthroughs, eq(walkthroughs.id, id))).returning();
  await audit(ctx, "walkthrough.complete", { type: "walkthrough", id }, { projectId: cur.projectId, title: cur.title });
  return w;
}

/* ─────────── Summary, activity, dashboard ─────────── */
export interface ProjectSummary {
  areas: number;
  observations: number;
  scopeItems: number;
  needsReview: number;
  photos: number;
  documents: number;
  openWalkthroughs: number;
}

/** Counts for the project overview. Every subquery is filtered by org AND project. */
export async function getProjectSummary(ctx: OrgContext, id: string): Promise<ProjectSummary> {
  await owned(ctx, projects, id, "Project");
  const o = ctx.orgId;
  // Field techs can't open documents, so they don't get a count of them either.
  const docs = can(ctx, "documents.view") ? sql`true` : sql`false`;
  const r = await db.execute<Record<keyof ProjectSummary, string | number>>(sql`
    select
      (select count(*) from areas where org_id = ${o} and project_id = ${id}) as "areas",
      (select count(*) from observations where org_id = ${o} and project_id = ${id}) as "observations",
      (select count(*) from scope_items where org_id = ${o} and project_id = ${id} and change_order_id is null and status <> 'excluded') as "scopeItems",
      (select count(*) from scope_items where org_id = ${o} and project_id = ${id} and needs_review = true and status <> 'excluded') as "needsReview",
      (select count(*) from photos where org_id = ${o} and project_id = ${id}) as "photos",
      (select count(*) from documents where org_id = ${o} and project_id = ${id} and ${docs}) as "documents",
      (select count(*) from walkthroughs where org_id = ${o} and project_id = ${id} and status = 'in_progress') as "openWalkthroughs"`);
  const row = r.rows[0];
  return {
    areas: Number(row.areas), observations: Number(row.observations), scopeItems: Number(row.scopeItems), needsReview: Number(row.needsReview),
    photos: Number(row.photos), documents: Number(row.documents), openWalkthroughs: Number(row.openWalkthroughs),
  };
}

export const ACTIVITY_PAGE_SIZE = 30;
/** Project activity feed (audit events), newest first. */
export async function listProjectActivity(ctx: OrgContext, projectId: string, page = 1) {
  await owned(ctx, projects, projectId, "Project");
  const p = Math.max(1, Math.floor(page) || 1);
  const rows = await db
    .select({ event: auditEvents, userName: users.name })
    .from(auditEvents)
    .leftJoin(users, eq(users.id, auditEvents.userId))
    .where(and(eq(auditEvents.orgId, ctx.orgId), eq(auditEvents.projectId, projectId)))
    .orderBy(desc(auditEvents.createdAt), desc(auditEvents.id))
    .limit(ACTIVITY_PAGE_SIZE + 1)
    .offset((p - 1) * ACTIVITY_PAGE_SIZE);
  return { items: rows.slice(0, ACTIVITY_PAGE_SIZE), page: p, hasMore: rows.length > ACTIVITY_PAGE_SIZE };
}

/** Scope items flagged for review, grouped by (non-archived) project. */
export async function reviewQueue(ctx: OrgContext) {
  const rows = await db.execute<{ project_id: string; name: string; reference_number: string; n: string | number }>(sql`
    select p.id as project_id, p.name, p.reference_number, count(si.id) as n
    from scope_items si
    join projects p on p.id = si.project_id and p.org_id = ${ctx.orgId}
    where si.org_id = ${ctx.orgId} and si.needs_review = true and si.status <> 'excluded' and p.status <> 'archived' and ${projectScopeSql(ctx, sql`p.id`)}
    group by p.id, p.name, p.reference_number, p.updated_at
    order by p.updated_at desc
    limit 20`);
  const projectsWithReview = rows.rows.map((r) => ({ projectId: r.project_id, name: r.name, referenceNumber: r.reference_number, count: Number(r.n) }));
  return { total: projectsWithReview.reduce((a, r) => a + r.count, 0), projects: projectsWithReview };
}

export async function recentDocuments(ctx: OrgContext, limit = 5) {
  return db
    .select({ id: documents.id, title: documents.title, number: documents.number, kind: documents.kind, updatedAt: documents.updatedAt, projectId: projects.id, projectName: projects.name })
    .from(documents)
    .innerJoin(projects, and(eq(projects.id, documents.projectId), eq(projects.orgId, ctx.orgId)))
    .where(inOrg(ctx, documents))
    .orderBy(desc(documents.updatedAt))
    .limit(Math.min(Math.max(limit, 1), 50));
}

/* ─────────── Home dashboard (org-wide) ─────────── */
export interface HomeStats {
  activeProjects: number;
  /** Scope items (not excluded, not change-order lines) across active projects. */
  scopeItems: number;
  /** Of those, items flagged for review. */
  needsReview: number;
  /** Documents on non-archived projects. */
  reports: number;
  properties: number;
  customers: number;
}

/** Org-wide counts for the home dashboard rows. Every subquery is filtered by org. */
export async function homeStats(ctx: OrgContext): Promise<HomeStats> {
  const o = ctx.orgId;
  // Field techs: counts cover only their assigned projects (and no documents — they can't open them).
  const scoped = projectScopeSql(ctx, sql`p.id`);
  const docs = can(ctx, "documents.view") ? sql`true` : sql`false`;
  // Customers & properties are office data (customers.view); field techs get zero, not the org total.
  const custs = can(ctx, "customers.view") ? sql`true` : sql`false`;
  const r = await db.execute<Record<keyof HomeStats, string | number>>(sql`
    select
      (select count(*) from projects p where p.org_id = ${o} and p.status = 'active' and ${scoped}) as "activeProjects",
      (select count(*) from scope_items si join projects p on p.id = si.project_id and p.org_id = ${o}
        where si.org_id = ${o} and p.status = 'active' and si.change_order_id is null and si.status <> 'excluded' and ${scoped}) as "scopeItems",
      (select count(*) from scope_items si join projects p on p.id = si.project_id and p.org_id = ${o}
        where si.org_id = ${o} and p.status = 'active' and si.needs_review = true and si.status <> 'excluded' and ${scoped}) as "needsReview",
      (select count(*) from documents d join projects p on p.id = d.project_id and p.org_id = ${o}
        where d.org_id = ${o} and p.status <> 'archived' and ${scoped} and ${docs}) as "reports",
      (select count(*) from properties where org_id = ${o} and ${custs}) as "properties",
      (select count(*) from customers where org_id = ${o} and ${custs}) as "customers"`);
  const row = r.rows[0];
  return {
    activeProjects: Number(row.activeProjects), scopeItems: Number(row.scopeItems), needsReview: Number(row.needsReview),
    reports: Number(row.reports), properties: Number(row.properties), customers: Number(row.customers),
  };
}

/** Cover photo of the most recently updated active project that has one (tenant-checked), or null. */
export async function latestCoverPhoto(ctx: OrgContext) {
  const [row] = await db
    .select({ photo: photos, projectId: projects.id, projectName: projects.name })
    .from(projects)
    .innerJoin(photos, and(eq(photos.id, projects.coverPhotoId), eq(photos.projectId, projects.id), eq(photos.orgId, ctx.orgId)))
    .where(inOrg(ctx, projects, eq(projects.status, "active")))
    .orderBy(desc(projects.updatedAt))
    .limit(1);
  return row ?? null;
}

/** Latest audit events across the whole org (project-scoped events only), newest first. */
export async function listOrgActivity(ctx: OrgContext, opts: { limit?: number } = {}) {
  const limit = Math.min(Math.max(Math.floor(opts.limit ?? 50) || 50, 1), 200);
  return db
    .select({ event: auditEvents, userName: users.name, projectName: projects.name })
    .from(auditEvents)
    .innerJoin(projects, and(eq(projects.id, auditEvents.projectId), eq(projects.orgId, ctx.orgId)))
    .leftJoin(users, eq(users.id, auditEvents.userId))
    .where(and(eq(auditEvents.orgId, ctx.orgId), projectScopeSql(ctx, auditEvents.projectId)))
    .orderBy(desc(auditEvents.createdAt), desc(auditEvents.id))
    .limit(limit);
}
