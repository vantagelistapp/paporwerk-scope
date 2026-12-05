import "server-only";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/server/db";
import { memberships, organizations, users } from "@/server/db/schema";
import { hashPassword, verifyPassword } from "@/server/auth/crypto";
import { AppError, invalid } from "@/server/errors";
import { audit } from "@/server/audit";

export const RegisterInput = z.object({
  name: z.string().trim().min(1, "Name is required").max(120),
  email: z.string().trim().toLowerCase().email("Enter a valid email").max(200),
  password: z.string().min(10, "Use at least 10 characters").max(200),
  companyName: z.string().trim().min(1, "Company name is required").max(160),
});

/** Creates user + organization + owner membership atomically. */
export async function registerAccount(input: z.infer<typeof RegisterInput>) {
  const data = RegisterInput.parse(input);
  const existing = await db.select({ id: users.id }).from(users).where(sql`lower(${users.email}) = ${data.email}`).limit(1);
  if (existing[0]) throw new AppError("conflict", "An account with that email already exists");
  const passwordHash = await hashPassword(data.password);
  return db.transaction(async (tx) => {
    const [u] = await tx.insert(users).values({ email: data.email, name: data.name, passwordHash }).returning();
    const [o] = await tx.insert(organizations).values({ name: data.companyName, email: data.email }).returning();
    await tx.insert(memberships).values({ orgId: o.id, userId: u.id, role: "owner" });
    await audit({ orgId: o.id, userId: u.id }, "account.register", { type: "user", id: u.id }, undefined, tx);
    return { userId: u.id, orgId: o.id };
  });
}

/** Constant-ish time: always runs bcrypt even when user is unknown. */
const DUMMY_HASH = "$2b$12$MIluKzlgtMZXDEBZ1z0yPuiS0Uk7PhkeZZ.4Hm89gohHsqWEfuhgq";
export async function authenticate(emailRaw: string, password: string) {
  const email = emailRaw.trim().toLowerCase();
  const [u] = await db.select().from(users).where(sql`lower(${users.email}) = ${email}`).limit(1);
  const ok = await verifyPassword(password, u?.passwordHash ?? DUMMY_HASH);
  if (!u || !ok) throw invalid("Email or password is incorrect");
  const [m] = await db.select().from(memberships).where(eq(memberships.userId, u.id)).orderBy(memberships.createdAt).limit(1);
  if (!m) throw invalid("This account has no organization");
  return { userId: u.id, orgId: m.orgId };
}

export async function userOrgs(userId: string) {
  return db
    .select({ id: organizations.id, name: organizations.name, role: memberships.role })
    .from(memberships)
    .innerJoin(organizations, eq(organizations.id, memberships.orgId))
    .where(eq(memberships.userId, userId));
}
export async function isMember(userId: string, orgId: string) {
  const r = await db.select({ id: memberships.id }).from(memberships).where(and(eq(memberships.userId, userId), eq(memberships.orgId, orgId))).limit(1);
  return !!r[0];
}
