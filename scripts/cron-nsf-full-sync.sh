#!/usr/bin/env bash
# Quarterly full NSF resync (replaces .github/workflows/nsf-full-sync.yml).
# Runs `npm run sync:nsf:all`, verifies completeness and award-count sanity,
# validates the repo, and commits + pushes directly to main.
# Pass --allow-drop to proceed even if award count drops more than MAX_DROP_PERCENT.
set -euo pipefail

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
LOG_DIR="$REPO_DIR/logs/cron"
LOG_FILE="$LOG_DIR/nsf-full.log"
STATUS_FILE="$LOG_DIR/nsf-full.status"
LOCK_FILE="$LOG_DIR/nsf-full.lock"
export PATH="/usr/local/bin:/usr/bin:/bin:$PATH"
export GIT_TERMINAL_PROMPT=0

ALLOW_DROP=false
if [ "${1:-}" = "--allow-drop" ]; then ALLOW_DROP=true; fi

mkdir -p "$LOG_DIR"
exec 9>"$LOCK_FILE"
if ! flock -n 9; then
  echo "=== $(date -Iseconds) skipped (already running) ===" >> "$LOG_FILE"
  exit 0
fi

record_status() {
  printf '%s\t%s\t%s\n' "$(date -Iseconds)" "$1" "$2" > "$STATUS_FILE"
}

trap 'record_status "failed" "exit $?"' ERR

{
  echo "=== $(date -Iseconds) ==="
  cd "$REPO_DIR"

  GH_REPO="${GH_REPO:-dynaroars/cspicks}"
  MAX_DROP_PERCENT="${MAX_DROP_PERCENT:-3}"

  BRANCH=$(git rev-parse --abbrev-ref HEAD)
  if [ "$BRANCH" != "main" ] || ! git diff --quiet || ! git diff --cached --quiet; then
    echo "ABORT: repo must be clean on main (currently on $BRANCH)"
    record_status "failed" "working tree not clean on main"
    exit 1
  fi

  git pull --ff-only origin main

  BEFORE=$(node -e "const d=require('./public/nsf-awards.json'); console.log((d.awards||[]).length)" 2>/dev/null || echo 0)
  echo "Awards before sync: $BEFORE"

  if ! npm run sync:nsf:all; then
    echo "ABORT: sync:nsf:all failed; keeping .nsf-sync-cache.json for resume"
    gh issue create --repo "$GH_REPO" \
      --title "[scheduled:nsf-full] NSF resync incomplete ($(date -u +%Y-%m-%d))" \
      --body "Local quarterly NSF resync on \`$(hostname -s)\` exited non-zero. Check \`$LOG_FILE\` and re-run \`scripts/cron-nsf-full-sync.sh\` (cache preserved)."
    record_status "failed" "sync:nsf:all failed"
    exit 1
  fi

  COMPLETE=$(node -e "const c=require('./public/nsf-awards.json').coverage||{}; console.log(c.complete===true && c.failures===0 ? 'yes' : 'no')")
  AFTER=$(node -e "const d=require('./public/nsf-awards.json'); console.log((d.awards||[]).length)")
  echo "complete=$COMPLETE before=$BEFORE after=$AFTER"

  if [ "$COMPLETE" != "yes" ]; then
    git checkout -- public/nsf-awards.json public/nsf-name-crosswalk.csv
    gh issue create --repo "$GH_REPO" \
      --title "[scheduled:nsf-full] NSF resync incomplete ($(date -u +%Y-%m-%d))" \
      --body "Local quarterly NSF resync on \`$(hostname -s)\` finished with incomplete coverage or failures. Reverted tracked files; cache preserved in \`.nsf-sync-cache.json\`. See \`$LOG_FILE\`."
    record_status "failed" "incomplete coverage"
    exit 1
  fi

  if git diff --quiet public/nsf-awards.json public/nsf-name-crosswalk.csv; then
    echo "No changes."
    rm -f .nsf-sync-cache.json
    record_status "ok" "no changes ($AFTER awards)"
    echo "=== done $(date -Iseconds) ==="
    exit 0
  fi

  if [ "$BEFORE" -gt 0 ] && [ $(( (BEFORE - AFTER) * 100 / BEFORE )) -gt "$MAX_DROP_PERCENT" ] && [ "$ALLOW_DROP" != "true" ]; then
    STATS=$(git diff --stat public/nsf-awards.json public/nsf-name-crosswalk.csv | tail -1)
    git checkout -- public/nsf-awards.json public/nsf-name-crosswalk.csv
    gh issue create --repo "$GH_REPO" \
      --title "[scheduled:nsf-full] NSF resync dropped awards ($BEFORE -> $AFTER)" \
      --body "Local quarterly NSF resync on \`$(hostname -s)\` dropped awards by more than ${MAX_DROP_PERCENT}% ($BEFORE -> $AFTER). Reverted without committing. Diff was: $STATS. Re-run with \`--allow-drop\` if expected."
    record_status "failed" "award drop $BEFORE -> $AFTER"
    exit 1
  fi

  if ! (npm test && npm run typecheck && npm run build && npm run check:size && git diff --check); then
    echo "ABORT: validation failed, reverting"
    git checkout -- public/nsf-awards.json public/nsf-name-crosswalk.csv
    record_status "failed" "validation failed"
    exit 1
  fi

  git add public/nsf-awards.json public/nsf-name-crosswalk.csv
  git commit -m "data(nsf): quarterly full NSF resync ($(date -u +%Y-%m-%d))

Automated: scripts/cron-nsf-full-sync.sh via cron.
Awards: $BEFORE -> $AFTER (coverage complete, 0 failures)."

  if git push origin main; then
    echo "Pushed successfully."
    rm -f .nsf-sync-cache.json
    record_status "ok" "pushed ($BEFORE -> $AFTER awards)"
  else
    echo "WARNING: push failed (commit is local on main; push manually)."
    record_status "failed" "committed locally but push failed"
    exit 1
  fi
  echo "=== done $(date -Iseconds) ==="
} >> "$LOG_FILE" 2>&1
