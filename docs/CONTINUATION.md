# Continuation — read this first when resuming

Owner session: `session_01J68zg2bU6vrAjtqNWsUYry` (project thread "Build Paporwerk Scope platform").

## How unattended execution works
- **Runs in Anthropic's cloud**, not on John's computer. John's machine does NOT need to stay awake.
- **Hourly scheduled task** `trig_01U3HRiwGJaoUZechLkjFXkJ` ("Paporwerk Scope build: hourly continuation", fires at :55 every hour UTC) wakes this same session with resume instructions. If a turn is already running, the wake waits until it ends (no parallel duplicate turn).
- **Execution lock**: `scripts/continuation-lock.sh acquire <session>` → lock file `/mnt/project-files/paporwerk-scope/continuation.lock`, stale after 90 min. Any other session must not work while it's held.
- **Checkpoints**: `scripts/checkpoint.sh "<msg>"` commits and writes a git bundle to `/mnt/project-files/paporwerk-scope/paporwerk-scope.bundle` (shared project folder survives container resets; the container disk does not).
- **Usage-limit resets**: if a wake lands while the usage limit is exhausted, it cannot run; the next hourly wake retries. Not verifiable in advance.

## Restore after a container reset
```bash
git clone /mnt/project-files/paporwerk-scope/paporwerk-scope.bundle /home/user/paporwerk-scope
cd /home/user/paporwerk-scope && npm ci
service postgresql start
su postgres -c "psql -c \"CREATE USER scope WITH PASSWORD 'scope' SUPERUSER;\"" || true
su postgres -c "createdb -O scope scope_dev"; su postgres -c "createdb -O scope scope_test"
npm run db:migrate && DATABASE_URL=postgres://scope:scope@localhost:5432/scope_test npm run db:migrate
npm run db:seed && DATABASE_URL=postgres://scope:scope@localhost:5432/scope_test npm run db:seed
npm test
```

## Verification state of the mechanism
| Piece | State |
|---|---|
| Hourly scheduled task created | ✅ created 2026-12-05 09:55 UTC, next run 10:55 UTC |
| Scheduled wake actually delivered | ✅ verified 09:59:29 UTC (see RESUME_LOG) |
| Execution lock acquire/refuse | ✅ tested (second owner refused) |
| Bundle backup to shared folder | ✅ |
| Resume after usage-limit reset | ⚠️ cannot be tested ahead of time; hourly retry is the fallback |

## Next executable action
DONE so far: build, e2e acceptance (re-verified after security fixes), Docker image boots + migrates + health OK, security audit (7 fixes), CONTRACTS.md.

Backlog (work top to bottom; checkpoint after each):
1. Documents: don't repeat property name when it equals the address line (snapshot "Property / Project" block).
2. Add a Content-Security-Policy header (allow self, blob:, data: images, media from self) — verify capture, photos, PDF download still work.
3. Postgres-backed rate limiter (replace in-memory `rateLimit` for login/register/share) so limits survive restarts/replicas.
4. Lower max photos per upload request to 10 (`/api/uploads/photo`).
5. Consolidate tests/e2e/flow*.mjs into one script `npm run e2e` (CHROME_PATH, BASE env) and document it.
6. When the backlog is empty and only John-dependent items remain (GitHub, Railway, real-device mic test, legal review), delete the hourly scheduled task trig_01U3HRiwGJaoUZechLkjFXkJ, release the lock, and post a final summary in the thread.
