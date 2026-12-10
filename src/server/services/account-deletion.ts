import "server-only";
import { and, count, eq, inArray, isNotNull, ne, sql } from "drizzle-orm";
import { z } from "zod";
import { db, type DbOrTx } from "@/server/db";
import { auditEvents, documents, invitations, invoices, memberships, organizations, photos, projects, recordings, sessions, userIdentities, users } from "@/server/db/schema";
import type { OrgContext } from "@/server/context";
import { audit } from "@/server/audit";
import { verifyPassword } from "@/server/auth/crypto";
import { AppError, invalid, notFound } from "@/server/errors";
import { enqueue, kickJobs, registerJob } from "@/server/jobs";
import { orgPrefix, storage } from "@/server/storage";
import { cancelSubscriptionForDeletion, type SubscriptionCancelResult } from "@/server/billing";
import { revokeConnectionsForDeletion } from "@/server/services/integrations";
import { revokeAppleToken } from "@/server/auth/oauth/providers";
import { decryptToken } from "@/server/integrations/crypto";
import { revokeTokenAad } from "@/server/services/identities";
import { companyNameMatches, DELETE_CONFIRM_WORD, DELETE_RECENT_AUTH_MS, isDeleteConfirmation, orgDeletionOutcome, type OrgDeletionOutcome } from "@/lib/account-deletion";
import type { Role } from "@/lib/contracts/domain";

/**
 * In-app account deletion (Apple guideline 5.1.1(v), Google Play account-deletion policy).
 *
 * Account deletion is personal: it acts on the signed-in USER across every company they belong to,
 * so "tenant isolation" here means: only companies where this person is the ONLY member are deleted;
 * companies with other people are only left (membership removed), and their data is never touched
 * beyond removing this person's email / IP from their history. See src/lib/account-deletion.ts for
 * the rules and the wording shown to people.
 *
 * Order of work in deleteMyAccount (anything that can fail runs BEFORE the database delete, so a
 * failure deletes nothing):
 *   1. typed confirmation + re-authentication (password, or a sign-in within 15 minutes when the
 *      account has no password);
 *   2. plan: per company delete / leave / blocked (blocked = only owner with other members: transfer
 *      ownership first, or choose to delete the company too by typing its name);
 *   3. cancel each deleted company's Stripe subscription (no-op while billing is off; Stripe errors stop
 *      everything), revoke integrations (QuickBooks / Google Calendar) and Sign in with Apple tokens;
 *   4. one transaction: re-check the plan under a lock, anonymise retained records in companies being
 *      left, delete the companies (FK cascade removes all their rows), delete the user (cascade removes
 *      sessions on every device, sign-in identities, push devices, calendar feeds, preferences,
 *      memberships), queue `storage.purge_org` per deleted company, write the audit records;
 *   5. after commit the storage job removes every object under org/<id>/ in batches (idempotent,
 *      refuses to run while the organization row still exists).
 */

export const DELETE_REAUTH_MESSAGE =
  "For your security, deleting an account without a password needs a fresh sign-in. Sign out, sign in again with Apple or Google, then come back here within 15 minutes.";

export interface DeletionOrgMember { membershipId: string; name: string; email: string; role: Role }
export interface DeletionOrg {
  orgId: string;
  name: string;
  role: Role;
  memberCount: number;
  ownerCount: number;
  outcome: OrgDeletionOutcome;
  /** For blocked companies: the people ownership could be transferred to. */
  otherMembers: DeletionOrgMember[];
  /** For companies that would be deleted: what goes with them. */
  counts: { projects: number; photos: number; recordings: number; documents: number; invoices: number } | null;
  hasSubscription: boolean;
}

/** Per-company plan for this user. System-level read keyed by the user's own memberships. */
export async function deletionPlan(userId: string, tx: DbOrTx = db): Promise<DeletionOrg[]> {
  const mine = await tx
    .select({ orgId: memberships.orgId, role: memberships.role, name: organizations.name, subId: organizations.stripeSubscriptionId, subStatus: organizations.subscriptionStatus })
    .from(memberships)
    .innerJoin(organizations, eq(organizations.id, memberships.orgId))
    .where(eq(memberships.userId, userId))
    .orderBy(organizations.name);
  if (!mine.length) return [];
  const orgIds = mine.map((m) => m.orgId);
  const stats = await tx
    .select({ orgId: memberships.orgId, members: count(), owners: sql<number>`count(*) filter (where ${memberships.role} = 'owner')::int` })
    .from(memberships)
    .where(inArray(memberships.orgId, orgIds))
    .groupBy(memberships.orgId);
  const byOrg = new Map(stats.map((s) => [s.orgId, s]));
  const out: DeletionOrg[] = [];
  for (const m of mine) {
    const st = byOrg.get(m.orgId);
    const memberCount = Number(st?.members ?? 1);
    const ownerCount = Number(st?.owners ?? 0);
    const outcome = orgDeletionOutcome({ role: m.role, memberCount, ownerCount });
    out.push({
      orgId: m.orgId,
      name: m.name,
      role: m.role as Role,
      memberCount,
      ownerCount,
      outcome,
      otherMembers: outcome === "blocked" ? await otherMembers(m.orgId, userId, tx) : [],
      counts: outcome === "delete_company" ? await orgCounts(m.orgId, tx) : null,
      hasSubscription: !!m.subId && !["canceled", "incomplete_expired"].includes(m.subStatus ?? ""),
    });
  }
  return out;
}

async function otherMembers(orgId: string, userId: string, tx: DbOrTx): Promise<DeletionOrgMember[]> {
  const rows = await tx
    .select({ membershipId: memberships.id, name: users.name, email: users.email, role: memberships.role })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(and(eq(memberships.orgId, orgId), ne(memberships.userId, userId)))
    .orderBy(sql`case ${memberships.role} when 'admin' then 0 when 'member' then 1 when 'field_tech' then 2 else 3 end`, users.name);
  return rows.map((r) => ({ ...r, role: r.role as Role }));
}

async function orgCounts(orgId: string, tx: DbOrTx) {
  const n = async (t: typeof projects | typeof photos | typeof recordings | typeof documents | typeof invoices) =>
    Number((await tx.select({ n: count() }).from(t).where(eq(t.orgId, orgId)))[0]?.n ?? 0);
  return { projects: await n(projects), photos: await n(photos), recordings: await n(recordings), documents: await n(documents), invoices: await n(invoices) };
}

/** Everything the "Delete account" screen needs. */
export async function deletionOverview(ctx: Pick<OrgContext, "userId">, sessionId: string | null | undefined, nowMs = Date.now()) {
  const [u] = await db.select({ email: users.email, name: users.name, passwordHash: users.passwordHash }).from(users).where(eq(users.id, ctx.userId)).limit(1);
  if (!u) throw notFound("User");
  const orgs = await deletionPlan(ctx.userId);
  const identities = await db.select({ provider: userIdentities.provider }).from(userIdentities).where(eq(userIdentities.userId, ctx.userId));
  let recentSignIn = false;
  if (sessionId) {
    const [s] = await db.select({ createdAt: sessions.createdAt }).from(sessions).where(and(eq(sessions.id, sessionId), eq(sessions.userId, ctx.userId))).limit(1);
    recentSignIn = !!s && nowMs - s.createdAt.getTime() <= DELETE_RECENT_AUTH_MS;
  }
  return {
    email: u.email,
    name: u.name,
    hasPassword: !!u.passwordHash,
    providers: [...new Set(identities.map((i) => i.provider))],
    recentSignIn,
    orgs,
    confirmWord: DELETE_CONFIRM_WORD,
  };
}

/* ─────────── Re-authentication ─────────── */

/**
 * Password accounts type their password; accounts without one (Apple / Google only) must be using a
 * session created within DELETE_RECENT_AUTH_MS. Rate limiting lives in the server action.
 */
export async function verifyReauth(userId: string, password: string | null | undefined, sessionId: string | null | undefined, nowMs = Date.now()) {
  const [u] = await db.select({ h: users.passwordHash }).from(users).where(eq(users.id, userId)).limit(1);
  if (!u) throw notFound("User");
  if (u.h) {
    if (!password) throw invalid("Enter your password to confirm it's you.");
    if (!(await verifyPassword(password, u.h))) throw invalid("That password isn't right.");
    return "password" as const;
  }
  if (!sessionId) throw invalid(DELETE_REAUTH_MESSAGE);
  const [s] = await db.select({ createdAt: sessions.createdAt }).from(sessions).where(and(eq(sessions.id, sessionId), eq(sessions.userId, userId))).limit(1);
  if (!s || nowMs - s.createdAt.getTime() > DELETE_RECENT_AUTH_MS) throw invalid(DELETE_REAUTH_MESSAGE);
  return "recent_sign_in" as const;
}

/* ─────────── Transfer ownership (resolves a "blocked" company) ─────────── */

/**
 * Make another member the owner of a company where the caller is the only owner, and step the
 * caller down to admin (a real hand-over). Works on every plan: ownership must always be
 * transferable. The org comes from the caller's own owner membership, never trusted from input.
 */
export async function transferOwnership(ctx: Pick<OrgContext, "userId" | "ip">, input: { orgId: string; membershipId: string }) {
  const d = z.object({ orgId: z.string().uuid(), membershipId: z.string().uuid() }).safeParse(input);
  if (!d.success) throw notFound("Member");
  return db.transaction(async (tx) => {
    const owners = await tx.execute<{ id: string; user_id: string }>(sql`select id, user_id from memberships where org_id = ${d.data.orgId} and role = 'owner' for update`);
    const me = owners.rows.find((r) => r.user_id === ctx.userId);
    if (!me) throw notFound("Company");
    const [target] = await tx.select().from(memberships).where(and(eq(memberships.id, d.data.membershipId), eq(memberships.orgId, d.data.orgId))).limit(1);
    if (!target || target.userId === ctx.userId) throw notFound("Member");
    if (target.role === "owner") throw invalid("That person is already an owner.");
    await tx.update(memberships).set({ role: "owner" }).where(eq(memberships.id, target.id));
    await tx.update(memberships).set({ role: "admin" }).where(eq(memberships.id, me.id));
    const actx = { orgId: d.data.orgId, userId: ctx.userId, ip: ctx.ip ?? null };
    await audit(actx, "team.ownership_transfer", { type: "membership", id: target.id }, { from: ctx.userId, to: target.userId, previousRole: target.role, via: "account_deletion" }, tx);
    return { orgId: d.data.orgId, newOwnerUserId: target.userId };
  });
}

/* ─────────── Delete my account ─────────── */

export const DeleteAccountInput = z.object({
  confirm: z.string().max(40),
  password: z.string().max(200).optional().nullable(),
  /** Blocked companies the person chose to delete as well, each confirmed by typing its name. */
  deleteCompanies: z.array(z.object({ orgId: z.string().uuid(), confirmName: z.string().max(200) })).max(50).default([]),
});

export interface AccountDeletionResult {
  deletedOrgIds: string[];
  leftOrgIds: string[];
  subscriptions: (SubscriptionCancelResult & { orgId: string })[];
  integrations: { cleared: number; revoked: number };
  appleRevoked: number;
}

function resolvePlan(plan: DeletionOrg[], choices: { orgId: string; confirmName: string }[]) {
  const chosen = new Map(choices.map((c) => [c.orgId, c.confirmName]));
  const blocked: string[] = [];
  const deleteOrgs: DeletionOrg[] = [];
  const leaveOrgs: DeletionOrg[] = [];
  for (const o of plan) {
    if (o.outcome === "delete_company") deleteOrgs.push(o);
    else if (o.outcome === "leave") leaveOrgs.push(o);
    else if (chosen.has(o.orgId)) {
      if (!companyNameMatches(chosen.get(o.orgId), o.name)) throw invalid(`Type the company name “${o.name}” exactly to delete it.`);
      deleteOrgs.push(o);
    } else blocked.push(o.name);
  }
  if (blocked.length)
    throw invalid(`You're the only owner of ${blocked.map((b) => `“${b}”`).join(", ")}, which has other members. Make someone else the owner, or choose to delete the company too.`);
  return { deleteOrgs, leaveOrgs };
}

/** Case-insensitive regex for a literal string (used to scrub an email address from JSON text). */
const literalRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export async function deleteMyAccount(
  ctx: Pick<OrgContext, "userId" | "ip">,
  rawInput: z.input<typeof DeleteAccountInput>,
  sessionId: string | null | undefined,
  nowMs = Date.now(),
): Promise<AccountDeletionResult> {
  const input = DeleteAccountInput.parse(rawInput);
  if (!isDeleteConfirmation(input.confirm)) throw invalid(`Type ${DELETE_CONFIRM_WORD} to confirm.`);
  const reauth = await verifyReauth(ctx.userId, input.password, sessionId, nowMs);

  const [me] = await db.select({ email: users.email }).from(users).where(eq(users.id, ctx.userId)).limit(1);
  if (!me) throw notFound("User");
  const plan = await deletionPlan(ctx.userId);
  const { deleteOrgs } = resolvePlan(plan, input.deleteCompanies);
  const deleteOrgIds = deleteOrgs.map((o) => o.orgId);

  // 3. External side effects (a Stripe failure stops here, before anything is deleted).
  const subscriptions: AccountDeletionResult["subscriptions"] = [];
  for (const o of deleteOrgs) subscriptions.push({ orgId: o.orgId, ...(await cancelSubscriptionForDeletion(o.orgId)) });
  const integrations = await revokeConnectionsForDeletion({ userId: ctx.userId, deleteOrgIds });
  let appleRevoked = 0;
  const apple = await db.select().from(userIdentities).where(and(eq(userIdentities.userId, ctx.userId), isNotNull(userIdentities.revokeTokenEnc)));
  for (const i of apple) {
    try {
      if (await revokeAppleToken(decryptToken(i.revokeTokenEnc!, revokeTokenAad(i.provider, i.subject)))) appleRevoked++;
    } catch {
      /* undecryptable (key rotated away): nothing to revoke */
    }
  }

  // 4. Database, all or nothing.
  const result = await db.transaction(async (tx) => {
    await tx.select({ id: users.id }).from(users).where(eq(users.id, ctx.userId)).for("update");
    // Lock the memberships of every involved company so nobody joins / leaves while we decide.
    const involved = plan.map((o) => o.orgId);
    if (involved.length) await tx.select({ id: memberships.id }).from(memberships).where(inArray(memberships.orgId, involved)).for("update");
    const again = resolvePlan(await deletionPlan(ctx.userId, tx), input.deleteCompanies);
    const againIds = again.deleteOrgs.map((o) => o.orgId).sort();
    if (againIds.join() !== [...deleteOrgIds].sort().join())
      throw new AppError("conflict", "Your companies changed while you were deleting your account (someone joined or left). Review the summary and try again.");
    const leftOrgIds = again.leaveOrgs.map((o) => o.orgId);

    if (leftOrgIds.length) {
      // Companies keep their history, but not this person's email address or IP addresses.
      const emailRe = literalRegex(me.email);
      await tx
        .update(auditEvents)
        .set({ metadata: sql`regexp_replace(${auditEvents.metadata}::text, ${emailRe}, '[deleted user]', 'gi')::jsonb` })
        .where(and(inArray(auditEvents.orgId, leftOrgIds), isNotNull(auditEvents.metadata), sql`${auditEvents.metadata}::text ~* ${emailRe}`));
      await tx.update(auditEvents).set({ ip: null }).where(and(eq(auditEvents.userId, ctx.userId), inArray(auditEvents.orgId, leftOrgIds)));
      await tx
        .update(invitations)
        .set({ email: "deleted-user@deleted.invalid" })
        .where(and(inArray(invitations.orgId, leftOrgIds), sql`(${invitations.acceptedBy} = ${ctx.userId} or lower(${invitations.email}) = ${me.email.toLowerCase()})`, isNotNull(invitations.acceptedAt)));
    }

    if (deleteOrgIds.length) await tx.delete(organizations).where(inArray(organizations.id, deleteOrgIds));
    // FK cascades: sessions (every device), user_identities, push_devices, calendar_feeds,
    // notification_preferences, notifications, memberships, project_members, schedule assignees,
    // password resets, per-person integration connections. created_by-style references become null.
    await tx.delete(users).where(eq(users.id, ctx.userId));

    for (const orgId of deleteOrgIds) await enqueue("storage.purge_org", { orgId }, undefined, undefined, { tx, maxAttempts: 10 });

    const counts = Object.fromEntries(deleteOrgs.map((o) => [o.orgId, o.counts]));
    await audit(
      { orgId: null as unknown as string, userId: null as unknown as string, ip: ctx.ip ?? null },
      "account.delete",
      { type: "user", id: ctx.userId },
      { deletedOrgIds: deleteOrgIds, leftOrgIds, reauth, subscriptions, integrations, appleRevoked, counts },
      tx,
    );
    for (const orgId of leftOrgIds) {
      const role = plan.find((o) => o.orgId === orgId)?.role;
      await audit({ orgId, userId: null as unknown as string, ip: null }, "team.member_account_deleted", { type: "user", id: ctx.userId }, { role }, tx);
    }
    return { leftOrgIds };
  });

  kickJobs(3);
  return { deletedOrgIds: deleteOrgIds, leftOrgIds: result.leftOrgIds, subscriptions, integrations, appleRevoked };
}

/* ─────────── Storage purge job ─────────── */

export const PURGE_BATCH = 200;
export const PURGE_BATCHES_PER_RUN = 10;

/**
 * Deletes every stored object of a deleted organization (photos, audio, PDFs, signatures, logos,
 * exports: all under org/<id>/), in batches. Idempotent: re-running after a crash simply continues.
 * Refuses to touch anything while the organization still exists. Requeues itself when one run
 * doesn't finish (very large companies).
 */
export async function purgeOrgStorage(payload: Record<string, unknown>): Promise<{ deleted: number; done: boolean; skipped?: "org_exists" }> {
  const orgId = String(payload.orgId ?? "");
  const prefix = orgPrefix(orgId); // validates the id
  const [still] = await db.select({ id: organizations.id }).from(organizations).where(eq(organizations.id, orgId)).limit(1);
  if (still) {
    console.error(`[account-deletion] refusing to purge storage of org ${orgId}: it still exists`);
    return { deleted: 0, done: true, skipped: "org_exists" };
  }
  const s = storage();
  let deleted = 0;
  for (let i = 0; i < PURGE_BATCHES_PER_RUN; i++) {
    const keys = (await s.list(prefix, PURGE_BATCH)).filter((k) => k.startsWith(prefix));
    if (!keys.length) {
      await s.removeEmptyPrefix?.(prefix);
      return { deleted, done: true };
    }
    await s.deleteMany(keys);
    deleted += keys.length;
  }
  await enqueue("storage.purge_org", { orgId }, undefined, undefined, { maxAttempts: 10 });
  return { deleted, done: false };
}

registerJob("storage.purge_org", async (p) => {
  await purgeOrgStorage(p);
});
