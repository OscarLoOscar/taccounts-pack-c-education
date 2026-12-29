#!/bin/zsh
# One-time cutover: OpenClaw gateway -> Claude Code WhatsApp bridge.
#
# This stops the OpenClaw gateway (the process that currently owns the
# WhatsApp session), copies the live databases into this project, and starts
# the bridge LaunchAgent. Run only after reviewing the plan.
#
#   ./scripts/cutover-openclaw-to-bridge.sh --yes
#
# Rollback: ./scripts/rollback-bridge-to-openclaw.sh
set -euo pipefail

if [[ "${1:-}" != "--yes" ]]; then
  cat <<'EOF'
This will:
  1. Stop the OpenClaw gateway LaunchAgent (ai.openclaw.gateway).
  2. Back up this project's current databases.
  3. Copy the live platform.db / accounting.db from $OPENCLAW_ROOT.
  4. Start com.claudecode.accounting.bridge (keepalive).

The bridge reuses ~/.openclaw credentials and state on first start.
Re-run with --yes when you are ready.
EOF
  exit 1
fi

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OPENCLAW_ROOT="${OPENCLAW_ROOT:-$HOME/openclaw-accounting}"
UID_NUM="$(id -u)"
STAMP="$(date '+%Y%m%d-%H%M%S')"
BACKUP="$ROOT/.locks/pre-cutover-$STAMP"
mkdir -p "$BACKUP"

log() { echo "$(date '+%Y-%m-%d %H:%M:%S') $*"; }

backup_db() {
  local src="$1"
  local dest="$2"
  [[ -f "$src" ]] || return 0
  mkdir -p "$(dirname "$dest")"
  rm -f "$dest-wal" "$dest-shm"
  /usr/bin/sqlite3 "$src" ".backup '$dest'"
}

if [[ "$OPENCLAW_ROOT" != "$ROOT" && ! -d "$OPENCLAW_ROOT" ]]; then
  log "OpenClaw root not found: $OPENCLAW_ROOT"
  exit 1
fi

log "1/5 stopping OpenClaw gateway and old accounting jobs"
launchctl bootout "gui/$UID_NUM/ai.openclaw.gateway" 2>/dev/null || true
for label in \
  com.openclaw.accounting.daily \
  com.openclaw.accounting.restore-drill \
  com.openclaw.accounting.monitor \
  com.openclaw.accounting.caffeinate; do
  launchctl bootout "gui/$UID_NUM/$label" 2>/dev/null || true
done
for _ in {1..30}; do
  pgrep -f "openclaw.*gateway --port" >/dev/null 2>&1 || break
  sleep 1
done
if pgrep -f "openclaw.*gateway --port" >/dev/null 2>&1; then
  log "ERROR: OpenClaw gateway is still running; refusing to start a second WhatsApp session"
  log "Stop it manually, then re-run this script."
  exit 1
fi
log "OpenClaw gateway stopped"

log "2/5 backing up current databases to $BACKUP"
mkdir -p "$BACKUP/platform" "$BACKUP/companies"
backup_db "$ROOT/platform/platform.db" "$BACKUP/platform/platform.db"
for company_dir in "$ROOT"/companies/*/; do
  [[ -d "$company_dir" ]] || continue
  code="$(basename "$company_dir")"
  backup_db "$company_dir/accounting.db" "$BACKUP/companies/$code/accounting.db"
done

if [[ "$OPENCLAW_ROOT" != "$ROOT" ]]; then
  log "3/5 copying live databases from $OPENCLAW_ROOT (sqlite .backup)"
  backup_db "$OPENCLAW_ROOT/platform/platform.db" "$ROOT/platform/platform.db"
  for company_dir in "$OPENCLAW_ROOT"/companies/*/; do
    [[ -d "$company_dir" ]] || continue
    code="$(basename "$company_dir")"
    mkdir -p "$ROOT/companies/$code"
    backup_db "$company_dir/accounting.db" "$ROOT/companies/$code/accounting.db"
    [[ -d "$company_dir/exports" ]] && rsync -a "$company_dir/exports/" "$ROOT/companies/$code/exports/"
    [[ -d "$company_dir/backups" ]] && rsync -a "$company_dir/backups/" "$ROOT/companies/$code/backups/"
  done
else
  log "3/5 project root is already the live root; no database copy"
fi

log "4/5 checking Dropbox secret key"
if ! grep -q '^LOBSTER_SECRET_KEY=' "$ROOT/.env" 2>/dev/null; then
  if grep -q '^LOBSTER_SECRET_KEY=' "$OPENCLAW_ROOT/.env" 2>/dev/null; then
    umask 077
    grep '^LOBSTER_SECRET_KEY=' "$OPENCLAW_ROOT/.env" >> "$ROOT/.env"
    log "copied LOBSTER_SECRET_KEY into .env"
  else
    log "warning: LOBSTER_SECRET_KEY missing; Dropbox backups/tokens may not decrypt"
  fi
fi

log "5/5 installing and starting the bridge LaunchAgent"
"$ROOT/scripts/macstudio-install-jobs.sh"

sleep 3
if "$ROOT/bin/wa" channels status --json >/tmp/lobster-cutover-status.json 2>/tmp/lobster-cutover-status.err; then
  log "bridge status: $(cat /tmp/lobster-cutover-status.json)"
else
  log "bridge not ready yet; scan the QR in $ROOT/logs/bridge.launchd.log if needed"
  log "status error: $(cat /tmp/lobster-cutover-status.err 2>/dev/null || true)"
fi

log "Cutover complete. Previous DBs: $BACKUP"
log "Rollback: $ROOT/scripts/rollback-bridge-to-openclaw.sh"
