# Phase 8 Track A — M1 Report

- Date: 2026-11-24
- Status: **Implemented — awaiting owner approval**
- Scope: A1 Supplier Bill PDF；A2.1 / A2.4 Credit Note lifecycle schema + void
- Verification: **46/46 tests pass**（43 existing + 3 new）；`npm run typecheck` clean

---

## 1. What was delivered

### A1 — Supplier Bill PDF

- `renderBillPdf()` in `src/pdf/documents.ts`：
  - `SUPPLIER BILL` layout，reuse invoice/receipt template。
  - Supplier name、bill date、due date、supplier ref、currency、line items、subtotal、amount due。
  - Watermark：`PAID` / `VOID`。
  - 中文 supplier / description 正常。
- `writeArtifact()` 新增 `bill` branch：
  - 更新 `bills.pdf_path`、`bills.data_hash`。
  - 寫 `documents` row（`doc_type='bill_pdf'`, `entity_type='bill'`）＋ audit log。
- CLI：`acc pdf bill --company <CODE> --number BILL-YYYYMMDD-## [--out path]`。
- Dropbox sync：
  - `src/dropbox/sync.ts` 新增 `bill` 同 `credit_note` entity 支援（之前只支援 quotation / invoice / payment）。
  - `src/dropbox/paths.ts` 新增 `creditNotePath()`。
  - Bill PDF sync 去 `bills/<BILL>/`；credit note PDF sync 去 `credit-notes/<CN>/`。

### A2.1 / A2.4 — Credit Note lifecycle（M1 部分）

Migration `006_credit_note_lifecycle.sql`：

- `credit_notes` 新增：
  - `applied_cents`
  - `void_reason`
  - `voided_at`
  - `voided_by`
- 新 table `credit_note_applications`（CN ↔ invoice、amount、applied_at）。
- Backfill：現有 CN 全部 `applied_cents = total_cents`，並寫 application row。
- Service：
  - `issueCreditNote` 新增 `applyImmediately?: boolean`（default `true`，保持舊行為）。
  - `applyImmediately: false` → `applied_cents = 0`，不更新 invoice `credited_cents`，留作 customer credit。
  - `voidCreditNote()`：
    - 只限 `status='issued'`。
    - `applied_cents > 0` → block，要求先 unapply。
    - Post reversing journal（Dr AR / Cr revenue items）。
    - 寫 `void_reason` / `voided_at` / `voided_by`。
    - Audit `credit_note.void`。
- CLI：
  - `credit-note issue ... [--no-apply]`
  - `credit-note void --number ... --reason ... [--date ...]`
  - `credit-note list` / `show` 顯示 applied / unapplied / void reason / applications。
- 防止 over-credit：`issueCreditNote` 用「該 invoice 所有 issued CN 總額」做上限，唔再用 `credited_cents`，避免多張 `--no-apply` CN 超額。

---

## 2. Tests

新增 `tests/phase8-m1.test.ts`：

1. **Bill PDF**
   - PDF exists、`%PDF-` header、size、SHA-256。
   - HTML 包含 supplier、BILL number、supplier ref、「供應商 / Supplier」、「應付總額」。
   - `bills.pdf_path` / `data_hash` 更新。
   - `documents` row `bill_pdf` / `bill`。
   - `PAID` / `VOID` watermark。
   - 3 個 bill PDF 產生 3 個 `document.pdf-generated` audit。
2. **Unapplied credit note void**
   - `applyImmediately: false` → `applied_cents = 0`、無 application、invoice `credited_cents` 不變。
   - AR 1100 = 7,000；revenue 4100 = 7,000。
   - Void → status `void`、void journal、AR 1100 = 10,000、revenue = 10,000。
   - Audit `credit_note.void`。
   - 再 void → error。
3. **Applied credit note cannot be voided**
   - Default issue → `applied_cents = 3,000`、application row、invoice `credited_cents = 3,000`。
   - `voidCreditNote` → error `/Unapply it before voiding/`。
   - `credit_notes` columns + `credit_note_applications` table exist。

Full suite：**46/46 pass**；typecheck clean。

---

## 3. Live demo（TEST01）

### Migration

- Backup：`companies/TEST01/backups/accounting-20261124-132000.db`（mode 600）。
- Migration 006 applied to `companies/TEST01/accounting.db`。
- `credit_notes` columns：`applied_cents`、`void_reason`、`voided_at`、`voided_by`。
- `credit_note_applications` table exists。
- TEST01 目前 0 張 CN，所以 backfill 係 no-op。

### Bill PDF + Dropbox

已為 3 張 supplier bill 產生 PDF 並 sync 上 Dropbox：

| Bill | Status | Dropbox path |
|---|---|---|
| `BILL-20260806-01` | received | `/companies/TEST01/bills/BILL-20260806-01/TEST01_BILL-20260806-01_中電.pdf` |
| `BILL-20260917-01` | received | `/companies/TEST01/bills/BILL-20260917-01/TEST01_BILL-20260917-01_威尼斯消防工程（顧問）公司.pdf` |
| `BILL-20260701-01` | paid | `/companies/TEST01/bills/BILL-20260701-01/TEST01_BILL-20260701-01_恒安投資發展有限公司.pdf` |

- 每張 bill 都有 `.pdf` / `.html` / `.json`。
- `bills.pdf_path` / `data_hash` 已更新；`documents` 有 `bill_pdf` row。
- `acc dropbox sync`：Uploaded 3 / Skipped 0。
- 視覺檢查：`SUPPLIER BILL`、`BILL-20260806-01`、`RECEIVED`、中電、日期、單號、HK$***、`應付總額` 全部正確。

---

## 4. Acceptance checklist

- [x] `acc pdf bill` 產生 PDF + HTML + JSON。
- [x] 中文 supplier / description 正常。
- [x] `documents` row + SHA-256；`bills.pdf_path` / `data_hash` 更新。
- [x] `acc dropbox sync` 上傳 bill PDF 到 `bills/<BILL>/`。
- [x] Paid bill 有 `PAID` watermark；void bill 有 `VOID` watermark。
- [x] CN default behavior 不變（即時沖銷）。
- [x] `--no-apply` CN 不影響原 invoice `credited_cents`。
- [x] Unapplied CN 可以 void；void 有 reversing journal + audit。
- [x] Applied CN 不可以 void（要求先 unapply）。
- [x] Migration 006 applied；columns / table 存在。
- [x] 46/46 tests；typecheck clean。

---

## 5. Not in M1（留待 M2）

- `credit-note apply` / `unapply` commands。
- AR aging `credits` section（未應用 CN 顯示）。
- Credit note PDF watermark for void（目前 CN PDF 冇 VOID watermark）。
- Credit note list `--unapplied` filter。

---

## 6. Files changed

- `src/db/migrations/company/006_credit_note_lifecycle.sql`（new）
- `src/services/credit-notes.ts`
- `src/cli/phase7.ts`
- `src/pdf/documents.ts`
- `src/cli/pdf.ts`
- `src/dropbox/paths.ts`
- `src/dropbox/sync.ts`
- `tests/phase8-m1.test.ts`（new）
- `docs/COMMANDS.md`
- `docs/PHASE_8_TRACK_A_M1_REPORT.md`（this file）

---

## 7. Next

M1 is complete and awaiting approval. After approval，M2：

1. `credit-note apply` / `unapply` commands。
2. AR aging `credits` section + GL tie-out。
3. `credit-note list --unapplied`。
4. Void CN PDF `VOID` watermark（optional）。
