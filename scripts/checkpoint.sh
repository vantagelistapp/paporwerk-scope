#!/usr/bin/env bash
# Commit current work (if any) and back up the repo as a git bundle to the shared project folder.
set -euo pipefail
cd "$(dirname "$0")/.."
git add -A
git diff --cached --quiet || git commit -qm "${1:-checkpoint: automated continuation snapshot}"
mkdir -p /mnt/project-files/paporwerk-scope
git bundle create /mnt/project-files/paporwerk-scope/paporwerk-scope.bundle --all >/dev/null 2>&1
echo "$(date -u +%FT%TZ) checkpoint $(git rev-parse --short HEAD)" | tee -a /mnt/project-files/paporwerk-scope/checkpoints.log
