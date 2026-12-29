#!/bin/zsh
# Install/refresh local Mac Studio launchd jobs for P2P accounting.
# Run manually after reviewing the two scripts.

set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
UID_NUM="$(id -u)"
AGENTS="$HOME/Library/LaunchAgents"
LOG_DIR="$ROOT/logs"
mkdir -p "$AGENTS" "$LOG_DIR"

DAILY_LABEL="com.claudecode.accounting.daily"
WEEKLY_LABEL="com.claudecode.accounting.restore-drill"
CAFFEINATE_LABEL="com.claudecode.accounting.caffeinate"
MONITOR_LABEL="com.claudecode.accounting.monitor"
BRIDGE_LABEL="com.claudecode.accounting.bridge"
DAILY_PLIST="$AGENTS/$DAILY_LABEL.plist"
WEEKLY_PLIST="$AGENTS/$WEEKLY_LABEL.plist"
CAFFEINATE_PLIST="$AGENTS/$CAFFEINATE_LABEL.plist"
MONITOR_PLIST="$AGENTS/$MONITOR_LABEL.plist"
BRIDGE_PLIST="$AGENTS/$BRIDGE_LABEL.plist"

cat >"$DAILY_PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>$DAILY_LABEL</string>
  <key>ProgramArguments</key>
  <array>
    <string>/bin/zsh</string>
    <string>$ROOT/scripts/macstudio-daily.sh</string>
  </array>
  <key>WorkingDirectory</key>
  <string>$ROOT</string>
  <key>RunAtLoad</key>
  <false/>
  <key>StartCalendarInterval</key>
  <dict>
    <key>Hour</key>
    <integer>3</integer>
    <key>Minute</key>
    <integer>15</integer>
  </dict>
  <key>ProcessType</key>
  <string>Background</string>
  <key>LowPriorityIO</key>
  <true/>
  <key>ThrottleInterval</key>
  <integer>300</integer>
  <key>Umask</key>
  <integer>63</integer>
  <key>StandardOutPath</key>
  <string>$LOG_DIR/macstudio-daily.launchd.log</string>
  <key>StandardErrorPath</key>
  <string>$LOG_DIR/macstudio-daily.launchd.log</string>
</dict>
</plist>
EOF

cat >"$WEEKLY_PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>$WEEKLY_LABEL</string>
  <key>ProgramArguments</key>
  <array>
    <string>/bin/zsh</string>
    <string>$ROOT/scripts/macstudio-restore-drill.sh</string>
  </array>
  <key>WorkingDirectory</key>
  <string>$ROOT</string>
  <key>RunAtLoad</key>
  <false/>
  <key>StartCalendarInterval</key>
  <dict>
    <key>Weekday</key>
    <integer>0</integer>
    <key>Hour</key>
    <integer>4</integer>
    <key>Minute</key>
    <integer>15</integer>
  </dict>
  <key>ProcessType</key>
  <string>Background</string>
  <key>LowPriorityIO</key>
  <true/>
  <key>ThrottleInterval</key>
  <integer>300</integer>
  <key>Umask</key>
  <integer>63</integer>
  <key>StandardOutPath</key>
  <string>$LOG_DIR/macstudio-restore-drill.launchd.log</string>
  <key>StandardErrorPath</key>
  <string>$LOG_DIR/macstudio-restore-drill.launchd.log</string>
</dict>
</plist>
EOF

cat >"$CAFFEINATE_PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>$CAFFEINATE_LABEL</string>
  <key>ProgramArguments</key>
  <array>
    <string>/usr/bin/caffeinate</string>
    <string>-imsu</string>
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>ProcessType</key>
  <string>Background</string>
  <key>ThrottleInterval</key>
  <integer>30</integer>
  <key>Umask</key>
  <integer>63</integer>
  <key>StandardOutPath</key>
  <string>$LOG_DIR/macstudio-caffeinate.log</string>
  <key>StandardErrorPath</key>
  <string>$LOG_DIR/macstudio-caffeinate.log</string>
</dict>
</plist>
EOF

cat >"$MONITOR_PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>$MONITOR_LABEL</string>
  <key>ProgramArguments</key>
  <array>
    <string>/bin/zsh</string>
    <string>$ROOT/scripts/macstudio-monitor.sh</string>
  </array>
  <key>WorkingDirectory</key>
  <string>$ROOT</string>
  <key>RunAtLoad</key>
  <true/>
  <key>StartInterval</key>
  <integer>900</integer>
  <key>ProcessType</key>
  <string>Background</string>
  <key>LowPriorityIO</key>
  <true/>
  <key>ThrottleInterval</key>
  <integer>60</integer>
  <key>Umask</key>
  <integer>63</integer>
  <key>StandardOutPath</key>
  <string>$LOG_DIR/macstudio-monitor.launchd.log</string>
  <key>StandardErrorPath</key>
  <string>$LOG_DIR/macstudio-monitor.launchd.log</string>
</dict>
</plist>
EOF

cat >"$BRIDGE_PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>$BRIDGE_LABEL</string>
  <key>ProgramArguments</key>
  <array>
    <string>/bin/zsh</string>
    <string>$ROOT/bin/bridge</string>
  </array>
  <key>WorkingDirectory</key>
  <string>$ROOT</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>$HOME/.nvm/versions/node/v26.13.1/bin:$HOME/.nvm/versions/node/v20.20.2/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>ThrottleInterval</key>
  <integer>10</integer>
  <key>Umask</key>
  <integer>63</integer>
  <key>StandardOutPath</key>
  <string>$LOG_DIR/bridge.launchd.log</string>
  <key>StandardErrorPath</key>
  <string>$LOG_DIR/bridge.launchd.log</string>
</dict>
</plist>
EOF

plutil -lint "$DAILY_PLIST" "$WEEKLY_PLIST" "$CAFFEINATE_PLIST" "$MONITOR_PLIST" "$BRIDGE_PLIST"

START_BRIDGE=1
if launchctl print "gui/$UID_NUM/ai.openclaw.gateway" >/dev/null 2>&1; then
  START_BRIDGE=0
  echo "WARNING: ai.openclaw.gateway is still running."
  echo "Skipping bridge bootstrap to avoid two WhatsApp sessions on one account."
  echo "Run scripts/cutover-openclaw-to-bridge.sh --yes to switch over."
fi

launchctl bootout "gui/$UID_NUM/$DAILY_LABEL" 2>/dev/null || true
launchctl bootout "gui/$UID_NUM/$WEEKLY_LABEL" 2>/dev/null || true
launchctl bootout "gui/$UID_NUM/$CAFFEINATE_LABEL" 2>/dev/null || true
launchctl bootout "gui/$UID_NUM/$MONITOR_LABEL" 2>/dev/null || true
if [[ "$START_BRIDGE" -eq 1 ]]; then
  launchctl bootout "gui/$UID_NUM/$BRIDGE_LABEL" 2>/dev/null || true
fi
launchctl bootstrap "gui/$UID_NUM" "$DAILY_PLIST"
launchctl bootstrap "gui/$UID_NUM" "$WEEKLY_PLIST"
launchctl bootstrap "gui/$UID_NUM" "$CAFFEINATE_PLIST"
launchctl bootstrap "gui/$UID_NUM" "$MONITOR_PLIST"
if [[ "$START_BRIDGE" -eq 1 ]]; then
  launchctl bootstrap "gui/$UID_NUM" "$BRIDGE_PLIST"
fi
launchctl enable "gui/$UID_NUM/$DAILY_LABEL"
launchctl enable "gui/$UID_NUM/$WEEKLY_LABEL"
launchctl enable "gui/$UID_NUM/$CAFFEINATE_LABEL"
launchctl enable "gui/$UID_NUM/$MONITOR_LABEL"
if [[ "$START_BRIDGE" -eq 1 ]]; then
  launchctl enable "gui/$UID_NUM/$BRIDGE_LABEL"
fi

echo "Installed:"
if [[ "$START_BRIDGE" -eq 1 ]]; then
  echo "  $BRIDGE_LABEL (WhatsApp bridge, keepalive)"
else
  echo "  $BRIDGE_LABEL (skipped; OpenClaw still running)"
fi
echo "  $DAILY_LABEL  (daily 03:15)"
echo "  $WEEKLY_LABEL (Sunday 04:15)"
echo "  $CAFFEINATE_LABEL (prevent idle sleep)"
echo "  $MONITOR_LABEL (every 15 minutes)"
echo "Logs: $LOG_DIR"
echo "Run now: launchctl kickstart -k gui/$UID_NUM/$DAILY_LABEL"
