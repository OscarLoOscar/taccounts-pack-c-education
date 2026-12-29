#!/bin/zsh
# 15-minute lightweight monitor:
# - acc monitor check (daily / restore / backup / Dropbox / disk)
# - Gateway + WhatsApp channel health
# - local alert + structured alert history + optional external dead-man ping

set -u

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
export PATH="$HOME/.nvm/versions/node/v26.13.1/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:$PATH"
cd "$ROOT" || exit 1

LOG_DIR="$ROOT/logs"
mkdir -p "$LOG_DIR"
LOG="$LOG_DIR/macstudio-monitor.log"
exec >>"$LOG" 2>&1

LOCK="$ROOT/.locks/macstudio-monitor.lock"
mkdir -p "$ROOT/.locks"
if ! mkdir "$LOCK" 2>/dev/null; then
  echo "$(date '+%Y-%m-%d %H:%M:%S') SKIP already running"
  exit 0
fi
trap 'rmdir "$LOCK" 2>/dev/null || true' EXIT

WA_BIN="${WA_BIN:-$ROOT/bin/wa}"
NODE_BIN="${NODE_BIN:-$HOME/.nvm/versions/node/v26.13.1/bin/node}"
ALERT_TARGET="${LOBSTER_ALERT_TARGET:-+15550009009}"
ALERT_STAMP="$LOG_DIR/monitor-last-alert"
HEALTHCHECK_FILE="${LOBSTER_HEALTHCHECK_FILE:-$HOME/.claudecode-accounting/accounting/healthcheck-url}"
HEALTHCHECK_URL="${LOBSTER_HEALTHCHECK_URL:-}"
if [ -z "$HEALTHCHECK_URL" ] && [ -f "$HEALTHCHECK_FILE" ]; then
  HEALTHCHECK_URL="$(tr -d '[:space:]' <"$HEALTHCHECK_FILE")"
fi

log() {
  echo "$(date '+%Y-%m-%d %H:%M:%S') $*"
}

json_escape() {
  print -rn -- "$1" | sed 's/\\/\\\\/g; s/"/\\"/g'
}

alert() {
  local message="$1"
  log "ALERT: $message"
  local clean="${message//\"/'}"
  echo "$(date '+%Y-%m-%d %H:%M:%S') $message" >>"$LOG_DIR/alerts.log"
  printf '{"ts":"%s","severity":"error","source":"monitor","message":"%s"}\n' \
    "$(date -u '+%Y-%m-%dT%H:%M:%SZ')" "$(json_escape "$message")" >>"$LOG_DIR/alerts.jsonl"
  /usr/bin/osascript -e "display notification \"$clean\" with title \"Lobster Accounting\"" >/dev/null 2>&1 || true
  if [ -x "$WA_BIN" ]; then
    "$WA_BIN" message send \
      --channel whatsapp \
      --account test01 \
      --target "$ALERT_TARGET" \
      --message "🚨 Mac Studio monitor\n$message" \
      --json >/dev/null 2>&1 || log "ALERT send failed"
  else
    log "ALERT skipped: bridge CLI not found"
  fi
}

ping_healthcheck() {
  local suffix="$1"
  if [ -z "$HEALTHCHECK_URL" ]; then
    log "Healthcheck URL not configured; external dead-man disabled"
    return 0
  fi
  local url="${HEALTHCHECK_URL%/}${suffix}"
  if /usr/bin/curl -fsS --max-time 10 "$url" >/dev/null 2>&1; then
    log "Healthcheck ping OK ${url%%\?*}"
  else
    log "Healthcheck ping FAILED ${url%%\?*}"
  fi
}

CHECK_JSON="$(./bin/acc monitor check --json 2>&1)"
CHECK_EXIT=$?
ISSUES=""
if [ "$CHECK_EXIT" -ne 0 ]; then
  ISSUES="$(printf '%s' "$CHECK_JSON" | "$NODE_BIN" -e '
let s="";
process.stdin.on("data", (d) => (s += d));
process.stdin.on("end", () => {
  try {
    const data = JSON.parse(s);
    for (const issue of data.issues ?? []) {
      process.stdout.write(`${issue.key}: ${issue.message}\n`);
    }
  } catch {
    process.stdout.write("monitor check failed to output JSON\n");
  }
});
')"
fi

# Remote Dropbox backup age (latest file per company + platform)
if COMPANIES="$(./bin/acc company list --json 2>/dev/null | "$NODE_BIN" -e '
let s="";
process.stdin.on("data", (d) => (s += d));
process.stdin.on("end", () => {
  const rows = JSON.parse(s);
  const list = Array.isArray(rows) ? rows : rows.companies ?? [];
  process.stdout.write(list.map((row) => row.code).filter(Boolean).join(" "));
});
')"; then
  NOW_EPOCH="$(date +%s)"
  for code in ${(z)COMPANIES}; do
    BACKUP_LIST="$(./bin/acc dropbox backups --company "$code" --service 2>/dev/null)"
    BACKUP_LIST_EXIT=$?
    REMOTE="$(printf '%s\n' "$BACKUP_LIST" | awk 'NF >= 1 {print}' | sort | tail -1 | awk '{print $1}')"
    if [ "$BACKUP_LIST_EXIT" -ne 0 ] || [ -z "$REMOTE" ] || [ "$REMOTE" = "No" ]; then
      ISSUES="${ISSUES}${ISSUES:+$'\n'}dropbox.remote.$code: no remote backup"
      continue
    fi
    REMOTE_BASE="$(basename "$REMOTE")"
    REMOTE_TS="${REMOTE_BASE:0:19}"
    REMOTE_EPOCH="$(date -j -u -f '%Y-%m-%dT%H-%M-%S' "$REMOTE_TS" '+%s' 2>/dev/null || echo 0)"
    if [ "$REMOTE_EPOCH" -le 0 ]; then
      ISSUES="${ISSUES}${ISSUES:+$'\n'}dropbox.remote.$code: cannot parse timestamp $REMOTE_BASE"
    else
      REMOTE_AGE_H=$(( (NOW_EPOCH - REMOTE_EPOCH) / 3600 ))
      if [ "$REMOTE_AGE_H" -gt 36 ]; then
        ISSUES="${ISSUES}${ISSUES:+$'\n'}dropbox.remote.$code: latest remote backup ${REMOTE_AGE_H}h old"
      fi
    fi
  done
  PLATFORM_LIST="$(./bin/acc dropbox platform-backups 2>/dev/null)"
  PLATFORM_REMOTE="$(printf '%s\n' "$PLATFORM_LIST" | awk 'NF >= 1 {print}' | sort | tail -1 | awk '{print $1}')"
  if [ -z "$PLATFORM_REMOTE" ] || [ "$PLATFORM_REMOTE" = "No" ]; then
    ISSUES="${ISSUES}${ISSUES:+$'\n'}dropbox.remote.platform: no remote platform backup"
  else
    PLATFORM_BASE="$(basename "$PLATFORM_REMOTE")"
    PLATFORM_TS="${PLATFORM_BASE:0:19}"
    PLATFORM_EPOCH="$(date -j -u -f '%Y-%m-%dT%H-%M-%S' "$PLATFORM_TS" '+%s' 2>/dev/null || echo 0)"
    if [ "$PLATFORM_EPOCH" -le 0 ]; then
      ISSUES="${ISSUES}${ISSUES:+$'\n'}dropbox.remote.platform: cannot parse timestamp"
    else
      PLATFORM_AGE_H=$(( (NOW_EPOCH - PLATFORM_EPOCH) / 3600 ))
      [ "$PLATFORM_AGE_H" -gt 36 ] && ISSUES="${ISSUES}${ISSUES:+$'\n'}dropbox.remote.platform: latest remote backup ${PLATFORM_AGE_H}h old"
    fi
  fi
else
  ISSUES="${ISSUES}${ISSUES:+$'\n'}dropbox.remote: cannot list companies"
fi

if ! launchctl print "gui/$(id -u)/com.claudecode.accounting.bridge" >/dev/null 2>&1; then
  ISSUES="${ISSUES}${ISSUES:+$'\n'}gateway.launchagent: Claude Code bridge LaunchAgent is not loaded"
fi

CHANNEL_JSON=""
CHANNEL_EXIT=1
for attempt in 1 2 3; do
  CHANNEL_JSON="$("$WA_BIN" channels status --json 2>/dev/null)"
  CHANNEL_EXIT=$?
  [ "$CHANNEL_EXIT" -eq 0 ] && break
  sleep 2
done
if [ "$CHANNEL_EXIT" -ne 0 ]; then
  ISSUES="${ISSUES}${ISSUES:+$'\n'}whatsapp.command: channel status command failed"
else
  CHANNEL_ISSUE="$(printf '%s' "$CHANNEL_JSON" | "$NODE_BIN" -e '
let s="";
process.stdin.on("data", (d) => (s += d));
process.stdin.on("end", () => {
  try {
    const data = JSON.parse(s);
    const wa = data.channels?.whatsapp;
    if (!wa) process.stdout.write("whatsapp.channel: WhatsApp channel missing\n");
    else if (!wa.connected || wa.healthState !== "healthy") {
      process.stdout.write(`whatsapp.health: connected=${wa.connected} health=${wa.healthState ?? "-"} lifecycle=${wa.lifecycle ?? "-"}\n`);
    }
  } catch {
    process.stdout.write("whatsapp.parse: cannot parse channel status\n");
  }
});
')"
  if [ -n "$CHANNEL_ISSUE" ]; then
    ISSUES="${ISSUES}${ISSUES:+$'\n'}$CHANNEL_ISSUE"
  fi
fi

if [ -n "$ISSUES" ]; then
  log "Monitor issues:"
  printf '%s\n' "$ISSUES" | while IFS= read -r line; do
    [ -n "$line" ] && log "  - $line"
  done
  NOW="$(date +%s)"
  LAST=0
  if [ -f "$ALERT_STAMP" ]; then
    LAST="$(stat -f %m "$ALERT_STAMP" 2>/dev/null || echo 0)"
  fi
  if [ $((NOW - LAST)) -ge 21600 ]; then
    alert "$(printf '%s' "$ISSUES" | tr '\n' ';')"
    touch "$ALERT_STAMP"
  else
    log "Alert cooldown active; not sending duplicate"
  fi
  ping_healthcheck "/fail"
  exit 1
fi

rm -f "$ALERT_STAMP"
ping_healthcheck ""
log "Monitor OK"
