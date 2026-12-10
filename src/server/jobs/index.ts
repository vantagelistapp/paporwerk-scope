import "server-only";
import { sql, eq } from "drizzle-orm";
import { after } from "next/server";
import { db, type DbOrTx } from "@/server/db";
import { jobs } from "@/server/db/schema";

/**
 * Postgres-backed job queue (FOR UPDATE SKIP LOCKED). Jobs are drained inline after
 * the response via next/server `after()` and by `npm run worker` for retries/backlog.
 */
export type JobHandler = (payload: Record<string, unknown>) => Promise<void>;
const handlers = new Map<string, JobHandler>();
export function registerJob(type: string, h: JobHandler) {
  handlers.set(type, h);
}

/**
 * Queue a job. Pass `opts.tx` to enqueue inside the caller's transaction (the job only becomes
 * visible to workers once that transaction commits).
 */
export async function enqueue(type: string, payload: Record<string, unknown>, orgId?: string, runAt?: Date, opts: { tx?: DbOrTx; maxAttempts?: number } = {}) {
  const [j] = await (opts.tx ?? db)
    .insert(jobs)
    .values({ type, payload, orgId: orgId ?? null, runAt: runAt ?? new Date(), ...(opts.maxAttempts ? { maxAttempts: opts.maxAttempts } : {}) })
    .returning({ id: jobs.id });
  return j.id;
}

/** Queue many jobs of one type in a single insert. */
export async function enqueueMany(type: string, items: { payload: Record<string, unknown>; orgId?: string | null }[], opts: { maxAttempts?: number } = {}) {
  if (!items.length) return 0;
  await db.insert(jobs).values(items.map((i) => ({ type, payload: i.payload, orgId: i.orgId ?? null, ...(opts.maxAttempts ? { maxAttempts: opts.maxAttempts } : {}) })));
  return items.length;
}

/**
 * Job types whose handler lives in a module the current process may not have imported yet (a job
 * can be claimed by any process that drains the queue). Loading the module registers the handler.
 */
const LAZY_HANDLERS: Record<string, () => Promise<unknown>> = {
  "notifications.deliver": () => import("@/server/services/notifications"),
  "push.send": () => import("@/server/services/push"),
  "qbo.sync": () => import("@/server/integrations/quickbooks/sync"),
  "gcal.sync": () => import("@/server/integrations/google/sync"),
  "storage.purge_org": () => import("@/server/services/account-deletion"),
};

export async function runPendingJobs(limit = 10): Promise<number> {
  let n = 0;
  for (; n < limit; n++) {
    const claimed = await db.execute<{ id: string; type: string; payload: Record<string, unknown>; attempts: number; max_attempts: number }>(sql`
      update jobs set status = 'running', locked_at = now(), attempts = attempts + 1, updated_at = now()
      where id = (
        select id from jobs
        where (status = 'queued' and run_at <= now())
           or (status = 'running' and locked_at < now() - interval '10 minutes')
        order by run_at limit 1 for update skip locked)
      returning id, type, payload, attempts, max_attempts`);
    const job = claimed.rows[0];
    if (!job) break;
    if (!handlers.has(job.type) && LAZY_HANDLERS[job.type]) await LAZY_HANDLERS[job.type]().catch((e) => console.error(`[jobs] loading ${job.type}`, e));
    const h = handlers.get(job.type);
    try {
      if (!h) throw new Error(`No handler for job type ${job.type}`);
      await h(job.payload);
      await db.update(jobs).set({ status: "done", updatedAt: new Date() }).where(eq(jobs.id, job.id));
    } catch (e) {
      const failed = job.attempts >= job.max_attempts;
      await db
        .update(jobs)
        .set({
          status: failed ? "failed" : "queued",
          lastError: String((e as Error)?.message ?? e).slice(0, 2000),
          runAt: new Date(Date.now() + 2 ** job.attempts * 15000),
          updatedAt: new Date(),
        })
        .where(eq(jobs.id, job.id));
    }
  }
  return n;
}

/**
 * Best-effort: drain a few jobs right after the current request's response (Next.js `after()`),
 * so pushes go out without waiting for the worker. Outside a request (worker, tests) it does
 * nothing — the worker loop drains the queue there.
 */
export function kickJobs(limit = 10) {
  try {
    after(async () => {
      await runPendingJobs(limit).catch((e) => console.error("[jobs] kick failed", e));
    });
  } catch {
    /* not in a request scope */
  }
}
