import "server-only";
import { and, eq, gt, ne, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/server/db";
import { memberships, sessions, userIdentities, users } from "@/server/db/schema";
import type { OrgContext } from "@/server/context";
import { audit } from "@/server/audit";
import { hashPassword } from "@/server/auth/crypto";
import { rateLimit } from "@/server/auth/rate-limit";
import { AppError, invalid, notFound } from "@/server/errors";
import type { OAuthProfile, OAuthProviderId } from "@/server/auth/oauth/providers";
import { encryptToken } from "@/server/integrations/crypto";
import { createUserWithOrg, primaryOrgId } from "./accounts";
import { createUserFromInvitation, previewInvitation } from "./team";

/**
 * Sign in with Apple / Google: account resolution and linked-identity management.
 *
 * Identities belong to a USER (not an org), so "tenant isolation" here means user isolation:
 * every read/write is filtered by ctx.userId and foreign ids are reported as "not found".
 */

/** Machine-readable reasons, mapped to friendly banners on /login and /app/more/account. */
export type OAuthErrorCode =
  | "no_email" | "email_unverified" | "account_exists" | "link_required" | "registration_closed" | "signup_rate_limited"
  | "no_org" | "identity_in_use" | "already_linked";

export class OAuthSignInError extends Error {
  constructor(public code: OAuthErrorCode, message: string) {
    super(message);
  }
}

export interface OAuthSignInResult { userId: string; orgId: string; created: boolean; linked: boolean; joinedViaInvite?: boolean }

const findIdentity = async (provider: OAuthProviderId, subject: string) =>
  (await db.select().from(userIdentities).where(and(eq(userIdentities.provider, provider), eq(userIdentities.subject, subject))).limit(1))[0];

/**
 * Attach (provider, subject) to a user, atomically enforcing "one identity per provider per user".
 * The user row is locked FOR UPDATE, so two concurrent callbacks for the same user can't both pass
 * the per-provider check. Idempotent for a duplicate callback with the same (provider, subject).
 */
async function attachIdentity(userId: string, p: OAuthProfile) {
  return db.transaction(async (tx) => {
    const [u] = await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for("update").limit(1);
    if (!u) throw notFound("User");
    const mine = await tx.select().from(userIdentities).where(and(eq(userIdentities.userId, userId), eq(userIdentities.provider, p.provider)));
    const same = mine.find((r) => r.subject === p.subject);
    if (same) return same;
    if (mine.length) throw new OAuthSignInError("already_linked", "A different account from this provider is already connected. Disconnect it first.");
    await tx.insert(userIdentities).values({ userId, provider: p.provider, subject: p.subject, email: p.email, lastLoginAt: new Date() }).onConflictDoNothing();
    const [row] = await tx.select().from(userIdentities).where(and(eq(userIdentities.provider, p.provider), eq(userIdentities.subject, p.subject))).limit(1);
    if (!row || row.userId !== userId) throw new OAuthSignInError("identity_in_use", "That account is already connected to a different PAPORWERK Scope user.");
    return row;
  });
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
 *  2. A user with the same email exists AND the provider says the email is verified:
 *     - the existing account's email is verified (e.g. it was created via Apple/Google) → link, sign in;
 *     - it has a password but its email was never verified → refuse with "link_required". This app has
 *       no email verification, so that is every password account: auto-linking would hand the account
 *       to whoever controls the provider email, and wiping the password would lock out its owner.
 *       The owner signs in with their password and connects the provider from Account settings.
 *     (Unverified provider email → refuse; otherwise anyone could claim an account by typing its email at the provider.)
 *  3. Otherwise create user + org (needs REGISTRATION_OPEN, a verified email, and the same per-IP
 *     sign-up limit as the email/password form).
 */
export async function resolveOAuthSignIn(input: OAuthProfile, opts: { registrationOpen: boolean; ip?: string | null; inviteToken?: string | null }): Promise<OAuthSignInResult> {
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
    if (existing.passwordHash && !existing.emailVerifiedAt)
      throw new OAuthSignInError("link_required", "An account with this email already exists. Sign in with your password, then connect the provider from Account settings.");
    const orgId = await primaryOrgId(existing.id);
    if (!orgId) throw new OAuthSignInError("no_org", "This account has no organization.");
    await attachIdentity(existing.id, p);
    const ctx = { orgId, userId: existing.id, ip: opts.ip };
    await audit(ctx, "auth.oauth_link", { type: "user", id: existing.id }, { provider: p.provider, via: "verified_email" });
    await audit(ctx, "auth.oauth_login", { type: "user", id: existing.id }, { provider: p.provider });
    return { userId: existing.id, orgId, created: false, linked: true };
  }

  // A new user who came from a team invite joins that team directly: no company of their own.
  if (opts.inviteToken && p.emailVerified) {
    const joined = await signUpViaInvite(p, opts.inviteToken, opts.ip);
    if (joined) return joined;
  }

  if (!opts.registrationOpen) throw new OAuthSignInError("registration_closed", "Registration is currently closed.");
  if (!p.emailVerified) throw new OAuthSignInError("email_unverified", "The provider hasn't verified this email address.");
  await assertSignupRate(opts.ip);
  const name = displayName(p);
  const { userId, orgId } = await createUserWithOrg({
    name, email: p.email, passwordHash: null, emailVerified: true,
    companyName: `${name === "New user" ? "My" : `${name}'s`} company`.slice(0, 160),
    auditMeta: { via: p.provider },
  });
  await attachIdentity(userId, p);
  const ctx = { orgId, userId, ip: opts.ip };
  await audit(ctx, "auth.oauth_link", { type: "user", id: userId }, { provider: p.provider, via: "signup" });
  await audit(ctx, "auth.oauth_login", { type: "user", id: userId }, { provider: p.provider, created: true });
  return { userId, orgId, created: true, linked: true };
}

/** Same per-IP sign-up limit as registerAction (only a NEW account counts against it). The HTTP
 * callback always passes `ip` (null → "unknown"); omitting it is for internal/test callers only. */
async function assertSignupRate(ip: string | null | undefined) {
  if (ip !== undefined && !(await rateLimit(`register:${ip ?? "unknown"}`, 5, 60 * 60e3)))
    throw new OAuthSignInError("signup_rate_limited", "Too many sign-ups from this network. Try again later.");
}

/**
 * New Apple/Google user arriving from /invite/<token>: validate the invite first, then create the
 * user WITHOUT an org, link the identity and consume the invite in ONE transaction (seat limit
 * respected). Works when REGISTRATION_OPEN=false — the valid invite is the permission, as on the
 * password invite form. Returns null when the invite can't be used, so normal sign-up rules apply.
 */
async function signUpViaInvite(p: OAuthProfile, token: string, ip: string | null | undefined): Promise<OAuthSignInResult | null> {
  const preview = await previewInvitation(token);
  if (preview.status !== "valid") return null;
  await assertSignupRate(ip);
  try {
    const r = await createUserFromInvitation(token, { email: p.email!, name: displayName(p), passwordHash: null, emailVerified: true, via: p.provider }, ip ?? null, async (tx, userId) => {
      await tx.insert(userIdentities).values({ userId, provider: p.provider, subject: p.subject, email: p.email, lastLoginAt: new Date() });
    });
    const ctx = { orgId: r.orgId, userId: r.userId, ip };
    await audit(ctx, "auth.oauth_link", { type: "user", id: r.userId }, { provider: p.provider, via: "invite_signup" });
    await audit(ctx, "auth.oauth_login", { type: "user", id: r.userId }, { provider: p.provider, created: true, via: "invitation" });
    return { userId: r.userId, orgId: r.orgId, created: true, linked: true, joinedViaInvite: true };
  } catch (e) {
    if (e instanceof AppError) {
      console.warn(`[oauth] invite sign-up fell back to normal rules: ${e.message}`);
      return null;
    }
    throw e;
  }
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
  const row = await attachIdentity(ctx.userId, p);
  await audit(ctx, "auth.oauth_link", { type: "user", id: ctx.userId }, { provider: p.provider, via: "account_settings" });
  return row;
}

/**
 * The live session that started a "Connect provider" flow (sessionId = sha256 of its cookie token),
 * or null once it has ended (logout, expiry, membership removed) or belongs to someone else.
 */
export async function linkingSession(userId: string | undefined, sessionId: string | undefined, now = new Date()) {
  if (!userId || !sessionId) return null;
  const [row] = await db
    .select({ userId: sessions.userId, orgId: sessions.orgId })
    .from(sessions)
    .innerJoin(memberships, and(eq(memberships.userId, sessions.userId), eq(memberships.orgId, sessions.orgId)))
    .where(and(eq(sessions.id, sessionId), eq(sessions.userId, userId), gt(sessions.expiresAt, now)))
    .limit(1);
  return row ?? null;
}

/** AAD binding a stored revoke token to its identity (a ciphertext copied to another row won't decrypt). */
export const revokeTokenAad = (provider: string, subject: string) => `identity:${provider}:${subject}`;

/**
 * After a successful Apple sign-in / connect: keep the newest refresh token (encrypted) on the
 * identity so account deletion can revoke it at Apple. Best effort, never throws.
 */
export async function rememberRevokeToken(p: Pick<OAuthProfile, "provider" | "subject" | "refreshToken">) {
  if (p.provider !== "apple" || !p.refreshToken) return;
  try {
    await db
      .update(userIdentities)
      .set({ revokeTokenEnc: encryptToken(p.refreshToken, revokeTokenAad(p.provider, p.subject)) })
      .where(and(eq(userIdentities.provider, p.provider), eq(userIdentities.subject, p.subject)));
  } catch (e) {
    console.warn("[oauth] could not store the Apple revoke token", (e as Error).message);
  }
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

/** setInitialPassword needs a session that was created (i.e. signed in) this recently. */
export const RECENT_AUTH_MS = 15 * 60e3;
export const REAUTH_REQUIRED_MESSAGE =
  "For your security, setting a password needs a fresh sign-in. Sign out, sign in again with Apple or Google, then set your password within 15 minutes.";

/**
 * For OAuth-only users: add a first password (no "current password" exists). There is nothing to
 * re-type, so instead require recent authentication: the calling session (sha256 of its cookie
 * token) must have been created within RECENT_AUTH_MS. Signs out other sessions.
 */
export async function setInitialPassword(ctx: OrgContext, input: z.input<typeof SetPasswordInput>, sessionId: string | null | undefined, nowMs = Date.now()) {
  const d = SetPasswordInput.parse(input);
  if (!sessionId) throw invalid(REAUTH_REQUIRED_MESSAGE);
  const [s] = await db.select({ createdAt: sessions.createdAt }).from(sessions)
    .where(and(eq(sessions.id, sessionId), eq(sessions.userId, ctx.userId), gt(sessions.expiresAt, new Date(nowMs)))).limit(1);
  if (!s || nowMs - s.createdAt.getTime() > RECENT_AUTH_MS) throw invalid(REAUTH_REQUIRED_MESSAGE);
  const hash = await hashPassword(d.next);
  const updated = await db.update(users).set({ passwordHash: hash, updatedAt: new Date() })
    .where(and(eq(users.id, ctx.userId), sql`${users.passwordHash} is null`)).returning({ id: users.id });
  if (!updated[0]) throw invalid("Your account already has a password. Use “Change password” instead.");
  await db.delete(sessions).where(and(eq(sessions.userId, ctx.userId), ne(sessions.id, sessionId)));
  await audit(ctx, "user.password_set", { type: "user", id: ctx.userId });
}
