import "server-only";
import { and, eq, ne, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/server/db";
import { sessions, userIdentities, users } from "@/server/db/schema";
import type { OrgContext } from "@/server/context";
import { audit } from "@/server/audit";
import { hashPassword } from "@/server/auth/crypto";
import { invalid, notFound } from "@/server/errors";
import type { OAuthProfile, OAuthProviderId } from "@/server/auth/oauth/providers";
import { createUserWithOrg, primaryOrgId } from "./accounts";

/**
 * Sign in with Apple / Google: account resolution and linked-identity management.
 *
 * Identities belong to a USER (not an org), so "tenant isolation" here means user isolation:
 * every read/write is filtered by ctx.userId and foreign ids are reported as "not found".
 */

/** Machine-readable reasons, mapped to friendly banners on /login and /app/more/account. */
export type OAuthErrorCode =
  | "no_email" | "email_unverified" | "account_exists" | "registration_closed" | "no_org" | "identity_in_use" | "already_linked";

export class OAuthSignInError extends Error {
  constructor(public code: OAuthErrorCode, message: string) {
    super(message);
  }
}

export interface OAuthSignInResult { userId: string; orgId: string; created: boolean; linked: boolean }

const findIdentity = async (provider: OAuthProviderId, subject: string) =>
  (await db.select().from(userIdentities).where(and(eq(userIdentities.provider, provider), eq(userIdentities.subject, subject))).limit(1))[0];

/** Insert (provider, subject) for a user; tolerates a concurrent duplicate callback for the same user. */
async function insertIdentity(userId: string, p: OAuthProfile) {
  await db.insert(userIdentities).values({ userId, provider: p.provider, subject: p.subject, email: p.email, lastLoginAt: new Date() }).onConflictDoNothing();
  const row = await findIdentity(p.provider, p.subject);
  if (!row || row.userId !== userId) throw new OAuthSignInError("identity_in_use", "That account is already connected to a different PAPORWERK Scope user.");
  return row;
}

function normalizeProfile(p: OAuthProfile): OAuthProfile {
  const email = p.email?.trim().toLowerCase().slice(0, 200) || null;
  return { ...p, email, emailVerified: !!email && p.emailVerified };
}

function displayName(p: OAuthProfile): string {
  const n = p.name?.trim();
  if (n) return n.slice(0, 120);
  const local = (p.email ?? "").split("@")[0].replace(/[._+-]+/g, " ").trim();
  // Apple relay addresses have random local parts — don't use them as a name.
  if (!local || p.isPrivateEmail) return "New user";
  return local.replace(/\b\w/g, (c) => c.toUpperCase()).slice(0, 120);
}

/**
 * Linking rules (in order):
 *  1. Known (provider, subject) → sign in as that user.
 *  2. A user with the same email exists AND the provider says the email is verified → link, sign in.
 *     (Unverified match → refuse; otherwise anyone could claim an account by typing its email at the provider.)
 *  3. Otherwise create user + org (needs REGISTRATION_OPEN and a verified email).
 */
export async function resolveOAuthSignIn(input: OAuthProfile, opts: { registrationOpen: boolean; ip?: string | null }): Promise<OAuthSignInResult> {
  const p = normalizeProfile(input);
  const known = await findIdentity(p.provider, p.subject);
  if (known) {
    const orgId = await primaryOrgId(known.userId);
    if (!orgId) throw new OAuthSignInError("no_org", "This account has no organization.");
    await db.update(userIdentities).set({ lastLoginAt: new Date() }).where(eq(userIdentities.id, known.id));
    await audit({ orgId, userId: known.userId, ip: opts.ip }, "auth.oauth_login", { type: "user", id: known.userId }, { provider: p.provider });
    return { userId: known.userId, orgId, created: false, linked: false };
  }

  if (!p.email) throw new OAuthSignInError("no_email", "The provider didn't share an email address.");
  const [existing] = await db.select().from(users).where(sql`lower(${users.email}) = ${p.email.toLowerCase()}`).limit(1);

  if (existing) {
    if (!p.emailVerified) throw new OAuthSignInError("account_exists", "An account with this email already exists, and the provider hasn't verified the address.");
    const orgId = await primaryOrgId(existing.id);
    if (!orgId) throw new OAuthSignInError("no_org", "This account has no organization.");
    await insertIdentity(existing.id, p);
    if (!existing.emailVerifiedAt) {
      // The address was never proven by whoever created this password account. The provider has now
      // proven it, so the verified owner takes over: drop the unverified password and its sessions
      // (blocks pre-registration account squatting). The owner can set a new password later.
      await db.update(users).set({ emailVerifiedAt: new Date(), passwordHash: null, updatedAt: new Date() }).where(eq(users.id, existing.id));
      await db.delete(sessions).where(eq(sessions.userId, existing.id));
    }
    const ctx = { orgId, userId: existing.id, ip: opts.ip };
    await audit(ctx, "auth.oauth_link", { type: "user", id: existing.id }, { provider: p.provider, via: "verified_email" });
    await audit(ctx, "auth.oauth_login", { type: "user", id: existing.id }, { provider: p.provider });
    return { userId: existing.id, orgId, created: false, linked: true };
  }

  if (!opts.registrationOpen) throw new OAuthSignInError("registration_closed", "Registration is currently closed.");
  if (!p.emailVerified) throw new OAuthSignInError("email_unverified", "The provider hasn't verified this email address.");
  const name = displayName(p);
  const { userId, orgId } = await createUserWithOrg({
    name, email: p.email, passwordHash: null, emailVerified: true,
    companyName: `${name === "New user" ? "My" : `${name}'s`} company`.slice(0, 160),
    auditMeta: { via: p.provider },
  });
  await insertIdentity(userId, p);
  const ctx = { orgId, userId, ip: opts.ip };
  await audit(ctx, "auth.oauth_link", { type: "user", id: userId }, { provider: p.provider, via: "signup" });
  await audit(ctx, "auth.oauth_login", { type: "user", id: userId }, { provider: p.provider, created: true });
  return { userId, orgId, created: true, linked: true };
}

/**
 * Connect a provider to an already signed-in user (Account settings → Connect).
 * Email does not need to match: the user proved control of both accounts.
 */
export async function linkIdentity(ctx: Pick<OrgContext, "orgId" | "userId" | "ip">, input: OAuthProfile) {
  const p = normalizeProfile(input);
  const known = await findIdentity(p.provider, p.subject);
  if (known && known.userId !== ctx.userId) throw new OAuthSignInError("identity_in_use", "That account is already connected to a different PAPORWERK Scope user.");
  if (known) return known;
  const [same] = await db.select({ id: userIdentities.id }).from(userIdentities).where(and(eq(userIdentities.userId, ctx.userId), eq(userIdentities.provider, p.provider))).limit(1);
  if (same) throw new OAuthSignInError("already_linked", "A different account from this provider is already connected. Disconnect it first.");
  const row = await insertIdentity(ctx.userId, p);
  await audit(ctx, "auth.oauth_link", { type: "user", id: ctx.userId }, { provider: p.provider, via: "account_settings" });
  return row;
}

export interface SignInMethods {
  hasPassword: boolean;
  identities: { id: string; provider: OAuthProviderId; email: string | null; createdAt: Date; lastLoginAt: Date | null }[];
}

export async function signInMethods(ctx: Pick<OrgContext, "userId">): Promise<SignInMethods> {
  const [u] = await db.select({ h: users.passwordHash }).from(users).where(eq(users.id, ctx.userId)).limit(1);
  if (!u) throw notFound("User");
  const rows = await db
    .select({ id: userIdentities.id, provider: userIdentities.provider, email: userIdentities.email, createdAt: userIdentities.createdAt, lastLoginAt: userIdentities.lastLoginAt })
    .from(userIdentities).where(eq(userIdentities.userId, ctx.userId)).orderBy(userIdentities.createdAt);
  return { hasPassword: !!u.h, identities: rows.map((r) => ({ ...r, provider: r.provider as OAuthProviderId })) };
}

/** Disconnect a provider. Refuses to remove the last way to sign in. */
export async function unlinkIdentity(ctx: OrgContext, identityId: string) {
  const id = z.string().uuid().safeParse(identityId);
  if (!id.success) throw notFound("Connected account");
  return db.transaction(async (tx) => {
    // Lock the user row so two concurrent unlinks can't both pass the "last method" check.
    const [u] = await tx.select({ h: users.passwordHash }).from(users).where(eq(users.id, ctx.userId)).for("update").limit(1);
    if (!u) throw notFound("User");
    const [row] = await tx.select().from(userIdentities).where(and(eq(userIdentities.id, id.data), eq(userIdentities.userId, ctx.userId))).limit(1);
    if (!row) throw notFound("Connected account");
    const [{ n }] = await tx.select({ n: sql<number>`count(*)::int` }).from(userIdentities).where(and(eq(userIdentities.userId, ctx.userId), ne(userIdentities.id, row.id)));
    if (!u.h && n === 0) throw invalid("You can't disconnect your only sign-in method. Set a password or connect another account first.");
    await tx.delete(userIdentities).where(eq(userIdentities.id, row.id));
    await audit(ctx, "auth.oauth_unlink", { type: "user", id: ctx.userId }, { provider: row.provider }, tx);
    return { provider: row.provider as OAuthProviderId };
  });
}

export const SetPasswordInput = z
  .object({ next: z.string().min(10, "Use at least 10 characters").max(200), confirm: z.string().max(200) })
  .refine((v) => v.next === v.confirm, { message: "Passwords don't match", path: ["confirm"] });

/** For OAuth-only users: add a first password (no "current password" exists). Signs out other sessions. */
export async function setInitialPassword(ctx: OrgContext, input: z.input<typeof SetPasswordInput>, keepSessionId?: string | null) {
  const d = SetPasswordInput.parse(input);
  const hash = await hashPassword(d.next);
  const updated = await db.update(users).set({ passwordHash: hash, updatedAt: new Date() })
    .where(and(eq(users.id, ctx.userId), sql`${users.passwordHash} is null`)).returning({ id: users.id });
  if (!updated[0]) throw invalid("Your account already has a password. Use “Change password” instead.");
  await db.delete(sessions).where(keepSessionId ? and(eq(sessions.userId, ctx.userId), ne(sessions.id, keepSessionId)) : eq(sessions.userId, ctx.userId));
  await audit(ctx, "user.password_set", { type: "user", id: ctx.userId });
}
