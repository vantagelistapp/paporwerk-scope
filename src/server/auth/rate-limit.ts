import "server-only";
import { sql } from "drizzle-orm";
import { db } from "@/server/db";

/**
 * Postgres-backed fixed-window limiter: one atomic upsert per check, shared by all
 * instances and persistent across restarts. Returns true when the call is allowed.
 * Fails open (allows) only if the database itself is unreachable.
 */
export async function rateLimit(key: string, max: number, windowMs: number): Promise<boolean> {
  try {
    const r = await db.execute<{ count: number }>(sql`
      insert into rate_limits (key, count, reset_at) values (${key}, 1, now() + (${windowMs} * interval '1 millisecond'))
      on conflict (key) do update set
        count = case when rate_limits.reset_at < now() then 1 else rate_limits.count + 1 end,
        reset_at = case when rate_limits.reset_at < now() then excluded.reset_at else rate_limits.reset_at end
      returning count`);
    if (Math.random() < 0.01) void db.execute(sql`delete from rate_limits where reset_at < now() - interval '1 day'`).catch(() => undefined);
    return Number(r.rows[0].count) <= max;
  } catch (e) {
    console.error("rate limiter unavailable", e);
    return true;
  }
}
