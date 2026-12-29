# Phase 8 Track A — M4 Report

- Date: 2026-11-24
- Status: **Implemented — awaiting owner approval**
- Scope: A4 Bank adapters + fuzzy matching；A5 Month check + reconciliation gate
- Verification: **57/57 tests pass**（52 M3 + 5 new）；`npm run typecheck` clean
- No schema migration

---

## 1. What was delivered

### Bank CSV adapters

New `src/services/bank-adapters.ts`：

- Built-in adapters：
  - `standard`
  - `hsbc`（best-effort）
  - `hang-seng`（best-effort）
- `acc bank adapters` 列出每個 adapter 嘅 accepted column aliases。
- Custom mapping JSON support：
  ```json
  {
    "name": "my-bank",
    "date": ["Transaction Date"],
    "description": ["Details"],
    "debit": ["Withdrawal"],
    "credit": ["Deposit"],
    "reference": ["Reference"]
  }
  ```
  - `amount` 或 `debit`/`credit` 至少一組。
  - `date` / `description` 必須。
- Date formats：
  - `YYYY-MM-DD`
  - `DD/MM/YYYY`、`DD-MM-YYYY`、`DD.MM.YYYY`
  - `YYYY/MM/DD`、`YYYY-MM-DD`
  - `DD Mon YYYY`（例：`01 Feb 2026`）
  - `DD/MM/YY`
  - 日期後面有時間（例：`03/02/2026 09:30`）會取日期部分。
- BOM / whitespace / case-insensitive headers。
- Dedupe 仍然用 account + date + amount + reference + description SHA-256。

CLI：

```text
acc bank import --file statement.csv [--adapter hsbc|hang-seng|standard] [--mapping mapping.json]
acc bank adapters
```

### Fuzzy auto-match

`autoMatchBankTransactions` 現在支援：

```text
--tolerance-days 2
--amount-tolerance 0.50     (HKD)
--no-reference              (disable reference/document matching)
--dry-run
```

Rules：

1. Candidate journal entries：touching bank account、posted、date 在 ±tolerance、net amount 在 ±amount tolerance。
2. 已 matched 咗嘅 journal entry 唔會再被另一張 bank txn 揀中。
3. Reference matching：
   - Bank txn 的 `reference` 或 description 內有 `RCT / PAY / INV / BILL / CN-YYYYMMDD-##`。
   - 如果只有一個 candidate 的 memo / line description / entry no 包含該 reference → match。
   - 多過一個 → ambiguous，skip。
4. 如果冇 reference match，但 candidate 只有一個 → unique match。
5. 其他情況 → unmatched，等人手 `bank match`。
6. `--dry-run` 只列出 matches，不寫 DB。
7. Result 包含 `matchedBy: 'reference' | 'unique'`，方便 audit。

### Month check + reconciliation gate

`checkMonth(db, { yearMonth, bankAccounts })` 回傳：

- `ledgerBalanced` / `ledgerError`
- `draftEntries`
- `banks[]`: account、ledger movement、statement movement、difference、unmatched、ready
- `ready` = ledger balanced + no drafts + 每個 bank difference 0 & unmatched 0

CLI：

```text
acc month check --company TEST01 --month 2026-11 [--bank-account 1010]
acc month close --company TEST01 --month 2026-11 \
  [--require-bank-recon] [--allow-unreconciled] [--bank-account 1010]
```

- `--require-bank-recon`：未 ready → block，error 列出原因。
- `--allow-unreconciled`：override，寫 `month.close.override` audit。
- 唔加 `--require-bank-recon` 時，行為同以前一樣（backward compatible）。

---

## 2. Tests

新增 `tests/phase8-m4.test.ts`：

1. **Custom mapping import**
   - 2 rows、debit/credit、date DMY、reference。
   - Re-import dedupe。
   - Unknown adapter、bad mapping（missing date）→ error。
2. **HSBC / Hang Seng adapters**
   - HSBC `Transaction Date,Description,Amount,Reference` + date with time。
   - Hang Seng `Date,Particulars,Debit,Credit,Reference`。
   - `listBankAdapters()` names。
3. **Fuzzy match**
   - Exact date/amount dry-run。
   - `toleranceDays: 2` picks the correct entry by reference。
   - Dry-run 不寫 DB；real run 寫 matched。
   - Unmatched txn 保持 unmatched。
4. **Reference disambiguation**
   - 2 個 same-date same-amount entries。
   - `matchByReference:false` → 0 matched（ambiguous）。
   - `matchByReference:true` → 揀中 reference 對應嘅 entry。
5. **Month check / gate**
   - Clean month → `ready: true`，`close --require-bank-recon` 成功。
   - Unmatched bank txn → `ready: false`，close 被 block。
   - `--allow-unreconciled` → close 成功 + `month.close.override` audit。

Full suite：**57/57 pass**；typecheck clean。

---

## 3. CLI demo（temp project）

```
bank adapters → standard / hsbc / hang-seng
import custom mapping → Adapter: demo-bank, imported 1
auto-match --tolerance-days 2 --dry-run → Matched 1 (reference)
auto-match --tolerance-days 2 → Matched 1
month check 2026-04 → ledger 100 / statement 100 / difference 0 / unmatched 0 / Ready YES
month close 2026-04 --require-bank-recon → closed
month check 2026-05 → ledger 0 / statement 100 / difference -100 / unmatched 1 / Ready NO
month close 2026-05 --require-bank-recon → blocked
month close 2026-05 --require-bank-recon --allow-unreconciled → closed + audit override
```

---

## 4. Known limitations

- `hsbc` / `hang-seng` built-in adapters 係 best-effort；**未用真實 bank sample 驗證**。Owner 會提供 samples；到時可能要微調 aliases / date formats。
- 未支援 CSV preamble rows（銀行匯出可能有幾行 header / account info）；如果 sample 有，需要加 `--skip-lines` 或 per-bank parser。
- Auto-match 只做 date ±N + amount ±tolerance + reference；未用 party name / description fuzzy scoring。
- 未支援部分金額 matching（bank fee / FX difference 之類）；仍要 manual match。
- `--bank-account` 可以重複指定多個 bank account；default 係 `1010`。
- Reference matching 只認 `RCT / PAY / INV / BILL / CN-YYYYMMDD-##` 或直接 reference string。

---

## 5. Files changed

- `src/services/bank-adapters.ts`（new）
- `src/services/bank.ts`
- `src/services/month-end.ts`
- `src/cli/phase7.ts`
- `tests/phase8-m4.test.ts`（new）
- `docs/COMMANDS.md`
- `docs/PHASE_8_TRACK_A_M4_REPORT.md`（this file）
- `docs/PROJECT_STATUS.md`

---

## 6. Next

M4 is complete and awaiting approval. Pending：

1. Owner uploads HSBC / Hang Seng CSV samples（redacted photo OK）→ verify / adjust built-in adapters.
2. After approval，M5：
   - Opening balances CSV import + template + dry-run.
   - Audit log list / CSV export.
   - Comparative P&L / Balance Sheet.
   - Final Track A report + full regression.
