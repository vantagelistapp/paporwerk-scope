import "server-only";
import { and, asc, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/server/db";
import { memberships, projectMembers, projects, users } from "@/server/db/schema";
import type { OrgContext } from "@/server/context";
import { assertCan, can } from "@/server/context";
import { audit } from "@/server/audit";
import { inOrg, owned } from "@/server/tenancy";
import { notFound } from "@/server/errors";
import type { Role } from "@/lib/contracts/domain";

/**
 * Project sharing ("Assign crew"). Assignments matter for field techs, who only see the projects
 * they're assigned to (enforced centrally in src/server/tenancy.ts). Office roles may be assigned
 * too (it shows who's on the job) but already see every project.
 */
export interface CrewMember { userId: string; name: string; email: string; role: Role; assigned: boolean }

/** People on this project (assigned members), for avatars. Visible to anyone who can see the project. */
export async function listProjectCrew(ctx: OrgContext, projectId: string) {
  await owned(ctx, projects, projectId, "Project");
  return db
    .select({ userId: users.id, name: users.name, email: users.email, role: memberships.role })
    .from(projectMembers)
    .innerJoin(users, eq(users.id, projectMembers.userId))
    .innerJoin(memberships, and(eq(memberships.userId, projectMembers.userId), eq(memberships.orgId, ctx.orgId)))
    .where(inOrg(ctx, projectMembers, eq(projectMembers.projectId, projectId)))
    .orderBy(asc(users.name));
}

/** Every org member with whether they're on this project (for the Assign crew sheet). */
export async function crewOptions(ctx: OrgContext, projectId: string): Promise<CrewMember[]> {
  assertCan(ctx, "projects.assignCrew");
  await owned(ctx, projects, projectId, "Project");
  const [all, assigned] = await Promise.all([
    db.select({ userId: users.id, name: users.name, email: users.email, role: memberships.role })
      .from(memberships).innerJoin(users, eq(users.id, memberships.userId))
      .where(eq(memberships.orgId, ctx.orgId)).orderBy(asc(users.name)),
    db.select({ userId: projectMembers.userId }).from(projectMembers).where(inOrg(ctx, projectMembers, eq(projectMembers.projectId, projectId))),
  ]);
  const on = new Set(assigned.map((a) => a.userId));
  return all.map((m) => ({ ...m, role: m.role as Role, assigned: on.has(m.userId) }));
}

/** Crew for several projects at once (project list avatars). */
export async function crewByProject(ctx: OrgContext, projectIds: string[]) {
  const out = new Map<string, { userId: string; name: string }[]>();
  if (!projectIds.length) return out;
  const rows = await db
    .select({ projectId: projectMembers.projectId, userId: users.id, name: users.name })
    .from(projectMembers)
    .innerJoin(users, eq(users.id, projectMembers.userId))
    .innerJoin(memberships, and(eq(memberships.userId, projectMembers.userId), eq(memberships.orgId, ctx.orgId)))
    .where(inOrg(ctx, projectMembers, inArray(projectMembers.projectId, projectIds.slice(0, 500))))
    .orderBy(asc(users.name));
  for (const r of rows) out.set(r.projectId, [...(out.get(r.projectId) ?? []), { userId: r.userId, name: r.name }]);
  return out;
}

const Ids = z.array(z.string().uuid()).max(200);

/** Replace the project's crew with `userIds` (each must be a member of this org). */
export async function setProjectCrew(ctx: OrgContext, projectId: string, userIdsInput: string[]) {
  assertCan(ctx, "projects.assignCrew");
  const p = await owned(ctx, projects, projectId, "Project");
  const userIds = [...new Set(Ids.parse(userIdsInput))];
  if (userIds.length) {
    const ok = await db.select({ userId: memberships.userId }).from(memberships).where(and(eq(memberships.orgId, ctx.orgId), inArray(memberships.userId, userIds)));
    if (ok.length !== userIds.length) throw notFound("Team member");
  }
  return db.transaction(async (tx) => {
    const cur = await tx.select({ userId: projectMembers.userId }).from(projectMembers).where(inOrg(ctx, projectMembers, eq(projectMembers.projectId, p.id)));
    const curSet = new Set(cur.map((c) => c.userId));
    const add = userIds.filter((u) => !curSet.has(u));
    const remove = [...curSet].filter((u) => !userIds.includes(u));
    if (remove.length) await tx.delete(projectMembers).where(and(eq(projectMembers.orgId, ctx.orgId), eq(projectMembers.projectId, p.id), inArray(projectMembers.userId, remove)));
    if (add.length) await tx.insert(projectMembers).values(add.map((userId) => ({ orgId: ctx.orgId, projectId: p.id, userId, addedBy: ctx.userId }))).onConflictDoNothing();
    if (add.length || remove.length) await audit(ctx, "project.crew", { type: "project", id: p.id }, { projectId: p.id, added: add, removed: remove }, tx);
    return { added: add.length, removed: remove.length };
  });
}

export async function assignToProject(ctx: OrgContext, projectId: string, userId: string) {
  const cur = (await crewOptions(ctx, projectId)).filter((c) => c.assigned).map((c) => c.userId);
  return setProjectCrew(ctx, projectId, [...cur, userId]);
}
export async function unassignFromProject(ctx: OrgContext, projectId: string, userId: string) {
  const cur = (await crewOptions(ctx, projectId)).filter((c) => c.assigned).map((c) => c.userId);
  return setProjectCrew(ctx, projectId, cur.filter((u) => u !== userId));
}

export const canAssignCrew = (ctx: OrgContext) => can(ctx, "projects.assignCrew");
