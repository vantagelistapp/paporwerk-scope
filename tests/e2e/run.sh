#!/usr/bin/env bash
# End-to-end acceptance run against a running production server.
#   BASE=http://localhost:3100 CHROME_PATH=/usr/bin/google-chrome tests/e2e/run.sh
# Needs DATABASE_URL (to upgrade the throwaway org to Pro for sharing).
set -euo pipefail
cd "$(dirname "$0")/../.."
out=$(node tests/e2e/flow1.mjs); echo "$out"
url=$(echo "$out" | awk '/^URL/{print $2}'); pid=$(echo "$url" | sed -E 's#.*/projects/([0-9a-f-]{36}).*#\1#')
org=$(psql -tA "${DATABASE_URL:-postgres://scope:scope@localhost/scope_dev}" -c "select org_id from projects where id='$pid'")
npx tsx scripts/set-plan.ts "$org" pro
node tests/e2e/flow2.mjs "$url"
node tests/e2e/flow3.mjs "$pid"
node tests/e2e/desktop.mjs "$pid"
echo "E2E OK — screenshots in /tmp/shots"
