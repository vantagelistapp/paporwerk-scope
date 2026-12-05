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
| Scheduled wake actually delivered | ⏳ one-shot test wake set for 09:59 UTC — see RESUME_LOG |
| Execution lock acquire/refuse | ✅ tested (second owner refused) |
| Bundle backup to shared folder | ✅ |
| Resume after usage-limit reset | ⚠️ cannot be tested ahead of time; hourly retry is the fallback |

## Next executable action
1. Consolidate migrations (lanes used `db:push`): regenerate `drizzle/0000_init.sql`, migrate fresh DBs, run seed + full tests.
2. `npm run build` (production) and fix errors.
3. Run the app and verify the acceptance flow end to end in a mobile viewport with Playwright: register → create property/project → capture (typed note + audio upload) → photos → scope items → correct → pricing → generate PDF → approve → revise → share link → acknowledgment → org export.
4. Fix integration issues found; swap Lane I's local `groupScopeItems` for `src/lib/scope/group.ts`; add `outputFileTracingIncludes` for Geist fonts; HTTP Range support in `/api/media`.
5. Update docs/CONTRACTS.md with lane schema changes.
6. Deployment prep (Dockerfile/railway config) — actual deploy blocked on John (GitHub repo + Railway access + secrets).
