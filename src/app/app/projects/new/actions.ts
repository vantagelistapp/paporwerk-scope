"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireCtx } from "@/server/auth/session";
import { toResult, type ActionResult } from "@/server/action";
import { AppError } from "@/server/errors";
import { projectLimitStatus, setProjectCoverPhoto } from "@/server/services/projects";
import { setUpNewProject } from "@/server/services/project-setup";
import type { ProjectMode } from "@/lib/contracts/domain";

/**
 * Without a cover photo the action redirects. With `hasCover=1` it returns the new project id and
 * destination so the client can upload the cover photo first, then navigate.
 */
export type CreateProjectResult = ActionResult<{ projectId: string; dest: string } | undefined> | { ok: false; error: string; limit: true };

const DEST: Record<ProjectMode, string> = {
  quick_scope: "capture", walkthrough: "capture", condition_report: "capture", project_documentation: "capture",
  punch_list: "punch", change_order: "change-orders",
};

export async function createProjectAction(_prev: unknown, fd: FormData): Promise<CreateProjectResult> {
  const ctx = await requireCtx();
  const s = (k: string) => {
    const v = fd.get(k);
    return typeof v === "string" ? v.trim() : "";
  };
  let dest: string;
  let projectId: string;
  try {
    // Check the plan limit before creating any property/customer so nothing is left half-created.
    const lim = await projectLimitStatus(ctx);
    if (!lim.allowed) throw new AppError("limit", `The ${lim.planName} plan includes ${lim.limit} active projects. Complete or archive a project, or change plans.`);

    // Optional "Start from template": validated inside setUpNewProject before anything is created.
    let template: { templateId: string; itemKeys: unknown; areaName: string } | null = null;
    if (s("templateId")) {
      let keys: unknown = [];
      try {
        keys = JSON.parse(s("templateItems") || "[]");
      } catch {
        keys = [];
      }
      template = { templateId: s("templateId"), itemKeys: keys, areaName: s("templateArea") };
    }

    const customerChoice = s("customerChoice");
    const propertyChoice = s("propertyChoice");
    let newProperty: Parameters<typeof setUpNewProject>[1]["newProperty"] = null;
    if (propertyChoice === "new") {
      const address = s("propertyAddress");
      const name = s("propertyName") || address;
      if (!name) throw new AppError("invalid", "Enter a property name or address");
      newProperty = { name, addressLine1: address, city: s("propertyCity"), region: s("propertyRegion"), postalCode: s("propertyPostal") };
    }

    // Customer, property, project, room and template items are created in one transaction; the
    // client nonce makes a repeated submit return the project it already created.
    const { project } = await setUpNewProject(ctx, {
      requestId: s("requestId") || null,
      customerId: customerChoice && customerChoice !== "new" ? customerChoice : null,
      newCustomer: customerChoice === "new" ? { name: s("customerName"), email: s("customerEmail"), phone: s("customerPhone") } : null,
      propertyId: propertyChoice && propertyChoice !== "new" ? propertyChoice : null,
      newProperty,
      project: { name: s("name"), mode: s("mode") as ProjectMode, description: s("description"), notes: s("notes") },
      template: template as Parameters<typeof setUpNewProject>[1]["template"],
    });
    projectId = project.id;
    dest = template ? `/app/projects/${project.id}/scope` : `/app/projects/${project.id}/${DEST[project.mode as ProjectMode] ?? "capture"}`;
  } catch (e) {
    if (e instanceof AppError && e.code === "limit") return { ok: false, error: e.message, limit: true };
    return toResult(() => Promise.reject(e));
  }
  revalidatePath("/app/projects");
  revalidatePath("/app");
  if (s("hasCover") === "1") return { ok: true, data: { projectId, dest } };
  redirect(dest);
}

/** Attach an uploaded photo (already in this project) as the project's cover. */
export async function setProjectCoverAction(projectId: string, photoId: string): Promise<ActionResult<void>> {
  const ctx = await requireCtx();
  const r = await toResult(async () => {
    await setProjectCoverPhoto(ctx, projectId, photoId);
  });
  if (r.ok) {
    revalidatePath("/app/projects");
    revalidatePath(`/app/projects/${projectId}`, "layout");
  }
  return r;
}
