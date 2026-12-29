# 政行助手 — Phase 7 Report

- Date: 2026-11-24
- Scope: credit notes, invoice/bill void, month-end close, P&L, balance sheet,
  bank statement import
- Status: **Complete**

---

## Target

Complete the management-accounting loop:

1. Credit notes against invoices (AR reduction).
2. Void an unpaid invoice/bill with a reversing journal.
3. Month-end close that locks the period.
4. Profit & Loss and Balance Sheet.
5. Bank statement CSV import, matching, and reconciliation.

---

## Process

### Schema (migration 005)

- `invoices.credited_cents` — AR balance now uses total − paid − credited.
- `credit_notes` + `credit_note_items`.
- `bank_transactions` with unique `(account_id, source_hash)` for dedupe.

### Credit notes

- `acc credit-note issue --invoice INV-... [--amount] --date --reason`
- Full or partial credit.
- Number `CN-YYYYMMDD-##`.
- Journal: Dr revenue account(s), Cr AR (party).
- Updates `invoices.credited_cents`.
- AR aging uses `total − paid − credited`.
- PDF: `acc pdf credit-note --number CN-...`
- `credit-note list/show`.

### Invoice / bill void

- `acc invoice void --number INV-... --reason ...`
- `acc bill void --number BILL-... --reason ...`
- Only unpaid documents can be voided.
- Posts the opposite journal; marks status `void`.
- Paid documents must use a credit note / adjustment instead.

### Month-end close

- `acc month close --month YYYY-MM`
- Validates the ledger is balanced as of month end.
- Rejects draft journal entries.
- Writes `month_closings.status = closed`.
- `insertJournalEntry` blocks any new posting dated in a closed month.

### P&L / Balance Sheet

- `acc report pnl --from YYYY-MM-DD --to YYYY-MM-DD`
  - Income = credit − debit.
  - Expenses = debit − credit.
  - Net profit.
- `acc report balance-sheet --as-of YYYY-MM-DD`
  - Assets, liabilities, equity.
  - Current earnings added to equity.
  - Reports `BALANCED` / `OUT OF BALANCE`.

### Bank statement import

Standard CSV columns:

```csv
date,description,amount,reference
2026-11-25,Receipt,1000.00,RCT-1
2026-11-26,Rent,-400.00,PAY-1
2026-11-27,Bank fee,-10.00,FEE-1
```

- Positive amount = money in; negative = money out.
- Also supports `debit` / `credit` columns (debit = out, credit = in).
- Dedupe by SHA-256 of account/date/amount/reference/description.
- `bank auto-match` matches exact date + signed amount to one posted journal entry.
- `bank match` for manual matching.
- `bank reconciliation` shows ledger movement, statement movement, difference, unmatched count.

### CLI commands added

```text
credit-note issue/list/show
invoice void
bill void
month close/list
report pnl
report balance-sheet
bank import/list/auto-match/match/reconciliation
pdf credit-note
```

---

## Real CLI demo (temp project)

Inputs:

- Invoice `INV-20201124-01` HK$***
- Supplier bill `BILL-20261123-01` HK$***
- Receipt HK$***
- Bill payment HK$***
- Partial credit note HK$***

### Credit note

```
Credit note CN-20261125-01  100.00  [issued]
Invoice: INV-20201124-01
Journal: JE-20261125-0002
```

### P&L

```
Income 4100 Service Income  900.00
Expenses 6000 Rent          400.00
Net profit                  500.00
```

### Balance Sheet

```
Assets: Bank 600.00 + AR -100.00 = 500.00
Liabilities: 0.00
Equity: Current Earnings 500.00
Assets 500.00 = Liabilities 0.00 + Equity 500.00 → BALANCED
```

### Bank statement

```
Imported 3, skipped 0, errors 0
Matched 2, unmatched 1
Ledger movement:    600.00
Statement movement: 590.00
Difference:         10.00
Unmatched bank txns: 1
```

### Month-end close

```
2026-11: closed
Late posting: Month 2026-11 is closed. Post the adjustment in an open period.
```

### Credit note PDF

```
/tmp/.../companies/TEST01/exports/credit-notes/CN-20261125-01/TEST01_CN-20261125-01.pdf
```

---

## Verification

- Tests: **31/31 pass**
- Typecheck: clean
- Real CLI: all Phase 7 commands exercised
- Balance sheet: balanced
- Month lock: enforced
- Bank import: dedupe + auto-match + reconciliation verified

---

## Notes / limitations

- Credit notes support full or partial amounts; credit note void is not
  implemented.
- A credit note leaves a credit balance in AR; automatic application to a
  future invoice is not implemented.
- Invoice/bill void is only allowed when unpaid; paid documents require a
  credit note/adjustment.
- Month-end close does not require bank reconciliation; it is a separate
  report.
- Bank CSV support is a standard column layout; bank-specific exports may need
  column mapping later.
- Auto-match uses exact date + amount; use `bank match` for exceptions.
- P&L/balance sheet include current earnings; year-end closing/retained
  earnings rollover is a future item.

---

## Next

- Phase 8 candidate: productization (multi-tenant SaaS, onboarding, per-company
  WhatsApp/Dropbox, billing), or
- Year-end closing, credit note application, bank-specific CSV adapters.
