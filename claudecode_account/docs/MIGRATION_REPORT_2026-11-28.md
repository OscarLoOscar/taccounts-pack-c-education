# 政行助手 — OpenClaw → Claude Code Migration Report

> **2026-11-30 production rename**：company code `TEST01` → `LAC`；display/legal name `openclaw_account` → `政行助手`；local paths / `data/inbox` / Dropbox `/companies/TEST01` → `/companies/LAC`。以下歷史章節仍可能出現舊名。


- Date: 2026-11-28
- Status: **Completed and cut over in production**
- Runtime: Node 26.13.1 / Baileys 7.0.0-rc14 / Claude Code 2.1.332
- Tests: **111 / 111 pass**；`npm run typecheck` clean
- Cutover: 2026-11-28 14:53 HKT
- Rollback: `./scripts/rollback-bridge-to-openclaw.sh --yes`

---

## 1. Executive summary

| 項目 | Before | After |
|---|---|---|
| WhatsApp front door | OpenClaw Gateway（Node 24）+ `openclaw-plugin-receipt` | `bin/bridge`（Node 26）+ Baileys 7 |
| Command handling | OpenClaw plugin hooks | `src/bridge/router/` deterministic router |
| Natural language | OpenClaw agent + `gpt-oss:120b` | Claude Code headless fallback（只處理 router 放行嘅訊息） |
| OCR | qwen3-vl + Tesseract + gpt-oss | **完全不變**（本機 Ollama） |
| Accounting engine | `acc` CLI + SQLite | **完全不變** |
| State root | `~/.openclaw/` | `~/.claudecode-accounting/`（舊 state 自動複製） |
| WhatsApp auth | `~/.openclaw/credentials/whatsapp/test01` | `~/.claudecode-accounting/whatsapp/test01`（沿用，毋須 QR） |
| Ops LaunchAgents | `com.openclaw.accounting.*` + `ai.openclaw.gateway` | `com.claudecode.accounting.*` |
| Tests | 97/97 | **111/111**（97 original + 14 bridge） |
| Live status | OpenClaw gateway running | Bridge running / WhatsApp connected |

**結論：** 所有 deterministic WhatsApp 功能、會計功能、OCR、Dropbox、角色權限保持不變；只係換咗 front door。OpenClaw 已經唔再係 runtime 一部分。

---

## 2. Before / After architecture

### Before

```text
WhatsApp
   │
   ▼
OpenClaw Gateway（channel / session / model）
   │
   ▼
openclaw-plugin-receipt（5,800+ 行 plugin）
   │  spawn
   ▼
acc CLI（Node 26）
```

### After

```text
WhatsApp
   │  Baileys 7
   ▼
bin/bridge（Node 26，一個 process）
├── src/bridge/baileys.ts        收發、圖片／PDF 下載、LID 解析
├── src/bridge/router/           command router、ACL、upload、reminders、recurring
├── src/bridge/host.ts           event/ctx 適配、host commands、outbound
├── src/bridge/claude.ts         claude -p fallback（per-chat session）
└── src/bridge/control-server.ts 127.0.0.1:18790 + token
   │  spawn
   ▼
acc CLI（Node 26，完全不變）
```

---

## 3. Migration steps（before → after）

### Step 0 — Baseline

| 項目 | Before |
|---|---|
| Working tree | `openclaw-accounting` 同 `claudecode-accounting` 兩個 directory 同時存在 |
| Live process | `ai.openclaw.gateway` 仍然 running，擁有 WhatsApp session |
| Tests | 97/97 pass |
| Router | `openclaw-plugin-receipt/index.mjs`（約 5,800 行） |
| Paths | `bin/acc` hardcode `$HOME/openclaw-accounting` |

### Step 1 — Router 脫離 OpenClaw

| 項目 | Before | After |
|---|---|---|
| Plugin import | `import { definePluginEntry } from 'openclaw/plugin-sdk/plugin-entry'` | `import { definePluginEntry } from '../router-sdk.mjs'` |
| Router 位置 | `openclaw-plugin-receipt/index.mjs` | `src/bridge/router/index.mjs`（`git mv`，保留歷史） |
| Lib | `openclaw-plugin-receipt/lib/*.mjs` | `src/bridge/router/lib/*.mjs` |
| OpenClaw metadata | `openclaw.plugin.json`、plugin `package.json` | **刪除** |
| `ACC` path | hardcode `openclaw-accounting/bin/acc` | `process.env.LOBSTER_ACC ?? <project>/bin/acc` |
| `OPENCLAW` binary | hardcode `~/.openclaw/tools/.../openclaw` | `WA_CLI = <project>/bin/wa`（shim） |
| State path | `~/.openclaw/accounting` | `LOBSTER_STATE_DIR ?? ~/.claudecode-accounting/accounting` |
| Inbound media | `~/.openclaw/media/inbound` | `LOBSTER_INBOUND_MEDIA_DIR ?? ~/.claudecode-accounting/media/inbound` |
| Outbound media | `~/.openclaw/media/outbound` | `LOBSTER_OUTBOUND_MEDIA_DIR ?? ~/.claudecode-accounting/media/outbound` |
| Workspace | `~/.openclaw/workspace-test01` | `LOBSTER_WORKSPACE_DIR ?? ~/.claudecode-accounting/workspace-test01` |
| WhatsApp auth (LID) | `~/.openclaw/credentials/whatsapp/test01` | `LOBSTER_WA_AUTH_DIR ?? ~/.claudecode-accounting/whatsapp/test01` |
| Conversation counter | 讀 OpenClaw SQLite `openclaw-agent.sqlite` | 讀 `~/.claudecode-accounting/accounting/conversation-count-<account>.json` |
| Project root | `path.resolve(path.dirname(ACC), '..')`（重複宣告） | 由 `import.meta.url` 計出，支援 `LOBSTER_PROJECT_ROOT` |

**保留不變：**
- `definePluginEntry` contract（改為本地 no-op wrapper，router 仍然 declarative）
- 所有 command handler、ACL、upload intake、reminders、recurring、help text、status
- `acc` CLI 所有 commands

### Step 2 — WhatsApp transport（Baileys）

| 項目 | Before | After |
|---|---|---|
| Transport | OpenClaw WhatsApp channel (Baileys) | `src/bridge/baileys.ts` 自家 Baileys transport |
| Baileys version | OpenClaw bundled `baileys@7.0.0-rc14` | 同一版本 `baileys@7.0.0-rc14` |
| Auth | OpenClaw auth dir | 複製去 `~/.claudecode-accounting/whatsapp/test01`，沿用 |
| Inbound normalization | OpenClaw event shape | `InboundMessage` → router 原本嘅 `event` / `ctx` shape |
| Image / PDF download | OpenClaw media store | 立即下載去 bridge inbound dir，0600 |
| LID sender | OpenClaw LID mapping | 每一條訊息用 `signalRepository.lidMapping.getPNForLID()` 解析 |
| Reconnect | OpenClaw gateway | `connection.update` + exponential backoff（最多 30s） |
| QR | OpenClaw terminal QR | `qrcode-terminal`，同時寫 bridge log |
| Outbound text/media | `openclaw message send` | `bin/wa` → control server → Baileys |
| Channel status | `openclaw channels status` | `bin/wa channels status`（同 shape） |

### Step 3 — Bridge host

| 項目 | Before | After |
|---|---|---|
| Hook dispatch | OpenClaw `before_dispatch` / `before_agent_reply` / `message_sending` | `src/bridge/host.ts` 自己 call 同一批 hooks |
| Event fields | OpenClaw 提供 | 由 `InboundMessage` 砌出（`content`、`media`、`sessionKey`、`chatId`…） |
| Group detection | OpenClaw session key | `whatsapp:group:<jid>:<sender>`，符合 router regex |
| Per-chat ordering | OpenClaw session queue | `chatQueues`（每 chat 一個 promise chain） |
| Host commands | OpenClaw built-ins | `/new` `/reset` `/stop` `/model` `/compact` `/whoami` `/commands` |
| ACL for host commands | OpenClaw DM pairing / group policy | 只擋 blocklist；會計 ACL 仍由 router 執行 |
| Outbound hook | OpenClaw `message_sending` | 同一 hook，PDF path 會轉做 WhatsApp document |
| Startup guard | 無 | 偵測 OpenClaw gateway；running 就拒絕啟動（除非 `LOBSTER_ALLOW_PARALLEL=1`） |

### Step 4 — Claude Code fallback

| 項目 | Before | After |
|---|---|---|
| NL agent | OpenClaw agent + `gpt-oss:120b` | `claude -p --output-format json` |
| Trigger | Router 放行嘅 fallback | 一樣：只有 router 唔 handle 嘅 allowed message |
| Session | OpenClaw session | 每 chat 一個 Claude session（`--session-id` / `--resume`） |
| Model | `gpt-oss:120b` | Claude Code 設定（可 `LOBSTER_CLAUDE_MODEL` 覆寫；`/model` 可 per-chat） |
| Tools | OpenClaw plugin tools | `Bash(./bin/acc *)` + `Read(./.claude/skills/accounting/**)` only |
| Blocked tools | — | Edit / Write / NotebookEdit / WebSearch / WebFetch / Task / Workflow |
| Cost control | — | `--max-budget-usd`（預設 1）+ timeout（預設 300s） |
| Skill | OpenClaw workspace skill | `.claude/skills/accounting/SKILL.md` + `EXPENSE_CATEGORIES.md` |
| Agent prompt | `AGENTS.md` / workspace | `bridge/AGENT_PROMPT.md`（`--append-system-prompt-file`） |
| `/compact` | OpenClaw session compaction | Reset Claude session（近似；已列限制） |

### Step 5 — Control server + CLI shim

| 項目 | Before | After |
|---|---|---|
| Outbound CLI | `openclaw message send ...` | `bin/wa message send ...` |
| Transport | OpenClaw CLI → gateway | `bin/wa` → `127.0.0.1:18790/rpc`（token auth） |
| Status CLI | `openclaw channels status --json` | `bin/wa channels status --json` |
| Auth | OpenClaw gateway auth | 0600 `bridge-token`，只 bind loopback |
| Media allowlist | OpenClaw outbound media dir | 只准 `~/.claudecode-accounting/media/outbound/` |
| `bin/wa` | 不存在 | zsh wrapper + `bin/wa.mjs` |

### Step 6 — Config / state migration

| 項目 | Before | After |
|---|---|---|
| Project root default | `~/openclaw-accounting` | repo root（由 `import.meta.url` 計） |
| State files | `~/.openclaw/accounting/{access,reminders,recurring,last-receipt,pending-invoice}.json` | 自動複製去 `~/.claudecode-accounting/accounting/` |
| Workspace | `~/.openclaw/workspace-test01` | 自動複製去 `~/.claudecode-accounting/workspace-test01` |
| WhatsApp auth | `~/.openclaw/credentials/whatsapp/test01` | 自動複製去 `~/.claudecode-accounting/whatsapp/test01` |
| Migration policy | — | 非破壞性：新位置已有檔案就唔覆蓋 |
| Token | — | 自動生成 `~/.claudecode-accounting/bridge-token`（0600） |
| Logs | OpenClaw gateway logs | `~/.claudecode-accounting/logs/bridge.log` + `logs/bridge.launchd.log` |

### Step 7 — Ops / launchd

| 項目 | Before | After |
|---|---|---|
| Gateway label | `ai.openclaw.gateway` | `com.claudecode.accounting.bridge`（KeepAlive） |
| Daily | `com.openclaw.accounting.daily` | `com.claudecode.accounting.daily` |
| Restore drill | `com.openclaw.accounting.restore-drill` | `com.claudecode.accounting.restore-drill` |
| Monitor | `com.openclaw.accounting.monitor` | `com.claudecode.accounting.monitor` |
| Caffeinate | `com.openclaw.accounting.caffeinate` | `com.claudecode.accounting.caffeinate` |
| Alert send | `openclaw message send` | `./bin/wa message send` |
| Healthcheck file | `~/.openclaw/accounting/healthcheck-url` | `~/.claudecode-accounting/accounting/healthcheck-url` |
| Install script | 只裝 4 個 accounting jobs | 加 bridge；偵測 OpenClaw running 就跳過 bridge bootstrap |
| PATH | 靠 OpenClaw Node 24 bin | plist + wrappers 明確加 Node 26 / Node 20（claude）/ Homebrew |

### Step 8 — Docs

| 文件 | Before | After |
|---|---|---|
| `docs/SPEC.md` | OpenClaw architecture | Bridge + Claude Code；build phases 全部 Complete |
| `docs/PROJECT_STATUS.md` | 97 tests、OpenClaw runtime | 111 tests、cutover 記錄、current state |
| `README.md` | OpenClaw CLI / paths | Bridge CLI、新 paths、cutover 記錄 |
| `docs/CLAUDECODE_MIGRATION.md` | 不存在 | 新文件：architecture、parity、cutover、rollback |
| `docs/OPENCLAW_SECURITY_HARDENING.md` | 現行安全文件 | 加 historical banner，指向新 security model |
| `docs/PHASE_1_TO_NOW_SUMMARY.md` | 現行 summary | 加 historical banner |
| `docs/MACSTUDIO_P2P_OPS.md` | OpenClaw labels / paths | 新 bridge labels / paths / commands |
| `docs/WHATSAPP_GROUPS.md` | OpenClaw channel policy | Bridge ACL / paths / troubleshooting |
| `docs/WHATSAPP_DOCUMENTS.md` | `openclaw message send` | `bin/wa` + bridge media path |
| `docs/COMMANDS.md` | OpenClaw channel wording | Bridge router wording |
| `docs/WORKFLOW_1MIN.md` | OpenClaw wording | Bridge wording |

### Step 9 — Tests

| 項目 | Before | After |
|---|---|---|
| Existing tests | 97 | 97（import path 更新，全部 pass） |
| Bridge tests | 0 | 14 個新 test |
| Total | 97/97 | **111/111** |
| Typecheck | clean | clean |

新增 test files：

- `tests/bridge-host.test.mjs` — router dispatch、ACL block、host commands、Claude fallback、group target。
- `tests/bridge-claude.test.mjs` — session create/resume/reset/model、CLI args。
- `tests/bridge-control.test.mjs` — control server auth、text/media、path traversal、`bin/wa` end-to-end。
- `tests/bridge-migrate.test.mjs` — legacy state/workspace/auth migration、non-destructive。

### Step 10 — Cutover

| 階段 | Before | After |
|---|---|---|
| OpenClaw gateway | running（PID 8810） | stopped / unloaded |
| Old accounting jobs | loaded | unloaded |
| DB | 新 project 係 11-27 嘅 copy | 用 `sqlite3 .backup` 從 live old root 同步 |
| Pre-cutover snapshot | — | `.locks/pre-cutover-20261128-145304/` |
| Bridge | 未啟動 | `com.claudecode.accounting.bridge` running（PID 9885） |
| WhatsApp | OpenClaw session | Bridge connected，沿用 auth，**毋須 QR** |

### Step 11 — Post-cutover verification

| 檢查 | 結果 |
|---|---|
| `./bin/wa channels status --json` | `connected: true`, `healthState: healthy` |
| `launchctl print ...bridge` | `state = running`, `last exit code = (never exited)` |
| OpenClaw process | 冇 |
| Old jobs | 全部 unloaded |
| `acc doctor` | Node 26.13.1 OK、2 companies、TEST01/CLIENT01 DB OK、Dropbox configured |
| DB counts | 25 quotes / 14 invoices / 6 payments / 23 journal entries |
| Live WhatsApp round trip | 2026-11-28 14:55:54、14:56:54 HKT 有 inbound + outbound（group `120363000000000000@g.us`） |
| Tests | 111/111 |
| Typecheck | clean |

---

## 4. Cutover 時發現並修正嘅問題（before / after）

| # | 問題 | Before | After | 影響 |
|---|---|---|---|---|
| 1 | `PROJECT_ROOT` 重複宣告 | 新加嘅常數 + 舊 `const PROJECT_ROOT = ...` 並存 | 刪除舊宣告，只保留 env-aware 版本 | Router import 時 `SyntaxError`，bridge 完全起唔到 |
| 2 | launchd PATH 太窄 | `bin/bridge` 用 `NODE="${LOBSTER_NODE:-$(command -v node)}"`；launchd PATH 只有 `/usr/bin:/bin:...`，`command -v node` 失敗，`set -e` 令 wrapper 即刻 exit 1，完全冇 log | wrappers 先檢查 Node 26 絕對路徑；`command -v node` 加 `|| true`；plist 加 PATH | 第一次 cutover 後 bridge exit code 1、`bridge-token` 未生成 |
| 3 | `bin/wa` shebang 依賴 PATH | `#!/usr/bin/env node`；launchd 環境冇 Node | 改為 zsh wrapper → `bin/wa.mjs`；wrapper 自己設 Node 26 PATH | Router 每次 send 都會失敗 |
| 4 | Claude CLI 喺 launchd 搵唔到 | plist PATH 只有系統 path；`claude` 喺 Node 20 bin | plist / wrapper PATH 加 `/Users/.../v20.20.2/bin` | NL fallback 會 `spawn claude ENOENT` |
| 5 | Baileys 版本 | 最初裝 `@whiskeysockets/baileys@6.7`，冇 LID mapping | 改用 `baileys@7.0.0-rc14`（同 OpenClaw 一致） | WhatsApp LID sender / auth 相容性 |
| 6 | Auth migration 寫入已存在目錄 | `fs.cpSync(oldAuth, newAuth)`，newAuth 已存在會變 nested | 逐個 entry copy，只補 missing | Auth 可能 copy 錯位，導致要重新 QR |
| 7 | PDF 上傳路徑 | `rememberInboundMedia` 只記 image；`inboundImagePathFromEvent` 唔識 `[media attached:]` | 記 image + document/PDF；解析 `[media attached: <path>]`；加 `media[0].path` candidate | Group PDF 上傳會攞錯 `--latest` |
| 8 | `acc receipt ingest --latest` | 只掃 jpg/jpeg/png/webp | 加 `.pdf` | DM PDF 收據唔會被 `--latest` 揀中 |
| 9 | Cutover DB copy | `cp` DB 檔，可能漏 WAL | `sqlite3 .backup` + 清 `-wal` / `-shm` | 有機會漏最新 transaction |
| 10 | 舊 accounting jobs | Cutover 只停 gateway，舊 daily/monitor/caffeinate 仍然 loaded | Cutover bootout 全部 `com.openclaw.accounting.*`；rollback 重新 bootstrap | 舊 job 會用舊 path 繼續跑／重複 alert |
| 11 | 雙 WhatsApp session | 冇 guard，bridge 可以同 OpenClaw 同時連 | `openClawGatewayRunning()`；running 就 exit 1（`LOBSTER_ALLOW_PARALLEL=1` 可 override） | 避免兩個 session 爭同一個帳號 |
| 12 | Claude 工具權限過寬 | 最初 allow `Read` / `Glob` / `Grep` | 只 allow `Bash(./bin/acc ...)` + `Read(./.claude/skills/accounting/**)` | 防止 agent 讀 `.env` 或任意檔案 |
| 13 | Agent prompt path | `agentPromptFile` 用 code root，忽略 `LOBSTER_PROJECT_ROOT` | 用 `projectRoot` 變數 | Env override 時 prompt 會搵錯 |
| 14 | Cutover 權限 | 第一次執行被 Claude Code production-deploy classifier 擋 | 用戶明確授權「停 OpenClaw、用 live DB 覆寫、啟動 bridge」後完成 | 第一次冇任何改動；第二次成功 |
| 15 | `.locks` DB snapshot | `.locks/` 未 ignore，內含 1.3MB DB snapshot | `.gitignore` 加 `.locks/` | 防止敏感 DB snapshot 被 commit |
| 16 | TypeScript 型別 | `qrcode-terminal` 冇 types、`ChildProcessWithoutNullStreams` 唔匹配、dynamic import `.mjs` 冇 types、`match[1]` possibly undefined | 裝 `@types/qrcode-terminal`、改用 `ChildProcess`、variable specifier、`String(match[1] ?? '')` | Typecheck 失敗 |

---

## 5. File change inventory

### Moved / renamed

| Before | After | 說明 |
|---|---|---|
| `openclaw-plugin-receipt/index.mjs` | `src/bridge/router/index.mjs` | 5,800+ 行 router，`git mv` |
| `openclaw-plugin-receipt/lib/access.mjs` | `src/bridge/router/lib/access.mjs` | ACL |
| `openclaw-plugin-receipt/lib/documents.mjs` | `src/bridge/router/lib/documents.mjs` | quote/document parsing |
| `openclaw-plugin-receipt/lib/recurring.mjs` | `src/bridge/router/lib/recurring.mjs` | recurring schedule |
| `openclaw-plugin-receipt/lib/reminders.mjs` | `src/bridge/router/lib/reminders.mjs` | reminders |
| `openclaw.plugin.json` | — | 刪除 OpenClaw plugin metadata |
| plugin `package.json` | — | 刪除 OpenClaw plugin metadata |

### New files

| File | 用途 |
|---|---|
| `bin/bridge` | Node 26 wrapper，launchd / 前景啟動 |
| `bin/wa` | zsh wrapper → `bin/wa.mjs` |
| `bin/wa.mjs` | OpenClaw-compatible `message send` / `channels status` shim |
| `src/bridge/config.ts` | env / paths / token / Claude 設定 |
| `src/bridge/transport.ts` | transport interface + types |
| `src/bridge/baileys.ts` | Baileys 7 transport |
| `src/bridge/host.ts` | router host、event/ctx 適配、host commands |
| `src/bridge/claude.ts` | Claude Code headless runner |
| `src/bridge/control-server.ts` | loopback RPC server |
| `src/bridge/index.ts` | main / migration / logger / guard |
| `src/bridge/migrate.ts` | legacy state/workspace/auth migration |
| `src/bridge/router-sdk.mjs` | `definePluginEntry` 本地 shim |
| `bridge/AGENT_PROMPT.md` | Claude fallback system prompt |
| `.claude/skills/accounting/SKILL.md` | Claude Code accounting skill |
| `.claude/skills/accounting/EXPENSE_CATEGORIES.md` | expense mapping |
| `scripts/cutover-openclaw-to-bridge.sh` | production cutover |
| `scripts/rollback-bridge-to-openclaw.sh` | rollback |
| `docs/CLAUDECODE_MIGRATION.md` | migration architecture / parity / cutover |
| `tests/bridge-host.test.mjs` | router/host tests |
| `tests/bridge-claude.test.mjs` | Claude runner tests |
| `tests/bridge-control.test.mjs` | control server + shim tests |
| `tests/bridge-migrate.test.mjs` | migration tests |

### Modified files

| File | Before → After |
|---|---|
| `bin/acc` | hardcode `openclaw-accounting` → dynamic project root + Node 26 PATH |
| `src/lib/paths.ts` | default `~/openclaw-accounting` → repo root（`import.meta.url`） |
| `src/services/receipt-ingest.ts` | 只掃 `~/.openclaw/media/inbound` + images → 新 bridge inbound + legacy fallback + PDF |
| `src/cli/group.ts` | help「OpenClaw account id」→「WhatsApp bridge account id」 |
| `src/cli/index.ts` | channel mapping description → bridge |
| `src/cli/upload.ts` | help wording → bridge |
| `src/cli/user.ts` | help wording → bridge |
| `package.json` | description / `bridge` scripts / `wa` script / deps（baileys, qrcode-terminal, pino） |
| `package-lock.json` | 新 deps |
| `scripts/macstudio-daily.sh` | OpenClaw labels/paths/bin → bridge |
| `scripts/macstudio-monitor.sh` | 同上 |
| `scripts/macstudio-restore-drill.sh` | 同上 |
| `scripts/macstudio-install-jobs.sh` | 新 bridge LaunchAgent + 舊 job guard + PATH |
| `.env.example` | bridge env vars + Claude fallback + `LOBSTER_ALLOW_PARALLEL` |
| `.gitignore` | 加 `.locks/` |
| `README.md` | architecture / paths / commands / cutover |
| `docs/SPEC.md` | OpenClaw → bridge + Claude Code |
| `docs/PROJECT_STATUS.md` | 111 tests / cutover / current state |
| `docs/COMMANDS.md` | bridge wording |
| `docs/MACSTUDIO_P2P_OPS.md` | bridge labels/paths |
| `docs/WHATSAPP_GROUPS.md` | bridge ACL/paths |
| `docs/WHATSAPP_DOCUMENTS.md` | `bin/wa` / media path |
| `docs/WORKFLOW_1MIN.md` | bridge wording |
| `docs/OPENCLAW_SECURITY_HARDENING.md` | historical banner |
| `docs/PHASE_1_TO_NOW_SUMMARY.md` | historical banner |
| `tests/plugin-*.test.mjs` | import path `openclaw-plugin-receipt/lib` → `src/bridge/router/lib` |

---

## 6. Feature parity matrix

| 功能 | Before | After | 狀態 |
|---|---|---|---|
| `/quote` / `/invoice` / `/receipt` PDF | Router | 同一 router | ✅ |
| `/ocr` / `/ocr list` | Router | 同一 router | ✅ |
| `/tree` / `/files` | Router | 同一 router | ✅ |
| `/bankfile` | Router | 同一 router | ✅ |
| `/company ...` / bank | Router | 同一 router | ✅ |
| `/group bind/show/invite` | Router | 同一 router | ✅ |
| Client upload `/file` `/skip` `/edit` `/match` `/confirm` | Router | 同一 router | ✅ |
| `/tenant ...` / `/accept` | Router | 同一 router | ✅ |
| `/remind ...`（含 news） | Router + scheduler | 同一 router + scheduler | ✅ |
| `/recurring ...` | Router + scheduler | 同一 router + scheduler | ✅ |
| `/admin` `/allow` `/ban` `/list` ... | Router | 同一 router | ✅ |
| `/status` `/monitor` | Router | 同一 router（`bin/wa` status） | ✅ |
| `/help` `/myid` | Router | 同一 router | ✅ |
| `/whoami` | OpenClaw | Host → `/myid` | ✅ |
| `/new` `/reset` | OpenClaw | Host → reset Claude session | ✅ |
| `/stop` | OpenClaw | Host → abort Claude child | ✅ |
| `/model` | OpenClaw | Host → per-chat Claude model | ✅ |
| `/compact` | OpenClaw summarisation | Host → reset Claude session | ⚠️ 近似 |
| OCR pipeline | Ollama local | **完全不變** | ✅ |
| Accounting engine / DB | `acc` | **完全不變** | ✅ |
| Dropbox / backup / restore | `acc` | **完全不變** | ✅ |
| Roles / invite | Router + `acc` | **完全不變** | ✅ |

---

## 7. Path mapping

| 資料 | Before | After |
|---|---|---|
| State / ACL / reminders / recurring | `~/.openclaw/accounting/` | `~/.claudecode-accounting/accounting/` |
| Inbound media | `~/.openclaw/media/inbound/` | `~/.claudecode-accounting/media/inbound/` |
| Outbound media | `~/.openclaw/media/outbound/` | `~/.claudecode-accounting/media/outbound/` |
| Workspace | `~/.openclaw/workspace-test01/` | `~/.claudecode-accounting/workspace-test01/` |
| WhatsApp auth | `~/.openclaw/credentials/whatsapp/test01/` | `~/.claudecode-accounting/whatsapp/test01/` |
| Bridge token | — | `~/.claudecode-accounting/bridge-token` |
| Bridge log | — | `~/.claudecode-accounting/logs/bridge.log` |
| Launchd log | — | `logs/bridge.launchd.log` |
| Project root default | `~/openclaw-accounting` | repo root（`~/claudecode-accounting`） |

Legacy `~/.openclaw/...` 仍然保留；bridge 第一次啟動會自動複製（非破壞性）。`acc receipt ingest --latest` 仍然會讀舊 inbound 目錄作為 fallback。

---

## 8. Verification evidence

```text
$ npm run typecheck
> tsc --noEmit
（clean）

$ npm test
ℹ tests 111
ℹ pass 111
ℹ fail 0

$ ./bin/wa channels status --json
{"channels":{"whatsapp":{"connected":true,"healthState":"healthy",
"lifecycle":"connected","reconnectAttempts":0,
"lastInboundAt":1795849014061,"lastOutboundAt":1795849014980}},
"eventLoop":{"degraded":false}}

$ launchctl print gui/501/com.claudecode.accounting.bridge
state = running
pid = 9885
last exit code = (never exited)

$ ./bin/acc doctor
Node:      26.13.1 OK
SQLite:    3.54.1
Project:   $HOME/claudecode-accounting
Companies: 2（TEST01 / CLIENT01）
Dropbox:   configured
```

DB counts after cutover：

```text
companies=2  users=1  company_users=2
accounts=32  parties=14  quotes=25  invoices=14
bills=3  payments=6  journal_entries=23
receipt_ingests=12  documents=68
```

Live WhatsApp round trip：

```text
2026-11-28 14:55:54 HKT  text sent target=120363000000000000@g.us
2026-11-28 14:56:54 HKT  text sent target=120363000000000000@g.us
```

---

## 9. Rollback

```bash
./scripts/rollback-bridge-to-openclaw.sh --yes
```

Rollback 會：

1. 停 `com.claudecode.accounting.bridge` / monitor。
2. 用 `sqlite3 .backup` 將目前 DB copy 返 `~/openclaw-accounting`（先備份舊 DB）。
3. 重新 bootstrap `ai.openclaw.gateway` + 舊 `com.openclaw.accounting.*` jobs。

注意：WhatsApp session key 已經由 bridge 推進，rollback 後 OpenClaw 可能需要重新 QR login。

Cutover 前 DB snapshot：

```text
.locks/pre-cutover-20261128-145304/
```

---

## 10. Known limitations / follow-ups

| # | 限制 | 影響 | 建議 |
|---|---|---|---|
| 1 | 仍然用 Baileys（WhatsApp Web），唔係官方 Cloud API | 商業 multi-tenant 有 ban/compliance risk | Track B：Meta Cloud API |
| 2 | 一個 bridge process / 一個 WhatsApp account | 同以前 test01 一樣 | 多帳號 bridge 分 process |
| 3 | `/compact` 只 reset session，唔係真正 summarisation | 同 OpenClaw 行為有少少差異 | 用 Claude Code compaction 或自建摘要 |
| 4 | Conversation counter 係本地 JSON，唔係 OpenClaw SQLite | `/list` 數字係近似 | 可選 analytics store |
| 5 | Claude fallback 只處理 router 放行嘅訊息 | 一般閒聊仍然會被忽略（同以前一樣） | 如要更聰明，要放寬 intent gate |
| 6 | Ops alert 依賴 bridge 運行 | Bridge 死咗 WhatsApp alert 送唔出（osascript 仍然 work） | 可加第二 transport |
| 7 | 未 commit | 所有改動喺 working tree | 你確認後再 commit / PR |

---

## 11. Timeline

| 時間（HKT） | 事件 |
|---|---|
| 14:36 | 安裝 Baileys / qrcode-terminal / pino；開始搬 router |
| 14:37–14:50 | Router 脫離 OpenClaw、bridge host、Claude runner、control server、tests |
| 14:50–14:53 | 文件更新、preflight（port / auth / gateway） |
| 14:53:04 | Cutover script 開始 |
| 14:53:16 | OpenClaw gateway stopped；DB 用 `sqlite3 .backup` 同步 |
| 14:53:20 | 第一次 bridge 啟動失敗（launchd PATH / `command -v node`） |
| 14:53:20–14:53:37 | 修正 `bin/bridge` / `bin/acc` / `bin/wa` / plist PATH |
| 14:53:37 | Bridge 成功啟動；migrate state/workspace/auth |
| 14:53:38 | WhatsApp connected（毋須 QR） |
| 14:53:48 | 重新安裝 plist 時 SIGTERM；14:53:49 重啟 |
| 14:53:50 | WhatsApp 再次 connected |
| 14:55:54 | 第一條 live WhatsApp inbound → outbound |
| 14:56:54 | 第二條 live WhatsApp inbound → outbound |
| 14:55–14:57 | `acc doctor` / DB counts / monitor check 全部 OK |
