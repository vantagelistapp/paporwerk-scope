import "server-only";
import { cache } from "react";
import { cookies, headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { and, eq, gt } from "drizzle-orm";
import { db } from "@/server/db";
import { memberships, organizations, sessions, users } from "@/server/db/schema";
import { randomToken, sha256 } from "./crypto";
import { ipFromHeaders } from "./ip";
import { can, type OrgContext } from "@/server/context";
import type { Permission } from "@/lib/permissions";
import type { Role } from "@/lib/contracts/domain";
import type { PlanId } from "@/lib/plans";
import { effectivePlanFor, enforceBillingGrace } from "@/server/billing";

export const SESSION_COOKIE = "scope_session";
const SESSION_DAYS = 30;

export async function clientIp(): Promise<string | null> {
  return ipFromHeaders(await headers());
}

export async function createSession(userId: string, orgId: string) {
  const token = randomToken();
  const h = await headers();
  const expiresAt = new Date(Date.now() + SESSION_DAYS * 864e5);
  await db.insert(sessions).values({
    id: sha256(token), userId, orgId, expiresAt,
    userAgent: h.get("user-agent")?.slice(0, 300) ?? null, ip: await clientIp(),
  });
  // Remember the org for the next sign-in (login, org switch, invite acceptance all come through here).
  await db.update(users).set({ lastOrgId: orgId }).where(eq(users.id, userId));
  (await cookies()).set(SESSION_COOKIE, token, {
    httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/", expires: expiresAt,
  });
}

export async function destroySession() {
  const c = await cookies();
  const token = c.get(SESSION_COOKIE)?.value;
  if (token) await db.delete(sessions).where(eq(sessions.id, sha256(token)));
  c.delete(SESSION_COOKIE);
}

export interface SessionInfo {
  user: { id: string; email: string; name: string; themePreference: string | null };
  org: typeof organizations.$inferSelect;
  role: Role;
  ctx: OrgContext;
}

/** Per-request cached session lookup. Membership is re-verified on every request. */
export const getSession = cache(async (): Promise<SessionInfo | null> => {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!token) return null;
  const rows = await db
    .select({ s: sessions, u: users, o: organizations, m: memberships })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .innerJoin(organizations, eq(organizations.id, sessions.orgId))
    .innerJoin(memberships, and(eq(memberships.userId, sessions.userId), eq(memberships.orgId, sessions.orgId)))
    .where(and(eq(sessions.id, sha256(token)), gt(sessions.expiresAt, new Date())))
    .limit(1);
  const r = rows[0];
  if (!r) return null;
  const role = r.m.role as Role;
  // Past-due grace expired but no webhook/worker has downgraded yet: enforce Free now (never upgrades).
  let plan = r.o.plan as PlanId;
  if (plan !== "free" && effectivePlanFor(r.o) === "free") {
    plan = "free";
    await enforceBillingGrace(r.o.id).catch((e) => console.error("[billing] grace enforcement failed", e));
  }
  return {
    user: { id: r.u.id, email: r.u.email, name: r.u.name, themePreference: r.u.themePreference },
    org: { ...r.o, plan },
    role,
    ctx: { orgId: r.o.id, userId: r.u.id, role, plan, ip: await clientIp() },
  };
});

export async function requireSession(): Promise<SessionInfo> {
  const s = await getSession();
  if (!s) redirect("/login");
  return s;
}
export async function requireCtx(): Promise<OrgContext> {
  return (await requireSession()).ctx;
}

/**
 * Page guard: the session must hold permission `p` (src/lib/permissions.ts), else the page 404s
 * (same answer as a record that doesn't exist). Call it at the top of the PAGE, not a layout:
 * layouts are not re-rendered on every navigation and are no security boundary.
 */
export async function requirePermission(p: Permission): Promise<SessionInfo> {
  const s = await requireSession();
  if (!can(s.ctx, p)) notFound();
  return s;
}
