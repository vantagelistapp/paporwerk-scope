import "server-only";
import { and, asc, desc, eq, inArray, ne } from "drizzle-orm";
import { db } from "@/server/db";
import { areas, projects, walkthroughs } from "@/server/db/schema";
import type { OrgContext } from "@/server/context";
import { can } from "@/server/context";
import { AppError } from "@/server/errors";
import { inOrg } from "@/server/tenancy";
import { WALKTHROUGH_MODES } from "@/app/app/projects/[id]/capture/_context";
import { QUEUE_ORG_FIELD, QUEUE_OWNER_CODE, QUEUE_USER_FIELD } from "@/lib/offline/queue-logic";

/** How many recent projects are mirrored to the device for offline capture. */
export const OFFLINE_RECENT_PROJECTS = 15;

export interface OfflineBootstrap {
  /** Who the device's offline captures will belong to. Not secret, but per-user: kept in IndexedDB, never in cached HTML. */
  identity: { userId: string; orgId: string; role: OrgContext["role"]; canCapture: boolean };
  projects: {
    id: string;
    name: string;
    referenceNumber: string;
    areas: { id: string; name: string }[];
    /** Open walkthrough that offline captures join (walkthrough-mode projects), like the online capture hub. */
    walkthroughId: string | null;
  }[];
  generatedAt: string;
}

/**
 * Data the offline capture shell needs, fetched by the app while online (GET /api/offline/bootstrap,
 * no-store) and kept on the device until logout: the current identity and the org's most recently
 * updated non-archived projects with their areas.
 */
export async function offlineBootstrap(ctx: OrgContext): Promise<OfflineBootstrap> {
  const rows = await db
    .select({ id: projects.id, name: projects.name, referenceNumber: projects.referenceNumber, mode: projects.mode })
    .from(projects)
    .where(inOrg(ctx, projects, ne(projects.status, "archived")))
    .orderBy(desc(projects.updatedAt))
    .limit(OFFLINE_RECENT_PROJECTS);
  const ids = rows.map((r) => r.id);
  const areaRows = ids.length
    ? await db
        .select({ id: areas.id, name: areas.name, projectId: areas.projectId })
        .from(areas)
        .where(inOrg(ctx, areas, inArray(areas.projectId, ids)))
        .orderBy(asc(areas.sortOrder), asc(areas.createdAt))
    : [];
  const walkRows = ids.length
    ? await db
        .select({ id: walkthroughs.id, projectId: walkthroughs.projectId })
        .from(walkthroughs)
        .where(inOrg(ctx, walkthroughs, and(inArray(walkthroughs.projectId, ids), eq(walkthroughs.status, "in_progress"))))
        .orderBy(desc(walkthroughs.startedAt))
    : [];
  return {
    identity: { userId: ctx.userId, orgId: ctx.orgId, role: ctx.role, canCapture: can(ctx, "capture") },
    projects: rows.map(({ mode, ...r }) => ({
      ...r,
      areas: areaRows.filter((a) => a.projectId === r.id).map((a) => ({ id: a.id, name: a.name })),
      walkthroughId: WALKTHROUGH_MODES.has(mode) ? (walkRows.find((w) => w.projectId === r.id)?.id ?? null) : null,
    })),
    generatedAt: new Date().toISOString(),
  };
}

/**
 * 403 with `code: "queue_owner"`: the offline queue treats it as "held" (kept, synced when the right
 * account signs back in), not as a rejection the user has to deal with.
 */
export class QueueOwnerError extends AppError {
  readonly apiCode = QUEUE_OWNER_CODE;
  constructor() {
    super("forbidden", "This capture was saved on this device by a different account. Sign in as that account to sync it, or discard it.");
  }
}

/**
 * Rejects a queued capture that was saved on this device by a different user or in a different
 * organization than the current session (e.g. someone else signed in on a shared phone). The client
 * already holds such items back; this is the server-side guarantee. Captures without the stamp
 * (older queue versions, direct uploads) are accepted as before.
 */
export function assertQueueOwner(ctx: OrgContext, fields: { get(name: string): unknown } | Record<string, unknown>) {
  const read = (k: string): string | null => {
    const v = typeof (fields as { get?: unknown }).get === "function" ? (fields as { get(n: string): unknown }).get(k) : (fields as Record<string, unknown>)[k];
    return typeof v === "string" && v !== "" ? v : null;
  };
  const user = read(QUEUE_USER_FIELD);
  const org = read(QUEUE_ORG_FIELD);
  if ((user && user !== ctx.userId) || (org && org !== ctx.orgId))
    throw new QueueOwnerError();
}
