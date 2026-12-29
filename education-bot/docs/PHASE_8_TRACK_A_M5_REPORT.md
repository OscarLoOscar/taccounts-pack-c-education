# Phase 8 Track A — M5 Report

- Date: 2026-11-24
- Status: **Implemented — awaiting owner approval**
- Scope: A6 Opening balances CSV import；A7 Audit export + comparative reports
- Verification: **60/60 tests pass**（57 M4 + 3 new）；`npm run typecheck` clean
- No schema migration

---

## 1. What was delivered

### Opening balances CSV import（A6）

New in `src/services/opening.ts`：

- `parseOpeningCsv(db, filePath, fiscalYear)`：
  - CSV columns：
    ```csv
    type,account_code,side,amount,party,reference_no,doc_date,due_date
    balance,1010,debit,500000,,,,
    balance,1100,debit,50000,,,,
    balance,2000,credit,80000,,,,
    balance,3000,credit,440000,,,,
    balance,3900,credit,30000,,,,
    ar,1100,debit,50000,ABC Ltd,INV-OPEN-1,2027-01-01,2027-02-01
    ap,2000,credit,80000,Supplier A,BILL-OPEN-1,2027-01-01,2027-02-01
    ```
  - `type` = `balance` / `ar` / `ap`。
  - Balance rows：account、side、amount 必須；duplicate account 會 error。
  - AR/AP rows：account 必須 1100 / 2000；side 必須 debit / credit；party、doc_date 必須。
  - 日期必須 `YYYY-MM-DD`。
  - 驗證：
    - 必須有 balance rows。
    - **Dr = Cr**（不平衡會 error，不會自動塞 3900）。
    - AR items 必須等於 1100 balance。
    - AP items 必須等於 2000 balance（credit）。
  - 錯誤訊息有 row number。
- `importOpeningCsv(db, { fiscalYear, filePath, dryRun, actorUserId })`：
  - `--dry-run`：只 validate + 回報 totals，不寫 DB。
  - Real：call `setOpening()`，寫 `opening.import` audit；結果仍然 **NOT POSTED**，要再 `opening confirm`。
- CLI：
  ```text
  acc opening import --company TEST01 --year 2027 --file opening.csv [--dry-run]
  acc opening template --year 2027 [--out opening.csv]
  ```

Template 內容係一個 balanced 例子（Debit 550,000 = Credit 550,000；AR 50,000；AP 80,000）。

### Audit log（A7）

New in `src/services/audit.ts`：

- `listAuditLog(db, { from, to, action, entityType, entityId, limit })`
  - `action` 係 prefix match（例如 `opening.`）。
  - `limit` default 500，max 5000。
  - 新到舊排序。
- `auditLogToCsv(rows)`：
  - Header：`created_at,action,entity_type,entity_id,actor_user_id,before_json,after_json`。
  - RFC 4180 escaping（quotes / commas / newlines）。

CLI：

```text
acc audit list --company TEST01 [--from ...] [--to ...] [--action opening.]
  [--entity-type opening] [--entity-id opening:2027] [--limit 500] [--json]
acc audit export --company TEST01 --from ... --to ... [--action prefix] [--out audit.csv]
```

### Comparative reports（A7）

New in `src/services/reports.ts`：

- `compareProfitAndLoss(db, { current, previous })`
  - 按 account code merge current / previous。
  - `ComparativeRow`: current_cents / previous_cents / variance_cents。
- `compareBalanceSheet(db, { asOf, compareAsOf })`
  - Assets / Liabilities / Equity comparative rows。
  - Includes synthetic `CURRENT-EARNINGS` row when present。

CLI：

```text
acc report pnl --from ... --to ... --compare-from ... --compare-to ...
acc report balance-sheet --as-of ... --compare-as-of ...
```

- 冇 compare flags 時 output 同以前一樣（backward compatible）。
- Compare output：每行 current / previous / variance + section totals / net profit variance。

---

## 2. Tests

新增 `tests/phase8-m5.test.ts`：

1. **Opening CSV import**
   - Dry-run：balances 5 / items 2 / debit = credit 550,000；DB 冇寫入。
   - Real import：opening rows 寫入；`summary.journal = null`（未 post）。
   - `confirmOpening`：journal posted；Dr=Cr；lock。
   - 再 `setOpening` → `/already posted/`。
   - Unbalanced CSV → `/not balanced/`。
   - AR items mismatch → `/AR items/`。
   - Wrong control account → `/must use account 1100/`。
2. **Audit log**
   - Insert audit rows；action prefix / entity filter。
   - CSV header + escaping（comma/quote）。
   - Invalid from date → error。
3. **Comparative P&L / BS**
   - Jan vs Feb invoices/bills。
   - P&L：4100 current 15,000 / previous 10,000 / variance 5,000；6900 5,000 / 2,000 / 3,000；net 10,000 vs 8,000。
   - BS：AR 25,000 vs 10,000（variance 15,000）；AP 7,000 vs 2,000（variance 5,000）；current earnings 18,000 vs 8,000；both balanced。

Full suite：**60/60 pass**；typecheck clean。

---

## 3. CLI demo（temp project）

```
opening template --year 2027 --out opening.csv
opening import --dry-run → balances 5, AR 1, AP 1; Debit 550,000 / Credit 550,000 — BALANCED; no changes
opening import → NOT POSTED; review then confirm
opening confirm → Journal JE-20270101-0001
report pnl ... --compare-from ... → 4100 15,000 vs 10,000; 6900 5,000 vs 2,000; net 10,000 vs 8,000
report balance-sheet ... --compare-as-of ... → AR 25,000 vs 10,000; AP 7,000 vs 2,000; equity 18,000 vs 8,000; BALANCED
audit list --action opening. → opening.import / opening.set / opening.confirm
audit export → 22 rows CSV with escaped JSON
```

---

## 4. Known limitations

- Opening CSV dates 必須 ISO `YYYY-MM-DD`；未支援 DD/MM/YYYY。
- AR/AP control accounts 固定 1100 / 2000；如果公司用其他 control account，需要日後加 config。
- Opening import 只 replace unposted opening；posted opening 不可以 import，要用 adjustment journal。
- Audit export 最多 5000 rows（list API max）；如果要多，之後加分頁 / streaming。
- Comparative reports 以 account code merge；如果 account code 改名，會視為兩行。
- HSBC / Hang Seng built-in adapters 仍然係 best-effort，**未用真實 sample 驗證**（pending owner upload）。
- 未支援 audit log retention / purge policy。

---

## 5. Track A 完成狀態

| Milestone | Status |
|---|---|
| M1 Supplier Bill PDF + Credit Note void | ✅ |
| M2 Credit Note apply / unapply + AR aging credits | ✅ |
| M3 Year-end closing + retained earnings | ✅ |
| M4 Bank adapters + fuzzy match + month gate | ✅ |
| M5 Opening CSV import + audit export + comparative reports | ✅ |

**Phase 8 Track A 已全部實作（M1–M5），等 owner approval。**

Pending（唔阻 Track A 完成）：
- HSBC / Hang Seng 真實 CSV sample 驗證（owner 會 upload 相片）。
- 真實公司 opening data / onboarding。

---

## 6. Files changed

- `src/services/opening.ts`
- `src/services/audit.ts`
- `src/services/reports.ts`
- `src/cli/phase2.ts`
- `src/cli/phase7.ts`
- `tests/phase8-m5.test.ts`（new）
- `docs/COMMANDS.md`
- `docs/PHASE_8_TRACK_A_M5_REPORT.md`（this file）
- `docs/PROJECT_STATUS.md`

---

## 7. Next

Track A is complete and awaiting approval.

After approval，options：
1. **Track B**：roles / multi-tenant / per-company WhatsApp & Dropbox / official WhatsApp Cloud API / production hosting.
2. **Real company onboarding**：create real company, import opening balances, connect Dropbox, first month close.
3. **HSBC / Hang Seng sample verification**：when owner uploads samples, adjust adapters and run a real import test.
