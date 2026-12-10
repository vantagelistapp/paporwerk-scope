import "server-only";
import { and, eq, gt, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/server/db";
import { auditEvents, projects } from "@/server/db/schema";
import type { OrgContext } from "@/server/context";
import { assertRole } from "@/server/context";
import { owned } from "@/server/tenancy";
import { createCustomer, createProject, createProperty, type CustomerInput, type ProjectInput, type PropertyInput } from "@/server/services/projects";
import { prepareStartFromTemplate, startProjectFromTemplate, type StartFromTemplateInput } from "@/server/services/templates";

export interface NewProjectSetup {
  /** Client nonce for this submission: a repeated submit returns the project it already created. */
  requestId?: string | null;
  /** Existing customer id, or details for a new one. */
  customerId?: string | null;
  newCustomer?: z.input<typeof CustomerInput> | null;
  /** Existing property id, or details for a new one (linked to the chosen/new customer). */
  propertyId?: string | null;
  newProperty?: Omit<z.input<typeof PropertyInput>, "customerId"> | null;
  project: Omit<z.input<typeof ProjectInput>, "propertyId" | "customerId">;
  /** Optional "Start from template" step. */
  template?: z.input<typeof StartFromTemplateInput> | null;
}

export type NewProjectResult = { project: typeof projects.$inferSelect; itemIds: string[]; replayed: boolean };

/**
 * New-project flow in one transaction: customer, property, project, room/area and template items
 * are all created or none are, so a failed step never leaves a half-created project that a retry
 * would duplicate. The template choice is validated before anything is written (unknown item keys
 * dropped; none left → not found). With `requestId`, a double submit replays the first result.
 */
export async function setUpNewProject(ctx: OrgContext, input: NewProjectSetup): Promise<NewProjectResult> {
  assertRole(ctx, "member");
  const requestId = z.string().uuid().optional().nullable().parse(input.requestId) ?? null;
  const pick = input.template ? await prepareStartFromTemplate(ctx, input.template) : null;

  return db.transaction(async (tx) => {
    if (requestId) {
      // Serialise submissions carrying the same nonce, then replay one that already committed.
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`new_project:${ctx.orgId}:${requestId}`}))`);
      const [done] = await tx
        .select({ projectId: auditEvents.projectId })
        .from(auditEvents)
        .where(and(
          eq(auditEvents.orgId, ctx.orgId), eq(auditEvents.userId, ctx.userId), eq(auditEvents.action, "project.create"),
          sql`${auditEvents.metadata}->>'requestId' = ${requestId}`, gt(auditEvents.createdAt, sql`now() - interval '1 day'`),
        ))
        .limit(1);
      if (done?.projectId) return { project: await owned(ctx, projects, done.projectId, "Project", tx), itemIds: [], replayed: true };
    }

    let customerId = input.customerId || null;
    if (input.newCustomer) customerId = (await createCustomer(ctx, input.newCustomer, tx)).id;
    let propertyId = input.propertyId || null;
    if (input.newProperty) propertyId = (await createProperty(ctx, { ...input.newProperty, customerId }, tx)).id;
    const project = await createProject(ctx, { ...input.project, propertyId, customerId }, { tx, auditMeta: requestId ? { requestId } : undefined });
    const itemIds = pick ? (await startProjectFromTemplate(ctx, project.id, pick, tx)).itemIds : [];
    return { project, itemIds, replayed: false };
  });
}
