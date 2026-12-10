import "server-only";
import { and, asc, count, desc, eq, gt, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/server/db";
import { calendarFeeds, invitations, memberships, organizations, projectMembers, pushDevices, scheduleEventAssignees, sessions, users } from "@/server/db/schema";
import type { DbOrTx } from "@/server/db";
import type { OrgContext } from "@/server/context";
import { assertRole } from "@/server/context";
import { audit } from "@/server/audit";
import { AppError, forbidden, invalid, limitReached } from "@/server/errors";
import { hashPassword, randomToken, sha256 } from "@/server/auth/crypto";
import { effectivePlanFor } from "@/server/billing";
import { env } from "@/server/env";
import { inOrg, owned } from "@/server/tenancy";
import { planFor } from "@/lib/plans";
import { ROLES, ROLE_RANK, isRole, type Role } from "@/lib/contracts/domain";
import { ROLE_META } from "@/lib/contracts/domain";
import { membersWith, notify } from "./notifications";
import { offboardCalendarUser } from "@/server/integrations/google/sync";

/**
 * Team management. Rules:
 *  - Managing members requires admin+ AND a plan with `features.permissions`.
 *  - Only owners can grant/revoke the owner role or modify another owner.
 *  - An organization always keeps at least one owner.
 *  - Member count never exceeds plan.members.
 *  - Existing users can be added directly; anyone else gets an invite link (see Invitations below).
 *  - Removing someone deletes their project and schedule assignments, ends their sessions in this
 *    org, revokes their calendar feeds, disables their push devices and disconnects their Google
 *    Calendar for this org (after deleting the copies synced there, via the gcal "offboard" job).
 */
export async function listMembers(ctx: OrgContext) {
  return db
    .select({ id: memberships.id, userId: users.id, name: users.name, email: users.email, role: memberships.role, createdAt: memberships.createdAt })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(inOrg(ctx, memberships))
    .orderBy(sql`case ${memberships.role} when 'owner' then 0 when 'admin' then 1 when 'member' then 2 when 'field_tech' then 3 else 4 end`, asc(users.name));
}

export function canManageTeam(ctx: OrgContext) {
  return ROLE_RANK[ctx.role] >= ROLE_RANK.admin && planFor(ctx.plan).features.permissions;
}

/** Remove members, revoke invites, demote: admin+ on any plan (see assertCanManage). */
export function canTidyTeam(ctx: OrgContext) {
  return ROLE_RANK[ctx.role] >= ROLE_RANK.admin;
}

/**
 * Serializes every seat-consuming write for one org (add, invite create/resend/revive, accept) on
 * the organizations row, so concurrent requests can't each see a free seat and exceed the plan.
 */
async function lockOrgSeats(tx: DbOrTx, orgId: string) {
  await tx.execute(sql`select id from organizations where id = ${orgId} for update`);
}

/**
 * Growing or elevating the team (add, invite, resend, promote) needs admin+ AND a plan with
 * `features.permissions`. Shrinking it (remove, revoke an invite, demote) needs only admin+, so an
 * org that downgraded can still tidy up its team.
 */
function assertCanManage(ctx: OrgContext, op: "grow" | "shrink" = "grow") {
  assertRole(ctx, "admin");
  if (op === "shrink") return;
  if (!planFor(ctx.plan).features.permissions) throw forbidden(`Team roles and permissions aren't included in the ${planFor(ctx.plan).name} plan.`);
}

async function ownerCount(ctx: OrgContext) {
  const [r] = await db.select({ n: count() }).from(memberships).where(inOrg(ctx, memberships, eq(memberships.role, "owner")));
  return r.n;
}

const RoleSchema = z.enum(ROLES);
function assertMayGrant(ctx: OrgContext, role: Role) {
  if (role === "owner" && ctx.role !== "owner") throw forbidden("Only an owner can grant the owner role");
}

export async function addMember(ctx: OrgContext, input: { email: string; role: string }) {
  assertCanManage(ctx);
  const email = z.string().trim().toLowerCase().email("Enter a valid email").parse(input.email);
  const role = RoleSchema.parse(input.role);
  assertMayGrant(ctx, role);
  const plan = planFor(ctx.plan);
  const [u] = await db.select({ id: users.id, name: users.name }).from(users).where(sql`lower(${users.email}) = ${email}`).limit(1);
  if (!u) throw invalid("No PAPORWERK Scope account uses that email. Ask them to register first, then add them here.");
  return db.transaction(async (tx) => {
    await lockOrgSeats(tx, ctx.orgId);
    const current = await tx.execute<{ user_id: string }>(sql`select user_id from memberships where org_id = ${ctx.orgId} for update`);
    if (current.rows.some((r) => r.user_id === u.id)) throw new AppError("conflict", "That person is already on your team");
    if (current.rows.length + (await pendingInviteCount(ctx.orgId, tx)) >= plan.members) throw seatLimit(plan.name, plan.members);
    const [m] = await tx.insert(memberships).values({ orgId: ctx.orgId, userId: u.id, role }).returning();
    await audit(ctx, "team.add", { type: "membership", id: m.id }, { userId: u.id, role }, tx);
    return m;
  });
}

export async function changeMemberRole(ctx: OrgContext, membershipId: string, roleInput: string) {
  assertRole(ctx, "admin");
  const role = RoleSchema.parse(roleInput);
  const m = await owned(ctx, memberships, membershipId, "Member");
  if (m.role === role) return m;
  // Demoting (to a lower-ranked role) works on any plan; promotions and lateral moves need the plan feature.
  const demote = isRole(m.role) && ROLE_RANK[role] < ROLE_RANK[m.role];
  assertCanManage(ctx, demote ? "shrink" : "grow");
  assertMayGrant(ctx, role);
  if (m.role === "owner" && ctx.role !== "owner") throw forbidden("Only an owner can change another owner's role");
  return db.transaction(async (tx) => {
    if (m.role === "owner") {
      // Lock the org's owner rows so two concurrent demotions can't remove the last owner.
      const owners = await tx.execute(sql`select id from memberships where org_id = ${ctx.orgId} and role = 'owner' for update`);
      if (owners.rows.length <= 1) throw invalid("An organization needs at least one owner. Make someone else an owner first.");
    }
    const [u] = await tx.update(memberships).set({ role }).where(and(eq(memberships.id, m.id), eq(memberships.orgId, ctx.orgId))).returning();
    await audit(ctx, "team.role_change", { type: "membership", id: m.id }, { userId: m.userId, from: m.role, to: role }, tx);
    return u;
  });
}

export async function removeMember(ctx: OrgContext, membershipId: string) {
  assertCanManage(ctx, "shrink");
  const m = await owned(ctx, memberships, membershipId, "Member");
  if (m.role === "owner" && ctx.role !== "owner") throw forbidden("Only an owner can remove another owner");
  const after = await db.transaction(async (tx) => {
    if (m.role === "owner") {
      const owners = await tx.execute(sql`select id from memberships where org_id = ${ctx.orgId} and role = 'owner' for update`);
      if (owners.rows.length <= 1) throw invalid("You can't remove the last owner of the organization.");
    }
    await tx.delete(memberships).where(and(eq(memberships.id, m.id), eq(memberships.orgId, ctx.orgId)));
    await tx.delete(projectMembers).where(and(eq(projectMembers.userId, m.userId), eq(projectMembers.orgId, ctx.orgId)));
    // Google copies are queued for deletion (and the connection revoked) BEFORE the assignee rows go.
    const gcal = await offboardCalendarUser(ctx.orgId, m.userId, tx);
    const unassigned = await tx
      .delete(scheduleEventAssignees)
      .where(and(eq(scheduleEventAssignees.userId, m.userId), eq(scheduleEventAssignees.orgId, ctx.orgId)))
      .returning({ id: scheduleEventAssignees.id });
    const now = new Date();
    const feeds = await tx
      .update(calendarFeeds)
      .set({ revokedAt: now })
      .where(and(eq(calendarFeeds.userId, m.userId), eq(calendarFeeds.orgId, ctx.orgId), isNull(calendarFeeds.revokedAt)))
      .returning({ id: calendarFeeds.id });
    const devices = await tx
      .update(pushDevices)
      .set({ disabledAt: now, disabledReason: "removed", updatedAt: now })
      .where(and(eq(pushDevices.userId, m.userId), eq(pushDevices.orgId, ctx.orgId), isNull(pushDevices.disabledAt)))
      .returning({ id: pushDevices.id });
    // End their sessions in this organization immediately.
    await tx.delete(sessions).where(and(eq(sessions.userId, m.userId), eq(sessions.orgId, ctx.orgId)));
    await audit(
      ctx,
      "team.remove",
      { type: "membership", id: m.id },
      { userId: m.userId, role: m.role, scheduleUnassigned: unassigned.length, feedsRevoked: feeds.length, pushDisabled: devices.length, calendarOffboard: gcal.queued ? { googleDeletes: gcal.deletes } : null },
      tx,
    );
    return gcal.after;
  });
  await after().catch((e) => console.error("[team] calendar offboarding failed", e));
}

export async function teamOverview(ctx: OrgContext) {
  const plan = planFor(ctx.plan);
  const [members, owners, invites] = await Promise.all([listMembers(ctx), ownerCount(ctx), canTidyTeam(ctx) ? listInvitations(ctx) : Promise.resolve([])]);
  return { members, owners, invites, limit: plan.members, canManage: canManageTeam(ctx), canTidy: canTidyTeam(ctx), planName: plan.name };
}

/* ───────────────────────────── Invitations ───────────────────────────── */

export const INVITE_TTL_DAYS = 7;
const seatLimit = (planName: string, n: number) =>
  limitReached(`The ${planName} plan includes ${n} team member${n === 1 ? "" : "s"}. Pending invitations hold a seat until they're accepted, revoked or expire.`);
export const inviteUrl = (token: string) => `${env().APP_URL.replace(/\/$/, "")}/invite/${token}`;

const pendingWhere = (orgId: string) =>
  and(eq(invitations.orgId, orgId), isNull(invitations.acceptedAt), isNull(invitations.revokedAt), gt(invitations.expiresAt, new Date()));

async function pendingInviteCount(orgId: string, tx: DbOrTx = db) {
  const [r] = await tx.select({ n: count() }).from(invitations).where(pendingWhere(orgId));
  return r.n;
}

export async function listInvitations(ctx: OrgContext) {
  assertCanManage(ctx, "shrink");
  return db
    .select({ id: invitations.id, email: invitations.email, role: invitations.role, expiresAt: invitations.expiresAt, lastSentAt: invitations.lastSentAt, invitedByName: users.name })
    .from(invitations)
    .leftJoin(users, eq(users.id, invitations.invitedBy))
    .where(pendingWhere(ctx.orgId))
    .orderBy(desc(invitations.createdAt));
}

const InviteRole = z.enum(ROLES).refine((r) => r !== "owner", "Invite as Admin, then make them an owner after they join.");

/** Creates an invite and returns the one-time link (the raw token is never stored). */
export async function createInvitation(ctx: OrgContext, input: { email: string; role: string }) {
  assertCanManage(ctx);
  const email = z.string().trim().toLowerCase().email("Enter a valid email").max(200).parse(input.email);
  const role = InviteRole.parse(input.role);
  const plan = planFor(ctx.plan);
  const token = randomToken();
  return db.transaction(async (tx) => {
    await lockOrgSeats(tx, ctx.orgId);
    const current = await tx.execute<{ email: string }>(sql`select u.email from memberships m join users u on u.id = m.user_id where m.org_id = ${ctx.orgId} for update of m`);
    if (current.rows.some((r) => r.email.toLowerCase() === email)) throw new AppError("conflict", "That person is already on your team");
    const [dupe] = await tx.select({ id: invitations.id }).from(invitations).where(and(pendingWhere(ctx.orgId), sql`lower(${invitations.email}) = ${email}`)).limit(1);
    if (dupe) throw new AppError("conflict", "There's already a pending invite for that email. Use “New link” on it, or revoke it first.");
    if (current.rows.length + (await pendingInviteCount(ctx.orgId, tx)) >= plan.members) throw seatLimit(plan.name, plan.members);
    const [inv] = await tx
      .insert(invitations)
      .values({ orgId: ctx.orgId, email, role, tokenHash: sha256(token), invitedBy: ctx.userId, expiresAt: new Date(Date.now() + INVITE_TTL_DAYS * 864e5) })
      .returning();
    await audit(ctx, "team.invite", { type: "invitation", id: inv.id }, { email, role }, tx);
    return { id: inv.id, email, role, expiresAt: inv.expiresAt, url: inviteUrl(token) };
  });
}

/** "Resend": issues a fresh link (the old one stops working) and restarts the 7-day clock. */
export async function resendInvitation(ctx: OrgContext, invitationId: string) {
  assertCanManage(ctx);
  const inv = await owned(ctx, invitations, invitationId, "Invitation");
  if (inv.acceptedAt) throw invalid("That invitation was already accepted.");
  if (inv.revokedAt) throw invalid("That invitation was revoked. Send a new one instead.");
  const token = randomToken();
  return db.transaction(async (tx) => {
    await lockOrgSeats(tx, ctx.orgId);
    // Re-read under the lock: an expired invite no longer holds a seat, so re-check before reviving it.
    const [cur] = await tx.select().from(invitations).where(and(eq(invitations.id, inv.id), eq(invitations.orgId, ctx.orgId))).limit(1);
    if (!cur || cur.acceptedAt || cur.revokedAt) throw invalid("That invitation can't be resent any more.");
    if (cur.expiresAt <= new Date()) {
      const plan = planFor(ctx.plan);
      const [m] = await tx.select({ n: count() }).from(memberships).where(eq(memberships.orgId, ctx.orgId));
      if (m.n + (await pendingInviteCount(ctx.orgId, tx)) >= plan.members) throw seatLimit(plan.name, plan.members);
    }
    const [u] = await tx
      .update(invitations)
      .set({ tokenHash: sha256(token), expiresAt: new Date(Date.now() + INVITE_TTL_DAYS * 864e5), lastSentAt: new Date() })
      .where(and(eq(invitations.id, inv.id), eq(invitations.orgId, ctx.orgId), isNull(invitations.acceptedAt), isNull(invitations.revokedAt)))
      .returning();
    if (!u) throw invalid("That invitation can't be resent any more.");
    await audit(ctx, "team.invite_resend", { type: "invitation", id: inv.id }, { email: inv.email }, tx);
    return { id: u.id, email: u.email, role: u.role, expiresAt: u.expiresAt, url: inviteUrl(token) };
  });
}

export async function revokeInvitation(ctx: OrgContext, invitationId: string) {
  assertCanManage(ctx, "shrink");
  const inv = await owned(ctx, invitations, invitationId, "Invitation");
  if (inv.acceptedAt) throw invalid("That invitation was already accepted. Remove the member instead.");
  if (inv.revokedAt) return;
  await db.update(invitations).set({ revokedAt: new Date() }).where(and(eq(invitations.id, inv.id), eq(invitations.orgId, ctx.orgId)));
  await audit(ctx, "team.invite_revoke", { type: "invitation", id: inv.id }, { email: inv.email });
}

export type InviteStatus = "valid" | "expired" | "revoked" | "used" | "invalid";
export interface InvitePreview { status: InviteStatus; orgName?: string; role?: Role; email?: string; inviterName?: string | null; expiresAt?: Date; daysLeft?: number; hasAccount?: boolean }

const statusOf = (inv: typeof invitations.$inferSelect, now = new Date()): InviteStatus =>
  inv.acceptedAt ? "used" : inv.revokedAt ? "revoked" : inv.expiresAt <= now ? "expired" : "valid";

/** Public (no session): what an invite link points to. Reveals nothing for unknown tokens. */
export async function previewInvitation(token: string): Promise<InvitePreview> {
  if (typeof token !== "string" || token.length < 20 || token.length > 100) return { status: "invalid" };
  const [r] = await db
    .select({ inv: invitations, orgName: organizations.name, inviterName: users.name })
    .from(invitations)
    .innerJoin(organizations, eq(organizations.id, invitations.orgId))
    .leftJoin(users, eq(users.id, invitations.invitedBy))
    .where(eq(invitations.tokenHash, sha256(token)))
    .limit(1);
  if (!r) return { status: "invalid" };
  const status = statusOf(r.inv);
  if (status !== "valid") return { status, orgName: r.orgName };
  const [acct] = await db.select({ id: users.id }).from(users).where(sql`lower(${users.email}) = ${r.inv.email.toLowerCase()}`).limit(1);
  return { status, orgName: r.orgName, role: r.inv.role as Role, email: r.inv.email, inviterName: r.inviterName, expiresAt: r.inv.expiresAt, daysLeft: Math.max(1, Math.ceil((r.inv.expiresAt.getTime() - Date.now()) / 864e5)), hasAccount: !!acct };
}

const INVITE_ERRORS: Record<Exclude<InviteStatus, "valid">, string> = {
  invalid: "This invitation link isn't valid. Ask your team admin for a new one.",
  expired: "This invitation has expired. Ask your team admin to send a new link.",
  revoked: "This invitation was revoked. Ask your team admin for a new one.",
  used: "This invitation was already used. Ask your team admin for a new one if you still need access.",
};

export const EMAIL_MISMATCH_MESSAGE = (invited: string, account: string) =>
  `This invitation was sent to ${invited}, but you're signed in as ${account}. Confirm that you want to add it to the account you're signed in with.`;

/**
 * Consumes the invite (row-locked: single use) and creates the membership, respecting seats.
 * When the account's email differs from the invited address, the caller must have confirmed it
 * explicitly (`confirmEmailMismatch`); the mismatch is recorded in the audit event either way.
 */
async function consumeInvite(tx: DbOrTx, token: string, userId: string, ip: string | null, opts: { confirmEmailMismatch?: boolean } = {}) {
  if (typeof token !== "string" || token.length < 20 || token.length > 100) throw invalid(INVITE_ERRORS.invalid);
  const [found] = await tx.select({ id: invitations.id, orgId: invitations.orgId }).from(invitations).where(eq(invitations.tokenHash, sha256(token))).limit(1);
  if (!found) throw invalid(INVITE_ERRORS.invalid);
  // Same lock order as add/invite/resend (organizations row, then the invitation row): seats can't
  // be over-committed and the invite stays single-use under concurrency.
  await lockOrgSeats(tx, found.orgId);
  await tx.execute(sql`select id from invitations where id = ${found.id} for update`);
  const [inv] = await tx.select().from(invitations).where(eq(invitations.id, found.id)).limit(1);
  if (!inv || inv.tokenHash !== sha256(token)) throw invalid(INVITE_ERRORS.invalid);
  const status = statusOf(inv);
  if (status !== "valid") throw invalid(INVITE_ERRORS[status]);
  const [org] = await tx.select().from(organizations).where(eq(organizations.id, inv.orgId)).limit(1);
  if (!org) throw invalid(INVITE_ERRORS.invalid);
  const plan = planFor(effectivePlanFor(org));
  if (!plan.features.permissions) throw forbidden(`${org.name} is on a plan without team access right now. Ask them to check their plan.`);
  const current = await tx.execute<{ user_id: string }>(sql`select user_id from memberships where org_id = ${inv.orgId} for update`);
  if (current.rows.some((r) => r.user_id === userId)) throw new AppError("conflict", `You're already a member of ${org.name}.`);
  // This invite's own seat is already counted as pending; the hard cap is members < plan seats.
  if (current.rows.length >= plan.members) throw seatLimit(plan.name, plan.members);
  const [acct] = await tx.select({ email: users.email }).from(users).where(eq(users.id, userId)).limit(1);
  const emailMismatch = !!acct && acct.email.toLowerCase() !== inv.email.toLowerCase();
  if (emailMismatch && !opts.confirmEmailMismatch) throw new AppError("invalid", EMAIL_MISMATCH_MESSAGE(inv.email, acct.email));
  const role = isRole(inv.role) && inv.role !== "owner" ? inv.role : "viewer";
  const [m] = await tx.insert(memberships).values({ orgId: inv.orgId, userId, role }).returning();
  await tx.update(invitations).set({ acceptedAt: new Date(), acceptedBy: userId }).where(eq(invitations.id, inv.id));
  // Land in the team they just joined on their next sign-in.
  await tx.update(users).set({ lastOrgId: inv.orgId }).where(eq(users.id, userId));
  await audit(
    { orgId: inv.orgId, userId, ip },
    "team.invite_accept",
    { type: "membership", id: m.id },
    { invitationId: inv.id, role, invitedEmail: inv.email, ...(emailMismatch ? { emailMismatch: true, accountEmail: acct.email } : {}) },
    tx,
  );
  return { orgId: inv.orgId, role, membershipId: m.id, invitedBy: inv.invitedBy };
}

/** "<name> joined the team": the person who invited them + owners/admins. Never throws. */
async function notifyInviteAccepted(r: { orgId: string; role: Role; invitedBy: string | null; membershipId: string }, userId: string) {
  try {
    const [u] = await db.select({ name: users.name, email: users.email }).from(users).where(eq(users.id, userId)).limit(1);
    const admins = await membersWith(r.orgId, "team.manage");
    await notify({ orgId: r.orgId, userId }, [...new Set([...(r.invitedBy ? [r.invitedBy] : []), ...admins])], {
      kind: "team.joined",
      title: `${u?.name || u?.email || "Someone"} joined the team`,
      body: `Accepted your invitation as ${ROLE_META[r.role]?.label ?? r.role}.`,
      link: "/app/more/team",
      entity: { type: "user", id: userId },
      dedupeKey: `team.joined:${r.membershipId}`,
    }, { skipActor: true });
  } catch (e) {
    console.error("[team] join notification failed", e);
  }
}

/** A signed-in user (any account, incl. Apple/Google) accepts an invite. */
export async function acceptInvitation(token: string, userId: string, ip: string | null = null, opts: { confirmEmailMismatch?: boolean } = {}) {
  const r = await db.transaction((tx) => consumeInvite(tx, token, userId, ip, opts));
  await notifyInviteAccepted(r, userId);
  return r;
}

/**
 * Creates a brand-new user WITHOUT an organization of their own and consumes the invite in the same
 * transaction (seat limit respected). Any failure (invalid/used/expired invite, seats full, email
 * taken) rolls everything back, so no orphan user or empty company is ever left behind. A valid
 * invite is the permission to create the account, so this works even when REGISTRATION_OPEN=false.
 */
export async function createUserFromInvitation(
  token: string,
  d: { email: string; name: string; passwordHash: string | null; emailVerified: boolean; via: string },
  ip: string | null,
  afterCreate?: (tx: DbOrTx, userId: string) => Promise<void>,
) {
  const res = await db.transaction(async (tx) => {
    const email = d.email.trim().toLowerCase();
    const [existing] = await tx.select({ id: users.id }).from(users).where(sql`lower(${users.email}) = ${email}`).limit(1);
    if (existing) throw new AppError("conflict", "An account with this email already exists. Sign in to accept the invitation.");
    const [u] = await tx.insert(users).values({ email, name: d.name, passwordHash: d.passwordHash, emailVerifiedAt: d.emailVerified ? new Date() : null }).returning();
    // The person chose to sign up from this invite link, so a different (e.g. Apple relay) address is intended.
    const r = await consumeInvite(tx, token, u.id, ip, { confirmEmailMismatch: true });
    if (afterCreate) await afterCreate(tx, u.id);
    await audit({ orgId: r.orgId, userId: u.id, ip }, "account.register", { type: "user", id: u.id }, { via: d.via }, tx);
    return { userId: u.id, orgId: r.orgId, role: r.role, invitedBy: r.invitedBy, membershipId: r.membershipId };
  });
  await notifyInviteAccepted(res, res.userId);
  return { userId: res.userId, orgId: res.orgId, role: res.role };
}

export const InviteSignupInput = z.object({
  name: z.string().trim().min(1, "Name is required").max(120),
  password: z.string().min(10, "Use at least 10 characters").max(200),
});

/**
 * No account yet: creates the user and the membership in one transaction. The email is ALWAYS the
 * invited address (never taken from the form) and stays unverified: invite links are visible to the
 * admin who made them, so the admin must not be able to mint a "verified" account for any address.
 */
export async function acceptInvitationWithNewAccount(token: string, input: z.input<typeof InviteSignupInput>, ip: string | null = null) {
  const d = InviteSignupInput.parse(input);
  const preview = await previewInvitation(token);
  if (preview.status !== "valid") throw invalid(INVITE_ERRORS[preview.status]);
  const passwordHash = await hashPassword(d.password);
  const r = await createUserFromInvitation(token, { email: preview.email!, name: d.name, passwordHash, emailVerified: false, via: "invitation" }, ip);
  return { userId: r.userId, orgId: r.orgId };
}
