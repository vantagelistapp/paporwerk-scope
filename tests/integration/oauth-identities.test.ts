import { describe, it, expect } from "vitest";
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { makeTenant } from "../helpers/ctx";
import { db } from "@/server/db";
import { auditEvents, memberships, organizations, sessions, userIdentities, users } from "@/server/db/schema";
import { hashPassword } from "@/server/auth/crypto";
import { authenticate } from "@/server/services/accounts";
import { changeMyPassword } from "@/server/services/organization";
import { linkIdentity, resolveOAuthSignIn, setInitialPassword, signInMethods, unlinkIdentity } from "@/server/services/identities";
import type { OAuthProfile } from "@/server/auth/oauth/providers";

const open = { registrationOpen: true };
const tag = () => randomUUID().slice(0, 8);
const profile = (o: Partial<OAuthProfile> = {}): OAuthProfile => ({
  provider: "google", subject: `sub-${tag()}`, email: `oa-${tag()}@example.test`, emailVerified: true, name: "Riley Carter", ...o,
});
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

  it("links to an existing password user by VERIFIED email (case-insensitive) and keeps their org", async () => {
    const t = await makeTenant();
    const [u] = await db.select().from(users).where(eq(users.id, t.userId));
    const r = await resolveOAuthSignIn(profile({ email: u.email.toUpperCase() }), open);
    expect(r).toEqual({ userId: t.userId, orgId: t.orgId, created: false, linked: true });
    const ids = await db.select().from(userIdentities).where(eq(userIdentities.userId, t.userId));
    expect(ids).toHaveLength(1);
    expect(ids[0].email).toBe(u.email.toLowerCase());
    expect(await actions(t.userId)).toEqual(expect.arrayContaining(["auth.oauth_link", "auth.oauth_login"]));
  });

  it("linking by verified email to a never-verified password account drops that password and its sessions (anti-squatting)", async () => {
    const email = `squat-${tag()}@example.test`;
    const [u] = await db.insert(users).values({ email, name: "Squatter", passwordHash: await hashPassword("squatter-pass-123") }).returning();
    const [o] = await db.insert(organizations).values({ name: "Squat Co" }).returning();
    await db.insert(memberships).values({ orgId: o.id, userId: u.id, role: "owner" });
    await db.insert(sessions).values({ id: `s-${tag()}`, userId: u.id, orgId: o.id, expiresAt: new Date(Date.now() + 864e5) });
    const r = await resolveOAuthSignIn(profile({ email }), open);
    expect(r.userId).toBe(u.id);
    const [after] = await db.select().from(users).where(eq(users.id, u.id));
    expect(after.passwordHash).toBeNull();
    expect(after.emailVerifiedAt).not.toBeNull();
    expect(await db.select().from(sessions).where(eq(sessions.userId, u.id))).toHaveLength(0);
    await expect(authenticate(email, "squatter-pass-123")).rejects.toThrow();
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
    const [u] = await db.select().from(users).where(eq(users.id, t.userId));
    expect(await resolveOAuthSignIn(profile({ email: u.email }), { registrationOpen: false })).toMatchObject({ userId: t.userId });
  });

  it("password login rejects OAuth-only users with a helpful message", async () => {
    const p = profile({ provider: "apple" });
    await resolveOAuthSignIn(p, open);
    await expect(authenticate(p.email!, "whatever-password")).rejects.toThrow(/signs in with Apple.*no password/i);
  });

  it("OAuth-only user can set a first password (once), then sign in with it; change-password needs one", async () => {
    const p = profile();
    const r = await resolveOAuthSignIn(p, open);
    const ctx = { orgId: r.orgId, userId: r.userId, role: "owner" as const, plan: "free" as const };
    await expect(changeMyPassword(ctx, { current: "x", next: "new-password-1", confirm: "new-password-1" })).rejects.toThrow(/no password yet/i);
    await expect(setInitialPassword(ctx, { next: "short", confirm: "short" })).rejects.toThrow(/10 characters/);
    await expect(setInitialPassword(ctx, { next: "field-crew-pass-1", confirm: "different-pass-1" })).rejects.toThrow(/match/);
    await db.insert(sessions).values({ id: `s-${tag()}`, userId: r.userId, orgId: r.orgId, expiresAt: new Date(Date.now() + 864e5) });
    await setInitialPassword(ctx, { next: "field-crew-pass-1", confirm: "field-crew-pass-1" });
    expect(await db.select().from(sessions).where(eq(sessions.userId, r.userId))).toHaveLength(0);
    expect(await authenticate(p.email!, "field-crew-pass-1")).toEqual({ userId: r.userId, orgId: r.orgId });
    await expect(setInitialPassword(ctx, { next: "field-crew-pass-2", confirm: "field-crew-pass-2" })).rejects.toThrow(/already has a password/);
    expect((await signInMethods(ctx)).hasPassword).toBe(true);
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
