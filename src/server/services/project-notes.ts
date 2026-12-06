import "server-only";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/server/db";
import { projects } from "@/server/db/schema";
import type { OrgContext } from "@/server/context";
import { assertRole } from "@/server/context";
import { inOrg, owned } from "@/server/tenancy";
import { audit } from "@/server/audit";

/** Free-form project notes (the "Notes" tab on the project screen). Max 20k chars; blank clears. */
export const ProjectNotesInput = z.string().max(20000, "Notes are too long").transform((v) => (v.trim() ? v : null));

export async function updateProjectNotes(ctx: OrgContext, projectId: string, notes: string): Promise<{ notes: string | null; updatedAt: Date }> {
  assertRole(ctx, "member");
  const cur = await owned(ctx, projects, projectId, "Project");
  const value = ProjectNotesInput.parse(notes);
  if (value === cur.notes) return { notes: cur.notes, updatedAt: cur.updatedAt };
  const [p] = await db.update(projects).set({ notes: value, updatedAt: new Date() }).where(inOrg(ctx, projects, eq(projects.id, projectId))).returning();
  await audit(ctx, "project.notes_update", { type: "project", id: projectId }, { projectId, length: value?.length ?? 0 });
  return { notes: p.notes, updatedAt: p.updatedAt };
}
