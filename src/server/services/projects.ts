import "server-only";
import { and, asc, count, desc, eq, ilike, ne, or, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/server/db";
import { areas, customers, projects, properties, walkthroughs } from "@/server/db/schema";
import type { OrgContext } from "@/server/context";
import { assertRole } from "@/server/context";
import { inOrg, owned, ownedOrNull } from "@/server/tenancy";
import { nextCounter } from "@/server/counters";
import { audit } from "@/server/audit";
import { planFor } from "@/lib/plans";
import { limitReached } from "@/server/errors";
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
export async function createCustomer(ctx: OrgContext, input: z.input<typeof CustomerInput>) {
  assertRole(ctx, "member");
  const d = CustomerInput.parse(input);
  const [c] = await db.insert(customers).values({ ...d, orgId: ctx.orgId }).returning();
  await audit(ctx, "customer.create", { type: "customer", id: c.id });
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
export async function createProperty(ctx: OrgContext, input: z.input<typeof PropertyInput>) {
  assertRole(ctx, "member");
  const d = PropertyInput.parse(input);
  await ownedOrNull(ctx, customers, d.customerId, "Customer");
  const [p] = await db.insert(properties).values({ ...d, orgId: ctx.orgId }).returning();
  await audit(ctx, "property.create", { type: "property", id: p.id });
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
});

export async function activeProjectCount(ctx: OrgContext) {
  const [r] = await db.select({ n: count() }).from(projects).where(inOrg(ctx, projects, eq(projects.status, "active")));
  return r.n;
}

export async function createProject(ctx: OrgContext, input: z.input<typeof ProjectInput>) {
  assertRole(ctx, "member");
  const d = ProjectInput.parse(input);
  const plan = planFor(ctx.plan);
  if (plan.activeProjects !== null && (await activeProjectCount(ctx)) >= plan.activeProjects)
    throw limitReached(`The ${plan.name} plan includes ${plan.activeProjects} active projects. Complete or archive one, or upgrade.`);
  const prop = await ownedOrNull(ctx, properties, d.propertyId, "Property");
  await ownedOrNull(ctx, customers, d.customerId, "Customer");
  return db.transaction(async (tx) => {
    const n = await nextCounter(tx, ctx.orgId, "project");
    const ref = `P-${new Date().getFullYear()}-${String(n).padStart(4, "0")}`;
    const [p] = await tx
      .insert(projects)
      .values({ ...d, customerId: d.customerId ?? prop?.customerId ?? null, orgId: ctx.orgId, referenceNumber: ref, createdBy: ctx.userId, status: "active" })
      .returning();
    await audit(ctx, "project.create", { type: "project", id: p.id }, { mode: d.mode, projectId: p.id }, tx);
    return p;
  });
}

export async function listProjects(ctx: OrgContext, opts: { q?: string; status?: string; propertyId?: string } = {}) {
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
    .limit(200);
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
  const d = ProjectInput.partial().parse(input);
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

export async function touchProject(ctx: OrgContext, id: string) {
  await db.update(projects).set({ updatedAt: new Date() }).where(inOrg(ctx, projects, eq(projects.id, id)));
}

/* ─────────── Areas ─────────── */
const normalizeAreaName = (s: string) => s.trim().replace(/\s+/g, " ").replace(/^\w/, (c) => c.toUpperCase());
export async function createArea(ctx: OrgContext, projectId: string, input: { name: string; kind?: string; floor?: string | null }) {
  assertRole(ctx, "member");
  await owned(ctx, projects, projectId, "Project");
  const name = normalizeAreaName(z.string().min(1).max(120).parse(input.name));
  const [{ n }] = await db.select({ n: count() }).from(areas).where(inOrg(ctx, areas, eq(areas.projectId, projectId)));
  const [a] = await db.insert(areas).values({ orgId: ctx.orgId, projectId, name, kind: input.kind ?? "room", floor: input.floor ?? null, sortOrder: n }).returning();
  return a;
}
/** Find an area by case-insensitive name or create it — used by voice location recognition. */
export async function findOrCreateArea(ctx: OrgContext, projectId: string, name: string) {
  const norm = normalizeAreaName(name);
  const [hit] = await db.select().from(areas).where(inOrg(ctx, areas, eq(areas.projectId, projectId), sql`lower(${areas.name}) = lower(${norm})`)).limit(1);
  return hit ?? createArea(ctx, projectId, { name: norm, kind: /exterior|roof|yard|driveway|fence|deck|patio|garage|siding/i.test(norm) ? "exterior" : "room" });
}
export async function renameArea(ctx: OrgContext, id: string, name: string) {
  assertRole(ctx, "member");
  await owned(ctx, areas, id, "Area");
  const [a] = await db.update(areas).set({ name: normalizeAreaName(name) }).where(inOrg(ctx, areas, eq(areas.id, id))).returning();
  return a;
}
export async function deleteArea(ctx: OrgContext, id: string) {
  assertRole(ctx, "member");
  await owned(ctx, areas, id, "Area");
  await db.delete(areas).where(inOrg(ctx, areas, eq(areas.id, id)));
}
export async function reorderAreas(ctx: OrgContext, projectId: string, orderedIds: string[]) {
  assertRole(ctx, "member");
  await owned(ctx, projects, projectId, "Project");
  await db.transaction(async (tx) => {
    for (let i = 0; i < orderedIds.length; i++)
      await tx.update(areas).set({ sortOrder: i }).where(and(eq(areas.id, orderedIds[i]), eq(areas.orgId, ctx.orgId), eq(areas.projectId, projectId)));
  });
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
  await owned(ctx, walkthroughs, id, "Walkthrough");
  const [w] = await db.update(walkthroughs).set({ status: "completed", completedAt: new Date() }).where(inOrg(ctx, walkthroughs, eq(walkthroughs.id, id))).returning();
  return w;
}
