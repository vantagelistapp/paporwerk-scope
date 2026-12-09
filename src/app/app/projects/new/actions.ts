"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireCtx } from "@/server/auth/session";
import { toResult, type ActionResult } from "@/server/action";
import { AppError } from "@/server/errors";
import { createCustomer, createProject, createProperty, projectLimitStatus, setProjectCoverPhoto } from "@/server/services/projects";
import type { ProjectMode } from "@/lib/contracts/domain";
import { StartFromTemplateInput, getTemplate, startProjectFromTemplate } from "@/server/services/templates";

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

    // Optional "Start from template": validated before anything is created.
    let fromTemplate: ReturnType<typeof StartFromTemplateInput.parse> | null = null;
    if (s("templateId")) {
      let keys: unknown = [];
      try {
        keys = JSON.parse(s("templateItems") || "[]");
      } catch {
        keys = [];
      }
      fromTemplate = StartFromTemplateInput.parse({ templateId: s("templateId"), itemKeys: keys, areaName: s("templateArea") });
      await getTemplate(ctx, fromTemplate.templateId);
    }

    let customerId: string | null = null;
    const customerChoice = s("customerChoice");
    if (customerChoice === "new") {
      const c = await createCustomer(ctx, { name: s("customerName"), email: s("customerEmail"), phone: s("customerPhone") });
      customerId = c.id;
    } else if (customerChoice) customerId = customerChoice;

    let propertyId: string | null = null;
    const propertyChoice = s("propertyChoice");
    if (propertyChoice === "new") {
      const address = s("propertyAddress");
      const name = s("propertyName") || address;
      if (!name) throw new AppError("invalid", "Enter a property name or address");
      const p = await createProperty(ctx, { name, addressLine1: address, city: s("propertyCity"), region: s("propertyRegion"), postalCode: s("propertyPostal"), customerId });
      propertyId = p.id;
    } else if (propertyChoice) propertyId = propertyChoice;

    const project = await createProject(ctx, { name: s("name"), mode: s("mode") as ProjectMode, propertyId, customerId, description: s("description"), notes: s("notes") });
    projectId = project.id;
    dest = `/app/projects/${project.id}/${DEST[project.mode as ProjectMode] ?? "capture"}`;
    if (fromTemplate) {
      await startProjectFromTemplate(ctx, project.id, fromTemplate);
      dest = `/app/projects/${project.id}/scope`;
    }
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
