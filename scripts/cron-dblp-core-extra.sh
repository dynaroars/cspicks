#!/usr/bin/env bash
# Quarterly DBLP CORE A/A* extra-publications refresh (replaces .github/workflows/dblp-core-extra.yml).
# Downloads the newest DBLP release from Schloss Dagstuhl (md5-verified), rebuilds
# public/core-extra-author-info.csv, validates, and commits + pushes directly to main.
# Pass --force to rebuild even if already built from the newest release.
set -euo pipefail

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
LOG_DIR="$REPO_DIR/logs/cron"
LOG_FILE="$LOG_DIR/dblp-core-extra.log"
STATUS_FILE="$LOG_DIR/dblp-core-extra.status"
LOCK_FILE="$LOG_DIR/dblp-core-extra.lock"
export PATH="/usr/local/bin:/usr/bin:/bin:$PATH"
export GIT_TERMINAL_PROMPT=0

FORCE=false
if [ "${1:-}" = "--force" ]; then FORCE=true; fi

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
  DROPS="https://drops.dagstuhl.de"
  MAX_DROP_PERCENT="${MAX_DROP_PERCENT:-10}"

  BRANCH=$(git rev-parse --abbrev-ref HEAD)
  if [ "$BRANCH" != "main" ] || ! git diff --quiet || ! git diff --cached --quiet; then
    echo "ABORT: repo must be clean on main (currently on $BRANCH)"
    record_status "failed" "working tree not clean on main"
    exit 1
  fi

  git pull --ff-only origin main

  RELEASE_DATE=""
  RELEASE_URL=""
  for offset in 0 1 2 3; do
    d=$(date -u -d "$(date -u +%Y-%m-01) -${offset} month" +%Y-%m-01)
    url="$DROPS/storage/artifacts/dblp/xml/${d:0:4}/dblp-$d.xml.gz"
    if curl -sfI "$url" > /dev/null; then
      RELEASE_DATE="$d"
      RELEASE_URL="$url"
      break
    fi
  done
  if [ -z "$RELEASE_DATE" ]; then
    echo "ABORT: no DBLP release found on $DROPS for the last 4 months"
    record_status "failed" "no DBLP release found"
    exit 1
  fi
  echo "Newest release: $RELEASE_DATE"

  BUILT=$(node -e "console.log(require('./scripts/data/core-extra-pubs-report.json').dumpPath||'')" 2>/dev/null || true)
  echo "Current CSV built from: $BUILT"
  if [ "$FORCE" != "true" ] && [ "$(basename "$BUILT")" = "dblp-$RELEASE_DATE.xml.gz" ]; then
    echo "Already built from $RELEASE_DATE; skipping."
    record_status "ok" "up to date ($RELEASE_DATE)"
    echo "=== done $(date -Iseconds) ==="
    exit 0
  fi

  mkdir -p .dblp-dump
  (
    cd .dblp-dump
    curl -sfSL -o "dblp-$RELEASE_DATE.xml.gz" "$RELEASE_URL"
    curl -sfSL -o "dblp-$RELEASE_DATE.xml.gz.md5" "$RELEASE_URL.md5"
    md5sum -c "dblp-$RELEASE_DATE.xml.gz.md5"
  )
  DTD_VER=$(curl -sfSL "$DROPS/entities/artifact/10.4230/dblp.xml.$RELEASE_DATE" \
    | grep -oE 'dblp\.xml\.dtd\.[0-9]{4}-[0-9]{2}-[0-9]{2}' | head -1 | sed 's/dblp\.xml\.dtd\.//')
  if [ -z "$DTD_VER" ]; then
    echo "ABORT: could not find DTD version for release $RELEASE_DATE"
    record_status "failed" "missing DTD version"
    exit 1
  fi
  (
    cd .dblp-dump
    curl -sfSL -o "dblp-$DTD_VER.dtd" "$DROPS/storage/artifacts/dblp/xml/${DTD_VER:0:4}/dblp-$DTD_VER.dtd"
    echo "$(curl -sfSL "$DROPS/storage/artifacts/dblp/xml/${DTD_VER:0:4}/dblp-$DTD_VER.dtd.md5" | cut -d' ' -f1)  dblp-$DTD_VER.dtd" | md5sum -c
  )

  BEFORE=$(node -e "console.log(require('./scripts/data/core-extra-pubs-report.json').outputRowCount||0)" 2>/dev/null || echo 0)
  npm run core-extra:build-pubs -- ".dblp-dump/dblp-$RELEASE_DATE.xml.gz" "--dtd=.dblp-dump/dblp-$DTD_VER.dtd"

  if git diff --quiet public/core-extra-author-info.csv scripts/data/core-extra-pubs-report.json; then
    echo "No changes."
    rm -rf .dblp-dump
    record_status "ok" "no changes ($RELEASE_DATE)"
    echo "=== done $(date -Iseconds) ==="
    exit 0
  fi

  AFTER=$(node -e "console.log(require('./scripts/data/core-extra-pubs-report.json').outputRowCount||0)")
  SUMMARY=$(node -e "const r=require('./scripts/data/core-extra-pubs-report.json'); const a=Object.keys(r.accepted||{}), j=Object.keys(r.rejected||{}); console.log(r.outputRowCount+' rows; '+a.length+' venues accepted, '+j.length+' rejected ('+j.join(', ')+')')")
  echo "Rows: $BEFORE -> $AFTER ($SUMMARY)"

  if [ "$BEFORE" -gt 0 ] && [ $(( (BEFORE - AFTER) * 100 / BEFORE )) -gt "$MAX_DROP_PERCENT" ]; then
    git checkout -- public/core-extra-author-info.csv scripts/data/core-extra-pubs-report.json
    gh issue create --repo "$GH_REPO" \
      --title "[scheduled:dblp] DBLP refresh dropped rows ($BEFORE -> $AFTER)" \
      --body "Local quarterly DBLP refresh ($RELEASE_DATE on \`$(hostname -s)\`) cut \`core-extra-author-info.csv\` by more than ${MAX_DROP_PERCENT}% ($BEFORE -> $AFTER rows). Reverted without committing. Report: $SUMMARY"
    record_status "failed" "row drop $BEFORE -> $AFTER"
    exit 1
  fi

  if ! (npm test && npm run typecheck && npm run build && npm run check:size && git diff --check -- . ':!public/core-extra-author-info.csv'); then
    echo "ABORT: validation failed, reverting"
    git checkout -- public/core-extra-author-info.csv scripts/data/core-extra-pubs-report.json
    record_status "failed" "validation failed"
    exit 1
  fi

  git add public/core-extra-author-info.csv scripts/data/core-extra-pubs-report.json
  git commit -m "data(core-extra): rebuild from DBLP release $RELEASE_DATE

Automated: scripts/cron-dblp-core-extra.sh via cron.
Rows: $BEFORE -> $AFTER ($SUMMARY)."

  if git push origin main; then
    echo "Pushed successfully."
    rm -rf .dblp-dump
    record_status "ok" "pushed $RELEASE_DATE ($BEFORE -> $AFTER rows)"
  else
    echo "WARNING: push failed (commit is local on main; push manually)."
    record_status "failed" "committed locally but push failed"
    exit 1
  fi
  echo "=== done $(date -Iseconds) ==="
} >> "$LOG_FILE" 2>&1
