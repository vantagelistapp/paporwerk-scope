import { describe, it, expect, afterEach } from "vitest";
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { makeTenant } from "../helpers/ctx";
import { db } from "@/server/db";
import { auditEvents, customers, documents, invitations, properties, measurements, memberships, passwordResets, scopeItems, sessions, userIdentities, users } from "@/server/db/schema";
import { asCapture, type OrgContext } from "@/server/context";
import type { Role } from "@/lib/contracts/domain";
import { hashPassword, sha256 } from "@/server/auth/crypto";
import { authenticate, primaryOrgId } from "@/server/services/accounts";
import { resolveOAuthSignIn } from "@/server/services/identities";
import {
  acceptInvitation, acceptInvitationWithNewAccount, addMember, changeMemberRole, createInvitation, listInvitations, listMembers, removeMember,
  resendInvitation, revokeInvitation,
} from "@/server/services/team";
import {
  activeResetCount, createMemberResetLink, previewResetToken, requestPasswordReset, resetPassword, setResetEmailSender,
} from "@/server/services/password-reset";
import { createProject, getProjectSummary, homeStats } from "@/server/services/projects";
import { setProjectCrew } from "@/server/services/project-crew";
import { applyMeasurementToItem, captureQueuedMeasurement, deleteMeasurement } from "@/server/services/measurements";
import { saveRecording, deleteRecording } from "@/server/services/recordings";
import { captureTypedNote, deleteTranscript, editTranscript, listCaptureFeed, provideRecordingText } from "@/server/services/transcripts";
import type { OAuthProfile } from "@/server/auth/oauth/providers";

const tag = () => randomUUID().slice(0, 8);
async function joinAs(owner: OrgContext, role: Role, plan = owner.plan): Promise<OrgContext & { membershipId: string; email: string }> {
  const email = `r-${tag()}@example.test`;
  const [u] = await db.insert(users).values({ email, name: `${role} ${tag()}`, passwordHash: "x" }).returning();
  const [m] = await db.insert(memberships).values({ orgId: owner.orgId, userId: u.id, role }).returning();
  return { orgId: owner.orgId, userId: u.id, role, plan, membershipId: m.id, email };
}
const tokenOf = (url: string) => url.split("/").pop()!;
const actionsFor = async (orgId: string, action: string) => db.select().from(auditEvents).where(and(eq(auditEvents.orgId, orgId), eq(auditEvents.action, action)));

describe("1. plan downgrade still lets admins shrink the team", () => {
  it("remove, revoke invite and demote work without features.permissions; add, invite, promote don't", async () => {
    const owner = await makeTenant({ plan: "business" });
    const est = await joinAs(owner, "member");
    const admin = await joinAs(owner, "admin");
    const inv = await createInvitation(owner, { email: `p-${tag()}@example.test`, role: "viewer" });
    // Downgrade to Pro (no team permissions)
    const pro = { ...owner, plan: "pro" as const };
    const adminPro = { ...admin, plan: "pro" as const };
    await expect(addMember(pro, { email: (await joinAs(await makeTenant(), "viewer")).email, role: "viewer" })).rejects.toThrow(/plan/i);
    await expect(createInvitation(pro, { email: "x@example.test", role: "viewer" })).rejects.toThrow(/plan/i);
    await expect(resendInvitation(pro, inv.id)).rejects.toThrow(/plan/i);
    await expect(changeMemberRole(pro, est.membershipId, "admin")).rejects.toThrow(/plan/i);
    // shrinking is allowed
    expect((await listInvitations(adminPro)).map((i) => i.id)).toContain(inv.id);
    await revokeInvitation(adminPro, inv.id);
    expect((await changeMemberRole(adminPro, est.membershipId, "field_tech")).role).toBe("field_tech");
    await removeMember(adminPro, est.membershipId);
    expect((await listMembers(pro)).some((m) => m.userId === est.userId)).toBe(false);
    // still admin+ only
    const viewer = await joinAs(owner, "viewer", "pro");
    await expect(removeMember(viewer, admin.membershipId)).rejects.toThrow(/permission/i);
  });
});

describe("7. seat limit under concurrency", () => {
  it("concurrent adds, invites and accepts never exceed the plan's seats", async () => {
    const owner = await makeTenant({ plan: "business" }); // 10 seats, owner holds 1
    for (let i = 0; i < 6; i++) await joinAs(owner, "viewer"); // 7 used
    const people = await Promise.all([0, 1, 2, 3].map(async () => (await joinAs(await makeTenant(), "viewer")).email));
    const invites = [0, 1, 2, 3].map(() => `c-${tag()}@example.test`);
    const results = await Promise.allSettled([
      ...people.map((email) => addMember(owner, { email, role: "viewer" })),
      ...invites.map((email) => createInvitation(owner, { email, role: "viewer" })),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(3);
    const [{ n }] = (await db.execute<{ n: number }>(`select (select count(*) from memberships where org_id = '${owner.orgId}') + (select count(*) from invitations where org_id = '${owner.orgId}' and accepted_at is null and revoked_at is null and expires_at > now()) as n`)).rows;
    expect(Number(n)).toBe(10);
  });

  it("concurrent accepts of different invites can't both take the last seat", async () => {
    const owner = await makeTenant({ plan: "business" });
    const a = await createInvitation(owner, { email: `a-${tag()}@example.test`, role: "viewer" });
    const b = await createInvitation(owner, { email: `b-${tag()}@example.test`, role: "viewer" });
    for (let i = 0; i < 8; i++) await joinAs(owner, "viewer"); // bypass: 9 members, 1 seat left
    const [ua, ub] = [await makeTenant(), await makeTenant()];
    const r = await Promise.allSettled([acceptInvitation(tokenOf(a.url), ua.userId, null, { confirmEmailMismatch: true }), acceptInvitation(tokenOf(b.url), ub.userId, null, { confirmEmailMismatch: true })]);
    expect(r.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    expect((await listMembers(owner)).length).toBe(10);
  });
});

describe("4. Apple/Google sign-up from an invite joins the team (no empty company)", () => {
  const profile = (o: Partial<OAuthProfile> = {}): OAuthProfile => ({ provider: "apple", subject: `sub-${tag()}`, email: `relay-${tag()}@privaterelay.appleid.com`, emailVerified: true, name: "Field Fran", ...o });

  it("creates the user without an org, consumes the invite, works with registration closed", async () => {
    const owner = await makeTenant({ plan: "business" });
    const inv = await createInvitation(owner, { email: `fran-${tag()}@example.test`, role: "field_tech" });
    const r = await resolveOAuthSignIn(profile(), { registrationOpen: false, inviteToken: tokenOf(inv.url) });
    expect(r).toMatchObject({ orgId: owner.orgId, created: true, joinedViaInvite: true });
    const ms = await db.select().from(memberships).where(eq(memberships.userId, r.userId));
    expect(ms).toHaveLength(1);
    expect(ms[0]).toMatchObject({ orgId: owner.orgId, role: "field_tech" });
    expect((await db.select().from(invitations).where(eq(invitations.id, inv.id)))[0].acceptedBy).toBe(r.userId);
    expect(await db.select().from(userIdentities).where(eq(userIdentities.userId, r.userId))).toHaveLength(1);
    const accept = (await actionsFor(owner.orgId, "team.invite_accept")).find((a) => a.userId === r.userId)!;
    expect(accept.metadata).toMatchObject({ emailMismatch: true });
  });

  it("invalid invite → normal sign-up rules (closed registration refuses; open creates own company)", async () => {
    const owner = await makeTenant({ plan: "business" });
    const inv = await createInvitation(owner, { email: `x-${tag()}@example.test`, role: "viewer" });
    await revokeInvitation(owner, inv.id);
    await expect(resolveOAuthSignIn(profile(), { registrationOpen: false, inviteToken: tokenOf(inv.url) })).rejects.toThrow(/closed/i);
    const r = await resolveOAuthSignIn(profile(), { registrationOpen: true, inviteToken: tokenOf(inv.url) });
    expect(r.joinedViaInvite).toBeUndefined();
    expect(r.orgId).not.toBe(owner.orgId);
  });

  it("a full team falls back too, and leaves no orphan user behind", async () => {
    const owner = await makeTenant({ plan: "business" });
    const inv = await createInvitation(owner, { email: `y-${tag()}@example.test`, role: "viewer" });
    for (let i = 0; i < 9; i++) await joinAs(owner, "viewer");
    const p = profile();
    const warn = console.warn;
    console.warn = () => undefined;
    try {
      await expect(resolveOAuthSignIn(p, { registrationOpen: false, inviteToken: tokenOf(inv.url) })).rejects.toThrow(/closed/i);
    } finally {
      console.warn = warn;
    }
    expect(await db.select().from(users).where(eq(users.email, p.email!))).toHaveLength(0);
  });

  it("users.last_org_id: login lands in the last-used org while the membership exists", async () => {
    const home = await makeTenant({ plan: "business" });
    const other = await makeTenant({ plan: "business" });
    await db.update(users).set({ passwordHash: await hashPassword("a-long-password") }).where(eq(users.id, home.userId));
    const [u] = await db.select().from(users).where(eq(users.id, home.userId));
    const inv = await createInvitation(other, { email: u.email, role: "member" });
    await acceptInvitation(tokenOf(inv.url), home.userId);
    expect((await db.select().from(users).where(eq(users.id, home.userId)))[0].lastOrgId).toBe(other.orgId);
    expect((await authenticate(u.email, "a-long-password")).orgId).toBe(other.orgId);
    // membership removed → falls back to the oldest
    await db.delete(memberships).where(and(eq(memberships.userId, home.userId), eq(memberships.orgId, other.orgId)));
    expect(await primaryOrgId(home.userId)).toBe(home.orgId);
  });
});

describe("5. invite email binding", () => {
  it("new password account always uses the invited address, unverified, whatever the form sends", async () => {
    const owner = await makeTenant({ plan: "business" });
    const invited = `bound-${tag()}@example.test`;
    const inv = await createInvitation(owner, { email: invited, role: "viewer" });
    const { userId } = await acceptInvitationWithNewAccount(tokenOf(inv.url), { name: "Bound", password: "a-long-password", email: "attacker@example.test" } as never);
    const [u] = await db.select().from(users).where(eq(users.id, userId));
    expect(u.email).toBe(invited);
    expect(u.emailVerifiedAt).toBeNull();
  });

  it("signed in with a different email: refused without explicit confirmation, audited when confirmed", async () => {
    const owner = await makeTenant({ plan: "business" });
    const other = await makeTenant();
    const inv = await createInvitation(owner, { email: `someone-${tag()}@example.test`, role: "viewer" });
    await expect(acceptInvitation(tokenOf(inv.url), other.userId)).rejects.toThrow(/Confirm/);
    expect((await listMembers(owner)).some((m) => m.userId === other.userId)).toBe(false);
    await acceptInvitation(tokenOf(inv.url), other.userId, null, { confirmEmailMismatch: true });
    const a = (await actionsFor(owner.orgId, "team.invite_accept")).find((x) => x.userId === other.userId)!;
    expect(a.metadata).toMatchObject({ emailMismatch: true, invitedEmail: inv.email });
  });
});

describe("5. password reset", () => {
  afterEach(() => {
    delete process.env.RESET_EMAIL_ENABLED;
    setResetEmailSender(null);
  });

  it("self-service request is off by default (no token, honest answer)", async () => {
    const t = await makeTenant();
    const [u] = await db.select().from(users).where(eq(users.id, t.userId));
    expect(await requestPasswordReset(u.email)).toEqual({ enabled: false });
    expect(await activeResetCount(t.userId)).toBe(0);
  });

  it("token lifecycle: hashed at rest, 1h expiry, single use, sessions revoked, old tokens superseded", async () => {
    process.env.RESET_EMAIL_ENABLED = "true";
    const sent: { to: string; url: string }[] = [];
    setResetEmailSender({ send: async (to, url) => void sent.push({ to, url }) });
    const t = await makeTenant();
    const [u] = await db.select().from(users).where(eq(users.id, t.userId));
    expect(await requestPasswordReset("nobody-" + tag() + "@example.test")).toEqual({ enabled: true });
    expect(sent).toHaveLength(0);
    await requestPasswordReset(u.email.toUpperCase());
    await requestPasswordReset(u.email);
    expect(sent).toHaveLength(2);
    const [first, second] = sent.map((s) => tokenOf(s.url));
    expect(await activeResetCount(t.userId)).toBe(1);
    expect((await previewResetToken(first)).status).toBe("used"); // superseded
    const rows = await db.select().from(passwordResets).where(eq(passwordResets.userId, t.userId));
    expect(rows.every((r) => r.id !== second && r.id.length === 64)).toBe(true);
    const row = rows.find((r) => r.id === sha256(second))!;
    expect(row.expiresAt.getTime() - Date.now()).toBeGreaterThan(59 * 60e3);
    expect(row.expiresAt.getTime() - Date.now()).toBeLessThanOrEqual(60 * 60e3);
    await db.insert(sessions).values({ id: `s-${tag()}`, userId: t.userId, orgId: t.orgId, expiresAt: new Date(Date.now() + 864e5) });
    await expect(resetPassword(second, { password: "brand-new-password", confirm: "different-password" })).rejects.toThrow(/match/);
    await resetPassword(second, { password: "brand-new-password", confirm: "brand-new-password" });
    expect(await db.select().from(sessions).where(eq(sessions.userId, t.userId))).toHaveLength(0);
    expect((await authenticate(u.email, "brand-new-password")).userId).toBe(t.userId);
    await expect(resetPassword(second, { password: "another-password", confirm: "another-password" })).rejects.toThrow(/already used/);
    // expiry
    await requestPasswordReset(u.email);
    const third = tokenOf(sent[2].url);
    await db.update(passwordResets).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(passwordResets.id, sha256(third)));
    await expect(resetPassword(third, { password: "another-password", confirm: "another-password" })).rejects.toThrow(/expired/);
    await expect(resetPassword("garbage-token-that-is-long-enough", { password: "another-password", confirm: "another-password" })).rejects.toThrow(/isn't valid/);
  });

  it("admin-generated link: own org members only, owners only by an owner, never self or multi-org users", async () => {
    const owner = await makeTenant({ plan: "pro" }); // works without the team plan feature
    const admin = await joinAs(owner, "admin");
    const tech = await joinAs(owner, "field_tech");
    const coOwner = await joinAs(owner, "owner");
    const est = await joinAs(owner, "member");
    const [ownerM] = (await listMembers(owner)).filter((m) => m.userId === owner.userId);

    const link = await createMemberResetLink(admin, tech.membershipId);
    expect(link.email).toBe(tech.email);
    expect((await previewResetToken(tokenOf(link.url))).status).toBe("valid");
    await resetPassword(tokenOf(link.url), { password: "tech-new-password", confirm: "tech-new-password" });
    expect((await authenticate(tech.email, "tech-new-password")).orgId).toBe(owner.orgId);
    expect((await actionsFor(owner.orgId, "team.password_reset_link"))).toHaveLength(1);

    await expect(createMemberResetLink(admin, coOwner.membershipId)).rejects.toThrow(/owner/i);
    await expect(createMemberResetLink(owner, coOwner.membershipId)).resolves.toMatchObject({ email: coOwner.email });
    await expect(createMemberResetLink(admin, admin.membershipId)).rejects.toThrow(/own password/i);
    await expect(createMemberResetLink(est, tech.membershipId)).rejects.toThrow(/permission/i);
    await expect(createMemberResetLink(coOwner, ownerM.id)).resolves.toBeTruthy();
    // another org can't reach this member
    const stranger = await makeTenant({ plan: "business" });
    await expect(createMemberResetLink(stranger, tech.membershipId)).rejects.toThrow(/not found/i);
    // a member who also belongs elsewhere is refused
    await db.insert(memberships).values({ orgId: stranger.orgId, userId: est.userId, role: "owner" });
    await expect(createMemberResetLink(owner, est.membershipId)).rejects.toThrow(/another organization/i);
  });
});

/* ── capture: field tech scope (items 3, 6) and count leaks (11) ── */
const webm = () => Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.from(randomUUID())]);

async function crew() {
  const owner = await makeTenant({ plan: "business" });
  const tech = await joinAs(owner, "field_tech");
  const tech2 = await joinAs(owner, "field_tech");
  const p = await createProject(owner, { name: "Job" });
  await setProjectCrew(owner, p.id, [tech.userId, tech2.userId]);
  const [item] = await db.insert(scopeItems).values({ orgId: owner.orgId, projectId: p.id, trade: "drywall", proposedAction: "Patch", quantity: "1", unit: "sf", quantityStatus: "confirmed", pricingEnabled: true, materialUnitCost: "5" }).returning();
  return { owner, tech: asCapture(tech), tech2: asCapture(tech2), p, item };
}

describe("3. field techs record measurements but can't apply them to priced scope items", () => {
  it("applyTo from a field tech's (offline) queue is saved unapplied, not rejected; direct apply is refused", async () => {
    const { owner, tech, p, item } = await crew();
    const out = await captureQueuedMeasurement(tech, { projectId: p.id, clientId: randomUUID(), measurement: { value: "40", unit: "sf" }, applyTo: { itemId: item.id } });
    expect(out).toMatchObject({ applySkipped: true, item: null, duplicate: false });
    expect(out.measurement.scopeItemId).toBeNull();
    expect((await db.select().from(scopeItems).where(eq(scopeItems.id, item.id)))[0].quantity).toBe("1.0000");
    await expect(applyMeasurementToItem(tech, out.measurement.id, item.id)).rejects.toThrow(/estimators/i);
    // the estimator/owner can apply it later
    const applied = await applyMeasurementToItem(owner, out.measurement.id, item.id);
    expect(applied.quantity).toBe("40.0000");
    // owners still apply in one go
    const own = await captureQueuedMeasurement(owner, { projectId: p.id, clientId: randomUUID(), measurement: { value: "12", unit: "sf" }, applyTo: { itemId: item.id } });
    expect(own.item?.id).toBe(item.id);
    expect(own.applySkipped).toBeUndefined();
  });
});

describe("6. field techs may only change/delete their own captures", () => {
  it("recordings, transcripts/notes and measurements", async () => {
    const { owner, tech, tech2, p } = await crew();
    const rec = await saveRecording(tech, { projectId: p.id, clientId: randomUUID(), data: webm(), mode: "push_to_talk" });
    const note = await captureTypedNote(tech, { projectId: p.id, text: "Water stain on ceiling" });
    const m = await captureQueuedMeasurement(tech, { projectId: p.id, clientId: randomUUID(), measurement: { value: "3", unit: "lf" } });
    const ownerNote = await captureTypedNote(owner, { projectId: p.id, text: "Owner note" });

    await expect(deleteRecording(tech2, rec.id)).rejects.toThrow(/own recordings/i);
    await expect(provideRecordingText(tech2, rec.id, "hijack")).rejects.toThrow(/own recordings/i);
    await expect(editTranscript(tech2, note.transcriptId, "changed")).rejects.toThrow(/own notes/i);
    await expect(deleteTranscript(tech2, note.transcriptId)).rejects.toThrow(/own notes/i);
    await expect(deleteTranscript(tech, ownerNote.transcriptId)).rejects.toThrow(/own notes/i);
    await expect(deleteMeasurement(tech2, m.measurement.id)).rejects.toThrow(/own measurements/i);

    const feed = await listCaptureFeed(tech2, p.id);
    expect(feed.every((e) => !e.canModify)).toBe(true);
    expect((await listCaptureFeed(tech, p.id)).filter((e) => e.canModify)).toHaveLength(2);

    // their own: allowed
    const { transcript } = await provideRecordingText(tech, rec.id, "what I said");
    expect(transcript.createdBy).toBe(tech.userId);
    await editTranscript(tech, note.transcriptId, "Water stain on ceiling, 2 ft");
    await deleteMeasurement(tech, m.measurement.id);
    await deleteRecording(tech, rec.id);
    await deleteTranscript(tech, note.transcriptId);
    // office roles are unaffected
    const rec2 = await saveRecording(tech, { projectId: p.id, clientId: randomUUID(), data: webm(), mode: "push_to_talk" });
    await deleteRecording(owner, rec2.id);
    expect(await db.select().from(measurements).where(eq(measurements.id, m.measurement.id))).toHaveLength(0);
  });
});

describe("11. counts don't leak to field techs", () => {
  it("project document count and home customer/property counts", async () => {
    const { owner, tech, p } = await crew();
    await db.insert(documents).values({ orgId: owner.orgId, projectId: p.id, kind: "scope_of_work", number: `SOW-${tag()}`, title: "SOW" });
    await db.insert(customers).values({ orgId: owner.orgId, name: `Customer ${tag()}` });
    await db.insert(properties).values({ orgId: owner.orgId, name: "Main St" });
    const ownerSummary = await getProjectSummary(owner, p.id);
    expect(ownerSummary.documents).toBeGreaterThan(0);
    expect((await getProjectSummary(tech, p.id)).documents).toBe(0);
    const ownerHome = await homeStats(owner);
    expect(ownerHome.customers).toBeGreaterThan(0);
    const techHome = await homeStats(tech);
    expect(techHome).toMatchObject({ customers: 0, properties: 0, reports: 0 });
  });
});

