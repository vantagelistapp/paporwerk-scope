/**
 * Seeds / upserts system templates (orgId null, keyed by systemKey). Idempotent and versioned:
 * rows are only rewritten when their stored catalogue version is older (see CATALOGUE_VERSION).
 * Runs on every deploy (Dockerfile CMD) after migrations.
 *   npm run db:seed
 *   DATABASE_URL=postgres://scope:scope@localhost:5432/scope_test npm run db:seed
 */
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { syncSystemTemplates } from "../src/server/db/system-templates";

async function main() {
  const url = process.env.DATABASE_URL ?? "postgres://scope:scope@localhost:5432/scope_dev";
  const pool = new Pool({ connectionString: url, ssl: process.env.DATABASE_SSL === "true" ? { rejectUnauthorized: false } : undefined });
  const r = await syncSystemTemplates(drizzle(pool));
  await pool.end();
  console.log(`system templates: ${r.written.length} written, ${r.skipped} current${r.newer.length ? `, ${r.newer.length} left at a newer catalogue version` : ""}`);
}

if (process.argv[1] && /seed\.ts$/.test(process.argv[1])) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
