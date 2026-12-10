import "server-only";
import { and, eq, gt, isNull, ne, sql } from "drizzle-orm";
import { z } from "zod";
import { db, type DbOrTx } from "@/server/db";
import { memberships, passwordResets, sessions, users } from "@/server/db/schema";
import { assertRole, type OrgContext } from "@/server/context";
import { audit } from "@/server/audit";
import { hashPassword, randomToken, sha256 } from "@/server/auth/crypto";
import { env } from "@/server/env";
import { AppError, forbidden, invalid } from "@/server/errors";
import { owned } from "@/server/tenancy";
import { primaryOrgId } from "./accounts";

/**
 * Password reset. Tokens are random, stored only as sha256 (password_resets.id), valid for 1 hour,
 * single use, and a successful reset ends every session of that user.
 *
 * Two ways to get a link:
 *  - Self-service by email: only when RESET_EMAIL_ENABLED=true AND a sender is plugged in
 *    (setResetEmailSender). No email provider is configured today, so the UI says so honestly.
 *  - An owner/admin generates a one-time link for a member of their org from the Team screen and
 *    shares it themselves (works with no email provider — the practical path today).
 */
export const RESET_TTL_MS = 60 * 60e3;

export interface ResetEmailSender {
  /** Delivers the reset link. Must not throw for unknown addresses (callers never reveal existence). */
  send(to: string, url: string): Promise<void>;
}

/** Default sender: logs the link in development/test only (never in production logs). */
const logSender: ResetEmailSender = {
  async send(to, url) {
    if (process.env.NODE_ENV === "production") console.warn(`[password-reset] RESET_EMAIL_ENABLED=true but no email sender is plugged in; nothing sent to ${to.replace(/^(.).*(@.*)$/, "$1…$2")}`);
    else console.info(`[password-reset] (dev) reset link for ${to}: ${url}`);
  },
};
let sender: ResetEmailSender = logSender;
/** Plug in a real email provider (or a test double). */
export function setResetEmailSender(s: ResetEmailSender | null) {
  sender = s ?? logSender;
}

/** Read on every call (cheap) so ops can flip it without a restart. Default: off. */
export const resetEmailEnabled = () => process.env.RESET_EMAIL_ENABLED === "true";

export const resetUrl = (token: string) => `${env().APP_URL.replace(/\/$/, "")}/reset-password/${token}`;

const validToken = (t: unknown): t is string => typeof t === "string" && /^[A-Za-z0-9_-]{20,100}$/.test(t);

/** Issues a fresh token (any older unused ones for the user stop working). Returns the raw token. */
async function issueToken(tx: DbOrTx, userId: string, issued: { by?: string | null; orgId?: string | null } = {}) {
  const token = randomToken();
  await tx.update(passwordResets).set({ usedAt: new Date() }).where(and(eq(passwordResets.userId, userId), isNull(passwordResets.usedAt)));
  await tx.insert(passwordResets).values({ id: sha256(token), userId, expiresAt: new Date(Date.now() + RESET_TTL_MS), issuedBy: issued.by ?? null, issuedOrgId: issued.orgId ?? null });
  return token;
}

/**
 * Self-service request. Always answers the same way whether or not the email has an account.
 * `enabled: false` means no email can be sent (the UI then points people to their owner/admin).
 */
export async function requestPasswordReset(emailRaw: string, ip: string | null = null): Promise<{ enabled: boolean }> {
  if (!resetEmailEnabled()) return { enabled: false };
  const email = z.string().trim().toLowerCase().email("Enter a valid email").max(200).parse(emailRaw);
  const [u] = await db.select({ id: users.id, email: users.email }).from(users).where(sql`lower(${users.email}) = ${email}`).limit(1);
  if (!u) return { enabled: true };
  const token = await issueToken(db, u.id);
  const orgId = await primaryOrgId(u.id);
  if (orgId) await audit({ orgId, userId: u.id, ip }, "user.password_reset_request", { type: "user", id: u.id }, { via: "email" });
  await sender.send(u.email, resetUrl(token)).catch((e) => console.error("[password-reset] sender failed", e));
  return { enabled: true };
}

export type ResetPreview = { status: "valid"; email: string; expiresAt: Date } | { status: "invalid" | "expired" | "used" };

/** Public: what a reset link points to (reveals nothing for unknown tokens). */
export async function previewResetToken(token: string): Promise<ResetPreview> {
  if (!validToken(token)) return { status: "invalid" };
  const [r] = await db.select({ pr: passwordResets, email: users.email }).from(passwordResets).innerJoin(users, eq(users.id, passwordResets.userId)).where(eq(passwordResets.id, sha256(token))).limit(1);
  if (!r) return { status: "invalid" };
  if (r.pr.usedAt) return { status: "used" };
  if (r.pr.expiresAt <= new Date()) return { status: "expired" };
  return { status: "valid", email: r.email, expiresAt: r.pr.expiresAt };
}

export const ResetPasswordInput = z
  .object({ password: z.string().min(10, "Use at least 10 characters").max(200), confirm: z.string().max(200) })
  .refine((v) => v.password === v.confirm, { message: "Passwords don't match", path: ["confirm"] });

const RESET_ERRORS = {
  invalid: "This reset link isn't valid. Ask for a new one.",
  expired: "This reset link has expired (links last 1 hour). Ask for a new one.",
  used: "This reset link was already used. Ask for a new one if you still need it.",
} as const;

/** Sets the new password, burns the token and signs the user out everywhere — all in one transaction. */
export async function resetPassword(token: string, input: z.input<typeof ResetPasswordInput>, ip: string | null = null) {
  const d = ResetPasswordInput.parse(input);
  if (!validToken(token)) throw invalid(RESET_ERRORS.invalid);
  const passwordHash = await hashPassword(d.password);
  return db.transaction(async (tx) => {
    const locked = await tx.execute<{ id: string }>(sql`select id from password_resets where id = ${sha256(token)} for update`);
    if (!locked.rows[0]) throw invalid(RESET_ERRORS.invalid);
    const [pr] = await tx.select().from(passwordResets).where(eq(passwordResets.id, sha256(token))).limit(1);
    if (pr.usedAt) throw invalid(RESET_ERRORS.used);
    if (pr.expiresAt <= new Date()) throw invalid(RESET_ERRORS.expired);
    await tx.update(passwordResets).set({ usedAt: new Date() }).where(eq(passwordResets.id, pr.id));
    await tx.update(users).set({ passwordHash, updatedAt: new Date() }).where(eq(users.id, pr.userId));
    await tx.delete(sessions).where(eq(sessions.userId, pr.userId));
    const [m] = await tx.select({ orgId: memberships.orgId }).from(memberships).where(eq(memberships.userId, pr.userId)).orderBy(memberships.createdAt).limit(1);
    const orgId = pr.issuedOrgId ?? m?.orgId ?? null;
    if (orgId) await audit({ orgId, userId: pr.userId, ip }, "user.password_reset", { type: "user", id: pr.userId }, { via: pr.issuedBy ? "admin_link" : "email", issuedBy: pr.issuedBy }, tx);
    return { userId: pr.userId };
  });
}

/**
 * Owner/admin: one-time reset link for a member of THIS org, to share with them directly.
 * Rules: not for yourself (use Account settings); owners only by an owner; and never for someone who
 * also belongs to another organization (an admin here must not be able to take over their access there).
 * Needs only the admin role (account recovery isn't a plan feature).
 */
export async function createMemberResetLink(ctx: OrgContext, membershipId: string): Promise<{ url: string; email: string; expiresAt: Date }> {
  assertRole(ctx, "admin");
  const m = await owned(ctx, memberships, membershipId, "Member");
  if (m.userId === ctx.userId) throw invalid("To change your own password, use More → Account.");
  if (m.role === "owner" && ctx.role !== "owner") throw forbidden("Only an owner can create a reset link for another owner.");
  const [elsewhere] = await db.select({ id: memberships.id }).from(memberships).where(and(eq(memberships.userId, m.userId), ne(memberships.orgId, ctx.orgId))).limit(1);
  if (elsewhere) throw new AppError("forbidden", "This person also belongs to another organization, so they need to reset their own password (or ask support).");
  const [u] = await db.select({ email: users.email }).from(users).where(eq(users.id, m.userId)).limit(1);
  const token = await db.transaction(async (tx) => {
    const t = await issueToken(tx, m.userId, { by: ctx.userId, orgId: ctx.orgId });
    await audit(ctx, "team.password_reset_link", { type: "membership", id: m.id }, { userId: m.userId }, tx);
    return t;
  });
  return { url: resetUrl(token), email: u.email, expiresAt: new Date(Date.now() + RESET_TTL_MS) };
}

/** For tests/ops: active (unused, unexpired) reset tokens for a user. */
export async function activeResetCount(userId: string) {
  const [r] = await db.select({ n: sql<number>`count(*)::int` }).from(passwordResets).where(and(eq(passwordResets.userId, userId), isNull(passwordResets.usedAt), gt(passwordResets.expiresAt, new Date())));
  return r.n;
}
