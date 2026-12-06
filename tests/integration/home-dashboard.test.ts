import { describe, it, expect } from "vitest";
import { makeTenant } from "../helpers/ctx";
import { db } from "@/server/db";
import { photos, scopeItems } from "@/server/db/schema";
import { createArea, createProject, homeStats, latestCoverPhoto, listOrgActivity, setProjectCoverPhoto, updateProject } from "@/server/services/projects";

describe("home dashboard services", () => {
  it("counts org-wide stats for active projects only, isolated per org", async () => {
    const a = await makeTenant();
    const b = await makeTenant();
    const p1 = await createProject(a, { name: "Active one" });
    const p2 = await createProject(a, { name: "Done one" });
    await updateProject(a, p2.id, { status: "completed" });
    await db.insert(scopeItems).values([
      { orgId: a.orgId, projectId: p1.id, proposedAction: "Patch", needsReview: true },
      { orgId: a.orgId, projectId: p1.id, proposedAction: "Paint" },
      { orgId: a.orgId, projectId: p1.id, proposedAction: "Excluded", status: "excluded", needsReview: true },
      { orgId: a.orgId, projectId: p2.id, proposedAction: "Old", needsReview: true },
    ]);
    expect(await homeStats(a)).toMatchObject({ activeProjects: 1, scopeItems: 2, needsReview: 1, reports: 0 });
    expect(await homeStats(b)).toEqual({ activeProjects: 0, scopeItems: 0, needsReview: 0, reports: 0, properties: 0, customers: 0 });
  });

  it("returns the latest active project's cover photo, never another org's", async () => {
    const a = await makeTenant();
    const b = await makeTenant();
    expect(await latestCoverPhoto(a)).toBeNull();
    const p = await createProject(a, { name: "Covered" });
    const [ph] = await db.insert(photos)
      .values({ orgId: a.orgId, projectId: p.id, originalKey: "o", displayKey: "d", thumbKey: "t", mimeType: "image/jpeg", sizeBytes: 1, sha256: "x" })
      .returning();
    await setProjectCoverPhoto(a, p.id, ph.id);
    const got = await latestCoverPhoto(a);
    expect(got?.photo.id).toBe(ph.id);
    expect(got?.projectName).toBe("Covered");
    expect(await latestCoverPhoto(b)).toBeNull();
  });

  it("lists org-wide activity with project names, isolated per org", async () => {
    const a = await makeTenant();
    const b = await makeTenant();
    const p = await createProject(a, { name: "Feed A" });
    await createArea(a, p.id, { name: "Kitchen" });
    const rows = await listOrgActivity(a, { limit: 10 });
    expect(rows.map((r) => r.event.action)).toEqual(expect.arrayContaining(["project.create", "area.create"]));
    expect(rows.every((r) => r.projectName === "Feed A")).toBe(true);
    expect(await listOrgActivity(b)).toEqual([]);
  });
});
