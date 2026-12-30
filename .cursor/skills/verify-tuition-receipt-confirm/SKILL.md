---
name: verify-tuition-receipt-confirm
description: "Model-check education-cloud confirmTuitionReceipt for double-post, overpay, and crash-retry bugs. Use when changing tuition receipt confirm, issueTradeDocument receipt posting, or tuition invoice paid/partial status."
---

# Verify tuition receipt confirm

`confirmTuitionReceipt` must post each tuition receipt at most once, and posted receipt amounts must never exceed the tuition invoice total. A break double-counts bank deposits and AR credits.

This skill checks that promise with a TLA+ model of the real confirm steps, then replays concurrent confirm and crash-retry on Postgres.

## When a change touches this check

Re-run this skill if the diff touches any of:

- `education-cloud/src/server/services/education.ts` — `confirmTuitionReceipt`, `lockTuitionInvoiceAndReceipt`, `claimedTuitionAmount`, `findTuitionReceiptDocument`, `refundTuitionReceipt`, `voidTuitionInvoice`
- `education-cloud/src/server/services/trade-documents.ts` — `createTradeDocument`, `issueTradeDocument`, `postOrReuse`
- `education-cloud/src/server/services/posting.ts` — `postEntry`
- `education-cloud/prisma/schema.prisma` — `TuitionReceipt`, `TuitionInvoice`, `TradeDocument`, `JournalEntry`
- `education-cloud/prisma/migrations/20261230140000_tuition_receipt_source_unique/`

Covered functions, last confirmed against product commit `3a0874cb29365e42cb2b1b16c2bf43dac95af255`:

| Model action | Code |
|---|---|
| `Claim` | locked transaction: `FOR UPDATE` on `tuition_invoices` and `tuition_receipts`; remaining counts other `CONFIRMED` receipts plus receipts that already have `tradeDocumentId`; find or create RECEIPT with `sourceId` `tuition-receipt:<id>` |
| `Post` | `issueTradeDocument` → `postOrReuse`; concurrent `sourceEntryId` conflict reuses the existing journal |
| `Mark` | locked transaction sets receipt `CONFIRMED` and invoice `PARTIAL`/`PAID`; already `CONFIRMED` is a no-op |
| `Crash` | process dies after `Post` and before `Mark`; retry reuses the same document and journal, then marks `CONFIRMED` |

Move the sync commit forward only after you confirm the model still matches those functions at the new commit.

## Property

1. **At most one journal per tuition receipt.** Harm: the same parent payment is booked twice.
2. **Posted receipt journals never exceed the invoice total.** Harm: AR is over-credited and the invoice looks overpaid.
3. **A confirmed receipt has exactly one post.** Harm: the receipt row and the ledger disagree.
4. **No orphan post after confirm finishes.** Harm: money is in the ledger while the receipt stays pending.
5. **At most one RECEIPT document per tuition receipt.**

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

- **Every TLC config must pass.** If one fails, either the model drifted or confirm is broken again.
- Replay must also pass: concurrent confirm of the same receipt posts once; two concurrent $600 receipts on a $1000 invoice confirm only one; crash after post then retry confirms without a second journal.
- If TLC fails and `replay.ts` cannot reproduce the path, the model is wrong. Fix the model, not the product, unless the user asked for a product fix.
- Sequential real-code guards in `replay.ts` (`VERIFY_MODE=sequential`) must hold: second confirm of the same receipt is idempotent; a second sequential $600 receipt on a $1000 invoice is rejected.

## Current findings

The earlier check-then-act bugs are fixed on this branch:

- invoice/receipt `FOR UPDATE` claim
- remaining balance counts claimed receipts
- one RECEIPT document per `tuition-receipt:<id>` (partial unique index)
- crash retry reuses that document and journal
- `postOrReuse` recovers a concurrent `sourceEntryId` winner even after `postEntry` turns P2002 into `CHAIN_CONFLICT`

## Bounds and assumptions

- One company, one invoice, one or two receipts, one or two confirm workers.
- Amounts are the constants in each `MC*.tla` (1000/1000, 600+600, 400, 1000).
- `Claim` is one locked transaction. `postEntry` is treated as atomic.
- Crash is modeled only between `Post` and `Mark`.
- OCR matching, PDF bytes, notifications, refunds, voids, and WhatsApp/bot confirm are out of scope.
- education-bot `confirmTuitionReceipt` is a different code path and is not covered.

## If you change the covered code

1. Update `TuitionReceiptConfirm.tla` from the new code before rerunning. Keep one await as one action, except the claim transaction, which is one locked step in the code.
2. Do not drop an invariant to make TLC pass.
3. Replay with `replay.ts`.
4. Break the property on purpose (for example comment out the remaining-balance check), confirm Sequential real-code replay fails, then drop the scratch change.
5. Update the coverage table and sync commit only after the model matches the code again.

After merges that touched covered files without rerunning this skill, use `/maintain-formal-verification-skill`.
