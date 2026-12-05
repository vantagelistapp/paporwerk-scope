import "server-only";
import { and, eq, type SQL } from "drizzle-orm";
import type { PgColumn, PgTable } from "drizzle-orm/pg-core";
import { db, type DbOrTx } from "./db";
import type { OrgContext } from "./context";
import { notFound } from "./errors";

/**
 * Tenant isolation helpers. RULE: never query a tenant table without `inOrg(ctx, table)`.
 * Lookups by id from user input MUST go through `owned()` which 404s across tenants
 * (we never reveal that a record exists in another org).
 */
type OrgTable = PgTable & { orgId: PgColumn; id: PgColumn };

export function inOrg(ctx: Pick<OrgContext, "orgId">, table: { orgId: PgColumn }, ...more: (SQL | undefined)[]) {
  return and(eq(table.orgId, ctx.orgId), ...more);
}

export async function owned<T extends OrgTable>(ctx: Pick<OrgContext, "orgId">, table: T, id: string | null | undefined, what = "Record", tx: DbOrTx = db): Promise<T["$inferSelect"]> {
  if (!id || !/^[0-9a-f-]{36}$/i.test(id)) throw notFound(what);
  const rows = await tx.select().from(table as PgTable).where(and(eq(table.id, id), eq(table.orgId, ctx.orgId))).limit(1);
  if (!rows[0]) throw notFound(what);
  return rows[0] as T["$inferSelect"];
}

/** Like owned() but returns null when id is empty; still 404s on foreign ids. */
export async function ownedOrNull<T extends OrgTable>(ctx: Pick<OrgContext, "orgId">, table: T, id: string | null | undefined, what = "Record", tx: DbOrTx = db) {
  if (!id) return null;
  return owned(ctx, table, id, what, tx);
}
