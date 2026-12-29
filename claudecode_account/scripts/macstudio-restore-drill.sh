#!/bin/zsh
# Weekly Mac Studio restore drill.
# Downloads the latest encrypted company + platform backups, decrypts them,
# and runs SQLite integrity_check. Nothing is written back to production.

set -u

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
export PATH="$HOME/.nvm/versions/node/v26.13.1/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:$PATH"
cd "$ROOT" || exit 1

LOG_DIR="$ROOT/logs"
mkdir -p "$LOG_DIR"
LOG="$LOG_DIR/macstudio-restore-drill.log"
exec >>"$LOG" 2>&1

LOCK="$ROOT/.locks/macstudio-restore-drill.lock"
mkdir -p "$ROOT/.locks"
if ! mkdir "$LOCK" 2>/dev/null; then
  echo "$(date '+%Y-%m-%d %H:%M:%S') SKIP already running"
  exit 0
fi
trap 'rmdir "$LOCK" 2>/dev/null || true' EXIT

WA_BIN="${WA_BIN:-$ROOT/bin/wa}"
ALERT_TARGET="${LOBSTER_ALERT_TARGET:-+15550009009}"
SQLITE_BIN="${SQLITE_BIN:-/usr/bin/sqlite3}"
FAILED=0
STARTED_AT="$(date -u '+%Y-%m-%dT%H:%M:%SZ')"
REPORT_FILE="$LOG_DIR/restore-drill-$(date '+%Y%m%d-%H%M%S').json"
TMPDIR_DRILL="$(mktemp -d "${TMPDIR:-/tmp}/lobster-restore-drill.XXXXXX")"
COMPANY_JSON=""
PLATFORM_JSON='{"status":"missing","remote":""}'
trap 'rm -rf "$TMPDIR_DRILL"; rmdir "$LOCK" 2>/dev/null || true' EXIT

json_escape() {
  print -rn -- "$1" | sed 's/\\/\\\\/g; s/"/\\"/g'
}

write_report() {
  local report_status="$1"
  local finished_at
  finished_at="$(date -u '+%Y-%m-%dT%H:%M:%SZ')"
  local companies="${COMPANY_JSON%,}"
  cat >"$REPORT_FILE" <<EOF
{
  "startedAt": "$STARTED_AT",
  "finishedAt": "$finished_at",
  "status": "$report_status",
  "companies": [$companies],
  "platform": $PLATFORM_JSON
}
EOF
  chmod 600 "$REPORT_FILE"
  local -a reports
  reports=(${(f)"$(ls -1t "$LOG_DIR"/restore-drill-*.json 2>/dev/null)"})
  if [ "${#reports[@]}" -gt 12 ]; then
    rm -f "${reports[@]:12}"
  fi
  log "JSON report: $REPORT_FILE"
}

log() {
  echo "$(date '+%Y-%m-%d %H:%M:%S') $*"
}

alert() {
  local message="$1"
  log "ALERT: $message"
  local clean="${message//\"/'}"
  echo "$(date '+%Y-%m-%d %H:%M:%S') $message" >>"$LOG_DIR/alerts.log"
  printf '{"ts":"%s","severity":"error","source":"restore-drill","message":"%s"}\n' \
    "$(date -u '+%Y-%m-%dT%H:%M:%SZ')" "$(json_escape "$message")" >>"$LOG_DIR/alerts.jsonl"
  /usr/bin/osascript -e "display notification \"$clean\" with title \"Lobster Accounting\"" >/dev/null 2>&1 || true
  if [ -x "$WA_BIN" ]; then
    "$WA_BIN" message send \
      --channel whatsapp \
      --account test01 \
      --target "$ALERT_TARGET" \
      --message "🚨 Mac Studio restore drill\n$message" \
      --json >/dev/null 2>&1 || log "ALERT send failed"
  else
    log "ALERT skipped: bridge CLI not found"
  fi
}

latest_line() {
  awk 'NF >= 1 {print}' | sort | tail -1
}

check_integrity() {
  local db_path="$1"
  local result
  result="$("$SQLITE_BIN" "$db_path" 'PRAGMA integrity_check;' 2>&1)"
  if [ "$result" != "ok" ]; then
    log "integrity_check failed: $result"
    return 1
  fi
  log "integrity_check: ok ($db_path)"
  return 0
}

log "===== restore drill ====="

# Company backups
if COMPANIES="$(./bin/acc company list --json 2>/dev/null | $HOME/.nvm/versions/node/v26.13.1/bin/node -e '
let s="";
process.stdin.on("data", (d) => (s += d));
process.stdin.on("end", () => {
  const rows = JSON.parse(s);
  const list = Array.isArray(rows) ? rows : rows.companies ?? [];
  process.stdout.write(list.map((row) => row.code).filter(Boolean).join(" "));
});
')"; then
  for code in ${(z)COMPANIES}; do
    LIST="$(./bin/acc dropbox backups --company "$code" --service 2>&1)"
    REMOTE="$(printf '%s\n' "$LIST" | latest_line | awk '{print $1}')"
    if [ -z "$REMOTE" ] || [ "$REMOTE" = "No" ]; then
      FAILED=1
      alert "No Dropbox backup found for $code"
      COMPANY_JSON+="{\"code\":\"$(json_escape "$code")\",\"remote\":\"\",\"status\":\"missing\"},"
      continue
    fi
    OUT="$TMPDIR_DRILL/$code.db"
    log "Restore $code from $REMOTE"
    COMPANY_STATUS="ok"
    if ./bin/acc dropbox restore --company "$code" --service --path "$REMOTE" --out "$OUT"; then
      if ! check_integrity "$OUT"; then
        FAILED=1
        COMPANY_STATUS="integrity_failed"
        alert "Restore integrity failed for $code"
      fi
    else
      FAILED=1
      COMPANY_STATUS="restore_failed"
      alert "Restore failed for $code"
    fi
    COMPANY_JSON+="{\"code\":\"$(json_escape "$code")\",\"remote\":\"$(json_escape "$REMOTE")\",\"status\":\"$COMPANY_STATUS\"},"
  done
else
  FAILED=1
  alert "Cannot list companies for restore drill"
fi

# Platform DB backup
PLATFORM_LIST="$(./bin/acc dropbox platform-backups 2>&1)"
PLATFORM_REMOTE="$(printf '%s\n' "$PLATFORM_LIST" | latest_line | awk '{print $1}')"
if [ -z "$PLATFORM_REMOTE" ] || [ "$PLATFORM_REMOTE" = "No" ]; then
  FAILED=1
  alert "No Dropbox platform backup found"
  PLATFORM_JSON='{"remote":"","status":"missing"}'
else
  PLATFORM_OUT="$TMPDIR_DRILL/platform.db"
  log "Restore platform from $PLATFORM_REMOTE"
  PLATFORM_STATUS="ok"
  if ./bin/acc dropbox restore-platform --path "$PLATFORM_REMOTE" --out "$PLATFORM_OUT"; then
    if ! check_integrity "$PLATFORM_OUT"; then
      FAILED=1
      PLATFORM_STATUS="integrity_failed"
      alert "Platform restore integrity failed"
    fi
  else
    FAILED=1
    PLATFORM_STATUS="restore_failed"
    alert "Platform restore failed"
  fi
  PLATFORM_JSON="{\"remote\":\"$(json_escape "$PLATFORM_REMOTE")\",\"status\":\"$PLATFORM_STATUS\"}"
fi

if [ "$FAILED" -ne 0 ]; then
  write_report "failed"
  log "===== restore drill FAILED ====="
  exit 1
fi
write_report "ok"
log "===== restore drill OK ====="
