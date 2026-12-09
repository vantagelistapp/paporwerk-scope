import { describe, it, expect } from "vitest";
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { makeTenant } from "../helpers/ctx";
import { db } from "@/server/db";
import { auditEvents, memberships, organizations, sessions, userIdentities, users } from "@/server/db/schema";
import { hashPassword } from "@/server/auth/crypto";
import { authenticate } from "@/server/services/accounts";
import { changeMyPassword } from "@/server/services/organization";
import { linkIdentity, linkingSession, resolveOAuthSignIn, setInitialPassword, signInMethods, unlinkIdentity } from "@/server/services/identities";
import type { OAuthProfile } from "@/server/auth/oauth/providers";

const open = { registrationOpen: true };
const tag = () => randomUUID().slice(0, 8);
const profile = (o: Partial<OAuthProfile> = {}): OAuthProfile => ({
  provider: "google", subject: `sub-${tag()}`, email: `oa-${tag()}@example.test`, emailVerified: true, name: "Riley Carter", ...o,
});
const verify = (userId: string) => db.update(users).set({ emailVerifiedAt: new Date() }).where(eq(users.id, userId));
const addSession = async (userId: string, orgId: string, o: { createdAt?: Date; expiresAt?: Date } = {}) =>
  (await db.insert(sessions).values({ id: `s-${tag()}`, userId, orgId, expiresAt: o.expiresAt ?? new Date(Date.now() + 864e5), createdAt: o.createdAt }).returning())[0].id;
const actions = async (userId: string) => (await db.select({ a: auditEvents.action }).from(auditEvents).where(eq(auditEvents.userId, userId))).map((r) => r.a);

describe("Sign in with Apple/Google — account linking", () => {
  it("creates a new OAuth-only user + org (company defaults to <Name>'s company), then signs the same identity in", async () => {
    const p = profile();
    const r = await resolveOAuthSignIn(p, open);
    expect(r).toMatchObject({ created: true, linked: true });
    const [u] = await db.select().from(users).where(eq(users.id, r.userId));
    expect(u.passwordHash).toBeNull();
    expect(u.name).toBe("Riley Carter");
    expect(u.emailVerifiedAt).not.toBeNull();
    const [o] = await db.select().from(organizations).where(eq(organizations.id, r.orgId));
    expect(o.name).toBe("Riley Carter's company");
    const [m] = await db.select().from(memberships).where(eq(memberships.userId, r.userId));
    expect(m.role).toBe("owner");
    const again = await resolveOAuthSignIn({ ...p, name: null }, open);
    expect(again).toEqual({ userId: r.userId, orgId: r.orgId, created: false, linked: false });
    expect(await actions(r.userId)).toEqual(expect.arrayContaining(["account.register", "auth.oauth_link", "auth.oauth_login"]));
  });

  it("Apple private-relay email without a name gets a neutral name", async () => {
    const r = await resolveOAuthSignIn(profile({ provider: "apple", email: `x${tag()}@privaterelay.appleid.com`, name: null, isPrivateEmail: true }), open);
    const [u] = await db.select().from(users).where(eq(users.id, r.userId));
    expect(u.name).toBe("New user");
    const [o] = await db.select().from(organizations).where(eq(organizations.id, r.orgId));
    expect(o.name).toBe("My company");
  });

  it("links to an existing VERIFIED user by VERIFIED email (case-insensitive) and keeps their org", async () => {
    const t = await makeTenant();
    await verify(t.userId);
    const [u] = await db.select().from(users).where(eq(users.id, t.userId));
    const r = await resolveOAuthSignIn(profile({ email: u.email.toUpperCase() }), open);
    expect(r).toEqual({ userId: t.userId, orgId: t.orgId, created: false, linked: true });
    const ids = await db.select().from(userIdentities).where(eq(userIdentities.userId, t.userId));
    expect(ids).toHaveLength(1);
    expect(ids[0].email).toBe(u.email.toLowerCase());
    expect(await actions(t.userId)).toEqual(expect.arrayContaining(["auth.oauth_link", "auth.oauth_login"]));
  });

  it("never auto-links a verified provider email to a never-verified PASSWORD account (link_required); password and sessions stay", async () => {
    const email = `pw-${tag()}@example.test`;
    const [u] = await db.insert(users).values({ email, name: "Password User", passwordHash: await hashPassword("owner-pass-12345") }).returning();
    const [o] = await db.insert(organizations).values({ name: "Pw Co" }).returning();
    await db.insert(memberships).values({ orgId: o.id, userId: u.id, role: "owner" });
    await addSession(u.id, o.id);
    const p = profile({ email: email.toUpperCase() });
    await expect(resolveOAuthSignIn(p, open)).rejects.toMatchObject({ code: "link_required" });
    const [after] = await db.select().from(users).where(eq(users.id, u.id));
    expect(after.passwordHash).toBe(u.passwordHash);
    expect(after.emailVerifiedAt).toBeNull();
    expect(await db.select().from(sessions).where(eq(sessions.userId, u.id))).toHaveLength(1);
    expect(await db.select().from(userIdentities).where(eq(userIdentities.subject, p.subject))).toHaveLength(0);
    expect(await authenticate(email, "owner-pass-12345")).toEqual({ userId: u.id, orgId: o.id });
    // The supported path: sign in with the password, then connect from Account settings.
    await linkIdentity({ orgId: o.id, userId: u.id }, p);
    expect(await resolveOAuthSignIn(p, open)).toMatchObject({ userId: u.id, created: false, linked: false });
  });

  it("refuses to link by an UNVERIFIED email match and creates nothing", async () => {
    const t = await makeTenant();
    const [u] = await db.select().from(users).where(eq(users.id, t.userId));
    const p = profile({ email: u.email, emailVerified: false });
    await expect(resolveOAuthSignIn(p, open)).rejects.toMatchObject({ code: "account_exists" });
    expect(await db.select().from(userIdentities).where(eq(userIdentities.subject, p.subject))).toHaveLength(0);
  });

  it("refuses to create an account from an unverified email or with no email", async () => {
    await expect(resolveOAuthSignIn(profile({ emailVerified: false }), open)).rejects.toMatchObject({ code: "email_unverified" });
    await expect(resolveOAuthSignIn(profile({ email: null, emailVerified: false }), open)).rejects.toMatchObject({ code: "no_email" });
  });

  it("respects REGISTRATION_OPEN=false for new users but still signs in existing ones", async () => {
    const p = profile();
    await expect(resolveOAuthSignIn(p, { registrationOpen: false })).rejects.toMatchObject({ code: "registration_closed" });
    expect(await db.select().from(users).where(eq(users.email, p.email!))).toHaveLength(0);
    const t = await makeTenant();
    await verify(t.userId);
    const [u] = await db.select().from(users).where(eq(users.id, t.userId));
    expect(await resolveOAuthSignIn(profile({ email: u.email }), { registrationOpen: false })).toMatchObject({ userId: t.userId });
  });

  it("password login rejects OAuth-only users with a helpful message", async () => {
    const p = profile({ provider: "apple" });
    await resolveOAuthSignIn(p, open);
    await expect(authenticate(p.email!, "whatever-password")).rejects.toThrow(/signs in with Apple.*no password/i);
  });

  it("OAuth-only user can set a first password (once, needs a sign-in < 15 min old), then sign in with it", async () => {
    const p = profile();
    const r = await resolveOAuthSignIn(p, open);
    const ctx = { orgId: r.orgId, userId: r.userId, role: "owner" as const, plan: "free" as const };
    await expect(changeMyPassword(ctx, { current: "x", next: "new-password-1", confirm: "new-password-1" })).rejects.toThrow(/no password yet/i);
    const fresh = await addSession(r.userId, r.orgId);
    const other = await addSession(r.userId, r.orgId);
    await expect(setInitialPassword(ctx, { next: "short", confirm: "short" }, fresh)).rejects.toThrow(/10 characters/);
    await expect(setInitialPassword(ctx, { next: "field-crew-pass-1", confirm: "different-pass-1" }, fresh)).rejects.toThrow(/match/);
    await setInitialPassword(ctx, { next: "field-crew-pass-1", confirm: "field-crew-pass-1" }, fresh);
    const left = await db.select({ id: sessions.id }).from(sessions).where(eq(sessions.userId, r.userId));
    expect(left.map((s) => s.id)).toEqual([fresh]);
    expect(left.map((s) => s.id)).not.toContain(other);
    expect(await authenticate(p.email!, "field-crew-pass-1")).toEqual({ userId: r.userId, orgId: r.orgId });
    await expect(setInitialPassword(ctx, { next: "field-crew-pass-2", confirm: "field-crew-pass-2" }, fresh)).rejects.toThrow(/already has a password/);
    expect((await signInMethods(ctx)).hasPassword).toBe(true);
  });

  it("setInitialPassword refuses without recent authentication (old, missing, expired or foreign session)", async () => {
    const r = await resolveOAuthSignIn(profile(), open);
    const ctx = { orgId: r.orgId, userId: r.userId, role: "owner" as const, plan: "free" as const };
    const input = { next: "field-crew-pass-1", confirm: "field-crew-pass-1" };
    const old = await addSession(r.userId, r.orgId, { createdAt: new Date(Date.now() - 16 * 60e3) });
    await expect(setInitialPassword(ctx, input, old)).rejects.toThrow(/sign in again with Apple or Google/);
    await expect(setInitialPassword(ctx, input, null)).rejects.toThrow(/sign in again/);
    const expired = await addSession(r.userId, r.orgId, { expiresAt: new Date(Date.now() - 1000) });
    await expect(setInitialPassword(ctx, input, expired)).rejects.toThrow(/sign in again/);
    const t = await makeTenant();
    const foreign = await addSession(t.userId, t.orgId);
    await expect(setInitialPassword(ctx, input, foreign)).rejects.toThrow(/sign in again/);
    expect((await signInMethods(ctx)).hasPassword).toBe(false);
    // 14 minutes old is still fine.
    const recent = await addSession(r.userId, r.orgId, { createdAt: new Date(Date.now() - 14 * 60e3) });
    await setInitialPassword(ctx, input, recent);
    expect((await signInMethods(ctx)).hasPassword).toBe(true);
  });

  it("a pending Connect-provider flow dies with the session that started it (logout / expiry / other user)", async () => {
    const t = await makeTenant();
    const sid = await addSession(t.userId, t.orgId);
    expect(await linkingSession(t.userId, sid)).toEqual({ userId: t.userId, orgId: t.orgId });
    expect(await linkingSession(t.userId, undefined)).toBeNull();
    const other = await makeTenant();
    expect(await linkingSession(other.userId, sid)).toBeNull();
    expect(await linkingSession(t.userId, sid, new Date(Date.now() + 2 * 864e5))).toBeNull();
    await db.delete(sessions).where(eq(sessions.id, sid)); // logout
    expect(await linkingSession(t.userId, sid)).toBeNull();
  });

  it("OAuth sign-up shares the email sign-up limit (5 new accounts per IP per hour); existing users still sign in", async () => {
    const ip = `203.0.113.${Math.floor(Math.random() * 250)}-${tag()}`;
    const first = profile();
    const r = await resolveOAuthSignIn(first, { ...open, ip });
    for (let i = 0; i < 4; i++) await resolveOAuthSignIn(profile(), { ...open, ip });
    const p = profile();
    await expect(resolveOAuthSignIn(p, { ...open, ip })).rejects.toMatchObject({ code: "signup_rate_limited" });
    expect(await db.select().from(users).where(eq(users.email, p.email!))).toHaveLength(0);
    expect(await resolveOAuthSignIn(first, { ...open, ip })).toMatchObject({ userId: r.userId, created: false });
  });

  it("concurrent Connect callbacks can't attach two accounts of one provider to a user", async () => {
    const t = await makeTenant();
    const results = await Promise.allSettled([linkIdentity(t, profile()), linkIdentity(t, profile()), linkIdentity(t, profile())]);
    expect(results.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    for (const x of results.filter((x) => x.status === "rejected")) expect((x as PromiseRejectedResult).reason).toMatchObject({ code: "already_linked" });
    expect(await db.select().from(userIdentities).where(and(eq(userIdentities.userId, t.userId), eq(userIdentities.provider, "google")))).toHaveLength(1);
  });

  it("can't unlink the last sign-in method; can once another method exists", async () => {
    const r = await resolveOAuthSignIn(profile(), open);
    const ctx = { orgId: r.orgId, userId: r.userId, role: "owner" as const, plan: "free" as const };
    const m = await signInMethods(ctx);
    expect(m).toMatchObject({ hasPassword: false });
    expect(m.identities).toHaveLength(1);
    await expect(unlinkIdentity(ctx, m.identities[0].id)).rejects.toThrow(/only sign-in method/);
    // Connect Apple too (from Account settings), then Google can go.
    await linkIdentity(ctx, profile({ provider: "apple", email: `other-${tag()}@privaterelay.appleid.com` }));
    expect(await unlinkIdentity(ctx, m.identities[0].id)).toEqual({ provider: "google" });
    const left = await signInMethods(ctx);
    expect(left.identities.map((i) => i.provider)).toEqual(["apple"]);
    await expect(unlinkIdentity(ctx, left.identities[0].id)).rejects.toThrow(/only sign-in method/);
    expect(await actions(r.userId)).toContain("auth.oauth_unlink");
  });

  it("password user can unlink their only identity (password remains)", async () => {
    const t = await makeTenant();
    await db.update(users).set({ passwordHash: await hashPassword("pw-1234567890") }).where(eq(users.id, t.userId));
    const row = await linkIdentity(t, profile());
    await unlinkIdentity(t, row.id);
    expect((await signInMethods(t)).identities).toHaveLength(0);
  });

  it("user isolation: another user/org can't see or unlink my identity, and can't link it", async () => {
    const a = await makeTenant();
    const b = await makeTenant();
    const p = profile();
    const row = await linkIdentity(a, p);
    expect((await signInMethods(b)).identities).toHaveLength(0);
    await expect(unlinkIdentity(b, row.id)).rejects.toMatchObject({ code: "not_found" });
    await expect(unlinkIdentity(b, "not-a-uuid")).rejects.toMatchObject({ code: "not_found" });
    await expect(linkIdentity(b, p)).rejects.toMatchObject({ code: "identity_in_use" });
    // A second, different Google account on the same user is refused too.
    await expect(linkIdentity(a, profile())).rejects.toMatchObject({ code: "already_linked" });
    expect(await db.select().from(userIdentities).where(and(eq(userIdentities.provider, "google"), eq(userIdentities.subject, p.subject)))).toHaveLength(1);
    // Signing in with A's identity never lands in B's org.
    expect(await resolveOAuthSignIn(p, open)).toMatchObject({ userId: a.userId, orgId: a.orgId });
  });

  it("an identity row is unique per (provider, subject)", async () => {
    const a = await makeTenant();
    const p = profile();
    await linkIdentity(a, p);
    await expect(db.insert(userIdentities).values({ userId: a.userId, provider: p.provider, subject: p.subject })).rejects.toThrow();
  });
});
