import "server-only";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "./schema";
import { env } from "@/server/env";

type DB = NodePgDatabase<typeof schema>;
const g = globalThis as unknown as { __scopePool?: Pool; __scopeDb?: DB };

function create(): DB {
  const pool =
    g.__scopePool ??
    new Pool({
      connectionString: env().DATABASE_URL,
      max: Number(process.env.DATABASE_POOL_MAX ?? 10),
      ssl: env().DATABASE_SSL ? { rejectUnauthorized: false } : undefined,
    });
  g.__scopePool = pool;
  return drizzle(pool, { schema });
}

export const db: DB = g.__scopeDb ?? (g.__scopeDb = create());
export type Tx = Parameters<Parameters<DB["transaction"]>[0]>[0];
export type DbOrTx = DB | Tx;
export { schema };
