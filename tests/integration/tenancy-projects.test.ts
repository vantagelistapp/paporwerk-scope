import { describe, it, expect } from "vitest";
import { makeTenant } from "../helpers/ctx";
import { createProject, getProject, listProjects, updateProject, createProperty, createArea } from "@/server/services/projects";

describe("tenant isolation — projects", () => {
  it("cannot read, list or modify another org's project", async () => {
    const a = await makeTenant();
    const b = await makeTenant();
    const p = await createProject(a, { name: "A's job", mode: "quick_scope" });
    await expect(getProject(b, p.id)).rejects.toThrow(/not found/i);
    await expect(updateProject(b, p.id, { name: "hacked" })).rejects.toThrow(/not found/i);
    await expect(createArea(b, p.id, { name: "Kitchen" })).rejects.toThrow(/not found/i);
    expect((await listProjects(b)).find((r) => r.project.id === p.id)).toBeUndefined();
    expect((await listProjects(a)).find((r) => r.project.id === p.id)).toBeDefined();
  });
  it("cannot attach another org's property", async () => {
    const a = await makeTenant();
    const b = await makeTenant();
    const prop = await createProperty(a, { name: "12 Elm St" });
    await expect(createProject(b, { name: "x", propertyId: prop.id })).rejects.toThrow(/not found/i);
  });
  it("viewer cannot create", async () => {
    const v = await makeTenant({ role: "viewer" });
    await expect(createProject(v, { name: "x" })).rejects.toThrow(/permission/i);
  });
  it("enforces free plan active project limit", async () => {
    const f = await makeTenant({ plan: "free" });
    for (let i = 0; i < 3; i++) await createProject(f, { name: `p${i}` });
    await expect(createProject(f, { name: "p4" })).rejects.toThrow(/active projects/i);
  });
  it("assigns sequential reference numbers per org", async () => {
    const a = await makeTenant();
    const p1 = await createProject(a, { name: "1" });
    const p2 = await createProject(a, { name: "2" });
    expect(Number(p2.referenceNumber.slice(-4)) - Number(p1.referenceNumber.slice(-4))).toBe(1);
  });
});
