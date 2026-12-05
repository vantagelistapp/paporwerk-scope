#!/usr/bin/env bash
# Project execution lock for unattended continuation.
# Lock file lives in the shared project folder so any session (this one or a fresh one) sees it.
#   acquire <owner>  -> exit 0 if acquired/refreshed by same owner or stale (>90 min), 1 if held by another active owner
#   release <owner>  -> removes lock if owned
#   status           -> prints lock
set -euo pipefail
LOCK=${CONTINUATION_LOCK:-/mnt/project-files/paporwerk-scope/continuation.lock}
STALE_SEC=${STALE_SEC:-5400}
cmd=${1:-status}; owner=${2:-unknown}
now=$(date +%s)
read_lock() { [ -f "$LOCK" ] && cat "$LOCK" || true; }
case "$cmd" in
  acquire)
    cur=$(read_lock)
    if [ -n "$cur" ]; then
      cur_owner=$(echo "$cur" | cut -d' ' -f1); cur_ts=$(echo "$cur" | cut -d' ' -f2)
      if [ "$cur_owner" != "$owner" ] && [ $((now - cur_ts)) -lt "$STALE_SEC" ]; then
        echo "HELD by $cur_owner since $(date -u -d @"$cur_ts" +%FT%TZ)"; exit 1
      fi
    fi
    echo "$owner $now" > "$LOCK"; echo "ACQUIRED by $owner at $(date -u +%FT%TZ)";;
  release)
    cur=$(read_lock); [ "$(echo "$cur" | cut -d' ' -f1)" = "$owner" ] && rm -f "$LOCK" && echo released || echo "not owner";;
  status) cur=$(read_lock); [ -n "$cur" ] && echo "$cur (age $((now - $(echo "$cur" | cut -d' ' -f2)))s)" || echo "no lock";;
esac
