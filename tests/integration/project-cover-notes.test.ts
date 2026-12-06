import { describe, it, expect } from "vitest";
import { db } from "@/server/db";
import { photos } from "@/server/db/schema";
import type { OrgContext } from "@/server/context";
import { makeTenant } from "../helpers/ctx";
import { createProject, getProject, setProjectCoverPhoto } from "@/server/services/projects";

async function insertPhoto(ctx: OrgContext, projectId: string) {
  const [ph] = await db
    .insert(photos)
    .values({ orgId: ctx.orgId, projectId, originalKey: "o", displayKey: "d", thumbKey: "t", mimeType: "image/jpeg", sizeBytes: 1, sha256: "x", createdBy: ctx.userId })
    .returning();
  return ph;
}

describe("projects — notes and cover photo", () => {
  it("saves notes on create", async () => {
    const a = await makeTenant();
    const p = await createProject(a, { name: "Riverside Remodel", mode: "quick_scope", notes: "Full interior remodel, phase 1" });
    expect((await getProject(a, p.id)).project.notes).toBe("Full interior remodel, phase 1");
  });

  it("sets and clears a cover photo from the same project", async () => {
    const a = await makeTenant();
    const p = await createProject(a, { name: "Cover", mode: "quick_scope" });
    const ph = await insertPhoto(a, p.id);
    expect((await setProjectCoverPhoto(a, p.id, ph.id)).coverPhotoId).toBe(ph.id);
    expect((await setProjectCoverPhoto(a, p.id, null)).coverPhotoId).toBeNull();
  });

  it("rejects photos from another project or org, and other orgs' projects", async () => {
    const a = await makeTenant();
    const b = await makeTenant();
    const p1 = await createProject(a, { name: "One", mode: "quick_scope" });
    const p2 = await createProject(a, { name: "Two", mode: "quick_scope" });
    const pb = await createProject(b, { name: "B", mode: "quick_scope" });
    const ph2 = await insertPhoto(a, p2.id);
    const phB = await insertPhoto(b, pb.id);
    await expect(setProjectCoverPhoto(a, p1.id, ph2.id)).rejects.toThrow(/not found/i);
    await expect(setProjectCoverPhoto(a, p1.id, phB.id)).rejects.toThrow(/not found/i);
    await expect(setProjectCoverPhoto(b, p1.id, null)).rejects.toThrow(/not found/i);
    await expect(setProjectCoverPhoto(a, p1.id, "not-a-uuid")).rejects.toThrow(/not found/i);
  });

  it("viewer cannot set a cover photo", async () => {
    const v = await makeTenant({ role: "viewer" });
    await expect(setProjectCoverPhoto(v, "00000000-0000-0000-0000-000000000000", null)).rejects.toThrow(/permission/i);
  });
});
