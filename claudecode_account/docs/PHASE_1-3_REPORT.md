# 政行助手 — Phase 1–3 Report

- Date: 2026-11-23
- Scope: Phase 1 Foundation, Phase 2 Accounting Core, Phase 3 HTML→PDF
- Status: Phase 1–3 complete; Phase 4 pending
- Test company: `TEST01` / `openclaw_account`
- Accounting standard: Hong Kong SME, HKD, no VAT

---

## Executive summary

Phase 1–3 已經由零建立一個可運作嘅香港會計核心：

- 多公司 SQLite（platform DB + 每公司一個 accounting DB）
- 報價版本 `YYYYMMDDCCVV`、接受鎖定、舊版保留
- 發票 / Supplier Bill / 收據 / 付款、AR / AP
- Double-entry journal、opening balances、Cash Book、Trial Balance、Aging
- HTML → PDF（Quotation / Invoice / Receipt），中文排版、watermark、SHA-256、audit
- 完整 CLI command surface + `/review` skill
- 13 個自動測試全數通過，TypeScript typecheck clean

未完成（下一階段）：

- Dropbox API（Phase 4）
- OpenClaw + WhatsApp（Phase 5）
- OCR / one-minute receipt ingest（Phase 6）
- Credit note / month-end / P&L / balance sheet（Phase 7）

---

## Phase 1 — Foundation / Schema

### Target

建立 project skeleton、SQLite schema、migration、seed、基本 CLI，令每個 Phase 之後都可以安全加功能。

### Process

1. 用 nvm 安裝 Node 26.13.1（唔影響原有 Node 20 WhatsApp bot）。
2. 建立：
   ```
   src/
   ├── cli/index.ts
   ├── config.ts
   ├── db/{connection,migrate,seed}.ts
   ├── db/migrations/platform/001_init.sql
   ├── db/migrations/company/001_init.sql
   ├── domain/chart-of-accounts.ts
   ├── lib/{money,dates,ids,paths}.ts
   └── repositories/platform-repo.ts
   ```
3. Platform schema：users、companies、company_users、company_channels、dropbox_connections、platform_audit。
4. Company schema：accounts、parties、quote_cases、quotations、quote_items、invoices、invoice_items、bills、bill_items、payments、payment_allocations、journal_entries、journal_lines、documents、opening_balances、opening_items、month_closings、sequences、audit_log。
5. SQLite 設定：WAL、foreign_keys ON、busy_timeout 5000、synchronous FULL。
6. 金錢全部用 integer HKD cents。
7. Seed 25 個 HK SME default chart of accounts。
8. CLI：`doctor`、`init`、`migrate`、`company create/list`、`accounts list`。
9. Tests：money parsing、migration idempotency、seed、foreign keys。

### Result

- `platform/platform.db` 建立成功。
- `companies/TEST01/accounting.db` 建立成功。
- `TEST01` 公司已改名為 `openclaw_account`。
- 25 個 default accounts。
- Node 26.13.1 / SQLite 3.54.1。
- Phase 1 tests 7/7 pass。

### Verification

```bash
npm test
npm run typecheck
npm run acc -- doctor
npm run acc -- company list
npm run acc -- accounts list --company TEST01
```

---

## Phase 2 — Accounting Core + CLI

### Target

實作報價版本、發票、Supplier Bill、付款、double-entry journal、AR/AP、opening balances、基本報表。

### Process

1. 建立 services：
   ```
   audit.ts
   company-context.ts
   numbering.ts
   accounts.ts
   parties.ts
   journal.ts
   quotes.ts
   invoices.ts
   bills.ts
   payments.ts
   opening.ts
   reports.ts
   ```
2. 報價：
   - `quote_case` + versions
   - 編號 `YYYYMMDD + case(2) + version(2)`
   - 修改產生新版本；舊版 `superseded`
   - Accept 鎖定 case，儲存 accepted number
3. 發票：
   - 由 accepted quote 出 invoice
   - `INV-YYYYMMDD-##`
   - Journal Dr AR / Cr Revenue
   - Discount 按收入科目比例分配
4. Supplier Bill：
   - `BILL-YYYYMMDD-##`
   - Journal Dr Expense/Asset / Cr AP
5. 付款：
   - 收款 `RCT-YYYYMMDD-##`，付款 `PAY-YYYYMMDD-##`
   - Pending → confirm
   - Partial payment / allocation
   - Journal Dr Bank / Cr AR 或 Dr AP / Cr Bank
6. Journal：
   - 強制 Dr = Cr
   - Posted entry 不可改
   - Reversal 對沖，保留原 entry
7. Opening：
   - Account-level trial balance
   - Opening AR/AP items
   - 自動差額入 3900 Opening Balance Equity
   - 確認後 lock
8. Reports：
   - Trial Balance
   - Cash Book（running balance）
   - General Journal
   - AR / AP Aging
9. CLI commands 全部加 description；新增 `acc commands`。
10. 新增 migrations：
    - `002_payment_bank_account.sql`
    - `003_payment_number_pdf.sql`
    - Platform `002_company_bank.sql`
11. Tests：版本、accept lock、invoice、partial payment、bill、journal、opening、reversal。

### Result

- 報價 v01 → v02 → v03，accept v03 後號碼固定。
- Invoice / Bill / Receipt / Payment 全部可由 CLI 操作。
- Trial Balance 總借 = 總貸。
- Cash Book 有 running balance。
- AR/AP Aging 按 due date 分 bucket。
- Opening balances 可以 tie 去 AR/AP subledger。
- Phase 2 tests 加上 Phase 1 共 13/13 pass（Phase 3 後仍然 13/13）。

### Verification

```bash
npm run acc -- quote new ...
npm run acc -- quote revise ...
npm run acc -- quote accept ...
npm run acc -- invoice issue ...
npm run acc -- payment record ...
npm run acc -- bill create ...
npm run acc -- report trial-balance ...
npm run acc -- report cashbook ...
npm run acc -- report ar-aging ...
npm run acc -- report ap-aging ...
```

---

## Phase 3 — HTML → PDF

### Target

由 HTML template + CSS 產生 A4 PDF：

- Quotation
- Invoice
- Receipt

要求：

- 中文唔變豆腐
- 正確單號、日期、金額
- 舊 quote 有 `SUPERSEDED` watermark
- Accepted quote 有 `ACCEPTED`
- Paid invoice 有 `PAID`
- 公司 logo / BR / 地址 / 銀行資料
- 每份 PDF 有 HTML、JSON snapshot、SHA-256、audit row

### Process

1. 安裝 `playwright-core`，用系統 Chrome headless render PDF。
2. 建立：
   ```
   src/pdf/html.ts        # layout + CSS + escapeHtml
   src/pdf/render.ts      # Playwright HTML → PDF
   src/pdf/documents.ts   # quotation/invoice/receipt PDF + DB audit
   src/cli/pdf.ts         # acc pdf quote/invoice/receipt
   ```
3. PDF layout：
   - A4、16mm/14mm margin
   - PingFang TC 中文字體
   - Header：logo placeholder、公司資料、文件類型、單號、status
   - Party block + meta table
   - Line items table
   - Subtotal / discount / total
   - Notes / terms / bank details
   - Signature + footer
4. 加入公司銀行資料：
   - Platform migration `002_company_bank.sql`
   - `company bank set/show`
   - PDF 顯示 HSBC / 戶名 / 帳號 / FPS
5. 加入 receipt 編號與 PDF path：
   - Company migration `003_payment_number_pdf.sql`
   - Incoming `RCT-...`、outgoing `PAY-...`
6. PDF 生成後在同一個 transaction：
   - Insert `documents`
   - Audit `document.pdf-generated`
   - Update `quotations.pdf_path/html_path/data_hash`、`invoices.pdf_path/data_hash`、`payments.pdf_path`
7. 加入一次到位 flags：
   - `quote send --pdf`
   - `quote accept --pdf`
   - `invoice issue --pdf`
   - `payment record --receipt-pdf`
8. 加 tests：
   - 4 份 PDF 生成
   - `%PDF-` header
   - 檔案大小 > 5KB
   - SHA-256 length 64
   - `documents` 4 rows
   - quotation/invoice/payment PDF path 入 DB
   - Chinese / watermark HTML checks

### Result

- Quotation PDF、Invoice PDF、Receipt PDF 全部生成成功。
- Sample PDFs：
  - `samples/phase3/quote-accepted.pdf`
  - `samples/phase3/invoice.pdf`
  - `samples/phase3/receipt.pdf`
- 視覺檢查：
  - 中文正常
  - 金額 HK$ 格式正確
  - Accepted / Paid watermark 正常
  - Bank details 正常
  - Receipt 顯示 `RCT-20201125-01`
- Tests：13/13 pass。
- Typecheck：clean。

### Verification

```bash
npm test
npm run typecheck
npm run acc -- pdf quote --company TEST01 --number 202011230102
npm run acc -- pdf invoice --company TEST01 --number INV-20201124-01
npm run acc -- pdf receipt --company TEST01 --id <payment-id>
```

---

## 3 Reviews

詳情見 `docs/REVIEW.md`。

### Review 1 — Command surface

修正：

- 所有 command 補 description
- `company bank set` nesting bug
- 加 `journal reverse`
- 加 `payment show`
- 加 `acc pdf ...`
- 加 `--pdf` / `--receipt-pdf`
- 加 `acc commands` + `docs/COMMANDS.md` + `/review` skill

### Review 2 — One-minute closing workflow

- End-to-end 暫時未 testable（Phase 4 Dropbox / Phase 6 OCR 未做）。
- 換角度：定義 `acc receipt ingest` contract、timing budget、failure handling。
- 文件：`docs/WORKFLOW_1MIN.md`
- 系統時間目標 <15s；用戶總時間 <60s；一個 confirmation。

### Review 3 — Security / data integrity

修正：

- PDF documents + audit + entity update 包 `withTransaction`
- HTML escaping 全檢查
- SQL parameterization 全檢查
- Path traversal / company code validation
- Payment number unique index
- Journal reversal regression test
- 視覺檢查 PDF（Quick Look fallback）

---

## Test & verification summary

| Check | Result |
|---|---|
| `npm test` | 13 tests, 13 pass |
| `npm run typecheck` | clean |
| `acc commands` | all commands have descriptions |
| CLI quote → invoice → payment → PDF | pass |
| PDF visual check | pass |
| SQLite per-company DB | pass |
| Audit log | pass |

---

## Artifacts

| Path | Purpose |
|---|---|
| `docs/SPEC.md` | Full system spec |
| `docs/COMMANDS.md` | Command list + examples |
| `docs/REVIEW.md` | 3-review log |
| `docs/WORKFLOW_1MIN.md` | One-minute receipt workflow design |
| `docs/PHASE_1-6_PLAN.md` | Phase plan |
| `samples/phase3/*.pdf` | Visual samples |
| `src/pdf/*` | PDF layout + renderer |
| `src/services/*` | Accounting core |
| `src/cli/phase2.ts` | Accounting CLI |
| `src/cli/pdf.ts` | PDF CLI |
| `.claude/skills/review/SKILL.md` | `/review` skill |

---

## Known gaps

| Gap | Phase |
|---|---|
| Dropbox API upload / OAuth | Phase 4 |
| OpenClaw skill + WhatsApp multi-account | Phase 5 |
| OCR `receipt ingest` one-step | Phase 6 |
| JSON output / local HTTP API for OpenClaw | Phase 5 |
| Credit notes / invoice void | Phase 7 |
| Month-end close / P&L / balance sheet | Phase 7 |
| Bank statement CSV import | Phase 7 |
| Real company logo | later |

---

## Model readiness

Both models are installed and load-tested.

| Model | Size | Load test |
|---|---:|---|
| `qwen3-vl:8b-instruct` | 6.2 GB | ✅ read the Meta login screenshot correctly |
| `gpt-oss:120b` | 65 GB | ✅ replied `GPT_OSS_OK` |

OpenClaw is configured with:

- Primary: `ollama/gpt-oss:120b`
- Image: `ollama/qwen3-vl:8b-instruct`

Real agent test through OpenClaw:

```
acc company list → TEST01 openclaw_account active
```

**Model load success confirmed.**

---

## Next: Phase 4 — Dropbox API

Scope:

- Dropbox OAuth (test app + sandbox folder)
- Upload original receipts / PDFs
- Move inbox → company folder
- Content-hash dedupe
- Daily SQLite backup upload
- Retry / conflict handling
- `.env` configuration for `DROPBOX_APP_KEY` / `DROPBOX_APP_SECRET`

Phase 4 will connect to the one-minute receipt workflow:

```
photo → OCR (Phase 6) → SQLite pending payment → Dropbox (Phase 4) → confirm → journal + receipt PDF
```
