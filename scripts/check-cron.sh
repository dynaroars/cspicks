#!/usr/bin/env bash
# Check (or --install) the local cron jobs that replace GitHub Actions.
# Usage:
#   scripts/check-cron.sh            # verify daemon, crontab entries, auth, and last-run status
#   scripts/check-cron.sh --install  # idempotently install/update the cspicks crontab entries
set -euo pipefail

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
LOG_DIR="$REPO_DIR/logs/cron"

# name | cron schedule | script | max days before considered overdue
JOBS=(
  "watchdog|0 8 * * 1|$REPO_DIR/scripts/cron-watchdog.sh|10"
  "nsf-full|0 3 2 1,4,7,10 *|$REPO_DIR/scripts/cron-nsf-full-sync.sh|100"
  "dblp-core-extra|30 3 6 1,4,7,10 *|$REPO_DIR/scripts/cron-dblp-core-extra.sh|100"
)

if [ "${1:-}" = "--install" ]; then
  EXISTING=$(crontab -l 2>/dev/null | grep -v '# cspicks-cron:' || true)
  {
    if [ -n "$EXISTING" ]; then printf '%s\n' "$EXISTING"; fi
    for entry in "${JOBS[@]}"; do
      IFS='|' read -r name sched script _ <<< "$entry"
      printf '%s %s # cspicks-cron:%s\n' "$sched" "$script" "$name"
    done
  } | crontab -
  echo "Installed ${#JOBS[@]} cspicks cron entries."
  crontab -l | grep '# cspicks-cron:'
  exit 0
fi

OK=true
fail() { echo "FAIL: $1"; OK=false; }
warn() { echo "WARN: $1"; }
pass() { echo "OK:   $1"; }

echo "=== Cron daemon ==="
if systemctl is-active --quiet crond 2>/dev/null || systemctl is-active --quiet cron 2>/dev/null; then
  pass "cron daemon is active"
else
  fail "cron daemon (crond/cron) is not active — run: sudo systemctl enable --now crond"
fi

echo
echo "=== Crontab entries ==="
CRONTAB=$(crontab -l 2>/dev/null || true)
for entry in "${JOBS[@]}"; do
  IFS='|' read -r name sched script _ <<< "$entry"
  if printf '%s\n' "$CRONTAB" | grep -Fq "# cspicks-cron:$name"; then
    pass "$name ($sched)"
  else
    fail "$name missing from crontab — run: scripts/check-cron.sh --install"
  fi
  if [ ! -x "$script" ]; then
    fail "$script is not executable"
  fi
done

echo
echo "=== Tools & auth ==="
for cmd in node npm gh git curl md5sum flock; do
  if ! command -v "$cmd" >/dev/null 2>&1; then
    fail "missing required command: $cmd"
  fi
done
if gh auth status >/dev/null 2>&1; then
  pass "gh CLI authenticated"
else
  fail "gh CLI not authenticated — run: gh auth login"
fi
if SSH_AUTH_SOCK="" GIT_TERMINAL_PROMPT=0 git -C "$REPO_DIR" ls-remote --heads origin main >/dev/null 2>&1; then
  pass "non-interactive git SSH to origin works"
else
  fail "non-interactive git SSH failed (check ~/.ssh/id_ed25519)"
fi

echo
echo "=== Last run status ==="
NOW_EPOCH=$(date +%s)
for entry in "${JOBS[@]}"; do
  IFS='|' read -r name _ _ max_days <<< "$entry"
  status_file="$LOG_DIR/$name.status"
  log_file="$LOG_DIR/$name.log"
  if [ ! -f "$status_file" ]; then
    warn "$name: never run yet (log: $log_file)"
    continue
  fi
  IFS=$'\t' read -r ts state msg < "$status_file"
  run_epoch=$(date -d "$ts" +%s 2>/dev/null || echo 0)
  age_days=$(( (NOW_EPOCH - run_epoch) / 86400 ))
  if [ "$state" != "ok" ]; then
    fail "$name: $state at $ts ($msg) — see $log_file"
  elif [ "$age_days" -gt "$max_days" ]; then
    warn "$name: last ok $age_days days ago ($ts, expected <= $max_days days) — see $log_file"
  else
    pass "$name: ok $age_days day(s) ago ($ts — $msg)"
  fi
done

echo
if [ "$OK" = true ]; then
  echo "All cron health checks passed."
  exit 0
else
  echo "One or more cron health checks failed."
  exit 1
fi
