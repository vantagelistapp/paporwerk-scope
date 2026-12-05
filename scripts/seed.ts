/**
 * Seeds / upserts system templates (orgId null, keyed by systemKey). Idempotent.
 *   npm run db:seed
 *   DATABASE_URL=postgres://scope:scope@localhost:5432/scope_test npm run db:seed
 */
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { templates } from "../src/server/db/schema";
import { SYSTEM_TEMPLATES } from "../src/lib/templates/system";

export async function seedSystemTemplates(db: NodePgDatabase<Record<string, unknown>>) {
  let n = 0;
  for (const t of SYSTEM_TEMPLATES) {
    await db
      .insert(templates)
      .values({ orgId: null, systemKey: t.systemKey, trade: t.trade, name: t.name, description: t.description, items: t.items })
      .onConflictDoUpdate({ target: templates.systemKey, set: { trade: t.trade, name: t.name, description: t.description, items: t.items, updatedAt: new Date() } });
    n++;
  }
  return n;
}

async function main() {
  const url = process.env.DATABASE_URL ?? "postgres://scope:scope@localhost:5432/scope_dev";
  const pool = new Pool({ connectionString: url, ssl: process.env.DATABASE_SSL === "true" ? { rejectUnauthorized: false } : undefined });
  const n = await seedSystemTemplates(drizzle(pool));
  await pool.end();
  console.log(`seeded ${n} system templates`);
}

if (process.argv[1] && /seed\.ts$/.test(process.argv[1])) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
