# 政行助手 — Phase 6 Report (OCR Receipt Ingest)

- Date: 2026-11-23
- Status: **Complete + polish complete** — WhatsApp image → auto OCR hook → pending payment → YES → posted
- Company: `TEST01` / `openclaw_account`
- Models: `qwen3-vl:8b-instruct` + Tesseract (`eng`) + `gpt-oss:120b`

---

## Target

Make a busy accountant able to:

1. Send a receipt photo to WhatsApp.
2. Get it OCR'd and matched to an invoice/quote.
3. Save the original into Dropbox under the company/quote number.
4. Create a pending payment in SQLite.
5. Confirm with one **YES**.
6. Post the journal, mark the invoice paid, and generate a receipt PDF.

Target: under 60 seconds of user time, one confirmation.

---

## Process

### OCR pipeline

```
WhatsApp image (JPG/PNG)
→ copy to local inbox
→ SHA-256 duplicate check
→ qwen3-vl:8b-instruct reads the receipt
→ Tesseract (eng) cross-checks digits
→ gpt-oss:120b structures the JSON
→ zod validation + amount/date/invoice normalization
→ match to invoice / quote / fuzzy candidate
→ Dropbox upload
→ SQLite document + receipt_ingests + pending payment
```

Features:

- `acc receipt ingest --company TEST01 --latest --json`
  - `--latest` finds the newest inbound WhatsApp image automatically.
  - `--file <path>` for local files.
  - `--invoice <number>` to force a match.
- `acc receipt confirm --company TEST01 --id <ingest-id> --json`
  - Posts the pending payment.
  - Moves the original image in Dropbox from `inbox/` to the quote folder.
  - Generates a receipt PDF.
  - Syncs the PDF to Dropbox.
- `acc receipt list --company TEST01 --status pending`
- `acc receipt show --company TEST01 --id <ingest-id>`

Matching rules:

1. Exact invoice number.
2. Exact quote number; if an invoice already exists, use it; otherwise the quote
   is staged and an invoice is issued on confirmation.
3. Fuzzy match by amount + payer + issue date.
4. No match → `needs_review` / `unmatched`, file stays in INBOX.

Safety:

- Duplicate image (same SHA-256) is not ingested twice.
- No payment is posted until the user replies **YES**.
- Low confidence / amount disagreement / amount above invoice balance → review.
- Raw JSON is for the agent only; the WhatsApp user sees a short bullet summary.

### Code

```
src/ocr/types.ts          # extraction types
src/ocr/ollama.ts         # qwen3-vl + gpt-oss calls
src/ocr/tesseract.ts      # second OCR (eng)
src/ocr/extract.ts        # JSON parsing, normalization, warnings
src/services/receipt-ingest.ts  # ingest, match, pending payment, confirm
src/cli/receipt.ts        # acc receipt ...
src/db/migrations/company/004_receipt_ingest.sql
```

### Issues fixed during the phase

| Issue | Fix |
|---|---|
| Tesseract `chi_tra+eng` produced a traineddata error | Switched to `eng`; qwen3-vl handles Chinese |
| Agent said “cannot process image” and did not use the media path | Added `--latest` to find inbound media automatically |
| Agent dumped raw JSON to WhatsApp | Skill/AGENTS now require the 5-line summary, never raw JSON |
| Greeting / image description only | The agent now has an explicit receipt flow and a direct command contract |

---

## Real test

### CLI (first real OCR)

- Image: `/tmp/phase6-receipt.png`
- Invoice: `INV-20201124-02`
- Amount: HK$***
- Result: pending `RCT-20201125-02` → confirmed
- Dropbox: `/companies/TEST01/quotations/202011230201/TEST01-202011230201.png`
- Receipt PDF generated and synced

### WhatsApp end-to-end

Image sent from personal WhatsApp to the OpenClaw test number:

- Invoice: `INV-20201124-03`
- Amount: HK$***
- Date: 2026-11-25
- Payer: Phase 6 Test Customer

OCR result:

```json
{
  "invoice_number": "INV-20201124-03",
  "amount_cents": ***,
  "payment_date": "2026-11-25",
  "payer": "Phase 6 Test Customer",
  "bank_reference": "FPS-PHASE6-001",
  "confidence": 0.95
}
```

Agent summary shown to the user:

```
- Invoice INV-20201124-03
- HK$***
- Date 2026-11-25
- Payer Phase 6 Test Customer
- Pending payment RCT-20201125-03
Reply YES to post.
```

User replied **YES**.

Confirmed result:

```
Receipt confirmed successfully. Details:
- Receipt ID: rin_4aa719ca-ea27-4d5e-acc1-687b2ecfaf48
- Payment Number: RCT-20201125-03
- Invoice Number: INV-20201124-03
- Quote Number: 202011230301
- Dropbox Path: /companies/TEST01/quotations/202011230301/TEST01-202011230301.jpg
- Receipt PDF: companies/TEST01/exports/receipts/RCT-20201125-03/TEST01_RCT-20201125-03.pdf
```

Verified:

| Check | Result |
|---|---|
| Invoice `INV-20201124-03` | ✅ paid, paid 250.00, balance 0.00 |
| Payment `RCT-20201125-03` | ✅ confirmed |
| Receipt ingest | ✅ confirmed |
| Dropbox original | ✅ 163,428 bytes at quote folder |
| Dropbox receipt PDF | ✅ 174,708 bytes |
| Local receipt PDF | ✅ 171 KB |
| Trial balance 2026-11-30 | ✅ Dr 850.00 = Cr 850.00 |
| Tests | ✅ 25/25 pass |
| Typecheck | ✅ clean |

---

## Phase 6 polish (complete)

- **Auto image hook**: local OpenClaw plugin `accounting-receipt` uses
  `before_agent_reply` to bypass the model for receipt images and YES.
- **Latency benchmark**: real WhatsApp image sent 18:08 GMT+8, hook replied
  18:09; hook log `ingest totalMs=21699` (**21.7s**) — within the <60s target.
- **Noise cleanup**: the default `Proactive check (test01)` automation was
  failing every 30 minutes (`System event queue is full`) and emitting
  `NO_REPLY` / failure messages. It has been disabled.
- **Late YES**: if the 15-minute auto-confirm state has expired, the hook lists
  pending receipts and confirms the single pending one; multiple pending
  receipts require `YES <ingest-id>`.

Details: `docs/PHASE_6_POLISH_REPORT.md`

---

## Current limitations

- Tesseract is English-only; qwen3-vl handles Chinese text.
- Images only; PDF input is accepted by extension but OCR support is not
  guaranteed.
- No auto-confirm: the user must reply **YES**.
- The model can be inconsistent if prompted loosely; the auto hook now bypasses
  the model for the critical receipt path.

---

## Next

Phase 6 and its polish are complete.

- **Phase 7** — credit notes, invoice/bill void, month-end close, P&L, balance
  sheet, bank statement import.
- Optional: batch receipt benchmark, better Chinese OCR.

---

## Artifacts

| Path | Purpose |
|---|---|
| `docs/SPEC.md` | Full spec |
| `docs/COMMANDS.md` | CLI commands |
| `docs/WORKFLOW_1MIN.md` | One-minute workflow design |
| `docs/PHASE_6_REPORT.md` | This report |
| `src/ocr/*` | OCR pipeline |
| `src/services/receipt-ingest.ts` | Matching + pending payment + confirm |
| `src/cli/receipt.ts` | Receipt CLI |
| `samples/phase3/*.pdf` | PDF samples |
