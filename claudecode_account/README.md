# 政行助手（Lobster Accounting）— README

> **指令中文化（2026-12-24）**：WhatsApp 同 CLI 指令已改用純中文會計文員行話
> （例：`/報價`、`/發票`、`/收據`、`/上載`、`/入數`、`/對數`、`/月結`、`/續期`、`/自動出單`）。
> 舊英文指令（`/quote`、`/file`、`/confirm`、`/bank reconciliation` 等）仍然作為別名接受。
> CLI 用 `acc 指令清單`（或 `acc commands`）睇全部中文指令名；WhatsApp 用 `/說明 全部`。

> **WhatsApp-first、香港 SME、HKD、無 VAT** 嘅會計系統。
> 用 WhatsApp 出報價／發票／收據、收客戶上傳嘅文件、做 OCR、對銀行數、
> 月結年結；背後係本地 SQLite 會計引擎 + Baileys WhatsApp bridge +
> Claude Code natural-language fallback。

- 最後更新：2026-12-08
- Active company：`LAC` / `政行助手`（公司號 `000`）
- 測試：**180 / 180 pass**（Node 26.13.1）；`npm run typecheck` clean
- Branch：`main`
- Runtime：Node 26.13.1、Baileys 7.0.0-rc14、Claude Code 2.1.x
- 完整 migration 記錄：`docs/MIGRATION_REPORT_2026-11-28.md`
- 最新改動（2026-12）：**qty@price items、客名第一行 quote 格式
  （手機 Enter 換行）、invoice-from-items、quote↔invoice conversion、standalone
  receipt（test mode B）、PDF 字體 +2pt、group creator 自動 platform_admin、
  group-scoped roles（轉公司不變）、`tenant admin` / `tenant client`
  短 command、上傳默認 `other` 只歸檔、8 位電話免 +852、LID device suffix
  修正、group reply 顯示公司名、recurring 回覆已出單建立、client
  轉發相／轉發文件（包括 staff 轉發）／上傳文件 filing、group 之間 media／recurring／YES state 隔離**；
  詳見 §6.2 / §6.8 / §7.1 / §7.5 / §7.7 / §7.8 / §14.3
- 歷史改動：**§9.6 Company code rename（2026-11-30：TEST01 → LAC）**；
  `docs/CHANGES_PARTY_NUMBERING_RECURRING.md`
- **#4 檔案抽取**：`/files` filter + pagination、`/get`、`/find`、`/zip`
- **One WhatsApp + per-group company**：同一 account 服務多個 company group；
  group 內 `/company current` / `/company list` 用 group binding；DM 用 active company
- **Group issuer + optional customer**：group 綁定 **issuer company**（出單公司）；
  可另設一個預設 customer。`/quote <服務> <數量>@<單價> ...` 自動用 group customer，
  唔需要打公司名；冇預設 customer 時第一個 token 就係 customer
- **Group creator = platform_admin**：開 group 嘅 WhatsApp creator／superadmin
  第一次 `/group bind "AA Co."` 會自動成為該公司 `platform_admin`，並獲得
  persistent `they_admin` group role；公司名有空格／標點一定要 quote。
- **Group-scoped roles**：`/group role set <電話> <admin|accountant|viewer|client>`
  / `/group role list`；role 跟 group JID，轉 issuer company 後不變。
- **Tenant admin / client 短 command**：`tenant admin 98765432` 設
  platform_admin；`tenant client 98765432`（或 `tenant unadmin`）降做
  client_user；8 位香港電話自動加 +852。
- **Admin 辨認**：group 訊息用 LID 時，授權會優先用 resolved phone；admin
  可以用 8 位或 852 前綴，唔會再因為 LID 認唔到；LID 嘅 `:device` suffix
  亦已修正。
- **qty@price items**：`quote serverA 1@1000`；每行一個 item，冇 `@` 嘅行會加落
  上一個 item 的 Description。亦支援客名第一行：
  `quote ABC Co.` → `Server 1@1000` → `Detail` …（手機直接按 Enter 換行）。
- **Upload filing default**：`/file` 默認 `other`（只上 Dropbox，不 post
  payment、不需要 invoice match）；要收款才 `/file 1 receipt` + `/match`。
- **Group reply 顯示公司名**：例如 `🏢 AA CO.`，唔再只顯示 code `AA`。
- **One-step invoice**：`invoice serverA 1@1000` 會自動建立 + accept quote，再出 invoice；
  亦可以 `/invoice <quote>` → `YES`
- **Document conversion**：`quote <quote號>` 取回報價；`quote INV-...` 由 invoice
  反向建立報價；`invoice <quote號>` 出 invoice
- **Standalone receipt（test mode B）**：`receipt INV-...` 或
  `receipt serverA 1@1000` 生成 receipt PDF，**唔會 post payment/journal**
- **Company rename**：`TEST01` → `LAC`，名稱 `openclaw_account` → `政行助手`；
  local paths、`data/inbox`、Dropbox、舊 PDF filenames 已轉 `LAC`
- **完整 command reference**：見 [§14](#14-complete-command-reference)

---

## 目錄

1. [產品概覽](#1-產品概覽)
2. [架構同資料](#2-架構同資料)
3. [安裝同啟動](#3-安裝同啟動)
4. [文件編號](#4-文件編號)
5. [角色同權限](#5-角色同權限)
6. [日常操作](#6-日常操作)
7. [WhatsApp commands](#7-whatsapp-commands)
8. [會計 CLI（acc）](#8-會計-cliacc)
9. [Bridge / 維運](#9-bridge--維運)
10. [測試同驗收](#10-測試同驗收)
11. [Troubleshooting](#11-troubleshooting)
12. [限制同 roadmap](#12-限制同-roadmap)
13. [參考文件](#13-參考文件)
14. [Complete Command Reference](#14-complete-command-reference)

---

# 1. 產品概覽

## 1.1 一句話

**政行助手** 係一個俾香港 SME 用嘅會計後台：

- 老闆／會計喺 WhatsApp 出報價、發票、收據 PDF；
- 客戶喺 WhatsApp group 上傳付款證明／單據，系統 OCR、配對、等會計確認；
- 會計用 `acc` CLI 做正式入帳、月結、年結、報表、bank reconciliation、backup。

所有會計資料存本地 SQLite；Dropbox 只存檔案同加密 backup。

## 1.2 解決咩問題

| 問題 | 政行助手點解決 |
|---|---|
| 客人 WhatsApp 傳張過數截圖，要人手入數 | 客戶 upload → OCR → 配對 invoice → `/file` → `/confirm` |
| 報價改幾次，唔知邊個 version 最終 | Quote case + version（v01、v02…），accept 鎖定 case |
| 出錯單要 void，但又要留審計痕跡 | `invoice void` / `bill void` / credit note + reversing journal + audit log |
| 月結對銀行數好痛苦 | Bank CSV import → auto/manual match → reconciliation → month close |
| 多間公司／多個 tenant 撈亂數 | `platform.db` + 每公司一個 `accounting.db`；3 位公司號 |
| 文件四散 | `companies/<CODE>/exports/` + shared Dropbox 自動歸檔 |
| 唔知邊個做過乜 | 每個動作寫入 `audit_log`；`audit list/export` |

## 1.3 功能範圍

| 範疇 | 功能 |
|---|---|
| 應收（AR） | Quote（多 version）、Invoice、Receipt、Credit note、AR aging |
| 應付（AP） | Supplier bill、Payment out、AP aging |
| 會計 | Double-entry journal、Opening balances、Trial balance、P&L、Balance sheet |
| 現金／銀行 | Cash book、Bank CSV import、Auto/Manual match、Reconciliation |
| 月結／年結 | Month check/close + period lock、Year close + P&L roll to retained earnings |
| 文件 | HTML → A4 PDF（Quote / Invoice / Bill / Receipt / Credit note），SHA-256、HTML/JSON snapshot |
| 檔案 | Dropbox OAuth、文件 sync、加密 SQLite backup/restore |
| OCR | Tesseract（eng + chi_tra）、PDF rasterize、Ollama vision、批次 benchmark |
| WhatsApp | qty@price 出單（quote/invoice/receipt）、invoice↔quote、standalone receipt B、查文件、OCR 記錄、檔案樹、Filed batch list、提醒、recurring、群組 onboarding、角色／invite |
| 權限 | platform_admin / company_admin / accountant / viewer / client_user |
| 監控 | Backup age、restore drill、Dropbox、disk、pending uploads、alerts |

## 1.4 三個入口

| 入口 | 用嚟做乜 | 例子 |
|---|---|---|
| **WhatsApp Bot** | 手機出單、查文件、客戶上傳、提醒、群組管理 | `/quote serverA 1@1000` |
| **會計 CLI `acc`** | 正式會計、報表、月結年結、bank、audit、backup、自動化 | `./bin/acc report pnl --company LAC ...` |
| **Bridge / LaunchAgent** | WhatsApp 連線、router、control port、Claude fallback | `./bin/wa channels status --json` |

**重要：**

- WhatsApp Bot 背後都係叫 `acc` CLI，同一個 database。
- 唔好將 `acc ...` 直接打入 WhatsApp；唔好喺 terminal 打 `/quote`。
- `/help` 係 WhatsApp Bot command；`./bin/acc commands` 係會計 CLI command。
- Claude Code 只做自然語言 fallback，大部分 command 仍由 deterministic router 處理。

---

# 2. 架構同資料

## 2.1 系統架構

```text
WhatsApp（老闆／會計／客戶 group）
        │  Baileys 7（WhatsApp Web protocol）
        ▼
bin/bridge（Node 26，一個 process）
├── src/bridge/baileys.ts        收發訊息、圖片／PDF／CSV 下載、LID 解析
├── src/bridge/router/           command router、ACL、upload、reminders、recurring
├── src/bridge/host.ts           event/ctx 適配、host commands、outbound
├── src/bridge/claude.ts         claude -p fallback（per-chat session）
└── src/bridge/control-server.ts 127.0.0.1:18790，token auth
        │  spawn
        ▼
acc CLI（Node 26，project .env）
        │
        ├── platform/platform.db          公司、用戶、channel、group binding、invite
        ├── companies/<CODE>/accounting.db 每間公司獨立會計 DB
        ├── companies/<CODE>/exports/      PDF / HTML / JSON
        ├── data/inbox/                    OCR 收件
        └── 政行助手 shared Dropbox          PDF、原檔、加密 backup
```

## 2.2 三個 DB 層

| 層 | 內容 | 主要 tables |
|---|---|---|
| Platform | 公司清單、公司號、用戶、invites、channel mapping、group bindings、group roles、Dropbox connections | `companies`、`users`、`company_users`、`group_bindings`、`group_roles` |
| Company | 該公司所有會計資料 | `accounts`、`parties`、`quotations`、`invoices`、`payments`、`journal_entries`、`upload_batches`、`upload_items`、`bank_transactions` |
| Files | PDF / HTML / JSON / backup | `companies/<CODE>/exports/...` |

SQLite 設定：WAL、`synchronous=FULL`、`foreign_keys=ON`、`busy_timeout=5000`。公司 DB 嘅寫入由 bridge／CLI 序列化。

## 2.3 資料放邊

| 資料 | 位置 |
|---|---|
| Platform DB | `platform/platform.db` |
| 公司會計 DB | `companies/<CODE>/accounting.db` |
| 公司 PDF / HTML / JSON | `companies/<CODE>/exports/{quotations,invoices,bills,receipts,credit-notes}/...` |
| 本地加密 backup | `companies/<CODE>/backups/*.db.enc`、`platform/backups/*.db.enc` |
| OCR inbox | `data/inbox/`、`~/.claudecode-accounting/media/inbound/` |
| Active company | `data/active-company.json`（0600） |
| WhatsApp ACL | `~/.claudecode-accounting/accounting/access.json`（0600） |
| Reminders | `~/.claudecode-accounting/accounting/reminders.json` |
| Recurring invoice | `~/.claudecode-accounting/accounting/recurring.json` |
| Claude session map | `~/.claudecode-accounting/accounting/claude-sessions.json` |
| Bridge workspace | `~/.claudecode-accounting/workspace-<account>/` |
| WhatsApp auth | `~/.claudecode-accounting/whatsapp/<account>/` |
| Bridge log / token | `~/.claudecode-accounting/logs/bridge.log`、`bridge-token` |

## 2.4 核心概念

| 名詞 | 意思 |
|---|---|
| **Company / Tenant** | 一間會計公司；獨立 DB、獨立 chart、獨立公司號 |
| **Company code** | 2–8 位大寫英數，例如 `LAC`、`CLIENT01` |
| **Company no** | 3 位 tenant 號（`000`–`999`）；`LAC` = `000`、`CLIENT01` = `001` |
| **Party no** | 每個客戶／供應商嘅 3 位穩定號碼；`ABC` = `001`、`ABVD` = `002` |
| **Active company** | CLI／Bot 而家用緊邊間公司；DM 用 `company use` 或 `/company <CODE>`；group 內由 `group_bindings` 決定 |
| **Party** | 客戶或供應商；出單時打名會自動建立 |
| **Quote case** | 一張報價嘅「個案」，可有多個 version |
| **Quotation version** | `v01`、`v02`…；revise 會將舊 version 標 `superseded` |
| **Invoice** | 由 accepted quote 出嘅銷售發票 |
| **Bill** | 供應商單（AP）；要指定 expense account |
| **Payment** | 收款（`in`，`RCT-...`）或付款（`out`，`PAY-...`） |
| **Journal** | Double-entry 分錄；invoice／bill／payment／CN 自動產生 |
| **Document** | 檔案紀錄（原圖／PDF），有 SHA-256、Dropbox path |
| **Upload batch / item** | 客戶一次上傳嘅一批文件；每張有 OCR、status、duplicate 檢查 |
| **Filing** | 將 upload item 入帳／歸檔；batch status 可係 `filed`／`partially_filed` |
| **Group binding** | WhatsApp group ↔ 公司嘅綁定 |
| **Service Dropbox** | 政行助手／BOT 共用嘅 Dropbox；所有公司文件同 backup 都上呢度 |

---

# 3. 安裝同啟動

## 3.1 前置需求

| 需要 | 版本／說明 |
|---|---|
| Node.js | **26.x**（`.nvmrc` = `26.13.1`） |
| macOS | Playwright PDF、Tesseract OCR |
| Tesseract data | 執行 `./scripts/fetch-ocr-data.sh` 下載 `eng.traineddata`、`chi_tra.traineddata` |
| Ollama（可選） | `gpt-oss:120b`、`qwen3-vl:8b-instruct` |
| Dropbox app（可選） | sync PDF／加密 backup |
| WhatsApp（可選） | 一個電話號碼俾 bridge 掃 QR |
| Claude Code（可選） | `claude` CLI 喺 PATH；冇就用 `LOBSTER_CLAUDE_ENABLED=0` |

> Shell 預設 `node` 可能係 v20。行 `npm test` 前先 `nvm use` 或直接用
> `$HOME/.nvm/versions/node/v26.13.1/bin/node`。
> `./bin/acc`、`./bin/bridge`、`./bin/wa` 會優先使用 project Node 26。

## 3.2 安裝

```bash
cd $HOME/claudecode-accounting
npm install
```

主要 dependencies：`commander`、`csv-parse`、`playwright-core`、`tesseract.js`、
`zod`、`baileys`、`qrcode-terminal`、`pino`。

## 3.3 環境變數

複製 `.env.example` 做 `.env`，只填需要嘅：

| 變數 | 用途 | 預設 |
|---|---|---|
| `LOBSTER_ENV` | 環境名 | `test` |
| `LOBSTER_HOME` | project root | repo root |
| `LOBSTER_WA_ACCOUNT` | Bridge WhatsApp account ID | `test01` |
| `LOBSTER_OWNER_PHONE` | 永遠 admin 嘅 owner | `<OWNER_PHONE>` |
| `LOBSTER_DEFAULT_COMPANY` | 預設 active company | `LAC` |
| `WA_BRIDGE_PORT` | Loopback control port | `18790` |
| `LOBSTER_BRIDGE_HOME` | Bridge state／auth／media／logs | `~/.claudecode-accounting` |
| `LOBSTER_CLAUDE_ENABLED` | 啟用 Claude NL fallback | `1` |
| `LOBSTER_CLAUDE_MODEL` | 覆寫 fallback model | Claude Code 設定 |
| `LOBSTER_CLAUDE_MAX_BUDGET_USD` | 每訊息花費上限 | `1` |
| `LOBSTER_CLAUDE_TIMEOUT_MS` | 每訊息 timeout | `300000` |
| `LOBSTER_RECEIPT_MODE` | `standalone`（test，只出 PDF）／`payment`（production，未實作） | `standalone` |
| `LOBSTER_RECEIPT_OPEN` | test env：1 = 任何 effectiveAllowed role 可出 standalone receipt | `0`（`.env.example` test 用 `1`） |
| `DROPBOX_CLIENT_ID` | Dropbox PKCE app key | — |
| `DROPBOX_REFRESH_TOKEN` | 已授權 refresh token | — |
| `DROPBOX_APP_KEY` / `DROPBOX_APP_SECRET` | Confidential app | — |
| `DROPBOX_REDIRECT_URI` | OAuth callback | `http://127.0.0.1:53682/dropbox/callback` |
| `DROPBOX_TEST_ROOT` | Dropbox root | `/`（App Folder） |
| `LOBSTER_SECRET_KEY` | Backup AES-256-GCM key | `dropbox connect` 時自動生成 |
| `OLLAMA_BASE_URL` | 本地 model endpoint | `http://127.0.0.1:11434` |
| `TEXT_MODEL` | OCR structuring | `gpt-oss:120b` |
| `VISION_MODEL` | 圖片 OCR | `qwen3-vl:8b-instruct` |

## 3.4 第一次啟動

```bash
./bin/acc doctor
./bin/acc init
./bin/acc migrate --all
./bin/acc company current
```

啟動 bridge：

```bash
npm run bridge
```

第一次會出 QR；用 bot 嘅 WhatsApp 帳號掃碼。舊 OpenClaw auth 會自動複製，
通常唔需要再掃。Bridge 啟動時會：

1. 建立 `~/.claudecode-accounting/`。
2. 複製舊 OpenClaw state／workspace／WhatsApp auth（非破壞性）。
3. 啟動 loopback control server。
4. 連 WhatsApp 或出 QR。

如果 OpenClaw gateway 仍然運行，bridge 會拒絕啟動（避免兩個 session 爭同一個
WhatsApp 帳號）；用 `./scripts/cutover-openclaw-to-bridge.sh --yes` 正式切換。

## 3.5 安裝 LaunchAgent

```bash
./scripts/macstudio-install-jobs.sh
```

會安裝：

| Label | 用途 |
|---|---|
| `com.claudecode.accounting.bridge` | WhatsApp bridge（KeepAlive） |
| `com.claudecode.accounting.daily` | 每日 backup（03:15） |
| `com.claudecode.accounting.restore-drill` | 每週 restore drill（Sunday 04:15） |
| `com.claudecode.accounting.monitor` | 每 15 分鐘監控 |
| `com.claudecode.accounting.caffeinate` | 防止 idle sleep |

重啟 bridge：

```bash
launchctl kickstart -k gui/$(id -u)/com.claudecode.accounting.bridge
```

## 3.6 WhatsApp group onboarding

1. 將 bot 加入 group。
2. Group 內打 `/myid` 攞 group JID。
3. Owner／admin 打 `/addgroup` 授權 group。
4. `/allow all` 或 `/allow <phone>` 開放使用。
5. `/group bind <公司CODE或公司名>` 綁定 **issuer company**（出單公司）。
   - **第一次 bind 一定要 quote 公司名**：`/group bind "AA Co."`。
     手機自動變 smart quotes（`“AA Co.”`）都接受。
     唔 quote 會 parse 成 target `AA` + label `Co.`，bind 錯公司。
   - 開 group 嘅 WhatsApp creator／superadmin 會自動成為該公司
     `platform_admin`（唔使 owner 先加 bot admin）。
6. （可選）設定 group 預設 customer：
   `./bin/acc group bind --company <公司CODE> --group-jid <JID> --customer "<客戶>"`
7. 第一次出單：`quote <客戶> serverA 1@1000`（有預設 customer 就唔使打客戶）。
   客戶唔存在會自動建立 party（party_no）。
8. 客戶用 `/tenant invite client 98765432` 或 group invite link 加入；
   要俾同事 platform_admin 就打 `tenant admin 98765432`（8 位電話免 +852）。

> `/group bind` 只決定 **issuer company**；customer 係獨立 setting。
> 一個 group 建議對一個 customer。

---

# 4. 文件編號

## 4.1 格式

| 文件 | 格式 | 例子 |
|---|---|---|
| Quote | `YYYYMMDD` + 客戶號(3) + case(2) + version(2) = **15 位** | `202011280020101`（ABVD 002 / case 01 / v01） |
| Invoice | `INV-YYYYMMDD-客戶號(3)-##` | `INV-20201128-002-01` |
| Receipt | `RCT-YYYYMMDD-客戶號(3)-##` | `RCT-20201128-002-01` |
| Payment out | `PAY-YYYYMMDD-##` | `PAY-20261128-01` |
| Supplier bill | `BILL-YYYYMMDD-##` | `BILL-20261128-01` |
| Credit note | `CN-YYYYMMDD-##` | `CN-20261128-01` |
| Journal entry | `JE-YYYYMMDD-####` | `JE-20261128-0001` |

- `NNN` 係**客戶／供應商號碼**（`party_no`），唔係 tenant 嘅 `000`。
- `/company list` 會顯示 3 位並按號碼排序：`001 ABC`、`002 ABVD`。
- Tenant 公司號仍然用喺 `/company tenants`、company profile；`LAC` = `000`、`CLIENT01` = `001`。
- 舊 12 位 quote、舊 `INV-YYYYMMDD-##`、舊 `RCT-YYYYMMDD-##` 仍然讀得到。
- **舊文件唔會自動 renumber**；新文件先用客戶號。`quote renumber` 只處理舊 12 位 quote。

## 4.2 規則

- Quote case sequence 每日每 tenant 由 `01` 開始；version 由 `01` 開始。
- Quote revise 會保留舊 version（`superseded`），accept 鎖定 case。
- Invoice／Receipt sequence 每日每客戶由 `01` 開始。
- 金額全部以 integer HKD cents 儲存，不用 floating point。
- 日期 ISO `YYYY-MM-DD`；timestamp UTC ISO 8601。

---

# 5. 角色同權限

| 角色 | 系統 role | 可以做 |
|---|---|---|
| 政行助手 boss | `platform_admin` | 全局最高；所有 tenant、global ACL |
| 政行助手高層 | `company_admin` | 呢間公司最高；invite、group bind、改公司、所有會計操作 |
| 會計員工 | `accountant` | 出單、OCR、file、confirm、payment、report、recurring；唔可以管 user／公司 |
| 客人 | `client_user` | 已綁定 group 內：上傳、quote/invoice/receipt、`/file` `/confirm`、tree/files/get/find/zip/sendme、提醒、`/help`、`/myid` |
| Auditor | `viewer` | 只讀 report／tree／files／OCR／status／tenant |

| Action | viewer | client_user | accountant | company_admin | platform_admin |
|---|---|---|---|---|---|
| 睇 report／accounts | ✅ | ❌ | ✅ | ✅ | ✅ |
| 睇 tree／files／get／find／zip | ✅ | ✅ | ✅ | ✅ | ✅ |
| 出 quote／invoice／receipt | ❌ | ✅ | ✅ | ✅ | ✅ |
| Post payment | ❌ | ❌ | ✅ | ✅ | ✅ |
| Void／credit note | ❌ | ❌ | ✅ | ✅ | ✅ |
| Upload intake | ❌ | ✅ | ✅ | ✅ | ✅ |
| `/file`／`/confirm`／`/edit`／`/match`／`/skip` | ❌ | ✅ | ✅ | ✅ | ✅ |
| Recurring | ❌ | 只限 `dm on/off` | ✅ | ✅ | ✅ |
| `/bankfile` | ✅ | ✅ | ✅ | ✅ | ✅ |
| 改公司資料 | ❌ | ❌ | ❌ | ✅ | ✅ |
| 管 user／role | ❌ | ❌ | ❌ | ✅ | ✅ |

- `/allow all` 只開放群組問答，**唔會**提升 accounting role。
- client_user 嘅 quote／invoice／receipt、file／filing、tree／files 權限只限
  **已綁定 group 同該 group 綁定公司**；DM 唔開放。
- Owner（`LOBSTER_OWNER_PHONE`）永遠 admin，不可 ban／unadmin。
- 只有 `platform_admin` / boss 可以設公司 `company_admin` 或 `platform_admin`；
  最短 command：`tenant admin 98765432`（8 位電話免 +852）；
  降返 client：`tenant client 98765432`（或 `tenant unadmin 98765432`）。
- 開 group 嘅 WhatsApp creator／superadmin 第一次 bind 會自動成為該公司
  `platform_admin`。
- `/admin` 係 **bot-wide legacy admin**（所有公司），同 company
  `platform_admin` 分開；只俾信任嘅人。
- Group role `we_super_admin` / `they_admin` 係 group-scoped，map 做
  `company_admin`，唔係平台 `platform_admin`。
- **Group role 跟 group JID**：`/group role set` 嘅 role 喺轉 issuer
  company 之後仍然有效（`admin`、`accountant`、`viewer`、`client`）。
- **Company role 跟公司**：`tenant admin` / `/tenant role set` 寫入
  `company_users`；轉 group 綁定公司之後，舊公司 role 唔會跟過去。

---

# 6. 日常操作

## 6.1 開公司／客戶

```bash
./bin/acc company create --code ACME --name "ACME Ltd" --fiscal-year-start 2027-01-01
./bin/acc company list
./bin/acc party create --company LAC --name "ABC" --type customer
./bin/acc party list --company LAC
```

`/company list` 係客戶（party）；`/company tenants` 係會計公司（tenant）。

## 6.2 報價 → 發票 → 收款 → 收據

WhatsApp：

```text
# 新 item 格式：<服務> <數量>@<單價>
# 有 @ 嘅行 = 新 item；冇 @ 嘅行 = 上一個 item 嘅 Description 內容
# 新格式：客名第一行（手機直接按 Enter 換行）
/quote ABC Co.
Server 1@1000
Detail
Server 1@2000
Detail
→ customer = ABC Co.（並記住做 group default）
→ item 1 = Server（Description: Detail）
→ item 2 = Server（Description: Detail）

# 群組已有 default customer：可以省略客名
/quote serverA 1@1000
serverC 2@123
G
H
RR
→ item 1 = serverA（Description 下面有 G/H/RR）
→ item 2 = serverC（qty 2, unit 123）
→ quote PDF（15 位號碼）

# 舊格式：客名同第一個 item 同一行
/quote CLIENT01 serverA 1@1000
serverC 2@123

# 客戶可以用 3 位客戶號
/quote 001 serverA 1@1000

# 直接出 invoice（自動建立 + accept quote）
/invoice serverA 1@1000
→ quote + invoice INV-...
→ Invoice PDF（Description 第一行 bold；invoice 帶 quote notes）

# 由 invoice 反向建立 quote
/quote INV-...

# 出 receipt（test mode B：standalone，唔 post payment）
/receipt INV-...
/receipt 202612070051101   # quote 號 → 由 quote 出 receipt（唔係 quotation）
/receipt serverA 1@1000
→ standalone receipt PDF（RCT-...）
→ 唔會當 invoice 已找數

# 正式 receipt（有 payment record）
/receipt RCT-...

# 舊有 quote workflow
/quote accept <quote>
/invoice <quote>
→ Invoice preview
→ 回 YES：先 accept quote，再出 invoice
```

> `@` 前嘅 item 名會 bold；之後冇 `@` 嘅行會保留喺該 item 嘅 Description。
> Receipt B 模式只出 PDF，不會記 payment／journal；轉 A 模式後才會入帳。
>
> Receipt flags（`.env`）：
> `LOBSTER_RECEIPT_MODE=standalone`（test）／`payment`（production，未實作）；
> `LOBSTER_RECEIPT_OPEN=1`（test）開放任何 effectiveAllowed role 出 standalone receipt。

**記住 customer（防止打錯公司）**

```text
quote qwr service 1@1000       # 打錯公司 qwr
invoice qwe service 1@1000     # 發現打錯，用正確公司 qwe
→ 之後 default customer = qwe

quote serverC 2@123            # 自動用 qwe
quote "my service" 1@1000      # 多字服務名要加引號
```

- 有打 customer 嘅話，第一個 token 會當 customer，並記住做該 group／chat 嘅 default。
- Group default 存喺 `group_bindings.customer_name`；DM default 存喺
  `~/.claudecode-accounting/accounting/document-customer-defaults.json`。
- 打錯嘅 customer 仍然會自動建立 party；下一個正確 customer 會更新 default
  （舊 typo party 需人手清理）。

CLI：

```bash
./bin/acc quote new --company LAC --customer "ABC" \
  --date 2026-11-28 --item "Consulting|1|10000|4100"
./bin/acc quote accept --company LAC --number <quote> --pdf
./bin/acc invoice issue --company LAC --quote <quote> --pdf
./bin/acc payment record --company LAC --direction in \
  --party "ABC" --date 2026-11-28 --amount 10000 \
  --invoice INV-20201128-001-01:10000 --receipt-pdf
# Test mode B：standalone receipt（唔 post payment）
./bin/acc pdf receipt --company LAC --invoice INV-20201128-001-01 --json
./bin/acc pdf standalone-receipt --company LAC --party "ABC" \
  --date 2026-11-28 --item "serverA|1|1000" --json
```

## 6.3 Quote version / invoice version

```bash
./bin/acc quote revise --company LAC --number <quote> --item "Consulting|1|12000|4100"
./bin/acc quote accept --company LAC --number <new-quote>
./bin/acc invoice plan --company LAC --quote <new-quote>
./bin/acc invoice issue-version --company LAC --quote <new-quote> --pdf
```

- 舊 invoice 未付 → void 舊再出。
- 舊 invoice 已付／有 pending 收款 → confirm pending → full credit note → 新 invoice → apply CN。
- Partial payment／多張 invoice／已有 CN → 停，人手處理。

## 6.4 Supplier bill / AP

```bash
./bin/acc bill create --company LAC --supplier "CLP" \
  --date 2026-11-28 --bill-no "CLP-123" \
  --item "Electricity|1|839|6030"
./bin/acc payment record --company LAC --direction out \
  --party "CLP" --date 2026-11-28 --amount 839 \
  --bill BILL-20261128-01:839 --method bank
```

## 6.5 Credit note / void

```bash
./bin/acc invoice void --company LAC --number INV-20201128-001-01 --reason "Wrong customer"
./bin/acc credit-note issue --company LAC --invoice INV-20201128-001-01 --amount 1000 --reason "Discount"
./bin/acc credit-note apply --company LAC --number CN-20261128-01 --invoice INV-20201128-001-02
```

## 6.6 Client upload / filing

1. `client_user` 喺已綁定 group 可以：
   - 直接影相／轉發相片
   - 上傳 PDF／docx／xlsx 等文件
   - **轉發文件**（包括 staff 轉發）都會入 client filing batch
   - 上傳只會用**同一個 message** 嘅 media，唔會 fallback 去其他 group 嘅最近檔案
   （staff/admin 自己直接 upload 仍唔會自動入 client batch）
2. 支援格式：
   - JPG／JPEG／PNG／WebP／PDF：Vision + Tesseract OCR。
   - `.docx`／`.doc`／`.rtf`／`.odt`／`.html`／`.txt`／`.csv`：Word-family 用 macOS `textutil` 抽文字；`.txt`／`.csv` 直接讀；再交 LLM 結構化。
   - `.xlsx`：`unzip` 讀 `sharedStrings.xml` + sheet cells；舊 `.xls` 唔支援。
   - 抽唔到文字（例如掃描圖 Word／舊 `.xls`）會 fallback archive-only，唔會令上傳失敗。
3. Bridge 下載、OCR、SHA-256／pHash／OCR fingerprint 去重；重複上傳只會標 `duplicate`，唔會再 filing。
4. Batch card 顯示 items、金額／日期／參考、BR 到期日（如有）。
5. 會計用：
   - `/file [items] [receipt|invoice|bill|other]` — prepare（默認 `other`：只歸檔；
     要入帳收款先 `/file 1 receipt`）
   - `/skip` / `/skip 2` / `/skip all`
   - `/edit 7 amount=... date=... expiry=2027-03-31`
   - `/match 7 INV-...` — `7` = 上傳 batch item #；只對 explicit `receipt` 生效；其他 type 仍只歸檔
   - `/confirm` / `/confirm 1,3` — `invoice`/`quotation`/`bill`/`other` 只上 Dropbox；`receipt` 才入帳 + receipt PDF
6. BR 文件：OCR 抽到「有效至」後，batch card 會顯示 `🪪 到期 YYYY-MM-DD`；人手核對後 `/confirm` 會自動建立 renewal（見 6.8.1）。
7. 大部分 command 收到後會先回 `⏳ 可能需要數分鐘，請耐心等待…`，再執行；
   `quote`／`invoice`／`receipt` 格式唔完整會即回
   `未符合要求，請了解再輸入。`（唔會出 ⏳）。
8. 已 filed batch 可以用 `/files filed` 查（見 6.7）。

## 6.7 檔案 / filed folder list

WhatsApp：

```text
/tree                 → 生成 Dropbox folder tree（Markdown 檔案）
/tree <subfolder>     → 指定 Dropbox subfolder
/sendme <檔名>        → 直接發送檔案（唔使打副檔名，例：/sendme AAA）
/files                → exports folder 清單
/files quotations     → folder 內容（每頁 10 個）
/files invoices 2026-11 → 用 filter 收窄
/files next / prev    → 下一頁／上一頁
/get A1               → 發送 listing 入面第 1 個檔案
/get INV-20201128-002-01 → 直接文件號碼
/get last invoice     → 最新 invoice PDF
/get AA0002           → batch 內本機檔案（短碼或舊 ub_...）
/find INV-20201128   → 搜尋檔名／文件號碼
/zip invoices 2026-11 → PDF 壓縮一次發送
/files filed          → 今個 group 已 filing 嘅 batch / folder
/files filed <batch-id> → batch items + Dropbox paths（例：/files filed AA0002）
/files filed 2026-11  → 按月份
/files filed all      → 全公司（company_admin / platform_admin）
```

Batch ID 用短碼 `AA0001` 格式（新 batch 由 `AA0004` 起）；舊 `ub_...` 仍然接受。
`/files filed` 同 `/files filed all` 會逐個 batch 出：

```text
📁 Filed batches — 全公司
Date: 2026-12-01 10:00
batch-id: AA0002
Status: [filed]
number(s) of items: 4
```

多個 batch 之間會空一行；folder 明細喺 `/files filed <batch-id>` detail 入面。
時間係 HKT。`/file batch AA0002`、`/get AA0002`、`acc upload history --batch-id AA0002` 全部接受短碼。

`/files` 唔會一次過列 100 行：每頁 10 個，配 `A1`、`A2` alias。
`/get` 支援 PDF、JPG／PNG、CSV／XLSX／ZIP；`/find` 搜尋 exports 檔名／
文件號碼；`/zip` 只包 PDF，最多 100 個檔案／40 MB。
`/get <batch-id>` 只發送本機仍有 `local_path` 嘅 upload item；只喺 Dropbox 嘅
file 目前未支援 download。

CLI：

```bash
./bin/acc upload history --company CLIENT01 \
  --group-jid 120363...@g.us \
  --status filed,partially_filed \
  --month 2026-11 --limit 10 --json

./bin/acc upload history --company CLIENT01 \
  --group-jid 120363...@g.us \
  --batch-id AA0001 --json
```

`/files filed` 只會顯示當前 group 嘅 batch（`filed` / `partially_filed`），
包括 item 數同去重後嘅 Dropbox folders。`all` 只限 company_admin/platform_admin。
`--batch-id` 同時接受短碼 `AA0001` 同舊 `ub_...`。

## 6.8 Recurring invoice

```text
# 先喺已出嘅 quote/invoice message 回覆，再打：
/recurring create monthly 1 09:00 30
/recurring create weekly 週一 09:00
/recurring create daily 09:00
/recurring create yearly 3 1 09:00
/recurring list
/recurring run <quote/invoice number|rec_id> [force]
/recurring pause/resume/delete <id>
/recurring group <id>        ← 喺目標 group 設定發送去向
/recurring group <id> off
/recurring dm on|off [id]    ← 個人 DM copy
```

- 建立時用「被回覆嗰張 quote/invoice」做 template。
- 同一 template + 同一 schedule（frequency／day／time／dueDays）唔會重複建立；重複 `create` 會回現有 ID。
- 同一張單可以有不同 schedule（例如 monthly + weekly）；`run` 用單號會 ambiguous，請用 `rec_...` ID。
- 時間格式：
  - `/recurring create monthly 1 09:00` = 每月 1 號 09:00 自動出單
  - `monthly 1 09:00` = 每月 **1 號** 09:00（`1` 係日期）
  - `weekly 週一 09:00` = 逢星期一
  - `daily 09:00` = 每日
  - `yearly 3 1 09:00` = 每年 3 月 1 日
  - 最後 `[dueDays]` = invoice 到期日數（例如 30）
- 如果冇回覆任何單，bot 會提示：`請喺已出嘅 quote/invoice message 回覆：/recurring create ...`。
- `/recurring run` 可以直接用 quote/invoice number；有多個 schedule 同一張單先用 `rec_...` ID。
- 喺 group 建立 → 自動用該 group。
- 喺 DM 建立 → 自動搵公司唯一綁定 group；否則要 `/recurring group <id>`。
- Group 發送永遠開；DM copy 係個人 opt-in。
- 每次執行：新 quote case → accept → invoice → PDF → group + DM subscribers。
- 同一 period 只出一次；`force` 可刻意重出。

`/recurring list`／`run`／`pause`／`delete`／`group`／`dm` 喺 group 只會處理**該 group** 嘅 recurring；DM 才用全公司。
`/recurring list` 會列未來約 3 個月：

- Daily → 一個 block，第一行 `Daily Sent`（唔逐日列）
- Weekly → 一個 block，第一行 `Weekly Sent`
- Monthly／Yearly → 逐個 occurrence 出 `Date: YYYY-MM-DD HH:MM`
- 每個 block 有 `recurring-id`、`Status`、`number(s) of items`（template quote 嘅 line items）
- 預設全公司、按日期排序；Daily 最多顯示 12 次避免 flood

## 6.8.1 文件續期（BR／NAR1）

```text
/renewal list
/renewal add BR 2027-03-31 ABC Ltd
/renewal done <id>
/renewal cancel <id>
```

- BR 上傳後 OCR 會抽「有效至 / Valid until」；batch card 顯示 `🪪 到期 YYYY-MM-DD`。
- 人手用 `/edit <item> expiry=YYYY-MM-DD` 更正後，`/confirm` 會自動建立 renewal。
- 到期前 **30／14／7 日 09:00 HKT** 自動發提醒去 `/confirm` 嗰個 group。
- `acc renewal list/add/due/mark/done/cancel` 亦可以用 CLI 管理。

## 6.9 提醒

```text
/remind 9-Mar-2027 10:00 開會
/remind everyday 09:00 飲水
/remind weekly 週一 09:00 開會
/remind monthly 1號 09:00 交租
/remind news 08:00 AI 新聞
/remind list
/remind Del 1
/remind 開會 改為 10-Mar-2027 15:00
```

全部 HKT；一次性提醒重啟後 24 小時內會補發。

## 6.10 銀行對數

WhatsApp：

```text
/bankfile 2026-11
/bankfile 2026-11 1010
```

CLI：

```bash
./bin/acc bank import --company LAC --file hsbc-2026-11.csv --adapter hsbc
./bin/acc bank list --company LAC --month 2026-11
./bin/acc bank auto-match --company LAC --month 2026-11 --tolerance-days 2
./bin/acc bank match --company LAC --txn btx_xxx --entry je_xxx
./bin/acc bank reconciliation --company LAC --month 2026-11
```

> WhatsApp 目前只支援 `/bankfile` 匯出 CSV；完整 import／match／reconcile 仍係
> CLI（roadmap #5）。

## 6.11 月結／年結

```bash
./bin/acc month check --company LAC --month 2026-11
./bin/acc month close --company LAC --month 2026-11
./bin/acc year close --company LAC --year 2026
```

- Month close 會鎖 period；之後調整要用新 journal。
- Year close 將 P&L roll 去 retained earnings（3100）。

## 6.12 報表

```bash
./bin/acc report trial-balance --company LAC --as-of 2026-11-30
./bin/acc report cashbook --company LAC --month 2026-11
./bin/acc report journal --company LAC --month 2026-11
./bin/acc report ar-aging --company LAC --as-of 2026-11-30
./bin/acc report ap-aging --company LAC --as-of 2026-11-30
./bin/acc report pnl --company LAC --from 2026-11-01 --to 2026-11-30
./bin/acc report balance-sheet --company LAC --as-of 2026-11-30
```

## 6.13 PDF / Dropbox / backup

```bash
./bin/acc pdf quote --company LAC --number <quote>
./bin/acc pdf invoice --company LAC --number INV-...
./bin/acc pdf receipt --company LAC --number RCT-...
./bin/acc dropbox status --company LAC --verify
./bin/acc dropbox sync --company LAC
./bin/acc dropbox backup --company LAC --service
./bin/acc dropbox restore --company LAC --file <backup>
```

PDF 有 watermark：`SUPERSEDED`／`ACCEPTED`／`PAID`／`VOID`。

## 6.14 角色／invite

```text
/tenant admin 98765432            ← 設 platform_admin；8 位電話，唔使 +852
/tenant client 98765432           ← 降做 client_user（un-tenant）
/tenant unadmin 98765432          ← 同 tenant client
/tenant invite client 98765432
/tenant invite accountant 98765432
/tenant invite admin 98765432
/tenant invite platform_admin 98765432
/tenant role set 98765432 accountant
/tenant role set 98765432 platform_admin
/tenant invites
/accept <code>
```

正常客戶唔需要 `/accept`：加入 group 後第一次發訊息會自動 accept pending invite。

---

# 7. WhatsApp commands

## 7.1 單據 PDF

| Command | 做乜 |
|---|---|
| `/quote <客戶名或3位客戶號> <服務> <數量>@<單價> ...` | 建立 quote + PDF（DM／未綁 customer 的 group） |
| `/quote <服務> <數量>@<單價> ...` | Group 已綁 customer：customer 自動帶入 |
| `/quote <15位報價號>` | 取回 quote PDF |
| `/quote accept <15位報價號>` | 接受 quote；或直接 `/invoice <quote>` 回 `YES` 自動 accept |
| `/quote INV-...` | 由 invoice 反向建立一個新 quote |
| `/invoice INV-...` | 取回 invoice PDF |
| `/invoice <15位報價版本>` | preview + YES；quote 未 accept 會先 accept 再出 invoice |
| `/invoice <服務> <數量>@<單價> ...` | 直接出 invoice：自動建立 + accept quote，再 issue invoice |
| `/receipt <RCT-...>` | 取回真實 payment receipt PDF |
| `/receipt <INV-... / quote號>` | Test mode B：由 invoice／quote 生成 standalone receipt PDF（唔 post payment） |
| `/receipt <服務> <數量>@<單價> ...` | Test mode B：由 items 生成 standalone receipt PDF |
| `YES` / `YES <ingest-id>` | 確認 pending receipt 或 invoice preview |
| `需要PDF` / `要PDF` / `出PDF` | 發最近 quote PDF |

> 新 item 格式：`<服務> <數量>@<單價>`；每個有 `@` 嘅行 = 新 item。
> 冇 `@` 嘅行會加落上一個 item 嘅 Description（唔係 NOTES）。
> `@` 前嘅 item 名會 bold；item description 保留換行。PDF 字體已整體 +2pt。

## 7.2 OCR

| Command | 做乜 |
|---|---|
| `/ocr` | 最新 OCR 記錄 |
| `/ocr list` | 最近 10 個 |
| `/ocr <rin_...>` | 指定記錄 |

直接上傳圖片會自動 OCR；重複會出 summary，不會重複入帳。

## 7.3 檔案 / Tree / Files

| Command | 做乜 |
|---|---|
| `/tree` | 生成 Dropbox folder tree（Markdown 檔案） |
| `/tree <subfolder>` | 指定 Dropbox subfolder |
| `/sendme <檔名>` | 直接發送檔案；唔使打副檔名（例：`/sendme AAA`） |
| `/files` | exports folder 清單 |
| `/files <folder> [filter]` | folder 內容；每頁 10 個，支援 filter |
| `/files next` / `/files prev` | 翻頁 |
| `/get <alias\|filename\|文件號碼\|last invoice\|batch-id>` | 發送檔案 |
| `/find <filename\|文件號碼\|keyword>` | 搜尋 exports |
| `/zip <folder> [filter]` | PDF 壓縮一次發送 |
| `/files filed` | 今個 group 已 filing 嘅 batch / folder |
| `/files filed <batch-id>` | batch items + Dropbox paths |
| `/files filed YYYY-MM` | 按月份 |
| `/files filed all` | 全公司（高層） |

## 7.4 銀行

| Command | 做乜 |
|---|---|
| `/bankfile YYYY-MM [account]` | 匯出銀行對數 CSV |

## 7.5 公司

| Command | 做乜 |
|---|---|
| `/company list` | 客戶（party）清單，3 位：`001 ABC`、`002 ABVD`；group 內用 group 綁定公司 |
| `/company tenants` | 會計公司（tenant）清單（global） |
| `/company current` | 目前公司；group 內顯示 group 綁定公司 |
| `/company <CODE>` | DM 切換／建立公司；group 內唔可以切去其他公司 |
| `/company <CODE> show` | 公司資料；group 內只准 bound company |
| `/company <CODE> rename <名稱>` | 改名 |
| `/company <CODE> number show/set <NNN>` | 公司號 |
| `/company <CODE> bank show/set ...` | 銀行資料 |

**Group 公司規則（issuer vs customer）：**

- 一個 WhatsApp account 可以服務多個 company group。
- Group 內 company **只由 `group_bindings` 決定**，唔用 global active company。
- Group 綁定嘅係 **issuer company**（出單公司），唔係 customer。
- Customer 係另一個 setting：可以設 group 預設 customer，或者每張單自己打。
- 建議一個 group 對一個 customer。

**Workflow（由開 group 到第一張單）**

1. Admin／group creator 喺 group 打 `/group bind "<ISSUER_COMPANY>"`
   → 公司唔存在會自動建立；`group_bindings` 記錄 issuer。
   - 第一次 bind 一定要 quote 公司名：`/group bind "AA Co."`；
     smart quotes `“AA Co.”` 都接受。
   - 開 group 嘅 WhatsApp creator／superadmin 會自動成為 bound company 嘅
     `platform_admin`。
2. （可選）設定 group 預設 customer：
   ```bash
   ./bin/acc group bind --company <ISSUER_COMPANY> \
     --group-jid <JID> --customer "<CUSTOMER>"
   ```
   - 有預設 customer：`quote serverA 1@1000` 自動帶入。
   - 冇預設 customer：`quote <CUSTOMER> serverA 1@1000`。
3. 第一次出單：客戶名唔存在會自動建立 party（`party_no`）。
4. `/recurring create daily 10:00` 會用最新 quote 做 template，之後每日出 invoice。
5. 之後所有 quote／invoice／receipt 都用 group 綁定 issuer；customer 只係收單方。
6. 有打 customer 嘅話，第一個 token 會當 customer（覆蓋 group default），
   並記住做新 default。例：
   `quote qwr service 1@1000` → `invoice qwe service 1@1000` → 之後 default = `qwe`。
   多字服務名要加引號（`quote "my service" 1@1000`），否則第一個字會被當 customer。

例子（generic）：

```text
Issuer company：ACME
Group：ACME / CUSTOMER01

/group bind ACME
# 可選：
acc group bind --company ACME --group-jid ... --customer "CUSTOMER01"

quote serverA 1@1000
→ issuer = ACME, customer = CUSTOMER01
→ quote PDF

invoice serverA 1@1000
→ 自動建立 + accept quote，再出 invoice
→ invoice PDF（issuer ACME / customer CUSTOMER01）

receipt INV-...
→ standalone receipt PDF（test mode B，唔 post payment）
```

- `/company current` 例：
  ```text
  🏢 目前公司（group 綁定）
  ACME (000) — ACME Ltd
  Group: 120363...@g.us
  ```
- Group 內打 `/company <其他公司>` 會被 block：
  ```text
  ⛔ 呢個 group 已綁定 ACME。
  要轉公司：
  - 由 會計 / ITE 喺目標 group 打 /group bind <其他公司>
  - 或喺 DM 用 /company <其他公司>
  ```
- Group 未綁定：
  ```text
  ⚠️ 此群組未綁定公司。
  請由 會計 / ITE 用 /group bind <公司CODE或公司名> 綁定。
  ```
- PDF header／文件編號不受影響：header 仍然係該 group 綁定嘅 issuer company。
- `/company list` 顯示 issuer 嘅客戶（customer）；customer 會喺第一次出單時自動建立為 party。

**Group 內唔需要打 issuer company code／名：**

以下 commands 會自動用 group 綁定公司：

```text
/quote /invoice /receipt
/files /get /find /zip
/tree /sendme
/ocr
/recurring
/file /confirm /edit /match
```

- `/quote` 仍然需要 **customer**（除非 group 有預設 customer）：
  可以用 3 位客戶號（`001`）或客戶名。
- 例：ACME group（預設 customer CUSTOMER01）打 `quote serverA 1@1000`
  → customer = CUSTOMER01，issuer = ACME。
- 唔需要打 `/quote ACME ...`；`ACME` 只會當成客戶名。

## 7.6 Group onboarding

| Command | 做乜 |
|---|---|
| `/group bind <公司名或CODE> [label]` | 綁定 group 去 issuer company |
| `acc group bind --company <CODE> --group-jid <JID> --customer "<CUSTOMER>"` | 設定 group 預設 customer（CLI） |
| `/group show` | 睇 group 綁定 |
| `/group role list` | 睇各人 group role |
| `/group role set <電話> <admin|accountant|viewer|client>` | 設 group-scoped role（跟 group，轉公司不變） |
| `/group invite <url>` | 設定客用 join link |
| `公司名稱：ABC Ltd` | Client 設定公司名 |
| `/addgroup` / `/ungroup` | 授權／移除 group |

> `/group bind` 只會改 issuer company；預設 customer 係獨立 setting。
> 第一次 bind 一定要 quote 公司名：`/group bind "AA Co."`（smart quotes
> `“AA Co.”` 都接受）；開 group 嘅
> creator／superadmin 會自動成為該公司 `platform_admin`。

## 7.7 Upload filing

| Command | 做乜 |
|---|---|
| `/file list` | 睇 pending batch |
| `/file` / `/file 1,3` | prepare filing（默認 `other`，只歸檔） |
| `/skip` / `/skip 2` / `/skip all` | skip item |
| `/edit 7 amount=... date=...` | 人手修正 OCR（金額／日期等） |
| `/match 7 INV-...` | 配對 invoice／quote（`7` = 上傳 batch item #；只對 explicit `receipt` 生效） |
| `/confirm` / `/confirm 1,3` | `invoice`/`quotation`/`bill`/`other` 只上 Dropbox；`receipt` 才入帳 + receipt PDF |

已綁定 group 嘅 `client_user` 可以做 `/file`／`/confirm`／`/edit`／`/match`／`/skip`；
`accountant` 以上亦可以。

## 7.8 Tenant / invite

| Command | 做乜 |
|---|---|
| `/tenant` / `/tenant check` | tenant readiness |
| `/tenant list` | 所有 tenant |
| `/tenant admin <8位電話>` | 直接設 platform_admin（唔使 +852；platform admin/boss only） |
| `/tenant client <8位電話>` / `/tenant unadmin <8位電話>` | 降做 company client_user（un-tenant；platform admin/boss only） |
| `/tenant invite client/accountant/admin/viewer/platform_admin <電話>` | 建立 invite；電話可以 8 位（唔使 +852）；admin=company_admin、platform_admin 只限 platform admin/boss |
| `/tenant role set <電話> <client|accountant|viewer|admin|platform_admin>` | 改 company role；8 位電話會自動加 +852；admin=company_admin、platform_admin 只限 platform admin/boss |
| `/tenant invites` | pending / accepted invites |
| `/accept <code>` | fallback invite code |

## 7.9 Reminders / Recurring

見 [6.8](#68-recurring-invoice)、[6.8.1](#681-文件續期brnar1) 同 [6.9](#69-提醒)。

## 7.10 Admin / ACL

```text
/admin <號碼>      /unadmin <號碼>
/allow <號碼>      /allow all      /closeall
/remove <號碼>     /ban <號碼>     /unban <號碼>
/list              /addgroup       /ungroup
/leave             /myid           /help
```

Access state：`~/.claudecode-accounting/accounting/access.json`（0600）。
Owner 永遠 admin，不可 ban／unadmin。

## 7.11 System status

```text
/status
/monitor
```

顯示 daily backup、restore drill、Dropbox、disk、pending uploads、alerts。

## 7.12 Host chat commands

| Command | 做乜 |
|---|---|
| `/status` | Accounting system status |
| `/whoami` | 睇身份（轉 `/myid`） |
| `/new` / `/reset` | 開新 Claude session |
| `/stop` | 停止目前 Claude 回覆 |
| `/model` | 睇／切換呢個 chat 嘅 Claude model（admin） |
| `/compact` | Reset Claude session（近似） |
| `/commands` | 轉 `/help` |

## 7.13 常見誤用

以下係 **會計 CLI**，唔好直接打入 WhatsApp：

```text
audit list
accounts list
payment record
pdf quote
```

| 正確 | 錯誤 |
|---|---|
| WhatsApp：`/quote ...` | WhatsApp：`acc quote new ...` |
| CLI：`./bin/acc quote new ...` | CLI：`/quote ...` |
| WhatsApp：`/invoice ...` | WhatsApp：`invoice issue ...` |
| CLI：`./bin/acc invoice issue ...` | CLI：`/invoice ...` |

---

# 8. 會計 CLI（acc）

## 8.1 使用方式

```bash
cd $HOME/claudecode-accounting
./bin/acc <group> <subcommand> [options]
./bin/acc commands
```

所有 command 支援 `--company <CODE>`（部分 platform command 除外）。大部分有 `--json`。

## 8.2 Command groups

| Group | 主要 commands |
|---|---|
| `doctor` / `init` / `migrate` | 環境、初始化、migration |
| `company` | create / list / show / ensure / use / current / rename / number / bank / channel |
| `accounts` | list |
| `party` | create / list |
| `quote` | new / revise / send / accept / renumber / show / list |
| `invoice` | issue / plan / issue-version / list / show / void |
| `bill` | create / list / show / void |
| `payment` | record / confirm / show / list |
| `journal` | post / list / show / reverse |
| `opening` | set / show / confirm / import / template |
| `report` | trial-balance / cashbook / journal / ar-aging / ap-aging / pnl / balance-sheet |
| `pdf` | quote / invoice / bill / credit-note / receipt |
| `dropbox` | connect / upload-service / status / test / upload / list / move / sync / backup / restore |
| `ocr` | benchmark |
| `upload` | intake / batch / list / **history** / file / confirm / edit / match / skip |
| `group` | bind / resolve / **find** / invite / complete / role |
| `tenant` | status / list |
| `user` | add / list / resolve / invite / role / accept |
| `credit-note` | issue / list / show / apply / unapply / void |
| `month` / `year` | check / close |
| `audit` | list / export |
| `bank` | import / adapters / list / auto-match / match / export / reconciliation |
| `monitor` | check / status / alerts |

完整清單：`./bin/acc commands`（162 條 command path）。

## 8.3 常用例子

```bash
# 初始化
./bin/acc doctor
./bin/acc init
./bin/acc migrate --all

# 公司／客戶
./bin/acc company create --code ACME --name "ACME Ltd" --fiscal-year-start 2027-01-01
./bin/acc company list
./bin/acc party list --company LAC

# 報價／發票
./bin/acc quote new --company LAC --customer "ABC" \
  --date 2026-11-28 --item "Consulting|1|10000|4100"
./bin/acc quote accept --company LAC --number <quote> --pdf
./bin/acc invoice issue --company LAC --quote <quote> --pdf

# 收款／收據
./bin/acc payment record --company LAC --direction in \
  --party "ABC" --date 2026-11-28 --amount 10000 \
  --invoice INV-20201128-001-01:10000 --receipt-pdf

# 報表
./bin/acc report pnl --company LAC --from 2026-11-01 --to 2026-11-30
./bin/acc report balance-sheet --company LAC --as-of 2026-11-30
```

## 8.4 Upload history（#3）

```bash
# Group-scoped filed / partially filed batches
./bin/acc upload history --company CLIENT01 \
  --group-jid 120363...@g.us \
  --status filed,partially_filed \
  --month 2026-11 --limit 10 --json

# Batch detail（items + Dropbox paths）
./bin/acc upload history --company CLIENT01 \
  --group-jid 120363...@g.us \
  --batch-id ub_ce0847f9-... --json
```

JSON 內容包括：`id`、`groupJid`、`status`、`createdAt`、`filedAt`、
`itemCount`、`filedCount`、`folders`；batch detail 另有 `items`（sequence、type、
status、amountCents、reference、dropboxPath）。

## 8.5 Bank reconciliation（CLI）

```bash
./bin/acc bank import --company LAC --file hsbc-2026-11.csv --adapter hsbc
./bin/acc bank list --company LAC --month 2026-11
./bin/acc bank auto-match --company LAC --month 2026-11 --tolerance-days 2
./bin/acc bank match --company LAC --txn btx_xxx --entry je_xxx
./bin/acc bank reconciliation --company LAC --month 2026-11
```

---

# 9. Bridge / 維運

## 9.1 Components

| File | 用途 |
|---|---|
| `bin/bridge` | 前景／LaunchAgent 啟動 bridge |
| `bin/wa` | OpenClaw-compatible shim（`message send`／`channels status`） |
| `bin/wa.mjs` | shim 實作（Node） |
| `src/bridge/baileys.ts` | WhatsApp transport |
| `src/bridge/router/` | deterministic command router |
| `src/bridge/host.ts` | event/ctx 適配、host commands |
| `src/bridge/claude.ts` | Claude Code headless fallback |
| `src/bridge/control-server.ts` | loopback RPC + token |

## 9.2 Control port / security

- Control server：`127.0.0.1:18790`，只 bind loopback。
- Token：`~/.claudecode-accounting/bridge-token`（0600）；`bin/wa` 自動讀取。
- Media send 只准 `~/.claudecode-accounting/media/outbound/`。
- Claude fallback tools：只准 `./bin/acc` + accounting skill；禁止 Edit/Write/Web。
- Bridge 偵測到 OpenClaw gateway running 會拒絕啟動（`LOBSTER_ALLOW_PARALLEL=1` override）。
- Secret scanning：`.gitleaks.toml`（allowlist false positive）；
  `gitleaks detect --source . --redact`。`.env`、runtime symlinks、DB、auth
  credentials 已列入 `.gitignore`。

## 9.3 Logs

```bash
tail -f ~/.claudecode-accounting/logs/bridge.log
tail -f logs/bridge.launchd.log
tail -f ~/.claudecode-accounting/accounting/receipt-hook.log
```

## 9.4 Cutover / rollback

```bash
./scripts/cutover-openclaw-to-bridge.sh --yes
./scripts/rollback-bridge-to-openclaw.sh --yes
```

Cutover 會停 OpenClaw gateway + 舊 jobs、用 `sqlite3 .backup` 同步 live DB、
安裝 bridge LaunchAgent。Rollback 會將目前 DB copy 返舊 root 再重啟 OpenClaw。

## 9.5 Backup

- `com.claudecode.accounting.daily` 每日 03:15：
  - `acc doctor`
  - 逐公司 `acc dropbox backup --company <CODE> --service`
  - `acc dropbox backup-platform`
  - local encrypted backup retention
- `com.claudecode.accounting.restore-drill` 每週做 restore drill。
- Backup 用 AES-256-GCM；`LOBSTER_SECRET_KEY` 唔見就解唔到。

---

## 9.6 Company code rename（2026-11-30 已執行）

> 呢節保留 2026-11-30 migration 歷史；現行 group binding / issuer / customer
> 規則以 §7.5 為準。

Production 2026-11-30 已由 `TEST01` rename 去 **`LAC`**，display/legal name
由 `openclaw_account` 改成 **`政行助手`**。

### Before / After

| 項目 | Before | After |
|---|---|---|
| Company code | `TEST01` | **`LAC`** |
| Legal / display name | `openclaw_account` | **`政行助手`** |
| Active company | `TEST01` | **`LAC`** |
| Company directory | `companies/TEST01/` | **`companies/LAC/`** |
| OCR inbox | `data/inbox/TEST01/` | **`data/inbox/LAC/`** |
| Dropbox root | `/companies/TEST01` | **`/companies/LAC`** |
| Local PDF/HTML/JSON filename | `TEST01-*`, `TEST01_*` | **`LAC-*`, `LAC_*`** |
| `.env` default | `TEST01` | **`LAC`** |
| Group binding | company_id（不變） | resolve 去 **`LAC`** |
| Group customer | `CLIENT01` | `CLIENT01`（不變） |
| Company no | `000` | `000`（不變） |
| Document numbers | 用 company/party no | 不變 |

### 實際 migration scope

已處理：

- `platform.db` → `companies.code = 'LAC'`
- `data/active-company.json` → `LAC`
- `companies/TEST01/` → `companies/LAC/`
- `data/inbox/TEST01/` → `data/inbox/LAC/`（24 files）
- Dropbox `/companies/TEST01` → `/companies/LAC`
- 舊 PDF／HTML／JSON filename：`TEST01-*`／`TEST01_*` → `LAC-*`／`LAC_*`
- DB path columns：
  - `invoices.pdf_path`
  - `quotations.pdf_path` / `html_path`
  - `bills.pdf_path`
  - `credit_notes.pdf_path`
  - `payments.pdf_path` / `dropbox_path` / `ocr_json_path`
  - `documents.dropbox_path` / `ocr_json_path`
  - `upload_items.local_path` / `dropbox_path`
- `company_channels`、`group_bindings` 用 company_id，**唔需要改**；resolve 出 `LAC`
- `.env` / `.env.example`：`TEST_COMPANY_CODE=LAC`、`LOBSTER_DEFAULT_COMPANY=LAC`

### 執行 command

```bash
# 1. Dry-run：只打印 plan，唔改任何嘢
./scripts/rename-company-code.sh --from TEST01 --to LAC --dry-run

# 2. 真正執行：停 bridge、backup、搬 local paths / Dropbox / 舊 filename
./scripts/rename-company-code.sh --from TEST01 --to LAC --yes \
  --migrate-dropbox --rename-historical-files
```

Backup（執行前）：

```text
.locks/rename-TEST01-LAC-20261130-130104/
  platform.db
  accounting.db
  env
```

### 驗證結果

```text
./bin/acc doctor
  LAC  政行助手  active  company DB OK
  CLIENT01  CLIENT01     active  company DB OK

./bin/acc company list
  activeCode: LAC

./bin/acc group resolve ...
  code: LAC
  legalName: 政行助手
  label: CLIENT01-group
  customerName: CLIENT01

find companies/LAC -type f -name '*TEST01*'
  0

companies/TEST01 / data/inbox/TEST01
  not found

Dropbox /companies/TEST01
  path/not_found
```

新 PDF 實測：

```text
companies/LAC/exports/quotations/202011300150101/LAC-202011300150101.pdf
HTML header: 政行助手
Customer: CLIENT01
```

### 未改／保留舊名

- Historical `audit_log` payload 仍然有 `TEST01`（audit trail 保留）。
- 舊 PDF **內容**仍然係 `TEST01`／`openclaw_account`；只係 filename 改咗。
  新 PDF 會用 `LAC`／`政行助手`。
- LAC 入面仍然有一個 customer party `TEST01`（party 008），冇 linked
  quote/invoice；可以另外 rename／delete。
- `CLIENT01` company tenant 仍然存在；CLIENT01-group 嘅 **customer** 係 `CLIENT01`，
  唔係 issuer。
- WhatsApp 用戶要改用 `/company LAC`；舊 `/company TEST01` 已經 resolve 唔到。

### 日後再 rename code

`scripts/rename-company-code.sh` 仍然保留，支援：

```bash
./scripts/rename-company-code.sh --from OLD --to NEW --dry-run
./scripts/rename-company-code.sh --from OLD --to NEW --yes
./scripts/rename-company-code.sh --from OLD --to NEW --yes --migrate-dropbox
./scripts/rename-company-code.sh --from OLD --to NEW --yes \
  --migrate-dropbox --rename-historical-files
```

Script 會自動停／重啟 bridge、做 DB backup、驗證 `acc doctor`；
冇 `--yes` 唔會改資料。

---

# 10. 測試同驗收

```bash
export PATH="$HOME/.nvm/versions/node/v26.13.1/bin:$PATH"
npm run typecheck
npm test
```

預期：

```text
tests 139
pass 139
fail 0
```

### CI（GitHub Actions）

`.github/workflows/verify.yml` 喺 `macos-latest` 行：

1. `./scripts/fetch-ocr-data.sh`（下載 `eng.traineddata`、`chi_tra.traineddata`）
2. `npm run typecheck`
3. `npm run test:coverage`（full test + Node coverage）
4. `node scripts/ci/bot-smoke.mjs 1|2|3` — 3 輪 WhatsApp command smoke
5. `node scripts/ci/dropbox-confirm-smoke.mjs` — 隔離 test company + 真 Dropbox
   `/confirm`（需要 repo secrets：`DROPBOX_CLIENT_ID` 或 `DROPBOX_APP_KEY`，
   加 `DROPBOX_REFRESH_TOKEN`；push 時缺 secrets 會 fail，PR 會 skip）

Dropbox smoke 會建立隨機 `QAxxxxxx` company，完成後刪除
`/companies/QAxxxxxx` 同 `/backups/QAxxxxxx`，唔會碰 production LAC。

主要 test files：

- `tests/phase2.test.ts`、`phase7/8*.test.ts` — 會計核心
- `tests/pdf.test.ts` — PDF / HTML
- `tests/receipt.test.ts`、`upload-intake.test.ts` — OCR / upload
- `tests/upload-history.test.ts` — `/files filed` / `upload history`（#3）
- `tests/party-numbering.test.ts` — 客戶號碼 / invoice / receipt
- `tests/plugin-*.test.mjs` — recurring / reminders / documents
- `tests/bridge-*.test.mjs` — bridge host / Claude / control / migration

## 10.1 快速驗收

```bash
./bin/acc doctor
./bin/acc monitor check --json
./bin/wa channels status --json
```

WhatsApp 測試：

```text
/help
/company current
/company list        → 001 ABC / 002 ABVD
/files filed         → 今個 group 已 filing 嘅 batch
/recurring list
```

---

# 11. Troubleshooting

| 症狀 | 可能原因 | 處理 |
|---|---|---|
| `ERR_UNKNOWN_FILE_EXTENSION` | shell 用 Node 20 | `nvm use` 或直接用 project Node 26 |
| `Platform DB: not initialised` | 未 init | `./bin/acc init` |
| `Company not found` | code 錯／未 create | `./bin/acc company list` |
| `Company database not found` | 公司 folder 缺失 | `./bin/acc company ensure --code X` |
| Invoice 話 quote 未 accept | 未 accept quote | 打 `/invoice <quote>` 再回 `YES`（會先 accept）；或 `/quote accept <quote>` |
| Invoice 已存在 | 同一 quote 已有 invoice | `invoice issue-version` 或 void 舊單 |
| Payment 不能 confirm | 已 confirmed／void | `payment show` 查 status |
| Journal 不平衡 | debit ≠ credit | 檢查 `--line` 總數 |
| Month 已 close | period locked | 用下個月／adjustment journal |
| Dropbox 連線失敗 | token 過期 | `dropbox connect --service`、`dropbox status --verify` |
| `/confirm` `no_invoice` | 找唔到 invoice | `/match 7 INV-...` 或 `/edit` |
| `/confirm` `not_ready` | 未 `/file` | 先 `/file` |
| `/confirm` `multi_document` | PDF 含多份文件 | split PDF 或 `/edit` review |
| OCR 金額／日期錯 | 手寫／模糊 | `/edit 7 amount=... date=...` |
| Bot 冇反應 | Bridge／WhatsApp 斷線 | `./bin/wa channels status --json`、睇 bridge log |
| Router 改完冇生效 | Bridge 未重啟 | `launchctl kickstart -k ...bridge` |
| QR 要求重新登入 | Auth 被登出 | 停 bridge、刪 auth dir、重啟再掃 |
| Claude fallback 冇反應 | CLI／budget／timeout | 睇 bridge log；`LOBSTER_CLAUDE_ENABLED=0` 排除 |
| `/files filed` 冇資料 | 未有 filed batch，或 group 未綁定 | `/group show`、`/files filed all`（高層） |

---

# 12. 限制同 roadmap

## 12.1 已實作但有限制

- `/files filed` 只列 `filed`／`partially_filed` batch；`skipped`／`duplicate` 需用 `acc upload batch`。
- `/files`／`/get`／`/find` 目前只搜 exports 檔名／文件號碼；`/find` 未支援 OCR 金額／客戶名搜尋。
- `/get ub_...` 只發送本機仍有 `local_path` 嘅 upload item；只喺 Dropbox 嘅檔案未支援 download。
- `/zip` 只包 PDF，最多 100 個檔案／40 MB。
- Recurring 喺 DM 建立而公司未有 group binding 時，要手動 `/recurring group <id>`。
- `/compact` 只 reset Claude session，唔係真正 summarisation。
- 舊 quote／invoice／receipt 保留舊號碼；新文件先用客戶號。`quote renumber` 只處理舊 12 位 quote。
- `client_user` 喺已綁定 group 可以做 quote／invoice／receipt、file／filing、
  tree／files／get／find／zip／sendme、bankfile；report／accounts 同 recurring
  create 要 `accountant`／`viewer` 以上。DM 唔開放呢啲權限。
- WhatsApp 目前只支援 `/bankfile` 匯出 CSV；完整 bank import／match／reconcile 係 CLI。

## 12.2 Roadmap

| # | 功能 | 狀態 |
|---|---|---|
| 1 | Group-scoped filed folder list（`/files filed` + `acc upload history`） | ✅ 已實作 |
| 2 | `/get` 抽檔案（PDF／JPG／CSV／ZIP、filter/pagination、短 alias、`/find`、`/zip`） | ✅ 已實作 |
| 3 | WhatsApp bank import／auto-match／manual match／reconciliation | ⏳ 未做 |
| 4 | Official WhatsApp Cloud API / multi-account | Track B |
| 5 | Web dashboard / HTTP API / subscription billing | Future |

### #2 已實作

- `/files <folder> [filter]`：每頁 10 個，`/files next` / `/files prev`。
- `/get INV-...`、`/get RCT-...`、`/get <batch-id>`、`/get last invoice`。
- `/get A1`／`/get R1` 用 listing alias，15 分鐘 state。
- `/find <filename\|文件號碼\|keyword>` → `/get R1`。
- `/zip <folder> [filter]`：PDF 壓縮，最多 100 個檔案／40 MB。
- 限制：只搜 exports 檔名／文件號碼；`/get ub_...` 只發本機仍有
  `local_path` 嘅 upload item；Dropbox-only download 未做。

### #3 設計方向（未實作）

- CSV attachment + `/bank import`。
- `/bank list`、`/bank auto`（dry-run + YES）、`/bank match`、`/bank reconcile`。
- `acc bank ... --json`、bridge CSV MIME、pending confirmation state。
- 月結先 warning，之後可 configure block。

---

# 13. 參考文件

- `docs/SPEC.md` — 完整 spec
- `docs/COMMANDS.md` — CLI command 詳細
- `docs/CLAUDECODE_MIGRATION.md` — OpenClaw → Claude Code 架構／parity／cutover
- `docs/MIGRATION_REPORT_2026-11-28.md` — 逐 step before/after
- `docs/CHANGES_PARTY_NUMBERING_RECURRING.md` — 客戶號碼 + recurring 改動
- `docs/WORKFLOW_1MIN.md` — 一分鐘 receipt workflow
- `docs/WHATSAPP_GROUPS.md` / `docs/WHATSAPP_DOCUMENTS.md` — WhatsApp 設定
- `docs/MACSTUDIO_P2P_OPS.md` — Mac Studio backup / uptime
- `docs/PHASE_*.md` — phase reports（historical）
- `~/.claudecode-accounting/accounting/access.json` — ACL
- `~/.claudecode-accounting/logs/bridge.log` — bridge log

---

# 14. Complete Command Reference

> 呢一節以現時 code 為準：WhatsApp router help + `acc commands`。
> 全部 command 都係 **company-scoped**：group 內自動用 group 綁定 issuer company；
> customer 用 group 預設或 command 自己帶入；DM 用 active company。
> PDF header 永遠係 issuer company，唔係 customer。
> 大部分 command 第一個回覆係 `⏳ 可能需要數分鐘，請耐心等待…`；
> `quote`／`invoice`／`receipt` 格式唔完整會即回
> `未符合要求，請了解再輸入。`（唔會出 ⏳）。
> Upload batch ID 用短碼 `AA0001`；舊 `ub_...` 仍接受。

## 14.1 WhatsApp Command Matrix

### 單據 / Invoice / Receipt

| Command | 功能 | 預期結果 |
|---|---|---|
| `/quote <客戶名或3位客戶號> <服務> <數量>@<單價> [重複...]` | DM／未綁 customer：建立 quote | 15 位 quote number + quote PDF；customer 係第一個 token |
| `/quote <服務> <數量>@<單價> [重複...]` | Group 已綁 customer：建立 quote | customer = group customer，issuer = group company |
| `/quote <15位報價號>` | 取回 quote PDF | 發送 quote PDF；舊 12 位仍可 |
| `/quote accept <15位報價號>` | 接受 quote，鎖定 case | quote status/accepted；或 `/invoice` + `YES` 自動 accept |
| `/quote INV-...` | 由 invoice 反向建立 quote | 新 quote + quote PDF |
| `/invoice INV-...` | 取回 invoice PDF | 發送 invoice PDF；已付款有 PAID watermark |
| `/invoice <15位報價版本>` | Preview 出 invoice | Preview；回 `YES` 出 invoice。未 accept 會先自動 accept 再出 |
| `/invoice <服務> <數量>@<單價> ...` | 直接出 invoice | 自動建立 + accept quote，再 issue invoice + PDF |
| `/invoice <日期號>` | 舊式 invoice lookup | 發送對應 invoice PDF |
| `/receipt <RCT-...>` | 取回真實 payment receipt PDF | 發送 receipt PDF |
| `/receipt <INV-... / quote號>` | Test mode B：由 invoice／quote 生成 receipt | 生成 standalone RCT PDF；唔 post payment |
| `/receipt <服務> <數量>@<單價> ...` | Test mode B：由 items 生成 receipt | 生成 standalone RCT PDF；唔 post payment |
| `YES` | 確認 invoice preview 或 pending receipt | 自動 accept（如需要）+ post invoice／payment，發 PDF |
| `YES <ingest-id>` | 確認指定 pending receipt | 只 confirm 指定 OCR ingest |
| `需要PDF` / `要PDF` / `出PDF` | 發最近 quote PDF | 發送最近 quote PDF |

> qty@price：有 `@` 嘅行 = 新 item；冇 `@` 嘅行 = 上一個 item 嘅 Description。
> 可選 customer（第一個 token）會覆蓋並記住做該 group／chat 嘅 default。
> `@` 前嘅 item 名會 bold；item Description 保留換行。

### OCR / Upload / Filing

| Command | 功能 | 預期結果 |
|---|---|---|
| `/ocr` | 最新 OCR 記錄 | OCR summary（金額、日期、ref、match、status） |
| `/ocr list` | 最近 10 個 OCR | 編號清單，可再 `/ocr <id>` |
| `/ocr <rin_...>` | 指定 OCR 記錄 | 該筆 OCR 詳情 |
| 直接上傳／轉發檔案 | client_user 影相、轉發相、上傳 JPG／PNG／PDF／docx／xlsx；SHA-256／pHash 去重 | 出 batch card；唔會自動入帳；staff upload 仍 ignore |
| `/file list` | 睇 pending upload batch | batch card |
| `/file [items] [receipt\|invoice\|bill\|other]` | Prepare filing（默認 `other`：只歸檔；要入帳收款先 `/file 1 receipt`） | 已 prepare 數量；BR 到期日提示；`/confirm` |
| `/skip` / `/skip 2` / `/skip all` | Skip upload item | 對應 item skipped／batch closed |
| `/edit 7 amount=... date=... ref=... expiry=...` | 人手修正 OCR／BR 到期日 | 更新 item；提示重新 `/file`／`/confirm` |
| `/match 7 INV-...` | 配對 invoice／quote（`7` = 上傳 batch item #；只對 explicit `receipt` 生效） | item matched |
| `/confirm` / `/confirm 1,3` | `invoice`/`quotation`/`bill`/`other` 只上 Dropbox；`receipt` 才入帳 + receipt PDF；BR 建 renewal | archive／payment posted；Dropbox path；🪪 到期提醒 |
| `/files filed` | 今個 group 已 filed batch | `Date`／`batch-id`（AA0001）／`Status`／item count |
| `/files filed <batch-id>` | Batch detail | item sequence、type、amount、Dropbox path |
| `/files filed YYYY-MM` | 按月份 | 該月 filed batches |
| `/files filed all` | 全公司 filed batches | 只限 company_admin／platform_admin |

### 檔案 / Tree / Files

| Command | 功能 | 預期結果 |
|---|---|---|
| `/tree` | 生成 Dropbox folder tree | Markdown 檔案（folders + files） |
| `/tree <subfolder>` | 指定 Dropbox subfolder | Markdown 檔案 |
| `/sendme <檔名>` | 直接發送檔案，唔使副檔名 | WhatsApp document |
| `/files` | Exports folder 清單 | folder 清單 |
| `/files <folder> [filter]` | Folder 內容；每頁 10 個 | page 1/N + alias A1… |
| `/files next` / `/files prev` | 翻頁 | 下一頁／上一頁 |
| `/get <alias\|filename\|文件號碼\|last invoice\|batch-id>` | 發送檔案 | WhatsApp document／image；caption `🏢 CODE｜檔案 ...` |
| `/find <filename\|文件號碼\|keyword>` | 搜尋 exports | 最多 10 個結果 R1…；`/get R1` |
| `/zip <folder> [filter]` | PDF ZIP | 最多 100 個檔案／40 MB；發 ZIP |

### Read commands（WhatsApp）

| Command | 功能 |
|---|---|
| `/accounts` | Chart of accounts |
| `/party list [customer\|supplier\|both]` | 客戶／供應商清單 |
| `/quote list` / `/quote show <號碼>` | 報價清單／詳情 |
| `/invoice list` / `/invoice show <號碼>` / `/invoice plan <報價版本>` | 發票清單／詳情／開票預覽 |
| `/bill list` / `/bill show <號碼>` | 供應商單清單／詳情 |
| `/payment list` / `/payment show <id>` | 收付款清單／詳情 |
| `/journal list [YYYY-MM]` / `/journal show <id>` | 日記帳清單／詳情 |
| `/credit-note list [unapplied]` / `/credit-note show <CN>` | Credit note 清單／詳情 |
| `/opening show [year]` | 期初資料 |
| `/report trial-balance [YYYY-MM-DD]` | 試算表 |
| `/report cashbook [YYYY-MM] [account]` | 現金帳 |
| `/report journal [YYYY-MM]` | 總日記帳 |
| `/report ar-aging\|ap-aging [YYYY-MM-DD]` | 應收／應付帳齡 |
| `/report pnl [YYYY-MM]` | 損益表 |
| `/report balance-sheet [YYYY-MM-DD]` | 資產負債表 |
| `/month list` / `/month check [YYYY-MM]` | 月結清單／檢查 |
| `/year list` / `/year show [year]` | 年結清單／詳情 |
| `/audit list [--from ... --to ...]` | 審計記錄 |
| `/bank adapters` / `/bank list [YYYY-MM]` / `/bank reconciliation [YYYY-MM]` | 銀行 adapter／交易／對帳 |
| `/user list` / `/user invites` | 用戶／invite 清單（admin） |
| `/dropbox status` / `/dropbox backups` / `/dropbox platform-backups` | Dropbox 狀態／備份（備份需 admin） |
| `/group find` | 公司綁定嘅 WhatsApp 群組 |

### CLI-only（唔喺 WhatsApp 提供）

- 建立／修改：`quote renumber`、`invoice issue-version`、`invoice/bill void`、`credit-note issue/apply/unapply/void`、`bill create`、`payment record/confirm`、`journal post/reverse`、`opening set/confirm/import/template`、`month close`、`year close`、`bank import/auto-match/match`、`user set-role/invite/revoke/disable/enable`
- 匯出／維運：`audit export`、`bank export`、`pdf *`、`dropbox connect/upload/move/sync/backup/restore/disconnect/test/upload-service`、`ocr benchmark`、`monitor check`、`renewal due/mark`
- 內部：`user bootstrap-owner/accept-pending/resolve/check`、`company channel set/list`、`group role set`

### 公司 / Group / Tenant / User

| Command | 功能 | 預期結果 |
|---|---|---|
| `/company list` | 客戶（party）清單 | 3 位 party no；group 內用 group company |
| `/company tenants` | 會計公司（tenant）清單 | `000 LAC` 等 |
| `/company current` | 目前公司 | Group：group company；DM：active company |
| `/company <CODE>` | DM 切換／建立公司 | 切換成功；group 內只准 bound company |
| `/company <CODE> show` | 公司資料 | 公司名、公司號、銀行 |
| `/company <CODE> rename <名稱>` | 改名 | 新名稱 |
| `/company <CODE> number show` | 睇公司號 | 3 位公司號 |
| `/company <CODE> number set <NNN>` | 設定公司號 | 公司號更新 |
| `/company <CODE> bank show` | 睇銀行資料 | Bank／Account name／Number／FPS |
| `/company <CODE> bank set ...` | 設定銀行資料 | 更新 bank details |
| `/group bind <公司CODE或公司名> [label]` | 綁定 group 去 company；第一次公司名有空格／標點要 quote（`/group bind "AA Co."`） | group binding saved；group creator 自動成為 platform_admin |
| `/group show` | 睇 group 綁定 | company、JID、label、onboarding |
| `/group role list` | 睇 group-scoped roles | 電話 + role |
| `/group role set <電話> <admin|accountant|viewer|client>` | 設 group-scoped role | role updated；轉公司不變 |
| `/group invite <url>` | 設定客用 join link | invite URL saved |
| `公司名稱：ABC Ltd` | Onboarding 設定公司名 | 公司名更新 |
| `/tenant` / `/tenant check` | Tenant readiness | checklist |
| `/tenant list` | 所有 tenant | tenant + readiness |
| `/tenant admin <8位電話>` | 直接設 platform_admin（唔使 +852；platform admin/boss only） | role updated |
| `/tenant client <8位電話>` / `/tenant unadmin <8位電話>` | 降做 company client_user（un-tenant；platform admin/boss only） | role updated |
| `/tenant invite client/accountant/admin/viewer/platform_admin <電話>` | 建立 invite；8 位電話自動加 +852；admin=company_admin、platform_admin 只限 platform admin/boss | invite code／DM link |
| `/tenant role set <電話> <client|accountant|viewer|admin|platform_admin>` | 改 company role；8 位電話自動加 +852；admin=company_admin、platform_admin 只限 platform admin/boss | role updated |
| `/tenant invites` | Pending／accepted invites | invite 清單 |
| `/accept <code>` | 接受 invite | 加入 company + role |

### Reminders / Recurring

| Command | 功能 | 預期結果 |
|---|---|---|
| `/remind <日期> <時間> <事項>` | 一次性提醒 | 建立提醒；HKT |
| `/remind everyday <時間> <事項>` | 每日提醒 | 每日發送 |
| `/remind weekly <星期> <時間> <事項>` | 每週提醒 | 每週發送 |
| `/remind monthly <幾號> <時間> <事項>` | 每月提醒 | 每月發送 |
| `/remind news <時間> <主題>` | 每日新聞 | top 3 RSS |
| `/remind list` | 列出提醒 | 編號 + 時間 |
| `/remind Del <編號>` | 刪除提醒 | 已刪除 |
| `/remind <事項> 改為 <日期> <時間>` | 修改提醒 | 已更新 |
| `/recurring create daily/weekly/monthly/yearly ...` | 回覆已出 quote/invoice 後自動出單 | `rec_...` ID；source number |
| `/recurring list` | 只列當前 group（DM 全公司）未來約 3 個月 | Daily Sent／Weekly Sent／Date block + recurring-id／Status／item count |
| `/recurring run <quote/invoice number\|rec_id> [force]` | 立即出單 | quote → accept → invoice → PDF |
| `/recurring pause/resume/delete <id>` | 暫停／恢復／刪除 | status 更新 |
| `/recurring group <id>` | 設定 group 發送去向 | groupId saved |
| `/recurring dm on\|off [id]` | 個人 DM copy | subscriber 更新 |

### Renewal（BR／NAR1）

| Command | 功能 | 預期結果 |
|---|---|---|
| `/renewal list` | 列出文件到期日 | expiry／document type／name／剩餘日數／`ren_...` ID |
| `/renewal add BR 2027-03-31 [公司名]` | 人手加入 | renewal created |
| `/renewal done <id>` | 標記已續期 | status done |
| `/renewal cancel <id>` | 取消提醒 | status cancelled |
| `/edit 7 expiry=2027-03-31` | 更正 BR 到期日 | expiry updated |
| `/confirm`（BR item） | 自動建立 renewal | 🪪 到期日 + 30／14／7 日前提醒 |

### Admin / ACL / Status

| Command | 功能 | 預期結果 |
|---|---|---|
| `/admin <號碼>` | 設為 admin | admin list 更新 |
| `/unadmin <號碼>` | 移除 admin | owner 保護 |
| `/allow <號碼>` | 授權使用 | allowlist 更新 |
| `/allow all` | 開放 group 所有人 | groupOpen 更新 |
| `/closeall` | 關閉 group 所有人 | groupOpen 移除 |
| `/remove <號碼>` | 移除授權 | allowlist 移除 |
| `/ban <號碼>` | 封鎖 | blocklist 更新 |
| `/unban <號碼>` | 解除封鎖 | blocklist 移除 |
| `/list` | 名單 + 對話數 | admin／allowlist／blocklist／groups |
| `/addgroup` | 授權當前 group | group added |
| `/ungroup` | 移除 group 授權 | group removed |
| `/leave` | 移除 group 授權 | 提示手動退出 WhatsApp |
| `/status` / `/monitor` | System status | backup／restore／Dropbox／disk／alerts |
| `/myid` | Sender／phone／role／chat IDs | sender id／本地 8 位 phone（冇 +852）／role／chat／channel／account |
| `/help detail` | 出晒所有 command（包括其他 role 可用嘅） | full command list |
| `/help` | Concise command menu（所有 role） | concise help |
> `/help` 所有 role 都出 concise menu；`/help detail` 才出 full command list。

| `/whoami` | 身份 | 等於 `/myid` |
| `/new` / `/reset` | 新 Claude session | session reset |
| `/stop` | 停止目前 Claude 回覆 | 停止 |
| `/model` | 睇／切換 model | 目前 model |
| `/compact` | Reset Claude session | 近似壓縮 |
| `/commands` | Help alias | help text |

---

## 14.2 CLI Command Matrix

> 完整 options：`acc <group> <command> --help`。
> 所有 command 預期會寫 audit log（如適用）並輸出 console／`--json`。
> 所有 create/mutate command 都支援 `--json`；`--pdf`／`--receipt-pdf` 會額外回傳 `pdfPath`／`receiptPdfPath`。

### System / Company / Party

| Command | 功能 | 預期結果 |
|---|---|---|
| `acc doctor` | 檢查 Node、SQLite、paths、DB | 環境／公司 DB 狀態 |
| `acc init` | 初始化 platform + LAC | DB、chart、seed 完成 |
| `acc migrate --all` | 套用 migration | 列出 pending／applied |
| `acc commands` | 列出所有 CLI command | command table |
| `acc company create --code C --name N` | 建立公司 workspace + chart | 公司 row／DB／25 accounts |
| `acc company list` | 列出公司 | company 清單 |
| `acc company show --code C` | 睇一間公司 | 公司資料 |
| `acc company ensure --code C` | 缺公司時建立 | 公司存在 |
| `acc company use --code C` | 設定 active company | 切換成功 |
| `acc company current` | 目前 active company | 公司資料 |
| `acc company rename --code C --name N` | 改名 | 新名稱 |
| `acc company number set --code C --number NNN` | 設定 3 位公司號 | 公司號更新 |
| `acc company bank set --code C ...` | 設定銀行資料 | bank fields 更新 |
| `acc company bank show --code C` | 睇銀行資料 | bank fields |
| `acc company channel set ...` | Map channel account | mapping 更新 |
| `acc company channel list --company C` | 睇 channel mapping | mapping 清單 |
| `acc accounts list --company C` | Chart of accounts | 科目清單 |
| `acc party create --company C --name N --type customer\|supplier` | 建立客戶／供應商 | party + party_no |
| `acc party list --company C` | 列出 parties | party 清單（3 位 party no） |

### Quote / Invoice

| Command | 功能 | 預期結果 |
|---|---|---|
| `acc quote new --company C --customer ... --date ... --item ...` | 建立 quote case + v01 | 15 位 quote number／draft |
| `acc quote revise --company C --number Q --item ...` | 新 version | 舊 version superseded；新 number |
| `acc quote send --company C --number Q` | 標記 sent | status sent |
| `acc quote accept --company C --number Q [--pdf]` | 接受 quote、鎖 case | accepted；可選 PDF |
| `acc quote renumber --company C [--dry-run]` | 舊 12 位轉 15 位 | old/new mapping |
| `acc quote show --company C --number Q` | Quote detail | quotation／case／party／items |
| `acc quote list --company C` | 列出 quotes | quote cases／versions |
| `acc invoice issue --company C --quote Q --pdf` | 由 accepted quote 出 invoice | invoice number／journal／PDF |
| `acc invoice plan --company C --quote Q` | Preview invoice（replacement） | action issue/void/credit_note/block |
| `acc invoice issue-version --company C --quote Q --pdf` | 指定 version 出 invoice | invoice／replacement result |
| `acc invoice list --company C` | Invoice 清單 | balances／status |
| `acc invoice show --company C --number INV...` | Invoice detail | items／journal |
| `acc invoice void --company C --number INV... --reason ...` | Void 未付 invoice | status void + reversing journal |

### Bill / Payment / Journal

| Command | 功能 | 預期結果 |
|---|---|---|
| `acc bill create --company C --supplier ... --item ...` | Supplier bill | BILL number／Dr expense／Cr AP |
| `acc bill list --company C` | Bill 清單 | balances |
| `acc bill show --company C --number BILL...` | Bill detail | items／journal |
| `acc bill void --company C --number BILL... --reason ...` | Void 未付 bill | reversing journal |
| `acc payment record --company C --direction in\|out ...` | 收款／付款 + allocation | payment number／journal |
| `acc payment confirm --company C --id PAY...` | Confirm pending payment | posted |
| `acc payment show --company C --id PAY...` | Payment detail | allocations／journal |
| `acc payment list --company C` | Payment 清單 | receipts／payments |
| `acc journal post --company C --date ... --line ...` | 手動 double-entry | JE number；Dr=Cr |
| `acc journal list --company C --month YYYY-MM` | Journal 清單 | entries |
| `acc journal show --company C --entry JE...` | Journal detail | lines |
| `acc journal reverse --company C --entry JE...` | Reversing entry | opposite entry |

### Opening / Reports / PDF

| Command | 功能 | 預期結果 |
|---|---|---|
| `acc opening set --company C ...` | 設定 opening TB + AR/AP | opening draft |
| `acc opening show --company C` | 睇 opening | balances／items |
| `acc opening confirm --company C` | Post opening + lock | opening journal |
| `acc opening import --company C --file ...` | CSV import opening | imported data |
| `acc opening template` | 印／寫 CSV template | template |
| `acc report trial-balance --company C --as-of ...` | Trial balance | Dr/Cr／balanced |
| `acc report cashbook --company C --month ...` | Cash book | money in/out／running balance |
| `acc report journal --company C --month ...` | General journal | lines／totals |
| `acc report ar-aging --company C --as-of ...` | AR aging | buckets |
| `acc report ap-aging --company C --as-of ...` | AP aging | buckets |
| `acc report pnl --company C --from ... --to ...` | P&L | income／expense／net profit |
| `acc report balance-sheet --company C --as-of ...` | Balance sheet | assets／liabilities／equity |
| `acc pdf quote --company C --number Q` | Quote PDF | HTML/JSON/PDF + hash |
| `acc pdf invoice --company C --number INV...` | Invoice PDF | PDF + watermark |
| `acc pdf bill --company C --number BILL...` | Bill PDF | PDF |
| `acc pdf credit-note --company C --number CN...` | Credit note PDF | PDF |
| `acc pdf receipt --company C --id PAY...\|--number RCT...` | Receipt PDF | PDF |

### Dropbox

| Command | 功能 | 預期結果 |
|---|---|---|
| `acc dropbox connect --company C` / `--service` | OAuth connect | connection saved |
| `acc dropbox upload-service --company C --type ... --number ... --file ...` | 上傳 generated doc | Dropbox path |
| `acc dropbox status --company C [--verify]` | Connection status | connected／root |
| `acc dropbox test --company C` | Upload/delete test file | test OK |
| `acc dropbox upload --company C --file ... --path ...` | Upload local file | remote path |
| `acc dropbox list --company C --path ...` | List folder | file list |
| `acc dropbox move --company C --from ... --to ...` | Move file/folder | new path |
| `acc dropbox tree --company C [--path ...] [--out ...]` | Dropbox folder tree | Markdown file path |
| `acc dropbox find --company C --query AAA` | Find file by name | matches |
| `acc dropbox download --company C --path ... --out ...` | Download file | local path |
| `acc dropbox sync --company C` | Sync generated PDFs | uploaded count |
| `acc dropbox backup --company C --service` | Encrypted SQLite backup | `.db.enc` path |
| `acc dropbox backups --company C` | List backups | backup list |
| `acc dropbox restore --company C --file ...` | Download/decrypt/verify | restored DB |
| `acc dropbox backup-platform` | Platform DB backup | backup path |
| `acc dropbox platform-backups` | List platform backups | backup list |
| `acc dropbox restore-platform --file ...` | Restore platform DB | restored DB |
| `acc dropbox disconnect --company C` | Remove connection | disconnected |

### Receipt / Credit Note

| Command | 功能 | 預期結果 |
|---|---|---|
| `acc receipt ingest --company C --file ...\|--latest` | OCR + match + stage | ingest status／pending payment |
| `acc receipt confirm --company C --id RIN...` | Post staged receipt | payment + receipt PDF |
| `acc receipt attach --company C --id RIN... --reference ...` | Attach quote/invoice | linked ingest |
| `acc receipt show --company C --id RIN...` | Receipt ingest detail | extraction／status |
| `acc receipt list --company C` | Recent ingests | ingest list |
| `acc credit-note issue --company C --invoice INV...` | Issue CN | CN number／journal |
| `acc credit-note list --company C` | CN list | CNs |
| `acc credit-note show --company C --number CN...` | CN detail | items／applications |
| `acc credit-note void --company C --number CN...` | Void unapplied CN | reversing journal |
| `acc credit-note apply --company C --number CN... --invoice INV...` | Apply CN | allocation |
| `acc credit-note unapply ...` | Reverse application | unapplied |

### Month / Year / Audit / Bank

| Command | 功能 | 預期結果 |
|---|---|---|
| `acc month check --company C --month YYYY-MM` | Month readiness | ledger／draft／bank checks |
| `acc month close --company C --month YYYY-MM [--require-bank-recon]` | Close/lock month | month closed |
| `acc month list --company C` | Month closings | status list |
| `acc year close --company C --year YYYY` | Close fiscal year | P&L → retained earnings |
| `acc year list --company C` | Year closings | list |
| `acc year show --company C --year YYYY` | Year closing detail | detail |
| `acc audit list --company C` | Audit log | entries |
| `acc audit export --company C --from ... --to ...` | Audit CSV | CSV path |
| `acc bank import --company C --file ... --adapter ...` | Import bank CSV | imported／skipped／errors |
| `acc bank adapters` | List bank adapters | standard／hsbc／hang-seng |
| `acc bank list --company C --month YYYY-MM` | List bank txns | transactions |
| `acc bank auto-match --company C --month ...` | Auto-match | matched count／proposals |
| `acc bank match --company C --txn ... --entry JE...` | Manual match | matched |
| `acc bank export --company C --month ...` | Export bank CSV | CSV path |
| `acc bank reconciliation --company C --month ...` | Reconciliation | ledger／statement／difference |

### Group / Upload / Tenant / OCR / User / Monitor

| Command | 功能 | 預期結果 |
|---|---|---|
| `acc group bind --company C --group-jid JID [--customer NAME] [--label ...]` | Bind group | binding saved |
| `acc group resolve --group-jid JID --account test01 [--sender ...]` | Resolve group | company／customer／role |
| `acc group find --company C` | List active groups | group list |
| `acc group invite --group-jid JID --url URL` | Set invite URL | URL saved |
| `acc group complete --group-jid JID` | Mark onboarding complete | completed |
| `acc group role set --group-jid JID --external-id ... --role ...` | Set group role | role saved |
| `acc upload intake --company C --group-jid ... --file ...` | Record upload + OCR | batch／item／status |
| `acc upload batch --company C --batch-id AA0001` | Batch + items（短碼或舊 `ub_...`） | batch card |
| `acc upload list --company C --group-jid JID` | Latest open batch | batch or none |
| `acc upload history --company C --group-jid JID --status filed,partially_filed` | Filed history | batches／folders |
| `acc upload file --company C --batch-id AA0001 --items ...` | Prepare | prepared count |
| `acc upload confirm --company C --batch-id AA0001 --items ...` | Post + Dropbox | confirmed／failed |
| `acc upload edit --company C --batch-id AA0001 --items SEQ ...` | Edit OCR | updated item |
| `acc upload match --company C --batch-id AA0001 --items SEQ --invoice ...` | Match invoice | matched |
| `acc upload skip --company C --batch-id AA0001 --items ...` | Skip | skipped |
| `acc renewal list --company C [--status active\|done\|cancelled\|all]` | List renewals | expiry／type／name／status |
| `acc renewal add --company C --expiry YYYY-MM-DD [--type br] [--name ...]` | Add renewal | renewal created |
| `acc renewal due --company C [--as-of YYYY-MM-DD]` / `--all` | Due checkpoints | due list |
| `acc renewal mark --company C --id ren_... --checkpoint 30` | Mark sent | last_reminded_for |
| `acc renewal done --company C --id ren_...` | Mark done | status done |
| `acc renewal cancel --company C --id ren_...` | Cancel | status cancelled |
| `acc tenant status --company C` | Tenant readiness | checklist |
| `acc tenant list` | All tenants | readiness list |
| `acc ocr benchmark --dir ...` | OCR benchmark | accuracy／timing |
| `acc user list --company C` | List users/roles | users |
| `acc user set-role --company C --phone ... --role ...` | Set role | role updated |
| `acc user disable --company C --phone ...` | Disable user | status disabled |
| `acc user enable --company C --phone ...` | Enable user | status active |
| `acc user invite --company C --phone ... --role ...` | Create invite | invite code |
| `acc user invites --company C` | List invites | invites |
| `acc user revoke --company C --code ...` | Revoke invite | revoked |
| `acc user accept --company C --code ... --phone ...` | Accept invite | user joined |
| `acc user bootstrap-owner` | Create/refresh owner | platform_admin |
| `acc user accept-pending --company C --phone ...` | Auto-accept pending invite | accepted |
| `acc user resolve --company C --phone ...` | Resolve role | role |
| `acc user check --company C --phone ... --action ...` | Authorization check | allowed／denied |
| `acc monitor status` | Backup/restore/Dropbox/disk/alerts | status JSON |
| `acc monitor check` | Health check | exit 1 if unhealthy |

---

## 14.3 Workflow Catalog

### Workflow 1 — DM：qty@price quote → invoice → receipt

```text
quote CLIENT01 serverA 1@1000
serverC 2@123
G
H
RR
→ quote number（15 位）
→ item 1 Description: serverA / G / H / RR（serverA bold）
→ item 2 Description: serverC

invoice <quote>
→ Invoice preview
YES
→ 如果 quote 未 accept：先 accept，再 issue invoice
→ Invoice PDF（帶 quote notes）

receipt INV-...
→ Test mode B：standalone receipt PDF（唔 post payment）
```

Expected：

- `1@1000` = 數量 1、單價 1000。
- 冇 `@` 嘅行會加落上一個 item 嘅 Description，唔係 NOTES。
- 直接 `invoice serverA 1@1000` 可以跳過 quote step（系統自動建立 + accept quote）。
- Receipt B 只出 PDF，唔會 post payment／journal。

### Workflow 2 — Group quote（issuer + default customer）

```text
# Group：ACME（issuer）/ CUSTOMER01（default customer）
quote serverA 1@1000
serverC 2@123
G
H
RR
→ issuer = ACME；customer = CUSTOMER01
→ quote PDF

invoice serverA 1@1000
→ 自動建立 + accept quote，再出 invoice
→ invoice PDF（issuer ACME / customer CUSTOMER01）

receipt INV-...
→ standalone receipt PDF（test mode B，唔 post payment）
```

Expected：

- Group 預設 customer 可選；冇設定就 `quote CUSTOMER01 serverA 1@1000`。
- `quote INV-...` 可以由 invoice 反向建立新 quote。
- `/company current` 顯示 ACME；`/company list` 顯示 ACME 嘅 customers。

### Workflow 3 — Quote revision / invoice version

```text
quote ABC serverA 2@200
→ quote v01
/quote revise ...（CLI 或 agent）→ v02
/quote accept <v02>
/invoice <v02>
YES
→ 舊未付 invoice void；新 invoice issue
```

Expected：

- 舊 version `superseded`；case accepted 只鎖定 accepted version。
- 已付／pending 舊 invoice → confirm pending + credit note + 新 invoice + apply CN。
- Partial／多張 invoice／已有 CN → blocked，人手處理。

### Workflow 4 — 收據 OCR（客戶 upload）

```text
客戶上傳圖片／PDF
→ OCR summary（金額、日期、ref、match）
→ 如 pending：回 YES
→ payment posted + receipt PDF + Dropbox
```

Expected：

- 不 auto-post；一定要 YES。
- 重複 SHA-256 → duplicate summary，不重複入帳。
- 低 confidence／兩個 OCR 不一致 → needs_review。
- 多個 pending → `YES <ingest-id>`。

### Workflow 5 — Client upload batch filing

```text
客戶上傳 1–N 張
→ batch card

/file /file 1,3
→ prepared

/skip 2 /skip all
/edit 7 amount=... date=...
/match 7 INV-...

/confirm
→ 入帳 + Dropbox + receipt PDF
```

Expected：

- `/file` 只 prepare，不上 Dropbox。
- `/confirm` 才 post + file + PDF。
- `client_user` 喺已綁定 group 可以 upload + `/file`／`/confirm`；
  `accountant` 以上亦可以。

### Workflow 6 — Supplier bill → payment out

```text
/bill create（CLI 或 agent）
→ BILL-...；Dr expense / Cr AP

acc payment record --direction out --bill BILL-...:amount
→ payment out + AP journal
```

Expected：

- Bill status received／partial／paid。
- Payment allocation 不能超過 bill balance。

### Workflow 7 — Credit note / void

```text
acc invoice void --number INV-...
→ 只限未付；reversing journal

acc credit-note issue --invoice INV-...
→ CN-...；Dr revenue / Cr AR
acc credit-note apply --number CN-... --invoice INV-...
→ offset AR
acc credit-note unapply / void
→ reverse
```

Expected：

- 已付 invoice 不可以 void；用 CN。
- CN apply 後 AR aging 反映 credit。
- Void CN 只限未 apply。

### Workflow 8 — Recurring invoice

```text
/recurring create monthly 1 09:00 30
→ rec_... ID

/recurring group <id>
/recurring dm on|off [id]
/recurring run <id> [force]
→ 新 quote → accept → invoice → PDF → group + DM subscribers
```

Expected：

- 同一 period 只出一次；`force` 可重出。
- 失敗 10 分鐘後 retry；記錄 lastError。
- Group 發送永遠開；DM 係個人 opt-in。

### Workflow 9 — Bank CSV → match → reconciliation → month close

```text
acc bank import --file hsbc-2026-11.csv --adapter hsbc
acc bank list --month 2026-11
acc bank auto-match --month 2026-11 --tolerance-days 2
acc bank match --txn btx_... --entry je_...
acc bank reconciliation --month 2026-11
acc month check --month 2026-11
acc month close --month 2026-11 --require-bank-recon
```

Expected：

- Duplicate CSV rows skipped by source_hash。
- Auto-match 只建議；人手確認。
- Reconciliation difference 0、unmatched 0。
- Month close 可 require bank recon；owner override audited。

### Workflow 10 — Month-end / year-end

```text
acc month check --month YYYY-MM
acc month close --month YYYY-MM
acc year close --year YYYY
```

Expected：

- Draft entries rejected；ledger balanced。
- Month lock；adjustment 用下個月 journal。
- Year close：P&L → retained earnings（3100）；新年度開啟。

### Workflow 11 — 文件 / Tree / Get / Zip

```text
/files
/files invoices 2026-11
/files next
/get A1
/find INV-202011
/zip invoices 2026-11
```

Expected：

- 每頁 10 個；alias A1…；`/get` 發 PDF／JPG／CSV／ZIP。
- `/find` 搜 exports 檔名／文件號碼。
- `/zip` 只包 PDF，最多 100 個／40 MB。
- `/files filed` 查 group filed batch。

### Workflow 12 — Backup / restore

```text
acc dropbox backup --company C --service
acc dropbox backups --company C
acc dropbox restore --company C --file <backup> --out ...
acc dropbox backup-platform
acc dropbox restore-platform --file ...
```

Expected：

- AES-256-GCM encrypted `.db.enc`。
- Restore 做 `PRAGMA integrity_check`。
- `LOBSTER_SECRET_KEY` 遺失 → backup 解唔到。

### Workflow 13 — User / role / group onboarding

```text
/group bind "AA Co." "AA-group"
# 第一次一定要 quote 公司名；唔 quote 會變 target AA + label Co.
# 可選：acc group bind --company AACO --group-jid ... --customer "CUSTOMER01"
/group invite https://chat.whatsapp.com/...
/tenant admin 98765432
/tenant client 98765432
/tenant invite client 98765432
/tenant invite accountant 98765432
/tenant role set 98765432 viewer
/accept <code>
```

Expected：

- Group 綁 company（+ customer，如適用）。
- Invite 自動 accept 或 `/accept` fallback。
- Role matrix 即刻生效；owner 不可 ban／unadmin。

---

## 14.4 Quick command chooser

| 你想做 | 用 |
|---|---|
| 開 quote / invoice / receipt PDF | `/quote`、`/invoice`、`/receipt` |
| 收據 OCR / upload filing | 上傳圖片、`/file`、`/confirm` |
| 睇文件 / 抽檔案 | `/tree`、`/sendme`、`/files`、`/get`、`/find`、`/zip` |
| 月結 / 年結 | `acc month check/close`、`acc year close` |
| 銀行對數 | `acc bank import/auto-match/match/reconciliation` |
| 公司 / 客戶 / 公司號 | `/company ...`、`acc company ...`、`acc party ...` |
| 權限 / invite | `/tenant ...`、`acc user ...` |
| 提醒 / 自動出單 | `/remind ...`、`/recurring ...` |
| Backup / restore | `acc dropbox backup/restore` |
| 系統狀態 | `/status`、`acc monitor status` |

---

## 文件維護

改 command／option／path 之後，同步更新：

- `README.md`（本文件）
- `docs/COMMANDS.md`
- `docs/SPEC.md`（如架構／schema 有變）
- `docs/PROJECT_STATUS.md`
- 相關 tests

最後更新：2026-11-30
