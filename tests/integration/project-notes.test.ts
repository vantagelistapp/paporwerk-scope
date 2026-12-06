import { describe, it, expect } from "vitest";
import { makeTenant } from "../helpers/ctx";
import { createProject, getProject } from "@/server/services/projects";
import { updateProjectNotes } from "@/server/services/project-notes";

describe("project notes", () => {
  it("saves, clears and isolates notes per org", async () => {
    const a = await makeTenant();
    const b = await makeTenant();
    const p = await createProject(a, { name: "Notes job" });
    const r = await updateProjectNotes(a, p.id, "Gate code 4411.\nDog in yard.");
    expect(r.notes).toBe("Gate code 4411.\nDog in yard.");
    expect((await getProject(a, p.id)).project.notes).toBe("Gate code 4411.\nDog in yard.");
    await expect(updateProjectNotes(b, p.id, "hacked")).rejects.toThrow(/not found/i);
    expect((await getProject(a, p.id)).project.notes).toBe("Gate code 4411.\nDog in yard.");
    expect((await updateProjectNotes(a, p.id, "   ")).notes).toBeNull();
  });
  it("viewers cannot edit notes", async () => {
    const v = await makeTenant({ role: "viewer" });
    await expect(updateProjectNotes(v, "00000000-0000-0000-0000-000000000000", "x")).rejects.toThrow(/permission/i);
  });
});
