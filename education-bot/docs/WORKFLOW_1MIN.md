# One-Minute Receipt Workflow — Design & Review

> Target: a busy closing accountant uploads a receipt photo and has it saved in SQLite + Dropbox + the accounting record in **under 60 seconds**, with **one confirmation tap**.

---

## 1. User story

> 「我每個月結帳好忙。客人 WhatsApp 傳張過數截圖俾我，我想一 send 就入好數，唔想開電腦、唔想填十幾個欄。」

Target flow:

```text
1. 客人／同事 send 收據相片去 WhatsApp
2. Bridge 即刻下載原檔（WhatsApp media 會過期）
3. 一個 command：acc receipt ingest --company LAC --file receipt.jpg
4. qwen3-vl:8b-instruct OCR + 第二 OCR cross-check
5. gpt-oss:120b 結構化成 JSON
6. 用 quote/invoice number 配對；配唔到用 amount + date + payer
7. 原檔上傳 Dropbox；SQLite 寫 documents + pending payment
8. Bot 回一個 summary + 「確認 / 取消」
9. 用戶回 YES → post journal、更新 AR、generate receipt PDF
10. Bot 回「已入帳 RCT-20201125-01」
```

The user should only need to:

1. Send the photo.
2. Tap/confirm once.

Everything else must be automatic.

---

## 2. Current status

| Component | Status |
|---|---|
| Payment number (`RCT-...` / `PAY-...`) | ✅ Phase 3 |
| Pending payment → confirm | ✅ Phase 2 |
| Receipt PDF | ✅ Phase 3 |
| Document hash + `documents` table | ✅ Phase 2 schema |
| PDF document audit | ✅ Phase 3 |
| Dropbox API upload | ⏳ Phase 4 |
| Bridge WhatsApp skill | ⏳ Phase 5 |
| OCR (`qwen3-vl`) + structured extraction | ⏳ Phase 6 |
| One-step `receipt ingest` command | ⏳ Phase 6 |
| JSON output for the bridge | ⏳ Phase 5 |

**Important:** the end-to-end 1-minute test cannot pass until Phase 4 (Dropbox) and Phase 6 (OCR) are done. This document fixes the UX contract now so those phases are built to the right shape.

---

## 3. Command contract (to implement in Phase 6)

```bash
acc receipt ingest \
  --company LAC \
  --file /path/to/receipt.jpg \
  [--json] \
  [--auto-confirm]
```

Returns JSON (for the bridge):

```json
{
  "status": "pending_confirmation",
  "document_id": "doc_...",
  "payment_id": "pay_...",
  "payment_number": "RCT-20201125-01",
  "match": {
    "method": "invoice_number",
    "invoice_number": "INV-20201124-01",
    "party": "ABC Ltd",
    "amount_cents": ***,
    "confidence": 0.96
  },
  "dropbox_path": "/Apps/LobsterAccounting-Test/companies/LAC/receipts/RCT-20201125-01/receipt.jpg",
  "needs_confirmation": true,
  "warnings": []
}
```

Then:

```bash
acc payment confirm --company LAC --id pay_...
```

Only `confirmed` payments post journals and generate receipt PDFs.

---

## 4. Timing budget

| Step | Target | Notes |
|---|---:|---|
| Download WhatsApp media | < 2s | Do it immediately; URLs expire |
| Save temp + SHA-256 | < 0.1s | Local disk |
| qwen3-vl OCR | 2–5s | 8B on M5 Ultra, one image |
| Second OCR cross-check | < 1s | Local Tesseract/Vision |
| gpt-oss structuring | 1–3s | JSON schema; no arithmetic |
| SQLite match + pending payment | < 0.2s | WAL, short transaction |
| Dropbox upload | 1–3s | Original image; retry if needed |
| Bot summary | < 1s | WhatsApp reply |
| **System total** | **< 15s** | Before user confirmation |
| **User total** | **< 60s** | Including one tap |

If OCR is slow, reply immediately with "收到，處理中" and send the summary when ready. Do not make the user wait in silence.

---

## 5. Failure handling (must not block the user)

| Situation | Behaviour |
|---|---|
| OCR low confidence | Save to `INBOX`, ask for a clearer photo or 2–3 fields |
| Amount/date/ref mismatch between OCR engines | Mark `needs_review`; no auto-post |
| Quote/invoice number not found | Fuzzy match by amount + date + payer; show candidates |
| Duplicate file (SHA-256) | Link to existing document; do not create a second payment |
| Dropbox upload fails | Keep local copy; retry queue; tell user it is saved locally |
| Payment already recorded | Show existing payment; do not double-post |
| Multiple receipts for one invoice | Allow multiple `RCT-...`; partial payment allocation |
| User says NO | Keep pending; do not post; leave file in inbox |

---

## 6. File naming and storage

Original image:

```text
/Apps/LobsterAccounting-Test/companies/LAC/receipts/RCT-20201125-01/receipt.jpg
```

If the OCR match resolves to a quote/invoice number, also mirror a named copy:

```text
/Apps/LobsterAccounting-Test/companies/LAC/quotations/202011230103/LAC-202011230103_RCT-20201125-01.jpg
```

Rules:

- First receipt: `LAC-202011230103.jpg`
- Additional receipt: `LAC-202011230103_RCT-20201125-01.jpg`
- Unmatched: `LAC_INBOX_20261123_<hash8>.jpg`
- OCR JSON sidecar: same basename `.ocr.json`
- Never overwrite; dedupe by SHA-256 / Dropbox content hash.

---

## 7. Acceptance criteria

- [ ] User sends one photo; system replies with a summary.
- [ ] One confirmation posts the payment and updates AR/AP.
- [ ] SQLite row exists and is audited.
- [ ] Original image exists in Dropbox under the correct company.
- [ ] Duplicate upload does not double-post.
- [ ] Low confidence never auto-posts.
- [ ] Partial payments work.
- [ ] Receipt PDF can be generated after confirmation.
- [ ] System time < 15s; user time < 60s.

---

## 8. Concurrency note

One CLI process per WhatsApp message is not enough for multiple users. Phase 5 should expose a long-running local accounting service (or bridge router) with a **single write queue per company**, so:

- SQLite never gets simultaneous writers.
- Dropbox retries are serialized.
- Payment confirmation is idempotent.

CLI commands remain the low-level interface; the service wraps them.
