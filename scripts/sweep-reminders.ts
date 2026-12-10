/**
 * Send due schedule reminders once (the worker does this every minute; app requests also nudge it).
 *   npm run reminders                      # now
 *   npm run reminders -- --at=2027-01-15T13:01:00Z   # simulate a later time (tests / ops)
 */
import { sweepDueReminders } from "@/server/services/schedule";

const at = process.argv.find((a) => a.startsWith("--at="))?.slice(5);
const now = at ? new Date(at) : new Date();
if (Number.isNaN(now.getTime())) {
  console.error("Invalid --at time");
  process.exit(1);
}
sweepDueReminders(now)
  .then((r) => {
    console.log(`reminders: ${r.sent} sent, ${r.skipped} skipped (already started)`);
    process.exit(0);
  })
  .catch((e) => {
    console.error(e);
    process.exit(1);
  });
