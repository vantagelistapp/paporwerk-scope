/**
 * Operator CLI: comp / change an organization's plan without Stripe (works whether or not
 * BILLING_ENABLED is on). Marks the plan as operator-set (plan_source = 'operator').
 *   npx tsx scripts/set-plan.ts <orgId> <plan> [--force]
 * plan ∈ free | solo | pro | business. Uses DATABASE_URL (defaults to the dev DB).
 * Refuses when the org has a live Stripe subscription (its webhooks would overwrite the change)
 * unless --force is given; cancel the subscription in Stripe first. See docs/BILLING_SETUP.md.
 * A comped (operator-set, non-free) org can't start Stripe Checkout; setting it back to `free`
 * clears the comp so the org can buy a plan itself.
 */
import { Pool } from "pg";
import { PLAN_IDS } from "../src/lib/plans";

async function main() {
  const args = process.argv.slice(2);
  const force = args.includes("--force");
  const [orgId, plan] = args.filter((a) => a !== "--force");
  if (!orgId || !plan) {
    console.error(`Usage: npx tsx scripts/set-plan.ts <orgId> <${PLAN_IDS.join("|")}> [--force]`);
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
      const cur = await client.query<{ name: string; plan: string; stripe_subscription_id: string | null; subscription_status: string | null }>(
        "select name, plan, stripe_subscription_id, subscription_status from organizations where id = $1 for update",
        [orgId],
      );
      if (!cur.rows[0]) {
        await client.query("rollback");
        console.error(`No organization with id ${orgId}`);
        process.exitCode = 1;
        return;
      }
      const from = cur.rows[0].plan;
      const live = cur.rows[0].stripe_subscription_id && ["active", "trialing", "past_due", "unpaid", "incomplete", "paused"].includes(cur.rows[0].subscription_status ?? "");
      if (live && !force) {
        await client.query("rollback");
        console.error(
          `${cur.rows[0].name} has a ${cur.rows[0].subscription_status} Stripe subscription (${cur.rows[0].stripe_subscription_id}). ` +
            "Its webhooks would overwrite this change. Cancel it in Stripe first, or re-run with --force.",
        );
        process.exitCode = 1;
        return;
      }
      await client.query("update organizations set plan = $2, plan_source = 'operator', updated_at = now() where id = $1", [orgId, plan]);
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
