# 政行助手 — Phase 8 Track A Plan（會計收尾）

- Date: 2026-11-24
- Status: **Planned — not started**
- Decision: Phase 8 行 **Track A（Accounting completion）**；Track B（production / multi-tenant）暫緩
- Baseline: Phase 1–7 complete；43/43 tests pass；typecheck clean
- Rule: 每個 milestone 完成後跑 tests + demo，等 owner approval 才入下一個 milestone

---

## 1. Goal

令盤數可以由「測試公司」升級到「真實公司可以年結、審計、對銀行」：

1. Supplier bill PDF（補齊 SPEC 文件輸出）
2. Credit note 完整生命週期：void + application / offset to future invoices
3. Year-end closing + retained earnings rollover
4. Month-end close + bank reconciliation 整合
5. Bank-specific CSV adapters + fuzzy matching
6. Real company opening balances / CSV import
7. Audit / reporting 收尾：audit export、comparative P&L / BS、month-end checklist

## 2. Non-goals（今次唔做）

- Roles / permissions enforcement（Track B）
- Multi-tenant onboarding、per-company WhatsApp / Dropbox（Track B）
- Official WhatsApp Cloud API（Track B）
- Production hosting / uptime / monitoring（Track B）
- Payroll / MPF、VAT、multi-currency、statutory filing（SPEC v1 out of scope）
- Web dashboard / HTTP API（optional productization）
- Paid invoice/bill 直接 void（保持 design：用 credit note / adjustment）

---

## 3. Workstreams

### A1 — Supplier Bill PDF

**Goal:** 補齊 SPEC 要求的 supplier bill PDF，跟現有 invoice/receipt 一樣有 HTML/JSON snapshot、SHA-256、documents row、Dropbox sync。

**Changes**

- `src/pdf/documents.ts`：
  - 新增 `renderBillPdf(context, billNumber, outputPath?)`。
  - Reuse `PdfDocument` / `renderDocumentHtml`。
  - 標題 `Supplier Bill`；party label `供應商 / Supplier`。
  - Meta：bill date、due date、supplier ref、currency。
  - Watermark：`PAID`（paid）、`VOID`（void）。
  - Filename：`<CODE>_<BILL-NUMBER>_<SupplierName>`（SPEC §6.3）。
- `writeArtifact()`：
  - 新增 `entityType === 'bill'` branch，更新 `bills.pdf_path` / `bills.data_hash`。
- `src/cli/pdf.ts`：
  - 新增 `acc pdf bill --company <CODE> --number BILL-YYYYMMDD-## [--out path]`。
- `src/services/bills.ts` / `getBillByNumber`：不改邏輯；只讀。
- `docs/COMMANDS.md`：新增 `acc pdf bill`。

**Acceptance**

- [ ] `acc pdf bill` 產生 PDF + `.html` + `.json`。
- [ ] 中文 supplier name / 中文 description 正常，無 tofu。
- [ ] `documents` row 有 SHA-256；`bills.pdf_path` / `data_hash` 已更新。
- [ ] `acc dropbox sync` 會上傳 bill PDF 到 `bills/<BILL>/`。
- [ ] Paid bill 有 `PAID` watermark；void bill 有 `VOID` watermark。
- [ ] 重新產生同一個 bill PDF 不會覆蓋 Dropbox 原檔（跟現有 policy）。

**Tests**

- Bill PDF exists、size > 0、SHA-256 正確。
- PDF text extraction / visual check：supplier、BILL number、supplier ref、total。
- Watermark present for paid/void.
- Documents row + audit log。
- Dropbox sync path correct（可用 fake client / live test）。

**Size:** S（0.5–1 day）

---

### A2 — Credit Note Lifecycle（void + application）

**Goal:** Credit note 可以 void；可以唔即時沖銷、留作 customer credit，之後 apply 去未來 invoice；AR aging 反映未應用 credit。

#### A2.1 Schema（migration 006）

```sql
ALTER TABLE credit_notes ADD COLUMN applied_cents INTEGER NOT NULL DEFAULT 0;
ALTER TABLE credit_notes ADD COLUMN void_reason TEXT;
ALTER TABLE credit_notes ADD COLUMN voided_at TEXT;
ALTER TABLE credit_notes ADD COLUMN voided_by TEXT;

CREATE TABLE IF NOT EXISTS credit_note_applications (
  id TEXT PRIMARY KEY,
  credit_note_id TEXT NOT NULL REFERENCES credit_notes(id) ON DELETE CASCADE,
  invoice_id TEXT NOT NULL REFERENCES invoices(id),
  amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
  applied_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_cn_applications_cn
  ON credit_note_applications(credit_note_id);
CREATE INDEX IF NOT EXISTS idx_cn_applications_invoice
  ON credit_note_applications(invoice_id);
```

Backfill existing CNs：

- `applied_cents = total_cents`（現有 CN 全部即時沖銷原 invoice）。
- 為每張現有 CN 寫一 row `credit_note_applications`，指向原本 `invoice_id`。
- `invoices.credited_cents` 保持不變（已反映）。

#### A2.2 Issue changes

- `issueCreditNote` 加 `applyImmediately?: boolean`（default `true`，保持 backward compatible）。
- Default：同現在一樣，CN 即時沖銷原 invoice，`applied_cents = total_cents`。
- `--no-apply`：CN 只係 customer credit，`applied_cents = 0`，**不**更新 `invoices.credited_cents`；journal 仍然 Dr revenue / Cr AR。
- `credit_notes.invoice_id` 保留為「原本針對嘅 invoice」reference；application 可以去其他 invoice。

#### A2.3 Apply / unapply

- `applyCreditNote(db, { creditNoteNumber, invoiceNumber, amountCents?, actorUserId })`：
  - CN status 必須 `issued`。
  - `unapplied = total_cents - applied_cents`；amount default = min(unapplied, invoice open balance)。
  - Invoice 必須 `issued` / `partial`，同一個 party，balance > 0。
  - 更新 `credit_notes.applied_cents` + 寫 `credit_note_applications` + 更新 `invoices.credited_cents`。
  - **不**再 post journal（application 係 AR subledger reclassification；CN 開立時已 Dr revenue / Cr AR）。
  - Audit：`credit_note.apply`。
- `unapplyCreditNote(db, { creditNoteApplicationId, actorUserId })`：
  - Invoice 必須未 paid / 未 void；否則 block。
  - 反向更新 `applied_cents`、`invoices.credited_cents`，刪除 / 標記 application row（建議保留 row + `reversed_at`，方便 audit）。
  - Audit：`credit_note.unapply`。
- CLI：
  - `acc credit-note apply --company <CODE> --number CN-... --invoice INV-... [--amount 100]`
  - `acc credit-note unapply --company <CODE> --number CN-... --invoice INV-... [--amount]`（或 `--application <id>`）
  - `acc credit-note list --unapplied`
  - `acc credit-note show` include applications。

#### A2.4 Void

- `voidCreditNote(db, { number, reason, actorUserId })`：
  - 只限 `status='issued'`。
  - `applied_cents > 0` → block，要求先 unapply（避免靜默改變 invoice balance）。
  - Post reversing journal：Dr AR / Cr revenue（按 CN items 反向）。
  - `status='void'`、寫 `void_reason` / `voided_at` / `voided_by`。
  - Audit：`credit_note.void`。
- CLI：`acc credit-note void --company <CODE> --number CN-... --reason "..."`。
- Regenerate PDF 時可加 `VOID` watermark（optional；跟 invoice void 一致）。

#### A2.5 AR aging / reporting

- `arAging` 加入未應用 CN credits：
  - 回傳 `credits: Array<{ partyName, creditNoteNumber, issueDate, amountCents }>`。
  - Total AR = invoice balances − unapplied credits（清楚分開顯示）。
- `credit-note list --unapplied` 可以直接列出。
- 不要在 GL 層再 post 一次；CN 開立時已經 Dr revenue / Cr AR。

**Acceptance**

- [ ] 現有 CN behavior 不變（default apply immediately）。
- [ ] `--no-apply` CN 不影響原 invoice `credited_cents`，但 AR 有 credit balance。
- [ ] Apply 去未來 invoice 正確減少 invoice balance；CN `applied_cents` 正確。
- [ ] Over-apply、wrong party、paid/void invoice 全部 block。
- [ ] Unapply 正確反轉；paid/void invoice block。
- [ ] Void 只限未 applied CN；已 applied 要先 unapply。
- [ ] Void 反向 journal 正確；AR 回到 CN 開立前水平。
- [ ] AR aging 顯示未應用 credits，total 跟 GL 1100 tie-out。
- [ ] 所有 state change 有 audit log。

**Tests**

- Issue default / `--no-apply`。
- Apply full / partial / multiple invoices。
- Unapply。
- Void applied → error；void after unapply → success + reversing journal。
- AR aging credits + GL tie-out。
- Migration backfill（seed 一張舊式 CN）。

**Size:** M（1.5–2.5 days）

---

### A3 — Year-End Closing + Retained Earnings

**Goal:** 可以正式關閉 fiscal year，將 P&L 轉入 Retained Earnings（3100），鎖定已關年度，下一年 P&L 由零開始。

#### A3.1 Schema（migration 007）

```sql
CREATE TABLE IF NOT EXISTS fiscal_year_closings (
  fiscal_year INTEGER PRIMARY KEY,
  start_date TEXT NOT NULL,
  end_date TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('closed')),
  net_income_cents INTEGER NOT NULL,
  closing_entry_id TEXT NOT NULL REFERENCES journal_entries(id),
  closed_at TEXT NOT NULL,
  closed_by TEXT
);
```

- `fiscal_year` = fiscal year start 嘅 calendar year（例：FY2026-04 → 2027-03，`fiscal_year=2026`）。
- 不改 `month_closings`；year close 要求所有月份已 close。

#### A3.2 Date helpers

- `fiscalYearRange(year, startMonth)`：
  - `start = YYYY-MM-01`
  - `endExclusive = (year+1)-MM-01`
  - `end = addDays(endExclusive, -1)`
- 加 unit tests（Jan / Apr start、leap year）。

#### A3.3 Close logic

`closeFiscalYear(db, { year, fiscalYearStartMonth, actorUserId })`：

1. 如果已 closed → idempotent return。
2. 檢查 fiscal year 內所有 `YYYY-MM` 都已 `month_closings.status='closed'`；否則 error list open months。
3. `trialBalance(db, endDate)` 必須 balanced。
4. 無 draft journal entries in range。
5. 用 `profitAndLoss(db, { from: start, to: end })` 計 net income（exclude `year_close` entries）。
6. Post closing journal **dated 下一個 fiscal year 第一日**：
   - 每個 income account 有 credit balance → debit 該 account。
   - 每個 expense account 有 debit balance → credit 該 account。
   - 淨額 → 3100 Retained Earnings（profit: credit；loss: debit）。
   - `source_type='year_close'`, `source_id = year`。
7. 寫 `fiscal_year_closings` row；audit `year.close`。
8. `insertJournalEntry` 加 fiscal year lock：
   - 如果 entry date 在已 closed fiscal year 內 → block。
   - 例外：`source_type='year_close'` 的 closing entry（dated next FY，所以通常唔會撞）。
9. `profitAndLoss` 加 `je.source_type <> 'year_close'`，避免 closing entry 影響 P&L 報告。
10. Balance Sheet 照樣包含 closing entry（P&L 歸零、retained earnings 增加）。

#### A3.4 CLI

```text
acc year close --company <CODE> --year 2026
acc year list --company <CODE>
acc year show --company <CODE> --year 2026
```

- `--bank-accounts` 不需要；year close 只做 P&L rollover。
- 不提供 reopen；如需更正，喺下一年開 adjustment journal（audit 原則）。

**Acceptance**

- [ ] FY profit / loss 正確轉入 3100。
- [ ] Closing 後 P&L accounts 在下一年 beginning 為零。
- [ ] 已關年度唔可以再 post（任何 command）。
- [ ] 未 close 所有月份 → 明確 error 列出未關月份。
- [ ] 重跑 `year close` idempotent。
- [ ] P&L report 唔會被 closing entry 扭曲。
- [ ] Balance Sheet 仍然 balanced；retained earnings 正確。
- [ ] Non-Jan fiscal year start 正確。
- [ ] Audit log。

**Tests**

- Profit close、loss close、zero net close。
- Non-Jan FY（e.g. Apr–Mar）。
- Closed-year posting blocked。
- P&L before/after close unchanged；next-year P&L excludes closing。
- Balance sheet balanced。
- Idempotency。

**Size:** M（1.5–2.5 days）

---

### A4 — Bank Adapters + Fuzzy Matching

**Goal:** 支援 HSBC / Hang Seng 等常見 CSV，減少人手改 column；auto-match 支援日期容差 / reference，而不是只做 exact date + amount。

#### A4.1 Adapter layer

- 新 `src/services/bank-adapters.ts`：
  - `STANDARD`：date / description / amount 或 debit-credit / reference。
  - `HSBC`、`HANG_SENG`：built-in header aliases（按實際 sample 調整）。
  - `detectAdapter(headers)`：auto-detect；detect 唔到就用 standard。
  - `mapRow(adapter, row)` → `{ txnDate, description, amountCents, reference }`。
- CLI：
  - `acc bank import --company <CODE> --file statement.csv [--account 1010] [--adapter standard|hsbc|hang-seng] [--mapping mapping.json]`
  - `acc bank adapters list`
- Mapping JSON format（用嚟支援未內建銀行）：
  ```json
  {
    "name": "my-bank",
    "date": ["Transaction Date"],
    "description": ["Details"],
    "amount": ["Amount"],
    "reference": ["Reference"]
  }
  ```
  或 debit/credit：
  ```json
  { "date": ["Date"], "description": ["Description"], "debit": ["Withdrawal"], "credit": ["Deposit"] }
  ```
- 不改 schema；audit log 記錄 adapter / mapping name、imported / skipped / errors。

#### A4.2 Fuzzy auto-match

- `autoMatchBankTransactions` 加 options：
  - `toleranceDays`（default 0，建議 real use 2）
  - `amountToleranceCents`（default 0）
  - `matchByReference`（default true）
- Candidate selection：
  - Journal entries touching bank account。
  - Date within ±toleranceDays。
  - Net amount == txn amount（或 within amount tolerance）。
  - Strong match：reference / description contains journal source doc number（RCT / PAY / INV / BILL / CN）或 party name。
  - 只有 **唯一** candidate 才 auto-match；多過一個就留 unmatched。
- CLI：
  - `acc bank auto-match --company <CODE> --account 1010 --month YYYY-MM [--tolerance-days 2] [--dry-run]`
- `--dry-run` 只列出會 match 嘅結果，不寫 DB。

#### A4.3 Reconciliation gate

- `closeMonth` 加 options：
  - `requireBankRecon?: boolean`（default false，保持 backward compatible）
  - `bankAccounts?: string[]`（default `['1010']`）
  - `allowUnreconciled?: boolean`（owner override；audit log）
- `monthCheck(db, { yearMonth, bankAccounts })`：
  - ledger balanced
  - draft entries count
  - 每個 bank account 的 `reconcileBank` result（difference、unmatchedCount）
  - `ok` boolean
- CLI：
  - `acc month check --company <CODE> --month YYYY-MM [--bank-account 1010]`
  - `acc month close ... [--require-bank-recon] [--allow-unreconciled]`
- 建議 real company close 用 `--require-bank-recon`；未匯入 bank statement 時，checklist 顯示 warning，唔會靜默通過。

**Acceptance**

- [ ] Standard / HSBC / Hang Seng CSV 正確 parse。
- [ ] Custom mapping JSON 正確 parse。
- [ ] Dedupe 仍然有效。
- [ ] Fuzzy match 只在唯一 candidate 時 auto-match；不會亂 match。
- [ ] `--dry-run` 不寫 DB。
- [ ] `month check` 清楚顯示 ledger / drafts / bank recon。
- [ ] `month close --require-bank-recon` 未對數會 block；`--allow-unreconciled` 可 override 並寫 audit。
- [ ] Existing bank tests 不 regression。

**Tests**

- Synthetic CSV per adapter。
- Mapping JSON。
- Fuzzy match: date ±1/2 days、reference match、multiple candidates → no match。
- `--dry-run` no writes。
- Month close gate pass / block / override。
- Audit log。

**Size:** M（1.5–2.5 days）

---

### A5 — Month-End Checklist（整合 A4）

**Goal:** 一個 `month check` 睇齊 close 前要處理嘅嘢；`month close` 可以引用同一個 checklist。

**Changes**

- `monthCheck` service（見 A4.3）。
- `acc month check` output：
  ```
  Month 2026-11
  - Ledger balanced: YES
  - Draft entries: 0
  - Bank 1010: ledger 12,345.00 / statement 12,345.00 / difference 0.00 / unmatched 0
  - Close ready: YES
  ```
- `month close` 預設仍然只做 ledger + draft；`--require-bank-recon` 才將 bank 納入 block 條件。
- 可選：`acc month close --check-only`（等於 `month check`），方便自動化。

**Acceptance**

- [ ] checklist 同 close 使用同一套 validation。
- [ ] 清楚顯示邊一項未 ready。
- [ ] `--require-bank-recon` 行為同 A4 一致。

**Size:** S（0.5–1 day；同 A4 一齊做）

---

### A6 — Real Company Opening Balances / CSV Import

**Goal:** 真實公司可以由 Excel / CSV 匯入 opening trial balance + opening AR/AP，唔需要逐句 CLI。

#### A6.1 CSV format

`acc opening import --company <CODE> --year 2027 --file opening.csv [--dry-run]`

```csv
type,account_code,side,amount,party,reference_no,doc_date,due_date
balance,1010,debit,500000,,,,
balance,3000,credit,500000,,,,
ar,1100,debit,50000,ABC Ltd,INV-OPEN-1,2027-01-01,2027-02-01
ap,2000,credit,80000,Supplier A,BILL-OPEN-1,2027-01-01,2027-02-01
```

- `type=balance`：account-level trial balance。
- `type=ar` / `ap`：opening item；account_code 必須 1100 / 2000（或 configured control account）。
- 驗證：
  - Dr = Cr。
  - AR/AP items tie to 1100/2000 balances。
  - Date valid；amount > 0；party required for AR/AP。
  - Duplicate detection（同 party + reference + date）。
- `--dry-run` 只 validate，不寫 DB。
- `acc opening template --year 2027` 印出 header + 範例（或 `--out`）。
- Reuse `setOpening` / `confirmOpening` service。
- Audit：`opening.import`。

#### A6.2 Real company onboarding checklist

- `acc company create --code <CODE> --name "<name>" --fiscal-year-start <month>`。
- Set bank details。
- Set opening balances / import。
- `acc opening confirm --year <year>`。
- Create suppliers/customers as needed（opening items auto-resolve parties）。
- Connect Dropbox / WhatsApp（Track B for per-company; 今次只做 data）。
- Verify trial balance / AR/AP aging.

**Acceptance**

- [ ] CSV import 正確 parse 並 validate。
- [ ] Dr = Cr、AR/AP tie-out 錯誤會清楚報 row number。
- [ ] `--dry-run` 不寫 DB。
- [ ] Confirm 後 opening journal posted，lock。
- [ ] 重跑 import/confirm 安全（idempotent / replace unposted）。
- [ ] Audit log。
- [ ] Template command 可用。

**Tests**

- Valid import、unbalanced、AR/AP mismatch、bad date、duplicate、dry-run。
- Confirm + journal balanced + lock。
- Existing `opening set/show/confirm` regression。

**Size:** M（1–2 days）

---

### A7 — Audit / Reporting 收尾

**Goal:** 畀 auditor / owner 可以抽數、比較期間、睇 audit trail。

#### A7.1 Audit log CLI

- `acc audit list --company <CODE> [--from YYYY-MM-DD] [--to YYYY-MM-DD] [--action <prefix>] [--entity-type <type>] [--entity-id <id>] [--json]`
- `acc audit export --company <CODE> --from ... --to ... --format csv --out audit.csv`
- 只讀；不改 audit_log。
- CSV columns：`created_at, action, entity_type, entity_id, actor_user_id, before_json, after_json`。

#### A7.2 Comparative reports

- `acc report pnl --from ... --to ... [--compare-from ... --compare-to ...]`
  - 加 comparison section（amount + variance）。
- `acc report balance-sheet --as-of ... [--compare-as-of ...]`
  - 加 comparison columns。
- 保持現有 output backward compatible（冇 compare flag 就照舊）。

#### A7.3 Month-end / year-end checklist

- `acc month check`（A5）。
- `acc year show` 顯示：
  - fiscal year start/end
  - net income
  - closing entry
  - status
  - P&L / BS summary（optional）。

**Acceptance**

- [ ] Audit list / export 正確 filter，CSV escape 正確。
- [ ] Comparative P&L / BS 數字正確，冇 compare flag 時 output 不變。
- [ ] Year show 顯示 closing entry / net income。
- [ ] 所有 commands 有 `--json`（如適用）for automation。

**Tests**

- Audit filter / CSV escape。
- Comparative report totals / variance。
- Backward compatibility tests。

**Size:** S–M（1–2 days）

---

## 4. Milestones

| Milestone | Workstreams | Demo | Gate |
|---|---|---|---|
| M1 | A1 + A2.1/A2.4（bill PDF + CN void） | 產生 bill PDF；void 一張 CN | tests + typecheck + owner approval |
| M2 | A2.2/A2.3/A2.5（CN application + AR credits） | `--no-apply` → apply 未來 invoice → unapply → void | tests + AR/GL tie-out |
| M3 | A3（year-end close） | 關 FY2026；P&L → retained earnings；block closed year | tests + balance sheet |
| M4 | A4 + A5（bank adapters + fuzzy + month gate） | HSBC/Hang Seng CSV；auto-match；month check/close | tests + real sample CSV |
| M5 | A6 + A7（opening import + audit/reporting） | 真實公司 opening CSV；audit export；comparative P&L | full test suite + docs |

每個 milestone 完成後：

1. `npm test`（Node 26.13.1）
2. `npm run typecheck`
3. Real CLI demo（temp company / temp DB，唔污染 TEST01）
4. Update `docs/COMMANDS.md` / `PROJECT_STATUS.md`
5. 等 owner 講 OK 才入下一個 milestone

---

## 5. Migration plan

| Migration | Content | Used by |
|---|---|---|
| `006_credit_note_lifecycle.sql` | `credit_notes.applied_cents` / void fields；`credit_note_applications`；backfill | A2 / M1 |
| `007_credit_note_application_reversals.sql` | `credit_note_applications.reversed_at` / `reversed_by`；active index | A2 / M2 |
| `008_fiscal_year_closings.sql` | `fiscal_year_closings` | A3 / M3 |

- Bank adapters / opening import / audit export 不需要 schema change。
- Migrations 只 forward；每個 migration 有 idempotent guard（`IF NOT EXISTS` / `ADD COLUMN` 需注意 SQLite 不支援 `IF NOT EXISTS` for column — 用 `user_version` / migration runner 保證只跑一次）。
- 先喺 temp company DB 測試 migration + backfill，再 apply TEST01。
- Apply 前 backup：`acc dropbox backup --company TEST01` 或 `sqlite3 .backup`。

---

## 6. Acceptance criteria（Phase 8 Track A 整體）

- [ ] `npm test` 全綠（現有 43 + 新增 tests）；`npm run typecheck` clean。
- [ ] 所有新 commands 有 `--help` description，`acc commands` 可見。
- [ ] Bill PDF / Dropbox sync 正常。
- [ ] Credit note issue / apply / unapply / void 全部有 audit log；AR aging tie to GL 1100。
- [ ] Year-end close：P&L → retained earnings；closed year 不可 post；balance sheet balanced。
- [ ] Bank adapters：standard + HSBC + Hang Seng + custom mapping；fuzzy match 不會亂 match。
- [ ] Month check / close gate 行為清楚；override 有 audit。
- [ ] Opening CSV import：Dr=Cr、AR/AP tie-out、dry-run、confirm lock。
- [ ] Audit export CSV 可用；comparative reports 數字正確。
- [ ] 文檔：`docs/COMMANDS.md`、`PROJECT_STATUS.md`、`PHASE_8_TRACK_A_REPORT.md`（完成後）。

---

## 7. Risks / open questions

1. **Year-end closing entry date**
   - 建議：closing journal dated 下一個 fiscal year 第一日，`source_type='year_close'`，P&L report 排除 `year_close`。咁已關年度 P&L 不被扭曲，下一年 P&L 由零開始。
   - 需要 owner confirm 這個 convention。
2. **Credit note application model**
   - 建議：default issue 仍然即時沖銷原 invoice；`--no-apply` 才留 customer credit。Existing CN 全部 backfill `applied_cents = total_cents`。
   - 需要 owner confirm 是否接受 `--no-apply` 這個 workflow。
3. **AR aging 顯示未應用 CN**
   - 建議：加 `credits` section；total AR = invoice balances − unapplied credits。
   - 需要 owner confirm 顯示方式。
4. **HSBC / Hang Seng CSV 格式**
   - 需要 owner 提供真實 CSV sample（redacted）；否則 built-in adapter 只能做 best-effort，主要靠 custom mapping JSON。
5. **Month-end reconciliation gate default**
   - 建議：`month check` 永遠顯示 bank recon；`month close` 預設不 block，real company 用 `--require-bank-recon`；`--allow-unreconciled` 要 audit。
   - 需要 owner confirm 是否要 default block。
6. **Real company opening**
   - 需要 confirm：公司 code / name、fiscal year start month、opening date（SPEC default 2027-01-01）、chart of accounts review、opening AR/AP data。
7. **Roles**
   - Track A 唔做；但如果真實公司有多人用，建議最遲喺 Track B 做 roles enforcement。Track A 期間仍然係 owner/admin ACL。
8. **Bill PDF layout**
   - 建議用 invoice template 同一 layout，party 改成 supplier，total label `應付總額`；需要 owner 睇 sample 後確認。

---

## 8. Deliverables

- `docs/PHASE_8_TRACK_A_PLAN.md`（this file）
- `src/db/migrations/company/006_credit_note_lifecycle.sql`
- `src/db/migrations/company/007_fiscal_year_closings.sql`
- `src/services/credit-notes.ts`（issue / apply / unapply / void）
- `src/services/year-end.ts`
- `src/services/bank-adapters.ts`
- `src/services/bank.ts`（fuzzy / gate）
- `src/services/month-end.ts`（check / gate）
- `src/services/opening.ts`（CSV import）
- `src/services/audit.ts`（list / export）
- `src/services/reports.ts`（AR credits / comparative）
- `src/pdf/documents.ts`（bill PDF）
- `src/cli/phase7.ts` / `src/cli/phase8.ts`（new commands）
- Tests：`tests/phase8-*.test.ts`
- Docs：`docs/COMMANDS.md`、`docs/PROJECT_STATUS.md`、`docs/PHASE_8_TRACK_A_REPORT.md`（完成後）
