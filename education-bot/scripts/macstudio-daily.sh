#!/bin/zsh
# Local Mac Studio P2P daily health / backup job.
# Installed by scripts/macstudio-install-jobs.sh.

set -u

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
export PATH="$HOME/.nvm/versions/node/v26.13.1/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:$PATH"
cd "$ROOT" || exit 1

LOG_DIR="$ROOT/logs"
mkdir -p "$LOG_DIR"
LOG="$LOG_DIR/macstudio-daily.log"
exec >>"$LOG" 2>&1

LOCK="$ROOT/.locks/macstudio-daily.lock"
mkdir -p "$ROOT/.locks"
if ! mkdir "$LOCK" 2>/dev/null; then
  echo "$(date '+%Y-%m-%d %H:%M:%S') SKIP already running"
  exit 0
fi
trap 'rmdir "$LOCK" 2>/dev/null || true' EXIT

WA_BIN="${WA_BIN:-$ROOT/bin/wa}"
NODE_BIN="${NODE_BIN:-$HOME/.nvm/versions/node/v26.13.1/bin/node}"
ALERT_TARGET="${LOBSTER_ALERT_TARGET:-+15550009009}"
MIN_FREE_KB="${LOBSTER_MIN_FREE_KB:-20971520}" # 20 GiB
FAILED=0
STARTED_AT="$(date -u '+%Y-%m-%dT%H:%M:%SZ')"

json_escape() {
  print -rn -- "$1" | sed 's/\\/\\\\/g; s/"/\\"/g'
}

log() {
  echo "$(date '+%Y-%m-%d %H:%M:%S') $*"
}

alert() {
  local message="$1"
  log "ALERT: $message"
  local clean="${message//\"/'}"
  echo "$(date '+%Y-%m-%d %H:%M:%S') $message" >>"$LOG_DIR/alerts.log"
  printf '{"ts":"%s","severity":"error","source":"daily","message":"%s"}\n' \
    "$(date -u '+%Y-%m-%dT%H:%M:%SZ')" "$(json_escape "$message")" >>"$LOG_DIR/alerts.jsonl"
  /usr/bin/osascript -e "display notification \"$clean\" with title \"Lobster Accounting\"" >/dev/null 2>&1 || true
  if [ -x "$WA_BIN" ]; then
    "$WA_BIN" message send \
      --channel whatsapp \
      --account test01 \
      --target "$ALERT_TARGET" \
      --message "🚨 Mac Studio accounting\n$message" \
      --json >/dev/null 2>&1 || log "ALERT send failed"
  else
    log "ALERT skipped: bridge CLI not found"
  fi
}

step() {
  local name="$1"
  shift
  log "START $name"
  if "$@"; then
    log "OK $name"
  else
    FAILED=1
    alert "$name failed"
  fi
}

prune_encrypted_backups() {
  local dir="$1"
  local keep="${LOBSTER_BACKUP_KEEP:-30}"
  [ -d "$dir" ] || return 0
  local -a files
  files=(${(f)"$(find "$dir" -maxdepth 1 -type f -name '*.db.enc' -print | sort)"})
  [ "${#files[@]}" -eq 0 ] && return 0
  local remove_count=$(( ${#files[@]} - keep ))
  if [ "$remove_count" -le 0 ]; then
    log "Retention $dir: ${#files[@]} files (keep $keep)"
    return 0
  fi
  local file
  local removed=0
  for file in "${files[@]:0:$remove_count}"; do
    rm -f "$file" && removed=$((removed + 1))
  done
  log "Retention $dir: removed $removed old .db.enc (keep $keep)"
}

log "===== daily run ====="

# 1. Disk space
FREE_KB="$(df -Pk "$ROOT" | awk 'NR==2 {print $4}')"
if [ -z "$FREE_KB" ] || [ "$FREE_KB" -lt "$MIN_FREE_KB" ]; then
  FAILED=1
  alert "Disk free below threshold: ${FREE_KB:-unknown} KB"
else
  log "Disk free: $((FREE_KB / 1024 / 1024)) GiB"
fi

# 2. Gateway present
if ! launchctl print "gui/$(id -u)/com.claudecode.accounting.bridge" >/dev/null 2>&1; then
  FAILED=1
  alert "Claude Code bridge LaunchAgent is not loaded/running"
else
  log "Gateway LaunchAgent: present"
fi

# 3. Doctor
step "acc doctor" ./bin/acc doctor

# 4. Company backups
if COMPANIES="$(./bin/acc company list --json 2>/dev/null | "$NODE_BIN" -e '
let s="";
process.stdin.on("data", (d) => (s += d));
process.stdin.on("end", () => {
  const rows = JSON.parse(s);
  const list = Array.isArray(rows) ? rows : rows.companies ?? [];
  process.stdout.write(list.map((row) => row.code).filter(Boolean).join(" "));
});
')"; then
  for code in ${(z)COMPANIES}; do
    step "company backup $code" ./bin/acc dropbox backup --company "$code" --service
  done
else
  FAILED=1
  alert "Cannot list companies for backup"
fi

# 5. Platform DB backup (companies, bindings, channels, dropbox refs)
step "platform backup" ./bin/acc dropbox backup-platform

# 6. Encrypted backup retention (local only; does not prune Dropbox)
for dir in "$ROOT"/companies/*/backups "$ROOT"/platform/backups; do
  step "retention $dir" prune_encrypted_backups "$dir"
done

# 7. Log retention
find "$LOG_DIR" -type f -name '*.log' -mtime +14 -delete 2>/dev/null || true
log "Log retention: >14 days removed"

STATUS="ok"
[ "$FAILED" -ne 0 ] && STATUS="failed"
cat >"$LOG_DIR/daily-status.json" <<EOF
{
  "startedAt": "$STARTED_AT",
  "finishedAt": "$(date -u '+%Y-%m-%dT%H:%M:%SZ')",
  "status": "$STATUS",
  "failed": $FAILED,
  "diskFreeKb": ${FREE_KB:-0}
}
EOF
chmod 600 "$LOG_DIR/daily-status.json"

if [ "$FAILED" -ne 0 ]; then
  log "===== daily FAILED ====="
  exit 1
fi
log "===== daily OK ====="
