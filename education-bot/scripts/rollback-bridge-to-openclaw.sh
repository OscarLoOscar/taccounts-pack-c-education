#!/bin/zsh
# Roll back from the Claude Code bridge to the OpenClaw gateway.
#
#   ./scripts/rollback-bridge-to-openclaw.sh --yes
#
# Copies the current databases back to $OPENCLAW_ROOT before restarting the
# gateway, so accounting data written after cutover is not lost.
set -euo pipefail

if [[ "${1:-}" != "--yes" ]]; then
  echo "This stops the bridge, copies current DBs to \$OPENCLAW_ROOT, and restarts OpenClaw."
  echo "Re-run with --yes when you are ready."
  exit 1
fi

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OPENCLAW_ROOT="${OPENCLAW_ROOT:-$HOME/openclaw-accounting}"
UID_NUM="$(id -u)"
STAMP="$(date '+%Y%m%d-%H%M%S')"
log() { echo "$(date '+%Y-%m-%d %H:%M:%S') $*"; }

backup_db() {
  local src="$1"
  local dest="$2"
  [[ -f "$src" ]] || return 0
  mkdir -p "$(dirname "$dest")"
  rm -f "$dest-wal" "$dest-shm"
  /usr/bin/sqlite3 "$src" ".backup '$dest'"
}

log "1/4 stopping bridge"
launchctl bootout "gui/$UID_NUM/com.claudecode.accounting.bridge" 2>/dev/null || true
launchctl bootout "gui/$UID_NUM/com.claudecode.accounting.monitor" 2>/dev/null || true
for _ in {1..30}; do
  pgrep -f "src/bridge/index.ts" >/dev/null 2>&1 || break
  sleep 1
done
if pgrep -f "src/bridge/index.ts" >/dev/null 2>&1; then
  log "ERROR: bridge is still running; refusing to copy databases"
  exit 1
fi

if [[ "$OPENCLAW_ROOT" != "$ROOT" ]]; then
  log "2/4 copying current databases back to $OPENCLAW_ROOT (backup first)"
  backup_db "$OPENCLAW_ROOT/platform/platform.db" "$OPENCLAW_ROOT/platform/platform.db.bridge-$STAMP"
  backup_db "$ROOT/platform/platform.db" "$OPENCLAW_ROOT/platform/platform.db"
  for company_dir in "$ROOT"/companies/*/; do
    [[ -d "$company_dir" ]] || continue
    code="$(basename "$company_dir")"
    mkdir -p "$OPENCLAW_ROOT/companies/$code"
    backup_db "$company_dir/accounting.db" "$OPENCLAW_ROOT/companies/$code/accounting.db.bridge-$STAMP"
    backup_db "$company_dir/accounting.db" "$OPENCLAW_ROOT/companies/$code/accounting.db"
  done
else
  log "2/4 same root; no database copy"
fi

log "3/4 restarting OpenClaw gateway and old accounting jobs"
PLIST="$HOME/Library/LaunchAgents/ai.openclaw.gateway.plist"
if [[ -f "$PLIST" ]]; then
  launchctl bootstrap "gui/$UID_NUM" "$PLIST" 2>/dev/null || launchctl kickstart -k "gui/$UID_NUM/ai.openclaw.gateway"
else
  log "warning: $PLIST not found; start OpenClaw manually"
fi
for label in \
  com.openclaw.accounting.daily \
  com.openclaw.accounting.restore-drill \
  com.openclaw.accounting.monitor \
  com.openclaw.accounting.caffeinate; do
  old_plist="$HOME/Library/LaunchAgents/$label.plist"
  [[ -f "$old_plist" ]] && launchctl bootstrap "gui/$UID_NUM" "$old_plist" 2>/dev/null || true
done

log "4/4 done. Verify with: openclaw channels status"
