import "server-only";
import { db, type DbOrTx } from "./db";
import { auditEvents } from "./db/schema";
import type { OrgContext } from "./context";

/** Pass `metadata.projectId` so the event shows in the project activity feed. */
export async function audit(
  ctx: Pick<OrgContext, "orgId" | "userId" | "ip"> | null,
  action: string,
  entity?: { type: string; id: string },
  metadata?: Record<string, unknown>,
  tx: DbOrTx = db,
) {
  await tx.insert(auditEvents).values({
    orgId: ctx?.orgId ?? null,
    userId: ctx?.userId ?? null,
    projectId: typeof metadata?.projectId === "string" ? metadata.projectId : null,
    action,
    entityType: entity?.type,
    entityId: entity?.id,
    metadata: metadata ?? null,
    ip: ctx?.ip ?? null,
  });
}
