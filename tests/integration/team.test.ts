import { describe, it, expect } from "vitest";
import { randomUUID } from "node:crypto";
import { makeTenant } from "../helpers/ctx";
import { db } from "@/server/db";
import { users } from "@/server/db/schema";
import { addMember, changeMemberRole, listMembers, removeMember } from "@/server/services/team";
import type { OrgContext } from "@/server/context";

async function makeUser() {
  const tag = randomUUID().slice(0, 8);
  const [u] = await db.insert(users).values({ email: `m-${tag}@example.test`, name: `Member ${tag}`, passwordHash: "x" }).returning();
  return u;
}

describe("team membership rules", () => {
  it("requires a plan with permissions and admin+ role", async () => {
    const pro = await makeTenant({ plan: "pro" });
    const u = await makeUser();
    await expect(addMember(pro, { email: u.email, role: "member" })).rejects.toThrow(/plan/i);
    const biz = await makeTenant({ plan: "business" });
    const asMember: OrgContext = { ...biz, role: "member" };
    await expect(addMember(asMember, { email: u.email, role: "member" })).rejects.toThrow(/permission/i);
  });

  it("adds existing users only, once, case-insensitively", async () => {
    const biz = await makeTenant({ plan: "business" });
    const u = await makeUser();
    await expect(addMember(biz, { email: "nobody-" + randomUUID() + "@example.test", role: "member" })).rejects.toThrow(/register/i);
    await addMember(biz, { email: u.email.toUpperCase(), role: "member" });
    await expect(addMember(biz, { email: u.email, role: "viewer" })).rejects.toThrow(/already/i);
    expect((await listMembers(biz)).map((m) => m.userId)).toContain(u.id);
  });

  it("respects the plan member limit", async () => {
    const biz = await makeTenant({ plan: "business" }); // 10 seats, owner uses 1
    for (let i = 0; i < 9; i++) await addMember(biz, { email: (await makeUser()).email, role: "member" });
    await expect(addMember(biz, { email: (await makeUser()).email, role: "member" })).rejects.toThrow(/includes 10 team members/i);
  });

  it("never removes or demotes the last owner; admins cannot touch owners", async () => {
    const biz = await makeTenant({ plan: "business" });
    const [self] = await listMembers(biz);
    await expect(removeMember(biz, self.id)).rejects.toThrow(/last owner/i);
    await expect(changeMemberRole(biz, self.id, "admin")).rejects.toThrow(/at least one owner/i);

    const adminUser = await makeUser();
    const adminM = await addMember(biz, { email: adminUser.email, role: "admin" });
    const asAdmin: OrgContext = { orgId: biz.orgId, userId: adminUser.id, role: "admin", plan: "business" };
    await expect(changeMemberRole(asAdmin, self.id, "member")).rejects.toThrow(/owner/i);
    await expect(removeMember(asAdmin, self.id)).rejects.toThrow(/owner/i);
    await expect(addMember(asAdmin, { email: (await makeUser()).email, role: "owner" })).rejects.toThrow(/owner/i);

    // With a second owner, the first can step down.
    await changeMemberRole(biz, adminM.id, "owner");
    await changeMemberRole(biz, self.id, "admin");
    const roles = Object.fromEntries((await listMembers(biz)).map((m) => [m.id, m.role]));
    expect(roles[self.id]).toBe("admin");
    expect(roles[adminM.id]).toBe("owner");
  });

  it("cannot read or modify another org's memberships", async () => {
    const a = await makeTenant({ plan: "business" });
    const b = await makeTenant({ plan: "business" });
    const u = await makeUser();
    const m = await addMember(a, { email: u.email, role: "member" });
    await expect(changeMemberRole(b, m.id, "viewer")).rejects.toThrow(/not found/i);
    await expect(removeMember(b, m.id)).rejects.toThrow(/not found/i);
    expect((await listMembers(b)).find((x) => x.id === m.id)).toBeUndefined();
    await removeMember(a, m.id);
    expect((await listMembers(a)).find((x) => x.id === m.id)).toBeUndefined();
  });
});
