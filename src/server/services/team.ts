import "server-only";
import { and, asc, count, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/server/db";
import { memberships, sessions, users } from "@/server/db/schema";
import type { OrgContext } from "@/server/context";
import { assertRole } from "@/server/context";
import { audit } from "@/server/audit";
import { AppError, forbidden, invalid, limitReached } from "@/server/errors";
import { inOrg, owned } from "@/server/tenancy";
import { planFor } from "@/lib/plans";
import { ROLES, ROLE_RANK, type Role } from "@/lib/contracts/domain";

/**
 * Team management. Rules:
 *  - Managing members requires admin+ AND a plan with `features.permissions`.
 *  - Only owners can grant/revoke the owner role or modify another owner.
 *  - An organization always keeps at least one owner.
 *  - Member count never exceeds plan.members.
 *  - Only existing registered users can be added (no invitation emails yet).
 */
export async function listMembers(ctx: OrgContext) {
  return db
    .select({ id: memberships.id, userId: users.id, name: users.name, email: users.email, role: memberships.role, createdAt: memberships.createdAt })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(inOrg(ctx, memberships))
    .orderBy(sql`case ${memberships.role} when 'owner' then 0 when 'admin' then 1 when 'member' then 2 else 3 end`, asc(users.name));
}

export function canManageTeam(ctx: OrgContext) {
  return ROLE_RANK[ctx.role] >= ROLE_RANK.admin && planFor(ctx.plan).features.permissions;
}

function assertCanManage(ctx: OrgContext) {
  assertRole(ctx, "admin");
  if (!planFor(ctx.plan).features.permissions) throw forbidden(`Team roles and permissions aren't included in the ${planFor(ctx.plan).name} plan.`);
}

async function ownerCount(ctx: OrgContext) {
  const [r] = await db.select({ n: count() }).from(memberships).where(inOrg(ctx, memberships, eq(memberships.role, "owner")));
  return r.n;
}

const RoleSchema = z.enum(ROLES);
function assertMayGrant(ctx: OrgContext, role: Role) {
  if (role === "owner" && ctx.role !== "owner") throw forbidden("Only an owner can grant the owner role");
}

export async function addMember(ctx: OrgContext, input: { email: string; role: string }) {
  assertCanManage(ctx);
  const email = z.string().trim().toLowerCase().email("Enter a valid email").parse(input.email);
  const role = RoleSchema.parse(input.role);
  assertMayGrant(ctx, role);
  const plan = planFor(ctx.plan);
  const [u] = await db.select({ id: users.id, name: users.name }).from(users).where(sql`lower(${users.email}) = ${email}`).limit(1);
  if (!u) throw invalid("No PAPORWERK Scope account uses that email. Ask them to register first, then add them here.");
  return db.transaction(async (tx) => {
    // Lock this org's membership rows so concurrent adds can't exceed the plan's seat limit.
    const current = await tx.execute<{ user_id: string }>(sql`select user_id from memberships where org_id = ${ctx.orgId} for update`);
    if (current.rows.some((r) => r.user_id === u.id)) throw new AppError("conflict", "That person is already on your team");
    if (current.rows.length >= plan.members) throw limitReached(`The ${plan.name} plan includes ${plan.members} team member${plan.members === 1 ? "" : "s"}.`);
    const [m] = await tx.insert(memberships).values({ orgId: ctx.orgId, userId: u.id, role }).returning();
    await audit(ctx, "team.add", { type: "membership", id: m.id }, { userId: u.id, role }, tx);
    return m;
  });
}

export async function changeMemberRole(ctx: OrgContext, membershipId: string, roleInput: string) {
  assertCanManage(ctx);
  const role = RoleSchema.parse(roleInput);
  const m = await owned(ctx, memberships, membershipId, "Member");
  if (m.role === role) return m;
  assertMayGrant(ctx, role);
  if (m.role === "owner" && ctx.role !== "owner") throw forbidden("Only an owner can change another owner's role");
  return db.transaction(async (tx) => {
    if (m.role === "owner") {
      // Lock the org's owner rows so two concurrent demotions can't remove the last owner.
      const owners = await tx.execute(sql`select id from memberships where org_id = ${ctx.orgId} and role = 'owner' for update`);
      if (owners.rows.length <= 1) throw invalid("An organization needs at least one owner. Make someone else an owner first.");
    }
    const [u] = await tx.update(memberships).set({ role }).where(and(eq(memberships.id, m.id), eq(memberships.orgId, ctx.orgId))).returning();
    await audit(ctx, "team.role_change", { type: "membership", id: m.id }, { userId: m.userId, from: m.role, to: role }, tx);
    return u;
  });
}

export async function removeMember(ctx: OrgContext, membershipId: string) {
  assertCanManage(ctx);
  const m = await owned(ctx, memberships, membershipId, "Member");
  if (m.role === "owner" && ctx.role !== "owner") throw forbidden("Only an owner can remove another owner");
  await db.transaction(async (tx) => {
    if (m.role === "owner") {
      const owners = await tx.execute(sql`select id from memberships where org_id = ${ctx.orgId} and role = 'owner' for update`);
      if (owners.rows.length <= 1) throw invalid("You can't remove the last owner of the organization.");
    }
    await tx.delete(memberships).where(and(eq(memberships.id, m.id), eq(memberships.orgId, ctx.orgId)));
    // End their sessions in this organization immediately.
    await tx.delete(sessions).where(and(eq(sessions.userId, m.userId), eq(sessions.orgId, ctx.orgId)));
    await audit(ctx, "team.remove", { type: "membership", id: m.id }, { userId: m.userId, role: m.role }, tx);
  });
}

export async function teamOverview(ctx: OrgContext) {
  const plan = planFor(ctx.plan);
  const [members, owners] = await Promise.all([listMembers(ctx), ownerCount(ctx)]);
  return { members, owners, limit: plan.members, canManage: canManageTeam(ctx), planName: plan.name };
}
