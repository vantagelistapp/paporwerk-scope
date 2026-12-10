import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
process.env.STORAGE_LOCAL_DIR = path.join(os.tmpdir(), `scope-test-storage-deletion-${process.pid}`);

import { and, eq, inArray } from "drizzle-orm";
import { makeTenant } from "../helpers/ctx";
import { db } from "@/server/db";
import {
  auditEvents, calendarFeeds, integrationConnections, invitations, jobs, memberships, notificationPreferences, organizations, photos, projects, pushDevices, sessions, userIdentities, users,
} from "@/server/db/schema";
import { hashPassword, sha256 } from "@/server/auth/crypto";
import { createProject } from "@/server/services/projects";
import { storeConnection } from "@/server/integrations/connections";
import { encryptToken } from "@/server/integrations/crypto";
import { orgKey, storage } from "@/server/storage";
import { audit } from "@/server/audit";
import { env } from "@/server/env";
import {
  deleteMyAccount, deletionOverview, deletionPlan, purgeOrgStorage, transferOwnership, verifyReauth, DELETE_REAUTH_MESSAGE, PURGE_BATCH, PURGE_BATCHES_PER_RUN,
} from "@/server/services/account-deletion";
import type { OrgContext } from "@/server/context";

const PW = "correct-horse-battery";

async function withPassword(ctx: OrgContext) {
  await db.update(users).set({ passwordHash: await hashPassword(PW) }).where(eq(users.id, ctx.userId));
  return ctx;
}

async function addUser(orgId: string, role: string, opts: { password?: boolean } = {}) {
  const tag = randomUUID().slice(0, 8);
  const [u] = await db.insert(users).values({ email: `d-${tag}@example.test`, name: `Person ${tag}`, passwordHash: opts.password ? await hashPassword(PW) : "x" }).returning();
  const [m] = await db.insert(memberships).values({ orgId, userId: u.id, role }).returning();
  return { user: u, membership: m, ctx: { orgId, userId: u.id, role, plan: "pro" } as OrgContext };
}

async function session(userId: string, orgId: string, createdAt = new Date()) {
  const token = randomUUID();
  await db.insert(sessions).values({ id: sha256(token), userId, orgId, expiresAt: new Date(Date.now() + 864e5), createdAt });
  return sha256(token);
}

async function seedOrgContent(ctx: OrgContext) {
  const p = await createProject(ctx, { name: "Kitchen" });
  const key = orgKey(ctx.orgId, "photos", `${randomUUID()}-original.jpg`);
  await storage().put(key, Buffer.from("jpeg"), "image/jpeg");
  await storage().put(orgKey(ctx.orgId, "audio", `${randomUUID()}.webm`), Buffer.from("audio"), "audio/webm");
  await storage().put(orgKey(ctx.orgId, "documents", "SOW-0001-rev1-final-abc.pdf"), Buffer.from("%PDF"), "application/pdf");
  await db.insert(photos).values({ orgId: ctx.orgId, projectId: p.id, originalKey: key, displayKey: key, thumbKey: key, mimeType: "image/jpeg", sizeBytes: 4, sha256: "x" });
  return p;
}

const listOrg = (orgId: string) => storage().list(`org/${orgId}/`, 1000);

let fetchCalls: string[] = [];
beforeEach(() => {
  fetchCalls = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string | URL) => {
    fetchCalls.push(String(url));
    return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
  }));
});
afterEach(() => vi.unstubAllGlobals());

describe("account deletion: plan per company", () => {
  it("sole member → company deleted; member of a team → leave; only owner with others → blocked", async () => {
    const solo = await makeTenant();
    const team = await makeTenant({ plan: "business" });
    const other = await makeTenant({ plan: "business" });
    // solo user is also an estimator in `other` and the only owner of `team`
    await db.insert(memberships).values({ orgId: other.orgId, userId: solo.userId, role: "member" });
    await db.update(memberships).set({ userId: solo.userId }).where(and(eq(memberships.orgId, team.orgId), eq(memberships.userId, team.userId)));
    await db.insert(memberships).values({ orgId: team.orgId, userId: team.userId, role: "field_tech" });
    const plan = await deletionPlan(solo.userId);
    const by = Object.fromEntries(plan.map((o) => [o.orgId, o]));
    expect(by[solo.orgId].outcome).toBe("delete_company");
    expect(by[solo.orgId].counts).toMatchObject({ projects: 0 });
    expect(by[other.orgId].outcome).toBe("leave");
    expect(by[team.orgId].outcome).toBe("blocked");
    expect(by[team.orgId].otherMembers.map((m) => m.role)).toEqual(["field_tech"]);
  });
});

describe("account deletion: sole owner block + transfer ownership", () => {
  it("refuses while the user is the only owner of a company with other members", async () => {
    const owner = await withPassword(await makeTenant({ plan: "business" }));
    const crew = await addUser(owner.orgId, "member");
    await expect(deleteMyAccount(owner, { confirm: "DELETE", password: PW }, null)).rejects.toThrow(/only owner/i);
    // nothing deleted
    expect((await db.select().from(organizations).where(eq(organizations.id, owner.orgId))).length).toBe(1);
    expect((await db.select().from(users).where(eq(users.id, owner.userId))).length).toBe(1);

    // option 1: transfer ownership → caller becomes admin, then deletion just leaves the company
    await expect(transferOwnership({ userId: crew.user.id }, { orgId: owner.orgId, membershipId: crew.membership.id })).rejects.toThrow(/not found/i); // not an owner
    await transferOwnership(owner, { orgId: owner.orgId, membershipId: crew.membership.id });
    const roles = await db.select({ userId: memberships.userId, role: memberships.role }).from(memberships).where(eq(memberships.orgId, owner.orgId));
    expect(roles.find((r) => r.userId === crew.user.id)?.role).toBe("owner");
    expect(roles.find((r) => r.userId === owner.userId)?.role).toBe("admin");

    const r = await deleteMyAccount(owner, { confirm: "delete", password: PW }, null);
    expect(r.deletedOrgIds).toEqual([]);
    expect(r.leftOrgIds).toEqual([owner.orgId]);
    expect((await db.select().from(organizations).where(eq(organizations.id, owner.orgId))).length).toBe(1);
    const [left] = await db.select().from(auditEvents).where(and(eq(auditEvents.orgId, owner.orgId), eq(auditEvents.action, "team.member_account_deleted")));
    expect(left.entityId).toBe(owner.userId);
  });

  it("option 2: delete the company too, confirmed by typing its name", async () => {
    const owner = await withPassword(await makeTenant({ plan: "business", name: `Harbor ${randomUUID().slice(0, 4)}` }));
    const crew = await addUser(owner.orgId, "field_tech");
    const crewSession = await session(crew.user.id, owner.orgId);
    const [org] = await db.select().from(organizations).where(eq(organizations.id, owner.orgId));
    await expect(deleteMyAccount(owner, { confirm: "DELETE", password: PW, deleteCompanies: [{ orgId: owner.orgId, confirmName: "wrong" }] }, null)).rejects.toThrow(/company name/i);
    const r = await deleteMyAccount(owner, { confirm: "DELETE", password: PW, deleteCompanies: [{ orgId: owner.orgId, confirmName: ` ${org.name.toLowerCase()} ` }] }, null);
    expect(r.deletedOrgIds).toEqual([owner.orgId]);
    expect((await db.select().from(organizations).where(eq(organizations.id, owner.orgId))).length).toBe(0);
    // the other member keeps their account but loses that company and its sessions
    expect((await db.select().from(users).where(eq(users.id, crew.user.id))).length).toBe(1);
    expect((await db.select().from(sessions).where(eq(sessions.id, crewSession))).length).toBe(0);
  });

  it("transfer is tenant-safe: a membership of another org is not found", async () => {
    const a = await makeTenant({ plan: "business" });
    const b = await makeTenant({ plan: "business" });
    const bMember = await addUser(b.orgId, "member");
    await expect(transferOwnership(a, { orgId: a.orgId, membershipId: bMember.membership.id })).rejects.toThrow(/not found/i);
    await expect(transferOwnership(a, { orgId: b.orgId, membershipId: bMember.membership.id })).rejects.toThrow(/not found/i);
    expect((await db.select().from(memberships).where(eq(memberships.id, bMember.membership.id)))[0].role).toBe("member");
  });
});

describe("account deletion: only member → full deletion", () => {
  it("deletes the company, its rows, sessions, identities, devices, feeds and queues the storage purge", async () => {
    const me = await withPassword(await makeTenant());
    const p = await seedOrgContent(me);
    const sid = await session(me.userId, me.orgId);
    await session(me.userId, me.orgId); // another device
    await db.insert(userIdentities).values({ userId: me.userId, provider: "google", subject: `g-${randomUUID()}`, email: "me@gmail.test" });
    await db.insert(pushDevices).values({ orgId: me.orgId, userId: me.userId, platform: "ios", token: randomUUID().replace(/-/g, "") });
    await db.insert(calendarFeeds).values({ orgId: me.orgId, userId: me.userId, tokenHash: sha256(randomUUID()) });
    await db.insert(notificationPreferences).values({ orgId: me.orgId, userId: me.userId, prefs: {} });
    await storeConnection({ orgId: me.orgId, provider: "quickbooks", userId: null, connectedBy: me.userId, tokens: { accessToken: "qa", refreshToken: "qr", expiresInSec: 3600 }, externalAccountId: "1", externalAccountName: "Books" });
    expect((await listOrg(me.orgId)).length).toBe(3);

    // wrong confirmations / password delete nothing
    await expect(deleteMyAccount(me, { confirm: "yes", password: PW }, sid)).rejects.toThrow(/DELETE/);
    await expect(deleteMyAccount(me, { confirm: "DELETE", password: "nope-nope-nope" }, sid)).rejects.toThrow(/password/i);
    await expect(deleteMyAccount(me, { confirm: "DELETE" }, sid)).rejects.toThrow(/password/i);

    const r = await deleteMyAccount({ ...me, ip: "203.0.113.9" }, { confirm: "DELETE", password: PW }, sid);
    expect(r.deletedOrgIds).toEqual([me.orgId]);
    expect(r.subscriptions).toEqual([{ orgId: me.orgId, status: "none" }]); // billing off / no subscription: no-op
    expect(r.integrations.cleared).toBe(1);
    expect(fetchCalls.some((u) => /revoke/i.test(u))).toBe(true); // QuickBooks token revoked at the provider

    for (const [t, col] of [[organizations, organizations.id], [projects, projects.orgId], [photos, photos.orgId], [integrationConnections, integrationConnections.orgId]] as const)
      expect((await db.select().from(t).where(eq(col, me.orgId))).length).toBe(0);
    expect((await db.select().from(users).where(eq(users.id, me.userId))).length).toBe(0);
    expect((await db.select().from(sessions).where(eq(sessions.userId, me.userId))).length).toBe(0);
    expect((await db.select().from(userIdentities).where(eq(userIdentities.userId, me.userId))).length).toBe(0);
    expect((await db.select().from(pushDevices).where(eq(pushDevices.userId, me.userId))).length).toBe(0);
    expect((await db.select().from(calendarFeeds).where(eq(calendarFeeds.userId, me.userId))).length).toBe(0);
    expect(p.id).toBeTruthy();

    const [rec] = await db.select().from(auditEvents).where(and(eq(auditEvents.action, "account.delete"), eq(auditEvents.entityId, me.userId)));
    expect(rec.orgId).toBeNull();
    expect(rec.userId).toBeNull();
    expect(JSON.stringify(rec.metadata)).not.toMatch(/@example\.test/);
    expect((rec.metadata as { deletedOrgIds: string[] }).deletedOrgIds).toEqual([me.orgId]);

    // storage job queued outside the org (survives the cascade), runs idempotently
    const queued = await db.select().from(jobs).where(eq(jobs.type, "storage.purge_org"));
    expect(queued.some((j) => (j.payload as { orgId: string }).orgId === me.orgId && j.orgId === null)).toBe(true);
    expect(await purgeOrgStorage({ orgId: me.orgId })).toEqual({ deleted: 3, done: true });
    expect(await listOrg(me.orgId)).toEqual([]);
    expect(await purgeOrgStorage({ orgId: me.orgId })).toEqual({ deleted: 0, done: true });
  });

  it("storage purge refuses while the organization exists and only touches its own prefix", async () => {
    const a = await makeTenant();
    const b = await makeTenant();
    await seedOrgContent(a);
    await seedOrgContent(b);
    expect(await purgeOrgStorage({ orgId: a.orgId })).toMatchObject({ skipped: "org_exists", deleted: 0 });
    expect((await listOrg(a.orgId)).length).toBe(3);
    await db.delete(organizations).where(eq(organizations.id, a.orgId));
    await purgeOrgStorage({ orgId: a.orgId });
    expect(await listOrg(a.orgId)).toEqual([]);
    expect((await listOrg(b.orgId)).length).toBe(3);
    await expect(purgeOrgStorage({ orgId: "../../etc" })).rejects.toThrow(/orgId/);
  });

  it("works in batches and requeues itself for large companies", async () => {
    const a = await makeTenant();
    const n = PURGE_BATCH * PURGE_BATCHES_PER_RUN + 5;
    await Promise.all(Array.from({ length: n }, (_, i) => storage().put(orgKey(a.orgId, "exports", `f${i}.csv`), Buffer.from("x"), "text/csv")));
    await db.delete(organizations).where(eq(organizations.id, a.orgId));
    const first = await purgeOrgStorage({ orgId: a.orgId });
    expect(first).toEqual({ deleted: PURGE_BATCH * PURGE_BATCHES_PER_RUN, done: false });
    const again = await db.select().from(jobs).where(eq(jobs.type, "storage.purge_org"));
    expect(again.some((j) => (j.payload as { orgId: string }).orgId === a.orgId)).toBe(true);
    expect(await purgeOrgStorage({ orgId: a.orgId })).toEqual({ deleted: 5, done: true });
  });

  it("revokes a stored Sign in with Apple token when Apple is configured", async () => {
    const me = await withPassword(await makeTenant());
    const subject = `a-${randomUUID()}`;
    await db.insert(userIdentities).values({ userId: me.userId, provider: "apple", subject, revokeTokenEnc: encryptToken("apple-refresh", `identity:apple:${subject}`) });
    const { generateKeyPairSync } = await import("node:crypto");
    const pem = generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ type: "pkcs8", format: "pem" }).toString();
    // env() is parsed once per process: configure Sign in with Apple on the cached object for this test.
    const e = env() as Record<string, unknown>;
    const saved = { APPLE_CLIENT_ID: e.APPLE_CLIENT_ID, APPLE_TEAM_ID: e.APPLE_TEAM_ID, APPLE_KEY_ID: e.APPLE_KEY_ID, APPLE_PRIVATE_KEY: e.APPLE_PRIVATE_KEY };
    Object.assign(e, { APPLE_CLIENT_ID: "com.paporwerk.scope.web", APPLE_TEAM_ID: "TEAM123456", APPLE_KEY_ID: "KEY1234567", APPLE_PRIVATE_KEY: pem });
    try {
      const r = await deleteMyAccount(me, { confirm: "DELETE", password: PW }, null);
      expect(r.appleRevoked).toBe(1);
      expect(fetchCalls).toContain("https://appleid.apple.com/auth/revoke");
    } finally {
      Object.assign(e, saved);
    }
  });
});

describe("account deletion: multi-org user, retention and tenant isolation", () => {
  it("deletes only the company where the user is alone; other companies keep their data, anonymised", async () => {
    const me = await withPassword(await makeTenant({ name: "Solo Co" }));
    const big = await makeTenant({ plan: "business", name: "Big Co" }); // another owner
    const bystander = await makeTenant(); // unrelated tenant
    await db.insert(memberships).values({ orgId: big.orgId, userId: me.userId, role: "member" });
    const [u] = await db.select().from(users).where(eq(users.id, me.userId));
    const meInBig: OrgContext = { orgId: big.orgId, userId: me.userId, role: "member", plan: "business", ip: "198.51.100.7" };
    const bigProject = await createProject(meInBig, { name: "Shared job" });
    await audit(meInBig, "team.invite", { type: "invitation", id: randomUUID() }, { email: u.email.toUpperCase(), note: `invited ${u.email}` });
    await db.insert(invitations).values({ orgId: big.orgId, email: u.email, role: "member", tokenHash: sha256(randomUUID()), expiresAt: new Date(Date.now() + 864e5), acceptedAt: new Date(), acceptedBy: me.userId });
    await seedOrgContent(bystander);
    const bigSession = await session(big.userId, big.orgId);

    const r = await deleteMyAccount(me, { confirm: "DELETE", password: PW }, null);
    expect(r.deletedOrgIds).toEqual([me.orgId]);
    expect(r.leftOrgIds).toEqual([big.orgId]);

    // Big Co keeps its project (created_by → null) and history, minus my email and IPs
    const [proj] = await db.select().from(projects).where(eq(projects.id, bigProject.id));
    expect(proj.createdBy).toBeNull();
    const hist = await db.select().from(auditEvents).where(eq(auditEvents.orgId, big.orgId));
    expect(hist.length).toBeGreaterThan(0);
    expect(JSON.stringify(hist.map((h) => h.metadata)).toLowerCase()).not.toContain(u.email.toLowerCase());
    expect(JSON.stringify(hist.map((h) => h.metadata))).toContain("[deleted user]");
    expect(hist.filter((h) => h.ip === "198.51.100.7")).toEqual([]);
    const inv = await db.select().from(invitations).where(eq(invitations.orgId, big.orgId));
    expect(inv.map((i) => i.email)).toEqual(["deleted-user@deleted.invalid"]);

    // other people and tenants untouched
    expect((await db.select().from(sessions).where(eq(sessions.id, bigSession))).length).toBe(1);
    expect((await db.select().from(memberships).where(eq(memberships.orgId, big.orgId))).map((m) => m.userId)).toEqual([big.userId]);
    expect((await db.select().from(organizations).where(inArray(organizations.id, [big.orgId, bystander.orgId]))).length).toBe(2);
    expect((await listOrg(bystander.orgId)).length).toBe(3);
  });

  it("OAuth-only accounts re-authenticate with a recent sign-in", async () => {
    const me = await makeTenant();
    await db.update(users).set({ passwordHash: null }).where(eq(users.id, me.userId));
    const old = await session(me.userId, me.orgId, new Date(Date.now() - 60 * 60e3));
    const fresh = await session(me.userId, me.orgId);
    await expect(verifyReauth(me.userId, null, null)).rejects.toThrow(DELETE_REAUTH_MESSAGE);
    await expect(verifyReauth(me.userId, null, old)).rejects.toThrow(/fresh sign-in/);
    // someone else's fresh session doesn't count
    const other = await makeTenant();
    await expect(verifyReauth(me.userId, null, await session(other.userId, other.orgId))).rejects.toThrow(/fresh sign-in/);
    expect((await deletionOverview(me, old)).recentSignIn).toBe(false);
    expect((await deletionOverview(me, fresh)).recentSignIn).toBe(true);
    const r = await deleteMyAccount(me, { confirm: "DELETE" }, fresh);
    expect(r.deletedOrgIds).toEqual([me.orgId]);
    expect((await db.select().from(sessions).where(eq(sessions.userId, me.userId))).length).toBe(0);
  });

  it("every role may delete their own account; a viewer just leaves", async () => {
    const owner = await makeTenant({ plan: "business" });
    const viewer = await addUser(owner.orgId, "viewer", { password: true });
    const r = await deleteMyAccount(viewer.ctx, { confirm: "DELETE", password: PW }, null);
    expect(r).toMatchObject({ deletedOrgIds: [], leftOrgIds: [owner.orgId] });
    expect((await db.select().from(organizations).where(eq(organizations.id, owner.orgId))).length).toBe(1);
  });
});

describe("account deletion: Stripe subscription", () => {
  const BILLING = { BILLING_ENABLED: "true", STRIPE_SECRET_KEY: "sk_test_fake_for_tests", STRIPE_WEBHOOK_SECRET: "whsec_fake", STRIPE_PRICE_PRO: "price_pro_m" };
  const withSub = async () => {
    const me = await withPassword(await makeTenant());
    const subId = `sub_${randomUUID().slice(0, 12)}`;
    await db.update(organizations).set({ stripeCustomerId: `cus_${randomUUID().slice(0, 12)}`, stripeSubscriptionId: subId, subscriptionStatus: "active", planSource: "subscription" }).where(eq(organizations.id, me.orgId));
    return { me, subId };
  };

  it("billing off: nothing to call, recorded for manual review, deletion proceeds", async () => {
    const { me, subId } = await withSub();
    const r = await deleteMyAccount(me, { confirm: "DELETE", password: PW }, null);
    expect(r.subscriptions).toEqual([{ orgId: me.orgId, status: "billing_off", subscriptionId: subId }]);
    expect(fetchCalls.filter((u) => u.includes("stripe"))).toEqual([]);
  });

  it("billing on: cancels the subscription immediately; a Stripe failure deletes nothing", async () => {
    for (const [k, v] of Object.entries(BILLING)) vi.stubEnv(k, v);
    try {
      const failing = await withSub();
      vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: { message: "boom", code: "api_error" } }), { status: 500 })));
      await expect(deleteMyAccount(failing.me, { confirm: "DELETE", password: PW }, null)).rejects.toThrow(/nothing was deleted/i);
      expect((await db.select().from(organizations).where(eq(organizations.id, failing.me.orgId))).length).toBe(1);
      expect((await db.select().from(users).where(eq(users.id, failing.me.userId))).length).toBe(1);

      const calls: { url: string; method: string }[] = [];
      vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
        calls.push({ url: String(url), method: init?.method ?? "GET" });
        return new Response(JSON.stringify({ id: "sub", status: "canceled" }), { status: 200 });
      }));
      const ok = await withSub();
      const r = await deleteMyAccount(ok.me, { confirm: "DELETE", password: PW }, null);
      expect(r.subscriptions).toEqual([{ orgId: ok.me.orgId, status: "canceled", subscriptionId: ok.subId }]);
      expect(calls).toContainEqual({ url: `https://api.stripe.com/v1/subscriptions/${ok.subId}`, method: "DELETE" });
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
