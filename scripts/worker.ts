/** Background worker: drains the Postgres job queue. Run as a separate Railway service: `npm run worker`. */
import { runPendingJobs } from "@/server/jobs";
import { enforceBillingGrace } from "@/server/billing";
// Job handlers register themselves on import (keep this list in sync with job types).
import "@/server/services/ai-drafting";
import "@/server/services/notifications";
import "@/server/services/push";
import "@/server/integrations/quickbooks/sync";
import "@/server/integrations/google/sync";
import { sweepDueReminders } from "@/server/services/schedule";

const GRACE_SWEEP_MS = 15 * 60_000;
let lastGraceSweep = 0;
const REMINDER_SWEEP_MS = 60_000;
let lastReminderSweep = 0;
async function loop() {
  for (;;) {
    const n = await runPendingJobs(20).catch((e) => (console.error(e), 0));
    if (Date.now() - lastGraceSweep > GRACE_SWEEP_MS) {
      lastGraceSweep = Date.now();
      // Past-due subscriptions whose grace period ended → Free plan (data is never deleted).
      await enforceBillingGrace().catch((e) => console.error("[billing] grace sweep failed", e));
    }
    if (Date.now() - lastReminderSweep > REMINDER_SWEEP_MS) {
      lastReminderSweep = Date.now();
      // Schedule reminders (idempotent: each is stamped in the same transaction as its notifications).
      await sweepDueReminders().catch((e) => console.error("[schedule] reminder sweep failed", e));
    }
    if (n === 0) await new Promise((r) => setTimeout(r, 5000));
  }
}
loop();
