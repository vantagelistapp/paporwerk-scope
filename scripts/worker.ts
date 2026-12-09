/** Background worker: drains the Postgres job queue. Run as a separate Railway service: `npm run worker`. */
import { runPendingJobs } from "@/server/jobs";
// Job handlers register themselves on import (keep this list in sync with job types).
import "@/server/services/ai-drafting";
async function loop() {
  for (;;) {
    const n = await runPendingJobs(20).catch((e) => (console.error(e), 0));
    if (n === 0) await new Promise((r) => setTimeout(r, 5000));
  }
}
loop();
