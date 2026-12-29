# 政行助手 — Phase 1–5 Consolidated Report

- Date: 2026-11-23
- Test company: `TEST01` / `openclaw_account`
- Accounting standard: Hong Kong SME, HKD, no VAT
- Current status: **Phase 1–5 complete; Phase 6 pending**

---

## Overall status

| Phase | Scope | Status |
|---|---|---|
| 1 | Foundation / SQLite schema / CLI skeleton | ✅ Complete |
| 2 | Accounting core: quotes, invoices, bills, payments, journal, AR/AP | ✅ Complete |
| 3 | HTML → PDF (quotation / invoice / receipt) | ✅ Complete |
| 4 | Dropbox API: sync, backup, restore | ✅ Complete |
| 5 | OpenClaw + WhatsApp agent | ✅ Complete — linked, paired, end-to-end verified |

Project tests: **22/22 pass**
TypeScript: **clean**
OpenClaw security audit: **0 critical · 3 accepted warnings**

---

## Phase 1 — Foundation / SQLite Schema

### 做過乜

- 用 nvm 安裝 **Node 26.13.1**（唔影響原有 Node 20 WhatsApp bot）。
- 建立 project skeleton：
  ```
  src/cli, src/config.ts, src/db, src/domain, src/lib, src/repositories, tests
  ```
- 建立 **platform.db**：
  - users, companies, company_users, company_channels,
    dropbox_connections, platform_audit
- 建立 **每公司一個 accounting.db**：
  - accounts, parties, quote_cases, quotations, quote_items,
    invoices, invoice_items, bills, bill_items, payments,
    payment_allocations, journal_entries, journal_lines,
    documents, opening_balances, opening_items, month_closings,
    sequences, audit_log
- SQLite 設定：WAL、foreign_keys ON、busy_timeout 5000、synchronous FULL。
- 金錢全部用 **integer HKD cents**。
- Seed 25 個 HK SME default chart of accounts。
- 建立 `TEST01` 公司，之後改名為 `openclaw_account`。
- CLI 骨架：
  ```
  acc doctor / init / migrate / company create/list / accounts list
  ```

### 需要乜

- Node 24.16+ / 26.1+（最終用 Node 26.13.1）。
- 決定：SQLite **每公司一個 DB**（platform.db + companies/<code>/accounting.db）。
- Test company：`TEST01`。
- 公司名：`openclaw_account`。
- 25 個 default accounts（HK SME chart）。

### 成功條件 / 結果

| 成功條件 | 結果 |
|---|---|
| `acc doctor` 正常 | ✅ Node 26.13.1 / SQLite 3.54.1 |
| `platform.db` 建立 | ✅ |
| `companies/TEST01/accounting.db` 建立 | ✅ |
| Schema 符合 SPEC | ✅ |
| Migration idempotent | ✅ |
| 25 個 accounts | ✅ |
| Tests pass | ✅ 當時 7/7 |

Evidence：`npm test`、`acc doctor`、`acc company list`。

---

## Phase 2 — Accounting Core

### 做過乜

- 建立 services：
  ```
  audit, company-context, numbering, accounts, parties,
  journal, quotes, invoices, bills, payments, opening, reports
  ```
- 報價：
  - 編號 `YYYYMMDD + case(2) + version(2)`，例：`202011230103`
  - v01 → v02 → v03，舊版保留並標記 `superseded`
  - Accept v03 鎖定 case，儲存 `accepted_number`
- 發票：
  - 由 accepted quote 出 invoice
  - `INV-YYYYMMDD-##`
  - Journal Dr AR / Cr Revenue
  - Discount 按收入科目比例分配
- Supplier Bill（AP）：
  - `BILL-YYYYMMDD-##`
  - Journal Dr Expense/Asset / Cr AP
- 收款 / 付款：
  - 收款 `RCT-YYYYMMDD-##`
  - 付款 `PAY-YYYYMMDD-##`
  - Pending → confirm
  - Partial payment / allocation
  - Journal Dr Bank / Cr AR 或 Dr AP / Cr Bank
- Journal：
  - 強制 Dr = Cr
  - Posted entry 不可改
  - Reversal 對沖，保留原 entry
- Opening balances：
  - Account-level trial balance
  - Opening AR/AP items
  - 自動差額入 3900 Opening Balance Equity
  - Confirm 後 lock
- Reports：
  - Trial Balance、Cash Book、General Journal、AR/AP Aging
- CLI commands：quote / invoice / bill / payment / journal / opening / report。
- Migrations：
  - `002_payment_bank_account.sql`
  - `003_payment_number_pdf.sql`
  - Platform `002_company_bank.sql`

### 需要乜

- 報價編號方案 **A**（12 位：date + case + version）。
- 版本日期用**第一版日期**。
- 同一公司每日 case sequence 由 `01` 開始。
- HKD、HK 冇 VAT。
- 5 類會計：收入 / 支出 / 資本 / 資產 / 負債。
- AR / AP、partial payment、opening balances。
- 公司銀行資料（Phase 3 PDF 用）。
- 你嘅角色決定：platform_admin / company_admin / accountant / viewer。

### 成功條件 / 結果

| 成功條件 | 結果 |
|---|---|
| Quote v01 → v03 + accept | ✅ `202011230101` → `202011230102` → `202011230103` |
| 舊版本 superseded | ✅ |
| Invoice + AR journal | ✅ `INV-20201124-01` |
| Partial payment | ✅ |
| Supplier bill + AP journal | ✅ `BILL-20261123-01` |
| Journal Dr = Cr enforcement | ✅ |
| Opening balances + AR/AP tie-out | ✅ |
| Trial Balance 平衡 | ✅ |
| Cash Book running balance | ✅ |
| AR/AP Aging | ✅ |
| Tests | ✅ 當時 13/13；現時 total 22/22 |

---

## Phase 3 — HTML → PDF

### 做過乜

- 安裝 `playwright-core`，用系統 Chrome headless 出 PDF。
- 建立：
  ```
  src/pdf/html.ts       # layout + CSS + escapeHtml
  src/pdf/render.ts     # HTML → PDF
  src/pdf/documents.ts  # quotation / invoice / receipt PDF + DB audit
  src/cli/pdf.ts        # acc pdf ...
  ```
- Templates：
  - Quotation
  - Invoice
  - Receipt
- PDF 設計：
  - A4、PingFang TC 中文字體
  - 公司 logo placeholder、BR、地址、電話、email
  - 客戶 / 供應商資料
  - Line items、subtotal、discount、total
  - 銀行資料、FPS、付款條款、簽名位
  - `SUPERSEDED` / `ACCEPTED` / `PAID` watermark
- 每份 PDF 同時儲存：
  - `.pdf`
  - `.html`
  - `.json`
  - SHA-256
- DB：
  - `documents` audit row
  - `quotations.pdf_path/html_path/data_hash`
  - `invoices.pdf_path/data_hash`
  - `payments.number` + `payments.pdf_path`
- CLI：
  ```
  acc pdf quote / invoice / receipt
  acc quote accept --pdf
  acc invoice issue --pdf
  acc payment record --receipt-pdf
  ```
- 3 次 review：
  1. Command surface
  2. One-minute closing workflow
  3. Security / data integrity

### 需要乜

- Playwright + Chrome。
- 公司銀行資料（company bank set）。
- Receipt 編號（`RCT-...`）。
- PDF 版面偏好；logo 暫時 placeholder。
- 3 次 review（已做，詳情見 `docs/REVIEW.md`）。

### 成功條件 / 結果

| 成功條件 | 結果 |
|---|---|
| Quotation PDF | ✅ `samples/phase3/quote-accepted.pdf` |
| Invoice PDF | ✅ `samples/phase3/invoice.pdf` |
| Receipt PDF | ✅ `samples/phase3/receipt.pdf` |
| 中文正常 | ✅ PingFang TC |
| 金額 / 單號 / 日期正確 | ✅ |
| Watermark | ✅ SUPERSEDED / ACCEPTED / PAID |
| Bank details | ✅ HSBC / 戶名 / 帳號 / FPS |
| PDF hash + audit | ✅ |
| Tests | ✅ total 22/22 |
| Typecheck | ✅ clean |

Sample 已用 Quick Look 視覺檢查。

---

## Phase 4 — Dropbox API

### 做過乜

- 診斷 credential：
  - `DROPBOX_APP_KEY`（64 hex）❌ 唔係 App key
  - `DROPBOX_APP_SECRET`（40 hex）❌ 唔匹配
  - `DROPBOX_CLIENT_ID`（15 字）✅ 真正 App key / client ID
  - `DROPBOX_REFRESH_TOKEN`（64 字）✅ 真正 refresh token
- 實測：
  - 加 secret → `400 invalid_client`
  - 唔加 secret（PKCE public client）→ `200` 成功
- 改 code 優先使用 `DROPBOX_CLIENT_ID + DROPBOX_REFRESH_TOKEN`。
- 建立：
  ```
  src/dropbox/config.ts      # credential precedence
  src/dropbox/client.ts      # upload/move/list/delete/download/retry
  src/dropbox/connection.ts  # per-company encrypted connection
  src/dropbox/oauth.ts       # PKCE OAuth + refresh-token import
  src/dropbox/paths.ts       # path safety
  src/dropbox/sync.ts        # PDF sync, backup, restore
  src/cli/dropbox.ts         # acc dropbox ...
  src/lib/crypto.ts          # AES-256-GCM
  src/lib/env-file.ts        # .env upsert, 0600
  ```
- 功能：
  - Dropbox connect（有 refresh token 就直接 import，唔開 browser）
  - Status / verify
  - Test upload + delete
  - Upload / list / move
  - Sync generated PDFs
  - Encrypted SQLite backup → Dropbox + local
  - List backups
  - Restore + decrypt + SQLite `integrity_check`
- 安全：
  - Refresh token AES-256-GCM 加密存 DB
  - `LOBSTER_SECRET_KEY` 自動生成在 `.env`（0600）
  - Path traversal 防護
  - 429/5xx retry
  - Token 永不 print

### 需要乜

- Dropbox API app（已 connect：Tech Inno `<info@example.com>`）。
- `DROPBOX_CLIENT_ID` + `DROPBOX_REFRESH_TOKEN`。
- Redirect URI（OAuth 用）：`http://127.0.0.1:53682/dropbox/callback`。
- App Folder 模式：`DROPBOX_TEST_ROOT=/`。
- `LOBSTER_SECRET_KEY`（自動生成）。
- `.env` 權限 600。

### 成功條件 / 結果

| 成功條件 | 結果 |
|---|---|
| Dropbox connection active | ✅ |
| Status verify | ✅ |
| Upload/delete test | ✅ |
| Sync 3 PDFs | ✅ quotation / invoice / receipt |
| DB `dropbox_path` / `dropbox_rev` | ✅ 3 rows |
| Encrypted backup | ✅ 299,041 bytes |
| Local backup copy | ✅ `companies/TEST01/backups/` |
| Restore + decrypt | ✅ `/tmp/lobster-restored.db` |
| `integrity_check` | ✅ `ok` |
| Upload + move | ✅ |
| Tests | ✅ 22/22 |
| Typecheck | ✅ clean |

Real evidence 詳見 `docs/PHASE_4_REPORT.md`。

---

## Phase 5 — OpenClaw + WhatsApp

### 做過乜

- 安裝 **OpenClaw 2026.11.7** 在 `~/.openclaw`（private Node 24.22.1）。
- Gateway：
  - LaunchAgent installed
  - Bind **loopback** `127.0.0.1:18789`
  - Running
- Agent：
  - `test01`
  - Workspace `~/.openclaw/workspace-test01`
  - Accounting skill `accounting` → **ready**
- Models：
  - `gpt-oss:120b`（65GB）→ load test `GPT_OSS_OK`
  - `qwen3-vl:8b-instruct`（6.2GB）→ 讀圖成功
  - OpenClaw primary：`ollama/gpt-oss:120b`
  - OpenClaw image：`ollama/qwen3-vl:8b-instruct`
- `acc` wrapper：
  - `$HOME/openclaw-accounting/bin/acc`
  - 用 Node 26 + project `.env`
- Agent 實測（read-only）：
  ```
  acc company list → TEST01 openclaw_account active
  ```
  - qwen3:32b ✅
  - gpt-oss:120b ✅
- WhatsApp：
  - Plugin `whatsapp` installed
  - Account `test01` / `Lobster Accounting`
  - DM policy `pairing`
  - Group policy `allowlist`
  - Binding：`whatsapp accountId=test01 → agentId=test01`
  - Company mapping：`TEST01 → whatsapp:test01 → +15550009005`
- Security：
  - `tools.profile = minimal`
  - allow `exec`, `read`, `ask_user`
  - deny `group:web`, `browser`, `group:plugins`
  - `tools.elevated.enabled = false`
  - `plugins.allow = ["whatsapp"]`
  - `chmod 700 ~/.openclaw/credentials`
  - Audit：**0 critical**，3 accepted warnings

### 需要乜

- OpenClaw 安裝 + Gateway。
- Ollama local models。
- Accounting skill + `acc` wrapper。
- WhatsApp plugin + account `test01`。
- Binding + company mapping。
- **一個 active WhatsApp account** 去掃 QR：
  - Option A：重新註冊 +15550009005 在 WhatsApp Business app，保持 active。
  - Option B（建議）：用另一個 active 測試號碼，6543 2111 留返做正式 Cloud API。
- QR scan + DM pairing approval。

### 成功條件 / 結果

| 成功條件 | 結果 |
|---|---|
| OpenClaw installed | ✅ |
| Gateway loopback running | ✅ |
| Agent `test01` created | ✅ |
| Accounting skill ready | ✅ |
| gpt-oss load test | ✅ `GPT_OSS_OK` |
| qwen3-vl load test | ✅ 讀圖成功 |
| Agent can run `acc` | ✅ both qwen3:32b and gpt-oss:120b |
| WhatsApp account configured | ✅ |
| WhatsApp account linked | ✅ **+15550009010** |
| Pairing approved | ✅ `+852 9876 ****` |
| WhatsApp end-to-end test | ✅ replied `TEST01 openclaw_account active` |
| Security audit 0 critical | ✅ |

### 完成證據

Chosen option: **B — separate active test number**, leaving +15550009005 for
the official Cloud API later.

```
WhatsApp test01 (Lobster Accounting):
enabled, configured, linked, running, connected, health:healthy

in:1m ago, out:1m ago, transport:1m ago
```

End-to-end:

```
User (personal WhatsApp): list companies
Bot reply: TEST01  openclaw_account  active  FY start month 1
```

The bot used the `accounting` skill and ran `acc company list` through the
wrapper.

Phase 5 詳情：`docs/PHASE_5_REPORT.md`

---

## Cross-phase success summary

| 你要嘅效果 | 現狀 |
|---|---|
| 多公司 SQLite，每公司獨立 DB | ✅ |
| 報價版本 + accepted number | ✅ |
| 發票 / 收據 / Bill | ✅ |
| AR / AP + partial payment | ✅ |
| Double-entry journal + opening | ✅ |
| Cash Book / Trial Balance / Aging | ✅ |
| HTML → PDF，中文正常 | ✅ |
| PDF / backup 上 Dropbox | ✅ |
| Dropbox restore + integrity check | ✅ |
| gpt-oss:120b local inference | ✅ |
| qwen3-vl 睇圖 | ✅ |
| OpenClaw agent + accounting skill | ✅ |
| WhatsApp 一問一答 | ✅ linked + paired + end-to-end verified |
| 1 分鐘 upload 相 → SQLite + Dropbox + record | ❌ Phase 6（OCR）未做 |

---

## Artifacts

| Path | Purpose |
|---|---|
| `docs/SPEC.md` | 完整 spec |
| `docs/COMMANDS.md` | 所有 CLI commands + examples |
| `docs/REVIEW.md` | 3 次 review log |
| `docs/WORKFLOW_1MIN.md` | 1 分鐘收據流程設計 |
| `docs/PHASE_1-3_REPORT.md` | Phase 1–3 詳細報告 |
| `docs/PHASE_4_REPORT.md` | Phase 4 Dropbox 報告 |
| `docs/PHASE_5_REPORT.md` | Phase 5 OpenClaw/WhatsApp 報告 |
| `samples/phase3/*.pdf` | Quotation / Invoice / Receipt samples |
| `bin/acc` | OpenClaw 用嘅 deterministic CLI wrapper |
| `.claude/skills/review/SKILL.md` | `/review` skill |

---

## Known gaps

| Gap | Phase |
|---|---|
| OCR `acc receipt ingest` | Phase 6 |
| 1-minute photo → SQLite + Dropbox + record | Phase 6 |
| JSON output / local HTTP API for OpenClaw | Phase 5/6 |
| Credit notes / invoice void | Phase 7 |
| Month-end close / P&L / balance sheet | Phase 7 |
| Bank statement CSV import | Phase 7 |
| Real company logo | later |
