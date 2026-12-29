# WhatsApp Document PDFs — Quotation / Invoice / Receipt

- Date: 2026-11-24
- Status: Live on the `test01` WhatsApp account (9209 0333)
- Plugin: `accounting-receipt`
- Commands: `/quote`, `/invoice`, `/receipt`
- Admin only

---

## 1. What it does

Send a WhatsApp message to the accounting bot. It will:

1. Parse the message (or document number).
2. Use the **active company** (`acc company current --json`).
3. Create a quotation or look up an existing document.
4. Generate the **A4 PDF** from the HTML template.
5. Send the PDF back to the same WhatsApp chat as a document.

---

## 2. Create a quotation

### One-line shorthand（主要格式）

WhatsApp 指令有冇 `/` 開頭都可以；只係非指令文字會被忽略（圖片、`YES`、
PDF 請求、workspace folder/file 請求除外）。

```text
/quote <客戶> <服務> <數量>@<單價> [每行一個 item]
```

Example:

```text
/quote testtest service 200@2
SSERVER 500@1
POPO 1000@5
```

Lines without `@` continue the previous item's Description. The old
one-line `<service> <price> <qty>` groups are still accepted.

This means:

| Customer | Service | Unit price | Quantity | Amount |
|---|---|---:|---:|---:|
| testtest | service | 2 | 200 | 400 |
| testtest | SSERVER | 1 | 500 | 500 |
| testtest | POPO | 5 | 1000 | 5,000 |

- The first token is the optional customer; if omitted, the group default or
  the last explicit customer is used.
- Each line with `@` is one item: `<service> <quantity>@<unit price>`.
- Lines without `@` continue the previous item's Description.
- Date defaults to **today**.
- Names with spaces need quotes: `quote "Test Company" "Consulting service" 200@2`.
- `/quote ...` with a leading slash also works.

### Multi-line format（optional）

```text
/quote
客戶: ABC Ltd
日期: 2026-11-24
項目: Consulting service | 1 | 10000
項目: Software licence | 2 | 2500
有效期: 2026-12-24
備註: 30 日有效
折扣: 500
```

Fields:

- `客戶 / Customer` — required.
- `日期 / Date` — required; `YYYY-MM-DD` or `DD/MM/YYYY`.
- `項目 / Item` — repeatable; `description | qty | unit price` (optional 4th `| account-code`).
- `有效期 / Valid until` — optional.
- `備註 / Notes` — optional.
- `折扣 / Discount` — optional, HKD.

The bot replies with a WhatsApp document `LAC-<15-digit-quote-number>.pdf`.
The caption contains the quote number, for example:

```text
報價單 202011240000101
```

---

## 3. Retrieve an existing quotation

```text
/quote 202011240000101
```

Sends the existing quote PDF. The leading `/` is optional.

---

## 4. Invoice PDF / issue from a quote version

### Existing invoice

```text
/invoice INV-20201124-000-04
/invoice inv-20261124-001-04
```

Sends the invoice PDF for that invoice number. The leading `/` is optional;
letter case is optional. The PDF includes the invoice status (e.g. `PAID`
watermark when paid).

### Issue from a chosen quote version

```text
/invoice 202011240000104
```

Use the **full 15-digit quote number** (`YYYYMMDD` + company number + case + version). The bot
shows a preview: customer, version, amount, existing case invoice, and the
replacement action. Reply `YES` to post.

- No existing case invoice → issue the selected version.
- Existing unpaid invoice → void it, then issue the selected version.
- Existing fully paid invoice, or pending receipt → confirm pending receipts if
  any, issue a full credit note, issue the selected version, and apply the
  credit note to the new invoice.
- Partial payment, multiple invoices, or existing credit notes → blocked; ask
  for manual resolution.

The selected version may be `accepted` or `superseded`, but the quote case must
already be accepted. `/invoice` never posts without the preview + `YES`.

---

## 5. Receipt PDF

```text
/receipt RCT-20201125-04
/receipt rct-20261125-04
```

Sends the receipt PDF for that **incoming** payment. The leading `/` is optional;
letter case is optional. Receipts for outgoing payments (`PAY-...`) are not
supported.

---

## 6. Permissions / gating

- Only the owner / admins can use `/quote`, `/invoice`, `/receipt`.
- Unauthorised senders are silently ignored.
- The active company is resolved with `acc company current --json`.
- Quotes are created as **draft**. The bot does not accept the quote or issue an
  invoice automatically.
- Invoice/receipt retrieval is read-only; no financial posting.

---

## 7. Implementation flow

```text
WhatsApp message
→ bridge router before_dispatch
→ parse message (lib/documents.mjs)
→ acc quote new (for a new quote) or document lookup
→ acc pdf quote/invoice/receipt
→ copy PDF to ~/.claudecode-accounting/media/outbound/
→ ./bin/wa message send --media <pdf> --target <chat>
→ PDF delivered to WhatsApp
```

Why copy to `~/.claudecode-accounting/media/outbound/`? The bridge only allows outbound local
media under an allowed media directory. The project exports folder is outside
that allowlist, so the router copies the PDF to the media outbound directory
before sending, then removes the temporary copy.

---

## 8. Test

From WhatsApp (owner/admin):

```text
receipt rct-20261125-04
```

You should receive `LAC_RCT-20201125-04.pdf`.

For a new quote:

```text
quote testtest service 2 200 SSERVER 1 500 POPO 5 1000
```

This creates a quote for customer `testtest` with:

- `service` — unit price 2 × quantity 200 = 400
- `SSERVER` — unit price 1 × quantity 500 = 500
- `POPO` — unit price 5 × quantity 1000 = 5,000

Total: **5,900.00**. You should receive the quote PDF and a 15-digit quote number.

---

## 9. Notes / limits

- Uses the existing server-side HTML → A4 PDF template (`src/pdf/html.ts`), not
  the standalone `templates/quick-documents.html` form.
- Group messages are accepted with or without `@bot`; leading
  mentions are stripped before parsing.
- Chinese aliases are accepted: `報價` / `報價單` → quote, `發票` → invoice,
  `收據` → receipt.
- If the agent replies with a local PDF path, the bridge intercepts the outbound
  message, sends the PDF as a WhatsApp document, and cancels the path text.
- One A4 page per document; long quotes may need fewer lines.
- The quote number is 15 digits (`YYYYMMDD` + companyNo(3) + case(2) + version(2)); legacy 12-digit numbers remain readable.
- Invoice numbers: `INV-YYYYMMDD-NNN-##` (legacy `INV-YYYYMMDD-##` still readable); receipts: `RCT-YYYYMMDD-##`.
- The bot sends the PDF as a WhatsApp document; the recipient needs WhatsApp
  document download enabled.
