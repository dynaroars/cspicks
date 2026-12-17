#!/usr/bin/env bash
# Weekly automation watchdog (replaces .github/workflows/automation-watchdog.yml).
# Checks GitHub for stale open PRs (>10 days) or silent cloud routines (no [scheduled:*]
# PR/Issue in 10 days) and opens, updates, or closes the "Automation watchdog (automated)" Issue.
set -euo pipefail

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
LOG_DIR="$REPO_DIR/logs/cron"
LOG_FILE="$LOG_DIR/watchdog.log"
STATUS_FILE="$LOG_DIR/watchdog.status"
LOCK_FILE="$LOG_DIR/watchdog.lock"
export PATH="/usr/local/bin:/usr/bin:/bin:$PATH"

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
  STALE_PR_DAYS="${STALE_PR_DAYS:-10}"
  QUIET_DAYS="${QUIET_DAYS:-10}"
  TITLE="Automation watchdog (automated)"
  PR_CUTOFF=$(date -u -d "-${STALE_PR_DAYS} days" +%Y-%m-%dT%H:%M:%SZ)
  QUIET_CUTOFF=$(date -u -d "-${QUIET_DAYS} days" +%Y-%m-%d)
  PROBLEMS=""

  STALE=$(gh pr list --repo "$GH_REPO" --state open --limit 100 --json number,title,createdAt \
    --jq ".[] | select(.createdAt < \"$PR_CUTOFF\") | \"- #\(.number) \(.title) (opened \(.createdAt[:10]))\"")
  if [ -n "$STALE" ]; then
    PROBLEMS+="### PRs open more than ${STALE_PR_DAYS} days"$'\n'
    PROBLEMS+="The auditor may have stopped, or these PRs are stuck (red CI, conflict, rejected but not closed)."$'\n\n'
    PROBLEMS+="$STALE"$'\n\n'
  fi

  SCHEDULED_PRS=$(gh search prs --repo "$GH_REPO" "scheduled" --created ">=${QUIET_CUTOFF}" --limit 100 --json title \
    --jq '[.[] | select(.title | startswith("[scheduled:"))] | length')
  SCHEDULED_ISSUES=$(gh search issues --repo "$GH_REPO" "scheduled" --created ">=${QUIET_CUTOFF}" --limit 100 --json title \
    --jq '[.[] | select(.title | startswith("[scheduled:"))] | length')
  if [ "$SCHEDULED_PRS" -eq 0 ] && [ "$SCHEDULED_ISSUES" -eq 0 ]; then
    PROBLEMS+="### No scheduled output in ${QUIET_DAYS} days"$'\n'
    PROBLEMS+="No \`[scheduled:*]\` PR or Issue since ${QUIET_CUTOFF}. The cloud routines have likely stopped; check https://claude.ai/code/routines and the environment."$'\n\n'
  fi

  EXISTING=$(gh issue list --repo "$GH_REPO" --state open --search "\"$TITLE\" in:title" --json number --jq '.[0].number // empty')
  if [ -z "$PROBLEMS" ]; then
    echo "All checks passed."
    if [ -n "$EXISTING" ]; then
      gh issue close "$EXISTING" --repo "$GH_REPO" --comment "Checks passed on $(date -u +%Y-%m-%d) (local cron on $(hostname -s)). Closing."
    fi
    record_status "ok" "all checks passed"
  else
    BODY_FILE=$(mktemp)
    trap 'rm -f "$BODY_FILE"; record_status "failed" "exit $?"' ERR
    {
      echo "Watchdog run from $(date -u +%Y-%m-%d) (local cron on $(hostname -s)). See \`docs/AUTOMATION.md\`."
      echo
      printf '%s' "$PROBLEMS"
    } > "$BODY_FILE"
    cat "$BODY_FILE"
    if [ -n "$EXISTING" ]; then
      gh issue comment "$EXISTING" --repo "$GH_REPO" --body-file "$BODY_FILE"
    else
      gh issue create --repo "$GH_REPO" --title "$TITLE" --body-file "$BODY_FILE"
    fi
    rm -f "$BODY_FILE"
    record_status "ok" "reported issues to GitHub"
  fi
  echo "=== done $(date -Iseconds) ==="
} >> "$LOG_FILE" 2>&1
