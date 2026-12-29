# Phase 8 Track A — M3 Report

- Date: 2026-11-24
- Status: **Implemented — awaiting owner approval**
- Scope: A3 Year-end closing + retained earnings rollover
- Verification: **52/52 tests pass**（48 M2 + 4 new）；`npm run typecheck` clean

---

## 1. What was delivered

### Schema（migration 008）

`008_fiscal_year_closings.sql`：

```sql
CREATE TABLE fiscal_year_closings (
  fiscal_year INTEGER PRIMARY KEY,
  start_date TEXT NOT NULL,
  end_date TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('closed')),
  net_income_cents INTEGER NOT NULL,
  closing_entry_id TEXT REFERENCES journal_entries(id),
  closed_at TEXT NOT NULL,
  closed_by TEXT
);
```

- `closing_entry_id` nullable：冇 P&L activity 嘅年份可以 close 但冇 closing journal。
- Index `idx_fiscal_year_range(start_date, end_date)` 用嚟查 closed-year posting。

Migration 已 apply 到 TEST01（backup：`companies/TEST01/backups/accounting-20261124-135150.db`）。TEST01 目前未有 year closing。

### Year-end service（`src/services/year-end.ts`）

- `fiscalYearMonths(year, startMonth)` — 例：Apr FY2026 → `2026-04` … `2027-03`。
- `fiscalYearRange(year, startMonth)` — `{ start, endExclusive, end }`。
- `closeFiscalYear(db, { year, fiscalYearStartMonth, actorUserId })`：
  1. 已 closed → idempotent return。
  2. 檢查 FY 內 12 個月全部 `month_closings.status='closed'`；否則 error 列出未關月份。
  3. 檢查下一個 FY 未 closed（防止 out-of-order）。
  4. `trialBalance(end)` 必須 balanced。
  5. 無 draft journal entries in range。
  6. 用 `profitAndLoss(start..end)` 計 net income。
  7. Post closing journal，日期 = **下一個 FY 第一日**：
     - Income accounts → debit（清零 credit balance）。
     - Expense accounts → credit（清零 debit balance）。
     - Net profit → Cr 3100 Retained Earnings；net loss → Dr 3100。
     - `source_type='year_close'`, `source_id=<year>`, `allowClosedPeriod=true`。
  8. 寫 `fiscal_year_closings` row；audit `year.close`。
- `listFiscalYearClosings` / `getFiscalYearClosing` / `getFiscalYearClosingDetail`。

### Journal / reporting changes

- `insertJournalEntry` 加 `allowClosedPeriod?: boolean`（只供系統 closing entry）。
- 新增 fiscal-year lock：任何 entry date 在 closed FY 內 → block：
  ```
  Fiscal year 2026 is closed. Post the adjustment in an open period.
  ```
- `profitAndLoss` query 加 `je.source_type <> 'year_close'`：
  - Closed year P&L 保持原本收入/支出，不會被 closing entry 扭曲。
  - 下一年 P&L 唔會見到 closing entry。
- `balanceSheet` 照樣包含 closing entry：P&L 歸零、retained earnings 增加。
- `trialBalance` 照樣包含 closing entry，仍然 balanced。

### CLI

```text
acc year close --company TEST01 --year 2026
acc year list --company TEST01
acc year show --company TEST01 --year 2026
```

- Fiscal year start month 由 company 嘅 `fiscal_year_start_month` 決定。
- `year show` 顯示 closing journal lines。

---

## 2. Tests

新增 `tests/phase8-m3.test.ts`：

### Test 1 — Profit close

- Invoice 10,000 revenue + bill 4,000 expense → FY2026 net 6,000。
- Close 12 months；`closeFiscalYear`。
- Closing entry：`JE-20270101-...`，Dr 4100 10,000；Cr 6900 4,000；Cr 3100 6,000。
- P&L 2026 仍然 net 6,000；P&L 2027 為 0（closing entry excluded）。
- Trial balance 2027-01-01：4100 / 6900 清零；3100 credit 6,000。
- Balance sheet 2027-01-01：current earnings 0；retained earnings 6,000；balanced。
- Posting 2026-06-15 → error `/Fiscal year 2026 is closed/`。
- 重跑 `closeFiscalYear` → idempotent；`year.close` audit 一次。

### Test 2 — Loss close

- Invoice 3,000 revenue + bill 5,000 expense → net -2,000。
- Closing entry：Dr 4100 3,000；Dr 3100 2,000；Cr 6900 5,000。
- Balance sheet 3100 = -2,000；balanced；P&L net -2,000。

### Test 3 — Non-January FY

- FY2026 start month 4 → 2026-04-01 .. 2027-03-31。
- closing entry date 2027-04-01。
- Posting 2026-05-15 → fiscal year closed error。
- Next FY P&L 0。

### Test 4 — Guards / empty year

- Open months → `/Close these months first/`。
- Draft entry after months closed → `/draft journal entries/`。
- Empty year：net 0、冇 closing journal、closing_entry_id null、status closed。
- `getFiscalYearClosingDetail` 正確。

Full suite：**52/52 pass**；typecheck clean。

---

## 3. CLI demo（temp project）

```
Fiscal year 2026: closed
Range: 2026-01-01 to 2026-12-31
Net income: 6,000.00
Closing journal: JE-20270101-0001

year show:
  4100 Service Income      Dr 10,000.00
  6900 Other Expenses      Cr  4,000.00
  3100 Retained Earnings   Cr  6,000.00

P&L 2026: income 10,000 / expense 4,000 / net 6,000
P&L 2027: 0 / 0 / 0
Balance sheet 2027-01-01: Assets 10,000 = Liabilities 4,000 + Equity 6,000 → BALANCED
Late posting 2026-06-15: Fiscal year 2026 is closed.
```

---

## 4. Design decisions

1. **Closing entry dated next FY first day**（例：FY2026 → 2027-01-01）。
   - 已關年度 P&L 不會被 closing entry 扭曲。
   - 下一年 P&L 排除 `year_close`，所以由零開始。
   - Balance sheet 在 2027-01-01 之後反映 retained earnings。
2. **需要全部 12 個月先 close 年度**；全年 month locks 仍然有效。
3. **No reopen**：已關年度只可以用下一年 adjustment journal 更正（audit 原則）。
4. **Empty year**：仍然寫 closing row，但 `closing_entry_id = null`；唔需要零金額 journal。
5. **No opening carry-forward needed**：ledger 連續，balance sheet accounts 自然 roll forward；只有 P&L 需要清零。

---

## 5. Known limitations / not in M3

- 冇 `year reopen`（by design）。
- Closing entry 用 `allowClosedPeriod=true` 繞過 month lock；只限 `year_close` service 使用。
- Fiscal year start month 係 company-level；改 fiscal year start 會影響往後年度，未提供 migration tool。
- Fully credited invoice 仍然可能顯示 `issued` / `partial`（M2 known limitation），但 balance = 0。
- Year-end 未自動做 opening balances / AR/AP carry-forward；ledger 本身連續，唔需要。

---

## 6. Files changed

- `src/db/migrations/company/008_fiscal_year_closings.sql`（new）
- `src/services/year-end.ts`（new）
- `src/services/journal.ts`
- `src/services/reports.ts`
- `src/cli/phase7.ts`
- `tests/phase8-m3.test.ts`（new）
- `docs/COMMANDS.md`
- `docs/PHASE_8_TRACK_A_M3_REPORT.md`（this file）
- `docs/PROJECT_STATUS.md`

---

## 7. Next

M3 is complete and awaiting approval. After approval，M4：

1. Bank adapters（standard / HSBC / Hang Seng / custom mapping）。
2. Fuzzy auto-match（date tolerance / reference）。
3. `acc month check` + `--require-bank-recon` gate。
4. Tests + real CSV samples（需要 owner 提供 HSBC / Hang Seng CSV）。
