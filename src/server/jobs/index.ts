import "server-only";
import { sql, eq } from "drizzle-orm";
import { db } from "@/server/db";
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

export async function enqueue(type: string, payload: Record<string, unknown>, orgId?: string, runAt?: Date) {
  const [j] = await db.insert(jobs).values({ type, payload, orgId: orgId ?? null, runAt: runAt ?? new Date() }).returning({ id: jobs.id });
  return j.id;
}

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
