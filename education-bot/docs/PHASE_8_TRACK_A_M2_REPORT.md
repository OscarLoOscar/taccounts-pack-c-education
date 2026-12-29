# Phase 8 Track A — M2 Report

- Date: 2026-11-24
- Status: **Implemented — awaiting owner approval**
- Scope: A2.3 Credit Note apply / unapply；A2.5 AR aging credits
- Verification: **48/48 tests pass**（46 M1 + 2 new）；`npm run typecheck` clean

---

## 1. What was delivered

### Credit note application

- `applyCreditNote(db, { creditNoteNumber, invoiceNumber, amountCents?, actorUserId? })`
  - CN 必須 `status='issued'`。
  - Invoice 必須未 void / 未 paid，同一 party，balance > 0。
  - Amount default = `min(unapplied CN, invoice open balance)`；可 partial apply。
  - 寫 `credit_note_applications` row；更新 `credit_notes.applied_cents` 同 `invoices.credited_cents`。
  - **不 post journal**：application 係 AR subledger reclassification；CN 開立時已經 Dr revenue / Cr AR。
  - Audit `credit_note.apply`。
- `unapplyCreditNote(db, { creditNoteNumber, applicationId? | invoiceNumber?, actorUserId? })`
  - Active application 必須存在。
  - Invoice 必須未 paid / 未 void；`credited_cents` 足夠扣除。
  - 標記 `reversed_at` / `reversed_by`（保留歷史 row），更新 `applied_cents` / `credited_cents`。
  - Audit `credit_note.unapply`。
- CLI：
  - `acc credit-note apply --company ... --number CN-... --invoice INV-... [--amount]`
  - `acc credit-note unapply --company ... --number CN-... (--application <id> | --invoice INV-...)`
  - `acc credit-note list --unapplied`
  - `acc credit-note show` 顯示 applications 同 active / reversed 狀態。

### Schema（migration 007）

`007_credit_note_application_reversals.sql`：

- `credit_note_applications.reversed_at`
- `credit_note_applications.reversed_by`
- Partial index `idx_cn_applications_active`（`WHERE reversed_at IS NULL`）

Migration 已 apply 到 TEST01（backup：`companies/TEST01/backups/accounting-20261124-134812.db`）。TEST01 目前 0 張 CN，所以冇 data migration 影響。

### AR aging

`agingReport()` 新增：

- `credits`: 未應用 CN（`status='issued' AND total_cents > applied_cents`）。
- `creditParties`: 按 customer 合計。
- `creditTotalCents`
- `netTotalCents = totals.total − creditTotalCents`

CLI `acc report ar-aging` 現在顯示：

```
AR aging as of 2026-11-30  Invoices 12,000.00  Credits 3,000.00  Net 9,000.00
...
Unapplied customer credits
CN-20261125-01 ... 3,000.00
```

- AP aging output 不變。
- Net AR 同 GL 1100 balance tie-out（tests 有 assert）。

### Void interaction

- `voidCreditNote` 仍然只限 `applied_cents = 0`。
- 如果 CN 有 active application → block，要求先 unapply。
- Reversed applications 唔會阻止 void（`applied_cents` 已扣回 0）。
- Void 後 CN 唔再出現在 AR aging credits（status `void`）。

---

## 2. Tests

新增 `tests/phase8-m2.test.ts`：

### Test 1 — apply / unapply / AR aging / GL tie-out

- Invoice A 10,000 + Invoice B 5,000（同一 customer）。
- CN 6,000 `applyImmediately:false`。
- Before apply：AR invoices 15,000；credits 6,000；net 9,000；GL 1100 = 9,000。
- Apply 3,000 to B：B credited 3,000；AR invoices 12,000；credits 3,000；net 9,000；GL 9,000。
- Apply 3,000 to A：A credited 3,000；AR invoices 9,000；credits 0；net 9,000；GL 9,000。
- Unapply A application：A credited 0；CN applied 3,000；AR invoices 12,000；credits 3,000；net 9,000；GL 9,000。
- Unapply B application：CN applied 0；AR invoices 15,000；credits 6,000；net 9,000；GL 9,000。
- Void CN：AR invoices 15,000；credits 0；net 15,000；GL 15,000。

### Test 2 — guards

- Wrong party → error `/different parties/`。
- Apply amount > unapplied → error `/Application amount/`。
- `unapply` without application/invoice → error。
- Applied CN void → error `/Unapply it before voiding/`。
- Invoice manually marked paid → `unapply` error `/cannot unapply/`。
- Re-unapply same application → `/Active application not found/`。
- After full unapply → void succeeds。
- Migration columns `reversed_at` / `reversed_by` exist。

Full suite：**48/48 pass**；typecheck clean。

---

## 3. CLI demo（temp project）

```
CN-20261125-01  6,000.00  [issued]  Applied 0.00 / Unapplied 6,000.00
apply 3,000 → INV-20201124-02  → Applied 3,000.00 / Unapplied 3,000.00
AR aging → Invoices 12,000.00  Credits 3,000.00  Net 9,000.00
credit-note list --unapplied → CN-20261125-01  Applied 3,000.00  Unapplied 3,000.00
apply remaining 3,000 → INV-20201124-01 → Applied 6,000.00 / Unapplied 0.00
unapply INV-20201124-02 → Applied 3,000.00 / Unapplied 3,000.00
show → applications: INV-...02 reversed; INV-...01 active
unapply INV-20201124-01 → Applied 0.00 / Unapplied 6,000.00
void → CN-20261125-01: void, Void journal JE-20261125-0002
```

---

## 4. Known limitations / not in M2

1. **Partial unapply by amount** 未支援。`unapply` 以整個 application row 為單位，或用 `--invoice` 反轉該 invoice 全部 active applications。
2. **Invoice status 唔會因 credit 變 `paid`**：`refreshInvoiceStatus` 只看 `paid_cents`；全額 credit 嘅 invoice 仍然可能顯示 `issued` / `partial`，但 balance = 0，AR aging 正確。呢個係 existing behavior，M3/M5 可考慮加「settled by credit」狀態。
3. **Credit note PDF 未有 VOID watermark**（optional）。
4. **Credit note application 冇獨立 journal**（design：subledger only）；GL AR 已經在 CN 開立時減少。
5. `credit-note list --unapplied` 係 CLI filter；service 仍然回傳全部 CN。

---

## 5. Files changed

- `src/db/migrations/company/007_credit_note_application_reversals.sql`（new）
- `src/services/credit-notes.ts`
- `src/services/reports.ts`
- `src/cli/phase7.ts`
- `src/cli/phase2.ts`
- `tests/phase8-m2.test.ts`（new）
- `docs/COMMANDS.md`
- `docs/PHASE_8_TRACK_A_M2_REPORT.md`（this file）
- `docs/PROJECT_STATUS.md`
- `docs/PHASE_8_TRACK_A_PLAN.md`（migration numbering）

---

## 6. Next

M2 is complete and awaiting approval. After approval，M3：

1. `fiscal_year_closings` schema（migration 008）。
2. `acc year close --year`.
3. P&L → Retained Earnings 3100；closing entry dated next fiscal year first day。
4. Closed-year posting lock；P&L report excludes `year_close`。
5. Tests + demo.
