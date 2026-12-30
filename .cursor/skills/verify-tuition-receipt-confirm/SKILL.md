---
name: verify-tuition-receipt-confirm
description: "Model-check education-cloud confirmTuitionReceipt for double-post, overpay, and crash-retry bugs. Use when changing tuition receipt confirm, issueTradeDocument receipt posting, or tuition invoice paid/partial status."
---

# Verify tuition receipt confirm

`confirmTuitionReceipt` must post each tuition receipt at most once, and posted receipt amounts must never exceed the tuition invoice total. A break double-counts bank deposits and AR credits.

This skill checks that promise with a TLA+ model of the real confirm steps, then replays every counterexample on Postgres.

## When a change touches this check

Re-run this skill if the diff touches any of:

- `education-cloud/src/server/services/education.ts` — `confirmTuitionReceipt`, `refundTuitionReceipt`, `voidTuitionInvoice`, `computeInvoiceStatusFromReceipts`
- `education-cloud/src/server/services/trade-documents.ts` — `createTradeDocument`, `issueTradeDocument`, `postOrReuse`
- `education-cloud/src/server/services/posting.ts` — `postEntry`
- `education-cloud/prisma/schema.prisma` — `TuitionReceipt`, `TuitionInvoice`, `TradeDocument`, `JournalEntry` (`@@unique([companyId, sourceEntryId])`)

Covered functions, last confirmed against product commit `d36223fac25dd77822960fbe3801a79dabeab577`:

| Model action | Code |
|---|---|
| `ReadReceipt` | `confirmTuitionReceipt` loads the receipt; `CONFIRMED` returns `alreadyConfirmed` |
| `CheckPaid` | rejects when invoice TradeDocument or TuitionInvoice status is `PAID` |
| `Aggregate` | sums other `CONFIRMED` receipts on the same invoice |
| `CheckRemaining` | rejects amount greater than remaining |
| `CreateDoc` | `createTradeDocument` always inserts a new RECEIPT; `sourceId` is `tuition-receipt:<id>` and is **not** unique |
| `Post` | `issueTradeDocument` → `postOrReuse` with `sourceEntryId` `tdoc:receipt:<new doc id>`; full-amount receipt marks the invoice document `PAID` |
| `Mark` | transaction sets receipt `CONFIRMED` and invoice `PARTIAL`/`PAID` |
| `Crash` | process dies after `Post` and before `Mark`; clerk retries confirm |

Move the sync commit forward only after you confirm the model still matches those functions at the new commit.

## Property

1. **At most one journal per tuition receipt.** Harm: the same parent payment is booked twice.
2. **Posted receipt journals never exceed the invoice total.** Harm: AR is over-credited and the invoice looks overpaid.
3. **A confirmed receipt has exactly one post.** Harm: the receipt row and the ledger disagree.
4. **No orphan post.** If confirm has finished or crashed back to idle, a posted receipt is `CONFIRMED`. Harm: money is in the ledger while the receipt stays pending.

## How to run

Java 11+ is required. From the repo root:

```bash
.cursor/skills/verify-tuition-receipt-confirm/run.sh
```

`run.sh` downloads pinned `tla2tools.jar` v1.7.4 if needed, runs TLC, then replays on the real code. Real-code replay needs `education-cloud` Postgres (`DATABASE_URL`) and Chrome for receipt PDFs. Set `SKIP_REPLAY=1` to run TLC only.

TLC only:

```bash
.cursor/skills/verify-tuition-receipt-confirm/run-tlc.sh Sequential
.cursor/skills/verify-tuition-receipt-confirm/run-tlc.sh SameReceipt
.cursor/skills/verify-tuition-receipt-confirm/run-tlc.sh TwoReceipts
.cursor/skills/verify-tuition-receipt-confirm/run-tlc.sh RetryAfterPost
.cursor/skills/verify-tuition-receipt-confirm/run-tlc.sh FullCrash
```

Read every TLC result with the pstack `/statechart` skill. Work in a scratch folder outside the repo, copy `TuitionReceiptConfirm.tla` next to the `MC*.tla` you are checking, and pass the matching `.cfg`.

## How to read a result

- **Sequential must pass.** One clerk, one full receipt, no crash. If it fails, the model drifted or sequential confirm is broken.
- **SameReceipt / TwoReceipts / RetryAfterPost / FullCrash currently fail** on product commit `d36223fac25dd77822960fbe3801a79dabeab577`. Those failures are bugs in `confirmTuitionReceipt`, not modeling errors, because `replay.ts` reproduced them on Postgres.
- If a previously failing config **passes**, do not celebrate yet. Either the bug was fixed, or the model/property was weakened. Re-read the covered functions, replay on real code, and only then update the findings in this skill.
- If TLC fails and `replay.ts` cannot reproduce the path, the model is wrong. Fix the model, not the product, unless the user asked for a product fix.
- Sequential real-code guards in `replay.ts` (`VERIFY_MODE=sequential`) must hold: second confirm of the same receipt is idempotent; a second sequential $600 receipt on a $1000 invoice is rejected.

## Current findings (do not weaken the model to hide these)

On `d36223fac25dd77822960fbe3801a79dabeab577`, `confirmTuitionReceipt` is check-then-act with no row lock and no unique receipt-document key.

1. **Same receipt, two concurrent confirms.** Both reads see `PENDING`. Both create a RECEIPT document. Both post Dr 1102 / Cr 1120. Replay: 6/6 trials posted **two** journals, bank debit **2000.00** on a **1000.00** invoice, receipt left `CONFIRMED`.
2. **Two $600 receipts, concurrent confirm, $1000 invoice.** Both aggregates see remaining 1000. Both post. Replay: 6/6 trials confirmed sum **1200.00**, bank debit **1200.00**, invoice status `PARTIAL`.
3. **Crash after post, partial $400 receipt, retry.** First post succeeds, receipt stays `PENDING`. Retry creates a second document and posts again. Replay: two journals, bank debit **800.00**, receipt then `CONFIRMED`.
4. **Crash after post, full $1000 receipt, retry.** `issueTradeDocument` already marked the invoice document `PAID`. Retry throws `學費單已付清`. Replay: one journal for **1000.00**, receipt stays `PENDING`.

Why: `createTradeDocument` does not reuse `sourceId`; journal idempotency is per trade-document id (`tdoc:receipt:<doc.id>`), not per tuition receipt; remaining-balance and `PAID` checks run before any lock; `Mark` is a later transaction.

## Bounds and assumptions

- One company, one invoice, one or two receipts, one or two confirm workers.
- Amounts are the constants in each `MC*.tla` (1000/1000, 600+600, 400, 1000).
- `postEntry` itself is treated as atomic and serialized; the race is above it.
- Crash is modeled only between `Post` and `Mark`.
- OCR matching, PDF bytes, notifications, refunds, voids, and WhatsApp/bot confirm are out of scope.
- education-bot `confirmTuitionReceipt` is a different code path and is not covered.

## If you change the covered code

1. Update `TuitionReceiptConfirm.tla` from the new code before rerunning. Keep one await as one action.
2. Do not drop an invariant to make TLC pass.
3. Replay every counterexample with `replay.ts`.
4. Break the property on purpose (for example comment out the remaining-balance check), confirm Sequential real-code replay fails, then drop the scratch change.
5. Update the coverage table and sync commit only after the model matches the code again.

After merges that touched covered files without rerunning this skill, use `/maintain-formal-verification-skill`.
