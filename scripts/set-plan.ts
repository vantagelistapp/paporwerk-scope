/**
 * Operator CLI: change an organization's plan (billing is not self-service yet).
 *   tsx scripts/set-plan.ts <orgId> <plan>
 * plan ∈ free | solo | pro | business. Uses DATABASE_URL (defaults to the dev DB).
 */
import { Pool } from "pg";
import { PLAN_IDS } from "../src/lib/plans";

async function main() {
  const [orgId, plan] = process.argv.slice(2);
  if (!orgId || !plan) {
    console.error(`Usage: tsx scripts/set-plan.ts <orgId> <${PLAN_IDS.join("|")}>`);
    process.exit(2);
  }
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(orgId)) {
    console.error("orgId must be a UUID");
    process.exit(2);
  }
  if (!(PLAN_IDS as readonly string[]).includes(plan)) {
    console.error(`Unknown plan "${plan}". Choose one of: ${PLAN_IDS.join(", ")}`);
    process.exit(2);
  }
  const url = process.env.DATABASE_URL ?? "postgres://scope:scope@localhost:5432/scope_dev";
  const pool = new Pool({ connectionString: url, ssl: process.env.DATABASE_SSL === "true" ? { rejectUnauthorized: false } : undefined });
  try {
    const client = await pool.connect();
    try {
      await client.query("begin");
      const cur = await client.query<{ name: string; plan: string }>("select name, plan from organizations where id = $1 for update", [orgId]);
      if (!cur.rows[0]) {
        await client.query("rollback");
        console.error(`No organization with id ${orgId}`);
        process.exitCode = 1;
        return;
      }
      const from = cur.rows[0].plan;
      await client.query("update organizations set plan = $2, updated_at = now() where id = $1", [orgId, plan]);
      await client.query(
        "insert into audit_events (org_id, action, entity_type, entity_id, metadata) values ($1::uuid, 'organization.plan_change', 'organization', $1::text, $2)",
        [orgId, JSON.stringify({ from, to: plan, via: "operator_cli" })],
      );
      await client.query("commit");
      console.log(`${cur.rows[0].name} (${orgId}): ${from} → ${plan}`);
    } catch (e) {
      await client.query("rollback").catch(() => undefined);
      throw e;
    } finally {
      client.release();
    }
  } finally {
    await pool.end();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
