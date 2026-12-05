import { describe, it, expect } from "vitest";
import { makeTenant } from "../helpers/ctx";
import { db } from "@/server/db";
import { scopeItems } from "@/server/db/schema";
import {
  createArea, createProject, deleteArea, getProject, getProjectSummary, listProjectActivity, projectLimitStatus,
  recentDocuments, renameArea, reorderAreas, reviewQueue, startWalkthrough, completeWalkthrough, updateProject,
} from "@/server/services/projects";

describe("getProjectSummary", () => {
  it("counts only the project's own rows and 404s across tenants", async () => {
    const a = await makeTenant();
    const b = await makeTenant();
    const p = await createProject(a, { name: "Summary job" });
    const other = await createProject(a, { name: "Other job" });
    await createArea(a, p.id, { name: "kitchen" });
    await createArea(a, p.id, { name: "Bath" });
    await createArea(a, other.id, { name: "Garage" });
    await db.insert(scopeItems).values([
      { orgId: a.orgId, projectId: p.id, proposedAction: "Patch drywall", needsReview: true },
      { orgId: a.orgId, projectId: p.id, proposedAction: "Paint walls" },
      { orgId: a.orgId, projectId: other.id, proposedAction: "Other", needsReview: true },
    ]);
    const s = await getProjectSummary(a, p.id);
    expect(s).toMatchObject({ areas: 2, scopeItems: 2, needsReview: 1, photos: 0, documents: 0, observations: 0 });
    await expect(getProjectSummary(b, p.id)).rejects.toThrow(/not found/i);
    await expect(getProjectSummary(b, "not-a-uuid")).rejects.toThrow(/not found/i);

    const rq = await reviewQueue(a);
    expect(rq.total).toBe(2);
    expect((await reviewQueue(b)).total).toBe(0);
    expect(await recentDocuments(b)).toEqual([]);
  });
});

describe("project activity + areas", () => {
  it("records area/walkthrough events in the project feed, isolated per org", async () => {
    const a = await makeTenant();
    const b = await makeTenant();
    const p = await createProject(a, { name: "Feed" });
    const k = await createArea(a, p.id, { name: "Kitchen" });
    const l = await createArea(a, p.id, { name: "Living room" });
    await renameArea(a, k.id, "Main kitchen");
    await reorderAreas(a, p.id, [l.id, k.id]);
    expect((await getProject(a, p.id)).areas.map((x) => x.name)).toEqual(["Living room", "Main kitchen"]);
    const w = await startWalkthrough(a, p.id, {});
    await completeWalkthrough(a, w.id);
    await deleteArea(a, l.id);

    const feed = await listProjectActivity(a, p.id);
    const actions = feed.items.map((i) => i.event.action);
    expect(actions[0]).toBe("area.delete"); // newest first
    expect(actions).toEqual(expect.arrayContaining(["project.create", "area.create", "area.rename", "area.reorder", "walkthrough.start", "walkthrough.complete"]));
    await expect(listProjectActivity(b, p.id)).rejects.toThrow(/not found/i);
    await expect(renameArea(b, k.id, "x")).rejects.toThrow(/not found/i);
    await expect(deleteArea(b, k.id)).rejects.toThrow(/not found/i);
    await expect(completeWalkthrough(b, w.id)).rejects.toThrow(/not found/i);
    // Foreign ids in a reorder list are ignored (scoped by org + project)
    await reorderAreas(b, (await createProject(b, { name: "B" })).id, [k.id]);
    expect((await getProject(a, p.id)).areas[0].sortOrder).toBe(1);
  });

  it("partial updates do not reset mode or other fields", async () => {
    const a = await makeTenant();
    const p = await createProject(a, { name: "Mode keep", mode: "condition_report", description: "Keep me" });
    const u = await updateProject(a, p.id, { name: "Renamed" });
    expect(u.mode).toBe("condition_report");
    expect(u.description).toBe("Keep me");
  });

  it("reports the plan limit status", async () => {
    const f = await makeTenant({ plan: "free" });
    for (let i = 0; i < 3; i++) await createProject(f, { name: `p${i}` });
    expect(await projectLimitStatus(f)).toMatchObject({ active: 3, limit: 3, allowed: false });
  });
});
