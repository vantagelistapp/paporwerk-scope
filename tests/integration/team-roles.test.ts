import { describe, it, expect } from "vitest";
import { randomUUID } from "node:crypto";
import sharp from "sharp";
import { and, eq } from "drizzle-orm";
import { makeTenant } from "../helpers/ctx";
import { db } from "@/server/db";
import { invitations, memberships, projectMembers, scopeItems, sessions, users } from "@/server/db/schema";
import { asCapture, type OrgContext } from "@/server/context";
import type { Role } from "@/lib/contracts/domain";
import { createProject, getProject, homeStats, listOrgActivity, listProjects, reviewQueue } from "@/server/services/projects";
import { crewByProject, crewOptions, listProjectCrew, setProjectCrew } from "@/server/services/project-crew";
import { offlineBootstrap } from "@/server/services/offline";
import { captureTypedNote } from "@/server/services/transcripts";
import { uploadPhoto, listPhotos } from "@/server/services/photos";
import { deletePunchItem, listPunchItems, quickAddPunchItem, togglePunchDone } from "@/server/services/punch";
import { getPricingWorkspace, updateEstimate, updateScopeItemPricing } from "@/server/services/estimates";
import { approveRevision, createDocument, getDocument, getRevisionPdf, listDocuments } from "@/server/services/documents";
import { createShareLink } from "@/server/services/sharing";
import { addChangeOrderLine, approveChangeOrder, changeOrderLogCsv, createChangeOrder, getChangeOrder, listChangeOrders, markChangeOrderStatus } from "@/server/services/change-orders";
import { getContractBaseline } from "@/server/services/contract";
import {
  acceptInvitation, acceptInvitationWithNewAccount, changeMemberRole, createInvitation, listInvitations, listMembers, previewInvitation, removeMember,
  resendInvitation, revokeInvitation,
} from "@/server/services/team";

async function joinAs(owner: OrgContext, role: Role): Promise<OrgContext> {
  const tag = randomUUID().slice(0, 8);
  const [u] = await db.insert(users).values({ email: `r-${tag}@example.test`, name: `${role} ${tag}`, passwordHash: "x" }).returning();
  await db.insert(memberships).values({ orgId: owner.orgId, userId: u.id, role });
  return { orgId: owner.orgId, userId: u.id, role, plan: owner.plan };
}

const jpeg = () => sharp({ create: { width: 64, height: 48, channels: 3, background: { r: 120, g: 90, b: 60 } } }).jpeg().toBuffer();

/** Business org with an owner, estimator, field tech (assigned to A only), viewer; A has priced items. */
async function setup() {
  const owner = await makeTenant({ plan: "business" });
  const [estimator, tech, viewer] = [await joinAs(owner, "member"), await joinAs(owner, "field_tech"), await joinAs(owner, "viewer")];
  const a = await createProject(owner, { name: "Assigned job" });
  const b = await createProject(owner, { name: "Someone else's job" });
  await setProjectCrew(owner, a.id, [tech.userId]);
  const base = { orgId: owner.orgId, quantityStatus: "confirmed", pricingEnabled: true, status: "proposed", needsReview: true } as const;
  const [itemA] = await db.insert(scopeItems).values({ ...base, projectId: a.id, trade: "drywall", proposedAction: "Patch drywall", quantity: "40", unit: "sf", materialUnitCost: "2", laborUnitCost: "3" }).returning();
  await db.insert(scopeItems).values({ ...base, projectId: b.id, trade: "paint", proposedAction: "Paint secret room", quantity: "1", unit: "ls", materialUnitCost: "999" });
  return { owner, estimator, tech, viewer, a, b, itemA };
}

describe("project sharing: field techs see only assigned projects", () => {
  it("lists, search, dashboard, review queue, activity and offline bootstrap are limited to assignments", async () => {
    const { owner, tech, viewer, a, b } = await setup();
    expect((await listProjects(tech)).map((r) => r.project.id)).toEqual([a.id]);
    expect(await listProjects(tech, { q: "Someone" })).toHaveLength(0);
    expect((await listProjects(viewer)).map((r) => r.project.id).sort()).toEqual([a.id, b.id].sort());
    expect((await homeStats(tech)).activeProjects).toBe(1);
    expect((await homeStats(owner)).activeProjects).toBe(2);
    expect((await homeStats(tech)).reports).toBe(0);
    expect((await reviewQueue(tech)).projects.map((p) => p.projectId)).toEqual([a.id]);
    expect((await listOrgActivity(tech)).every((e) => e.event.projectId === a.id)).toBe(true);
    expect((await listOrgActivity(owner)).some((e) => e.event.projectId === b.id)).toBe(true);
    const boot = await offlineBootstrap(tech);
    expect(boot.projects.map((p) => p.id)).toEqual([a.id]);
    expect(boot.identity.canCapture).toBe(true);
    expect((await offlineBootstrap(viewer)).identity.canCapture).toBe(false);
  });

  it("unassigned projects are 'not found' everywhere, and unassigning takes access away", async () => {
    const { owner, tech, a, b } = await setup();
    await expect(getProject(tech, b.id)).rejects.toThrow(/not found/i);
    await expect(listPhotos(tech, b.id)).rejects.toThrow(/not found/i);
    await expect(listPunchItems(tech, b.id)).rejects.toThrow(/not found/i);
    await expect(captureTypedNote(asCapture(tech), { projectId: b.id, text: "Note on the wrong job" })).rejects.toThrow(/not found/i);
    await expect(uploadPhoto(asCapture(tech), { projectId: b.id }, { buffer: await jpeg() })).rejects.toThrow(/not found/i);
    expect((await getProject(tech, a.id)).project.id).toBe(a.id);
    await setProjectCrew(owner, a.id, []);
    await expect(getProject(tech, a.id)).rejects.toThrow(/not found/i);
  });

  it("field tech captures notes, photos and punch updates on an assigned project (only through capture entry points)", async () => {
    const { tech, a } = await setup();
    await expect(captureTypedNote(tech, { projectId: a.id, text: "Replace two outlets in the kitchen" })).rejects.toThrow(/permission/i);
    const note = await captureTypedNote(asCapture(tech), { projectId: a.id, text: "Replace two outlets in the kitchen" });
    expect(note.transcriptId).toBeTruthy();
    const ph = await uploadPhoto(asCapture(tech), { projectId: a.id }, { buffer: await jpeg() });
    expect(ph.photo.projectId).toBe(a.id);
    const p = await quickAddPunchItem(asCapture(tech, "punch.update"), a.id, "Touch up paint by door");
    await togglePunchDone(asCapture(tech, "punch.update"), p.id);
    // punch deletion is an estimator action
    await expect(deletePunchItem(tech, p.id)).rejects.toThrow(/permission/i);
    expect((await listPunchItems(tech, a.id)).length).toBe(1);
  });

  it("crew management: estimators assign, field techs can't, members of other orgs are rejected, removal clears assignments", async () => {
    const { owner, estimator, tech, a, b } = await setup();
    await setProjectCrew(estimator, b.id, [tech.userId]);
    expect((await listProjectCrew(tech, b.id)).map((c) => c.userId)).toEqual([tech.userId]);
    await expect(setProjectCrew(tech, a.id, [])).rejects.toThrow(/permission/i);
    await expect(crewOptions(tech, a.id)).rejects.toThrow(/permission/i);
    const other = await makeTenant({ plan: "business" });
    await expect(setProjectCrew(owner, a.id, [other.userId])).rejects.toThrow(/not found/i);
    await expect(setProjectCrew(other, a.id, [])).rejects.toThrow(/not found/i);
    expect((await crewByProject(owner, [a.id, b.id])).get(a.id)?.map((c) => c.userId)).toEqual([tech.userId]);
    expect((await crewByProject(other, [a.id, b.id])).size).toBe(0);
    const m = (await listMembers(owner)).find((x) => x.userId === tech.userId)!;
    await removeMember(owner, m.id);
    expect(await db.select().from(projectMembers).where(and(eq(projectMembers.orgId, owner.orgId), eq(projectMembers.userId, tech.userId)))).toHaveLength(0);
  });
});

describe("pricing visibility", () => {
  it("field techs can't read money through estimates, change orders, contract, documents or exports — even with a capture context", async () => {
    const { owner, tech, a } = await setup();
    await updateEstimate(owner, a.id, { taxRatePct: "8" });
    const { document, revision } = await createDocument(owner, a.id, { kind: "scope_of_work", options: { includePricing: true } });
    await approveRevision(owner, revision.id, { confirmWarnings: true });
    const co = await createChangeOrder(owner, a.id, { title: "Extra outlets" });
    for (const c of [tech, asCapture(tech)]) {
      await expect(getPricingWorkspace(c, a.id)).rejects.toThrow(/not found/i);
      expect(await listChangeOrders(c, a.id)).toHaveLength(0);
      await expect(getChangeOrder(c, co.id)).rejects.toThrow(/not found/i);
      expect(await getContractBaseline(c, a.id)).toBeNull();
      expect(await listDocuments(c, { projectId: a.id })).toHaveLength(0);
      await expect(getDocument(c, document.id)).rejects.toThrow(/not found/i);
      await expect(getRevisionPdf(c, revision.id)).rejects.toThrow(/not found/i);
      await expect(createShareLink(c, revision.id)).rejects.toThrow(/not found|permission/i);
      await expect(markChangeOrderStatus(c, co.id, "issued")).rejects.toThrow(/not found|permission/i);
      await expect(approveChangeOrder(c, co.id, { method: "internal" } as never)).rejects.toThrow(/not found|permission|invalid|required/i);
      const csv = await changeOrderLogCsv(c, a.id).then((r) => r.csv).catch(() => "");
      expect(csv).not.toMatch(/Extra outlets/);
    }
    await expect(updateScopeItemPricing(tech, (await db.select().from(scopeItems).where(eq(scopeItems.projectId, a.id)))[0].id, { materialUnitCost: "1" })).rejects.toThrow(/permission/i);
    // office roles still see it
    expect(await listChangeOrders(owner, a.id)).toHaveLength(1);
  });

  it("estimator can price and send; viewer can read prices but change nothing", async () => {
    const { estimator, viewer, a, itemA } = await setup();
    await updateScopeItemPricing(estimator, itemA.id, { materialUnitCost: "4" });
    const { revision } = await createDocument(estimator, a.id, { kind: "scope_of_work", options: { includePricing: true } });
    await approveRevision(estimator, revision.id, { confirmWarnings: true });
    const link = await createShareLink(estimator, revision.id);
    expect(link).toBeTruthy();
    const co = await createChangeOrder(estimator, a.id, { title: "Extra" });
    await addChangeOrderLine(estimator, co.id, { proposedAction: "Extra outlet", quantity: "1", unit: "ea" });
    expect((await markChangeOrderStatus(estimator, co.id, "issued")).status).toBe("issued");

    expect(await listChangeOrders(viewer, a.id)).toHaveLength(1);
    expect((await getPricingWorkspace(viewer, a.id))).toBeTruthy();
    await expect(updateScopeItemPricing(viewer, itemA.id, { materialUnitCost: "1" })).rejects.toThrow(/permission/i);
    await expect(createProject(viewer, { name: "Nope" })).rejects.toThrow(/permission/i);
    await expect(captureTypedNote(asCapture(viewer), { projectId: a.id, text: "x note" })).rejects.toThrow(/permission/i);
    await expect(setProjectCrew(viewer, a.id, [])).rejects.toThrow(/permission/i);
  });
});

describe("invitations", () => {
  it("full lifecycle: create → preview → sign up → member with the preselected role; single use", async () => {
    const owner = await makeTenant({ plan: "business" });
    const email = `new-${randomUUID().slice(0, 8)}@example.test`;
    const inv = await createInvitation(owner, { email: email.toUpperCase(), role: "field_tech" });
    const token = inv.url.split("/invite/")[1];
    const [row] = await db.select().from(invitations).where(eq(invitations.id, inv.id));
    expect(row.tokenHash).not.toContain(token); // hashed at rest
    expect(row.expiresAt.getTime() - Date.now()).toBeGreaterThan(6.9 * 864e5);
    expect((await listInvitations(owner)).map((i) => i.id)).toContain(inv.id);
    const pv = await previewInvitation(token);
    expect(pv).toMatchObject({ status: "valid", role: "field_tech", email, hasAccount: false });
    const { userId, orgId } = await acceptInvitationWithNewAccount(token, { name: "Field Fran", password: "a-long-password" });
    expect(orgId).toBe(owner.orgId);
    const m = (await listMembers(owner)).find((x) => x.userId === userId)!;
    expect(m.role).toBe("field_tech");
    expect((await previewInvitation(token)).status).toBe("used");
    const other = await makeTenant();
    await expect(acceptInvitation(token, other.userId)).rejects.toThrow(/already used/i);
    expect(await listInvitations(owner)).toHaveLength(0);
  });

  it("existing users accept while signed in; expired, revoked, resent-old and garbage tokens are refused", async () => {
    const owner = await makeTenant({ plan: "business" });
    const existing = await makeTenant();
    const [u] = await db.select().from(users).where(eq(users.id, existing.userId));
    const i1 = await createInvitation(owner, { email: u.email, role: "member" });
    expect((await previewInvitation(i1.url.split("/invite/")[1])).hasAccount).toBe(true);
    await expect(acceptInvitationWithNewAccount(i1.url.split("/invite/")[1], { name: "Dup", password: "a-long-password" })).rejects.toThrow(/already exists/i);
    const r = await acceptInvitation(i1.url.split("/invite/")[1], existing.userId);
    expect(r).toMatchObject({ orgId: owner.orgId, role: "member" });

    const i2 = await createInvitation(owner, { email: "exp@example.test", role: "viewer" });
    await db.update(invitations).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(invitations.id, i2.id));
    await expect(acceptInvitation(i2.url.split("/invite/")[1], (await makeTenant()).userId)).rejects.toThrow(/expired/i);

    const i3 = await createInvitation(owner, { email: "rev@example.test", role: "viewer" });
    await revokeInvitation(owner, i3.id);
    await expect(acceptInvitation(i3.url.split("/invite/")[1], (await makeTenant()).userId)).rejects.toThrow(/revoked/i);
    await expect(resendInvitation(owner, i3.id)).rejects.toThrow(/revoked/i);

    const i4 = await createInvitation(owner, { email: "resend@example.test", role: "viewer" });
    const i4b = await resendInvitation(owner, i4.id);
    await expect(acceptInvitation(i4.url.split("/invite/")[1], (await makeTenant()).userId)).rejects.toThrow(/isn't valid/i);
    expect((await previewInvitation(i4b.url.split("/invite/")[1])).status).toBe("valid");

    await expect(acceptInvitation("not-a-real-token-but-long-enough", existing.userId)).rejects.toThrow(/isn't valid/i);
    expect((await previewInvitation("x")).status).toBe("invalid");
    await expect(acceptInvitation(i4b.url.split("/invite/")[1], owner.userId)).rejects.toThrow(/already a member/i);
  });

  it("rules: admins only, Business plan only, no owner invites, no duplicates, seat limit incl. pending, tenant isolation", async () => {
    const pro = await makeTenant({ plan: "pro" });
    await expect(createInvitation(pro, { email: "x@example.test", role: "viewer" })).rejects.toThrow(/plan/i);
    const owner = await makeTenant({ plan: "business" });
    const est = await joinAs(owner, "member");
    await expect(createInvitation(est, { email: "x@example.test", role: "viewer" })).rejects.toThrow(/permission/i);
    await expect(createInvitation(owner, { email: "x@example.test", role: "owner" })).rejects.toThrow(/admin/i);
    await createInvitation(owner, { email: "dupe@example.test", role: "viewer" });
    await expect(createInvitation(owner, { email: "DUPE@example.test", role: "viewer" })).rejects.toThrow(/pending invite/i);
    const [estUser] = await db.select().from(users).where(eq(users.id, est.userId));
    await expect(createInvitation(owner, { email: estUser.email, role: "viewer" })).rejects.toThrow(/already on your team/i);
    // 2 members + 1 pending; fill to 10 seats
    const made = [];
    for (let i = 0; i < 7; i++) made.push(await createInvitation(owner, { email: `s${i}-${randomUUID().slice(0, 6)}@example.test`, role: "field_tech" }));
    await expect(createInvitation(owner, { email: "eleventh@example.test", role: "viewer" })).rejects.toThrow(/includes 10/i);
    // a revoked invite frees its seat
    await revokeInvitation(owner, made[0].id);
    await createInvitation(owner, { email: "tenth@example.test", role: "viewer" });

    const other = await makeTenant({ plan: "business" });
    await expect(revokeInvitation(other, made[1].id)).rejects.toThrow(/not found/i);
    await expect(resendInvitation(other, made[1].id)).rejects.toThrow(/not found/i);
    expect((await listInvitations(other)).length).toBe(0);
  });

  it("accepting respects the seat cap even if seats filled up after the invite was sent", async () => {
    const owner = await makeTenant({ plan: "business" });
    const inv = await createInvitation(owner, { email: `late-${randomUUID().slice(0, 6)}@example.test`, role: "viewer" });
    for (let i = 0; i < 9; i++) await joinAs(owner, "viewer"); // bypasses the service, simulating a race
    await expect(acceptInvitation(inv.url.split("/invite/")[1], (await makeTenant()).userId)).rejects.toThrow(/includes 10/i);
  });
});

describe("team management", () => {
  it("last-owner protection, role changes to field tech, removal ends that org's sessions only", async () => {
    const owner = await makeTenant({ plan: "business" });
    const self = (await listMembers(owner)).find((m) => m.userId === owner.userId)!;
    await expect(removeMember(owner, self.id)).rejects.toThrow(/last owner/i);
    await expect(changeMemberRole(owner, self.id, "field_tech")).rejects.toThrow(/at least one owner/i);
    const est = await joinAs(owner, "member");
    const m = (await listMembers(owner)).find((x) => x.userId === est.userId)!;
    expect((await changeMemberRole(owner, m.id, "field_tech")).role).toBe("field_tech");
    const elsewhere = await makeTenant();
    await db.insert(memberships).values({ orgId: elsewhere.orgId, userId: est.userId, role: "member" });
    const exp = new Date(Date.now() + 864e5);
    await db.insert(sessions).values([
      { id: `s-${randomUUID()}`, userId: est.userId, orgId: owner.orgId, expiresAt: exp },
      { id: `s-${randomUUID()}`, userId: est.userId, orgId: elsewhere.orgId, expiresAt: exp },
    ]);
    await removeMember(owner, m.id);
    const left = await db.select().from(sessions).where(eq(sessions.userId, est.userId));
    expect(left.map((s) => s.orgId)).toEqual([elsewhere.orgId]);
    // an admin can't remove an owner
    const admin = await joinAs(owner, "admin");
    await expect(removeMember(admin, self.id)).rejects.toThrow(/owner/i);
  });
});
