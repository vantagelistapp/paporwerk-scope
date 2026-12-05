import { randomUUID } from "node:crypto";
import { db } from "@/server/db";
import { memberships, organizations, users } from "@/server/db/schema";
import type { OrgContext } from "@/server/context";
import type { Role } from "@/lib/contracts/domain";
import type { PlanId } from "@/lib/plans";

/** Creates an isolated org + user for a test. Each call is a fresh tenant. */
export async function makeTenant(opts: { plan?: PlanId; role?: Role; name?: string } = {}): Promise<OrgContext> {
  const tag = randomUUID().slice(0, 8);
  const [o] = await db.insert(organizations).values({ name: opts.name ?? `Test Org ${tag}`, plan: opts.plan ?? "pro" }).returning();
  const [u] = await db.insert(users).values({ email: `t-${tag}@example.test`, name: `Tester ${tag}`, passwordHash: "x" }).returning();
  await db.insert(memberships).values({ orgId: o.id, userId: u.id, role: opts.role ?? "owner" });
  return { orgId: o.id, userId: u.id, role: opts.role ?? "owner", plan: opts.plan ?? "pro" };
}
