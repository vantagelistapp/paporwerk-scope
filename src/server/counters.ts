import "server-only";
import { sql } from "drizzle-orm";
import type { DbOrTx } from "./db";

/** Atomic per-org counter (document numbers, project references). */
export async function nextCounter(tx: DbOrTx, orgId: string, key: string): Promise<number> {
  const r = await tx.execute<{ value: number }>(sql`
    insert into org_counters (org_id, key, value) values (${orgId}, ${key}, 1)
    on conflict (org_id, key) do update set value = org_counters.value + 1
    returning value`);
  return Number(r.rows[0].value);
}
