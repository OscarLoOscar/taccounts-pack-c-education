# Mac Studio P2P — Backup / Restore / Uptime

> Scope: local Mac Studio pilot-to-pilot (P2P)  
> Not included: VPS, multi-accountant, dashboard, SaaS.

---

## 1. What is installed

User LaunchAgents:

| Label | Schedule | Script |
|---|---|---|
| `com.claudecode.accounting.bridge` | KeepAlive | `bin/bridge` |
| `com.claudecode.accounting.daily` | Daily 03:15 | `scripts/macstudio-daily.sh` |
| `com.claudecode.accounting.restore-drill` | Sunday 04:15 | `scripts/macstudio-restore-drill.sh` |
| `com.claudecode.accounting.caffeinate` | Always running | `/usr/bin/caffeinate -imsu` |
| `com.claudecode.accounting.monitor` | Every 15 minutes | `scripts/macstudio-monitor.sh` |

Install / refresh:

```bash
./scripts/macstudio-install-jobs.sh
```

Check:

```bash
launchctl print gui/$(id -u)/com.claudecode.accounting.bridge
launchctl print gui/$(id -u)/com.claudecode.accounting.daily
launchctl print gui/$(id -u)/com.claudecode.accounting.restore-drill
```

Restart the WhatsApp bridge after changing router code:

```bash
launchctl kickstart -k gui/$(id -u)/com.claudecode.accounting.bridge
```

Run daily now:

```bash
launchctl kickstart -k gui/$(id -u)/com.claudecode.accounting.daily
```

Run restore drill now:

```bash
launchctl kickstart -k gui/$(id -u)/com.claudecode.accounting.restore-drill
```

Uninstall:

```bash
launchctl bootout gui/$(id -u)/com.claudecode.accounting.daily
launchctl bootout gui/$(id -u)/com.claudecode.accounting.restore-drill
rm -f ~/Library/LaunchAgents/com.claudecode.accounting.daily.plist
rm -f ~/Library/LaunchAgents/com.claudecode.accounting.restore-drill.plist
```

---

## 2. Daily job

`scripts/macstudio-daily.sh`：

1. Check disk free；default threshold **20 GiB**。
2. Check `com.claudecode.accounting.bridge` LaunchAgent 存在。
3. Run `acc doctor`。
4. 逐間 company 做 `acc dropbox backup --company <CODE> --service`。
5. 做 **platform DB backup**：
   ```text
   acc dropbox backup-platform
   ```
6. Encrypted backup retention：每個 company / platform 保留最新 **30** 個 `.db.enc`（`LOBSTER_BACKUP_KEEP` 可調）。
   - 只刪 local `.db.enc`
   - 唔刪手動 `.db` backup
   - 唔 prune Dropbox remote backup
7. Log rotation：`logs/*.log` 超過 14 日刪除。
8. 任何 step 失敗 → log + macOS notification + `alerts.log` + WhatsApp alert。

### Backup contents

| Backup | Content | Remote path |
|---|---|---|
| Company DB | accounting.db（quotes/invoices/payments/journal） | `/backups/<CODE>/<timestamp>.db.enc` |
| Platform DB | companies / group bindings / roles / channels / Dropbox refs | `/backups/platform/<timestamp>.db.enc` |

全部係 **AES-256-GCM encrypted**，用 `LOBSTER_SECRET_KEY`。

> 如果失去 `LOBSTER_SECRET_KEY`，備份無法解密。請將 key 放入密碼管理器／離線備份。

### Lightweight monitoring

```text
/status
/monitor
acc monitor status
acc monitor status --json
acc monitor check --json
```

顯示：

- Bridge / WhatsApp health（`/status`）
- daily backup 狀態 / 幾小時前
- restore drill 狀態 / report
- disk free
- THE Y Dropbox
- 每間公司 backup age / pending uploads
- alerts count / structured history
- checks

每 15 分鐘 monitor LaunchAgent 會檢查：

- daily status 超過 36h
- restore report 超過 8 日
- local / **Dropbox remote** backup 超過 36h
- WhatsApp disconnected / unhealthy
- Bridge LaunchAgent 唔在
- disk < 20 GiB

### External dead-man switch

建立 healthcheck URL（例如 healthchecks.io）：

```bash
mkdir -p ~/.claudecode-accounting/accounting
printf '%s\n' 'https://hc-ping.com/<uuid>' \
  > ~/.claudecode-accounting/accounting/healthcheck-url
chmod 600 ~/.claudecode-accounting/accounting/healthcheck-url
```

- 健康時：monitor ping URL
- 有問題時：ping `/<uuid>/fail`
- Mac / bridge 完全死：外部服務收唔到 ping → 外部 alert

### Structured alert history

```text
logs/alerts.log       # human readable
logs/alerts.jsonl     # structured
```

`alerts.jsonl` 每行：

```json
{"ts":"2026-11-26T08:00:00Z","severity":"error","source":"monitor","message":"..."}
```

- Daily / restore drill / monitor 都會寫
- 6 小時 alert cooldown，避免每 15 分鐘重複

### Logs

```text
logs/macstudio-daily.log
logs/macstudio-daily.launchd.log
logs/macstudio-restore-drill.log
logs/macstudio-restore-drill.launchd.log
```

### Alert redundancy

Alert 會做三樣：

1. macOS local notification
2. `logs/alerts.log`
3. WhatsApp（bridge 正常時）

Default target：

```text
+15550009009（政行助手）
```

Override：

```bash
LOBSTER_ALERT_TARGET=+852... ./scripts/macstudio-daily.sh
```

Alert 用：

```bash
./bin/wa message send --channel whatsapp --account test01 --target <phone>
```

如果 bridge 本身死咗，WhatsApp alert 可能送唔出；macOS notification + log 仍然會記錄。

---

## 3. Weekly restore drill

`scripts/macstudio-restore-drill.sh`：

1. 找最新的 company backup（Dropbox）。
2. `acc dropbox restore` → temp DB。
3. `PRAGMA integrity_check`。
4. 找最新的 platform backup。
5. `acc dropbox restore-platform` → temp DB。
6. `PRAGMA integrity_check`。
7. 刪除 temp files。
8. 失敗 → alert。

**Restore drill 唔會覆寫 production DB。**

---

## 4. Manual backup / restore

### Backup now

```bash
./bin/acc dropbox backup --company LAC --service
./bin/acc dropbox backup-platform
```

### List backups

```bash
./bin/acc dropbox backups --company LAC --service
./bin/acc dropbox platform-backups
```

### Restore drill manually

```bash
./scripts/macstudio-restore-drill.sh
tail -20 logs/macstudio-restore-drill.log
```

### Actual production restore（只喺確認要 rollback 時）

> 先停 bridge / bot，避免寫入。

```bash
launchctl bootout gui/$(id -u)/com.claudecode.accounting.bridge || true
```

Company DB：

```bash
./bin/acc dropbox restore \
  --company LAC \
  --service \
  --path /backups/LAC/<file>.db.enc \
  --out companies/LAC/accounting.db.restore
mv companies/LAC/accounting.db.restore companies/LAC/accounting.db
```

Platform DB：

```bash
./bin/acc dropbox restore-platform \
  --path /backups/platform/<file>.db.enc \
  --out platform/platform.db.restore
mv platform/platform.db.restore platform/platform.db
```

Restart：

```bash
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.claudecode.accounting.bridge.plist
```

然後：

```bash
./bin/acc doctor
./scripts/macstudio-restore-drill.sh
```

---

## 5. Current evidence

Run 2026-11-26：

```text
Daily:          OK
Company backup: /backups/LAC/2026-11-26T05-05-31-294Z.db.enc
Platform:       /backups/platform/2026-11-26T05-05-33-919Z.db.enc
Restore drill:  company + platform integrity_check OK
```

---

## 6. Limitations

- Mac Studio 由 `com.claudecode.accounting.caffeinate` prevent idle sleep（`caffeinate -imsu`）。
- Local `.db.enc` retention 30 份；Dropbox remote backup 仍然會累積，未自動 prune。
- Alert 有 macOS notification + local log；WhatsApp 仍然依賴 Claude Code bridge。
- 未有 VPS / offsite second region；P2P scope。
- `LOBSTER_SECRET_KEY` 未做 key escrow 自動化；要人手保存。
- 未有 APM / dashboard；只有 log + WhatsApp alert。

---

## 7. RPO / RTO（P2P）

| Metric | Target |
|---|---|
| RPO | 24 小時（daily 03:15） |
| RTO | 30 分鐘（restore + doctor + restart） |
| Restore proof | 每週日自動 drill |
| Retention | Local `.db.enc` 最新 30 份；remote 未 prune |
| Drill report | 每週 JSON，保留 12 份 |
