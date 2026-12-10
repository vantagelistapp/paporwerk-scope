import "server-only";
import { and, eq, is, sql, type SQL } from "drizzle-orm";
import { PgColumn, type PgTable } from "drizzle-orm/pg-core";
import { db, type DbOrTx } from "./db";
import type { OrgContext } from "./context";
import { can, isProjectRestricted } from "./context";
import { notFound } from "./errors";
import {
  acknowledgments, annotations, changeOrders, contractBaselines, documentRevisions, documents, estimates, invoiceLines, invoicePayments, invoices, projects, scheduleEvents, shareLinks, signatureRequests,
} from "./db/schema";

/**
 * Tenant isolation helpers. RULE: never query a tenant table without `inOrg(ctx, table)`.
 * Lookups by id from user input MUST go through `owned()` which 404s across tenants
 * (we never reveal that a record exists in another org).
 *
 * Role scoping lives here too, so every service gets it without changes:
 *  - Project sharing: a field tech (no `projects.viewAll`) only sees projects they are assigned to
 *    (project_members). `projects` rows and every table with a `projectId` column are filtered, so
 *    lists come back without unassigned projects and `owned()` answers "not found" for them.
 *  - Pricing visibility: without `pricing.view`, the money tables (estimates, change orders, contract
 *    baselines, documents and their revisions / share links / signature requests, invoices + lines +
 *    payments) read as empty and
 *    `owned()` answers "not found".
 *  - Schedule: a field tech sees an event when it belongs to an assigned project OR they are
 *    assigned to the event itself (schedule_event_assignees), so an event without a project still
 *    shows for its crew.
 */
type OrgTable = PgTable & { orgId: PgColumn; id: PgColumn };
/** Anything carrying the org; role/user (from a session OrgContext) enable role scoping. */
export type TenantCtx = Pick<OrgContext, "orgId"> & Partial<Pick<OrgContext, "userId" | "role" | "actualRole">>;

const MONEY_TABLES = new Set<unknown>([estimates, changeOrders, contractBaselines, documents, documentRevisions, shareLinks, acknowledgments, signatureRequests, invoices, invoiceLines, invoicePayments]);

/** SQL: the project ids this person is assigned to (as a subquery). */
export function assignedProjectIds(ctx: TenantCtx) {
  return sql`(select pm.project_id from project_members pm where pm.org_id = ${ctx.orgId} and pm.user_id = ${ctx.userId ?? null})`;
}

/**
 * Extra condition for role scoping on `table`, or undefined when the caller sees everything.
 * Exported for raw-SQL services: `projectScopeSql(ctx, sql\`p.id\`)`.
 */
export function roleScope(ctx: TenantCtx, table: unknown): SQL | undefined {
  if (!ctx.role) return undefined; // system / job contexts carry no role: unrestricted
  const conds: SQL[] = [];
  if (MONEY_TABLES.has(table) && !can({ role: ctx.role, actualRole: ctx.actualRole }, "pricing.view")) return sql`false`;
  if (isProjectRestricted(ctx)) {
    if (!ctx.userId) return sql`false`;
    const t = table as Record<string, unknown>;
    if (table === projects) conds.push(sql`${projects.id} in ${assignedProjectIds(ctx)}`);
    else if (table === scheduleEvents) {
      conds.push(sql`(${scheduleEvents.projectId} in ${assignedProjectIds(ctx)} or ${scheduleEvents.id} in (select sea.event_id from schedule_event_assignees sea where sea.org_id = ${ctx.orgId} and sea.user_id = ${ctx.userId}))`);
    }
    else if (is(t.projectId, PgColumn)) conds.push(sql`${t.projectId as PgColumn} in ${assignedProjectIds(ctx)}`);
    else if (table === annotations) conds.push(sql`${annotations.photoId} in (select ph.id from photos ph where ph.org_id = ${ctx.orgId} and ph.project_id in ${assignedProjectIds(ctx)})`);
  }
  return conds.length ? and(...conds) : undefined;
}

/** For raw SQL: condition limiting a project-id expression to what the caller may see (always true for full-access roles). */
export function projectScopeSql(ctx: TenantCtx, projectIdExpr: SQL | PgColumn): SQL {
  if (!isProjectRestricted(ctx)) return sql`true`;
  if (!ctx.userId) return sql`false`;
  return sql`${projectIdExpr} in ${assignedProjectIds(ctx)}`;
}

export function inOrg(ctx: TenantCtx, table: { orgId: PgColumn }, ...more: (SQL | undefined)[]) {
  return and(eq(table.orgId, ctx.orgId), roleScope(ctx, table), ...more);
}

export async function owned<T extends OrgTable>(ctx: TenantCtx, table: T, id: string | null | undefined, what = "Record", tx: DbOrTx = db): Promise<T["$inferSelect"]> {
  if (!id || !/^[0-9a-f-]{36}$/i.test(id)) throw notFound(what);
  const rows = await tx.select().from(table as PgTable).where(and(eq(table.id, id), eq(table.orgId, ctx.orgId), roleScope(ctx, table))).limit(1);
  if (!rows[0]) throw notFound(what);
  return rows[0] as T["$inferSelect"];
}

/** Like owned() but returns null when id is empty; still 404s on foreign ids. */
export async function ownedOrNull<T extends OrgTable>(ctx: TenantCtx, table: T, id: string | null | undefined, what = "Record", tx: DbOrTx = db) {
  if (!id) return null;
  return owned(ctx, table, id, what, tx);
}
