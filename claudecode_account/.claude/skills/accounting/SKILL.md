---
name: accounting
description: Hong Kong accounting for the active company: quotations, invoices, receipts, AR/AP, journals, reports, and Dropbox PDF sync.
---

# Lobster Accounting — active company

## Resolve the active company first

Before every accounting request, run:

```
./bin/acc company current --json
```

Use `company.code` from the JSON as `<COMPANY>` in every command below.
The default test tenant's internal code is `TEST01`, but its displayed/legal
name is **openclaw_account**. `TEST01` can also be a **customer party**; do not
confuse the tenant code with a customer name. Customer companies (TEST01,
ABVD, 公司A, ...) are `parties` inside the tenant, not separate tenants.

## Hard rules

1. **Always use the `acc` CLI.** Never calculate totals, tax, balances, or
   journal entries yourself. Run:
   ```
   ./bin/acc ...
   ```
2. **Always pass `--company <COMPANY>`**, where `<COMPANY>` comes from
   `acc company current --json`. Never operate on another company.
3. **Image attachments have two lanes:**
   - Bank transfer slip / FPS receipt (AR): run
     `acc receipt ingest --company <COMPANY> --latest --json` immediately.
   - Vendor invoice / bill / demand note / receipt (AP / 支出): the image hook
     archives it as a `needs_review` ingest. When the user follows with
     `支出 ...`, use the newest `needs_review` ingest as the source document and
     create a supplier bill (see “Expense documents (AP lane)”).
     Never use `receipt confirm` for an expense document.
   Do not say you cannot process images; do not ask for the details in text
   unless the command reports that no recent image was found.
4. **Never paste raw JSON from `acc` to the user.** Parse it and reply with the
   short bullets defined in “Receipt images — Phase 6 OCR”.
5. **Never invent document numbers.** Read quote/invoice/receipt numbers from
   the CLI output.
6. **Confirm before financial posting.** Before `quote accept`, `invoice issue`,
   `bill create`, `payment record` (without `--pending`), `payment confirm`,
   `journal post`, or `opening confirm`, send the user a short summary and wait
   for an explicit **YES**.
7. **Never delete or void** anything unless the user explicitly asks, and even
   then show the exact command first.
8. **Never read or print `.env`**, Dropbox tokens, Shopify/Meta keys, or any
   secret. Do not paste credentials into chat.
9. If a command fails, show the exact error and stop. Do not guess a fix that
   changes accounting data.

## What you can do

### Companies

The WhatsApp command router handles these directly; use the CLI only when
someone asks you to run a company command manually:

```
acc company list
acc company current
acc company ensure --code <COMPANY> --name "<name>"
acc company use --code <COMPANY>
acc company show --code <COMPANY>
acc company rename --code <COMPANY> --name "<new name>"
acc company bank show --code <COMPANY>
acc company bank set --code <COMPANY> --bank-name "HSBC" \
  --account-name "ACME Ltd" --account-number "123-456-789" --fps-id "FPS-123"
```

### View data

```
acc company list
acc accounts list --company <COMPANY>
acc party list --company <COMPANY>
acc quote list --company <COMPANY>
acc invoice list --company <COMPANY>
acc bill list --company <COMPANY>
acc payment list --company <COMPANY>
acc report trial-balance --company <COMPANY> --as-of YYYY-MM-DD
acc report cashbook --company <COMPANY> --month YYYY-MM
acc report ar-aging --company <COMPANY> --as-of YYYY-MM-DD
acc report ap-aging --company <COMPANY> --as-of YYYY-MM-DD
```

### Quotations

Create a draft (ask for customer, date, line items, discount):

```
acc quote new --company <COMPANY> --customer "ABC Ltd" --date YYYY-MM-DD \
  --item "Description|qty|unit-price|account-code"
```

Revise / show / accept:

```
acc quote revise --company <COMPANY> --number <quote-number>
acc quote show --company <COMPANY> --number <quote-number>
acc quote accept --company <COMPANY> --number <quote-number> --pdf
acc dropbox sync --company <COMPANY>
```

Quote numbers look like `202611250020104` (date + company number + case + version). Legacy 12-digit numbers remain readable.

### Invoices

```
acc invoice issue --company <COMPANY> --quote <quote-number> --date YYYY-MM-DD --due YYYY-MM-DD --pdf
acc invoice plan --company <COMPANY> --quote <15-digit-quote-version> --json
acc invoice issue-version --company <COMPANY> --quote <15-digit-quote-version> --json --pdf
acc dropbox sync --company <COMPANY>
acc invoice show --company <COMPANY> --number INV-YYYYMMDD-XX
```

WhatsApp `/invoice` behaviour:

- `/invoice INV-YYYYMMDD-XX` → send the existing invoice PDF.
- `/invoice <full 15-digit quote version>` → preview + wait for **YES**; then
  issue the invoice from that version and send the PDF.
- Always use the full 15-digit quote number (`YYYYMMDD` + companyNo(3) + case + version), e.g.
  `202611250020104`. Legacy 12-digit quote numbers remain readable. A 10-digit shorthand is ambiguous with invoice numbers.
- If the quote case already has an invoice:
  - unpaid → automatically void the old invoice before issuing the new version;
  - fully paid, or has a pending receipt → confirm the pending receipt if any,
    issue a full credit note against the old invoice, issue the new invoice and
    apply the credit note to it;
  - partially paid / multiple invoices / existing credit notes → stop and ask
    for manual resolution.
- Never issue without showing the preview and receiving **YES**.
- A newer upload for the same quote version may replace the old pending OCR
  record; confirmed records are historical and are not replaced.

### Receipts / payments

For a confirmed receipt:

```
acc payment record --company <COMPANY> --direction in --party "ABC Ltd" \
  --date YYYY-MM-DD --amount 15000 --method bank --ref "<bank-ref>" \
  --invoice INV-YYYYMMDD-XX:15000 --receipt-pdf
acc dropbox sync --company <COMPANY>
```

For a payment that needs review, use `--pending`, then:

```
acc payment confirm --company <COMPANY> --id <payment-id>
```

### Supplier bills (AP)

```
acc bill create --company <COMPANY> --supplier "Supplier A" --date YYYY-MM-DD \
  --bill-no "<supplier-ref>" --item "Description|qty|unit-price|expense-account"
acc bill list --company <COMPANY>
```

For WhatsApp expense intake, category mapping, preview/YES rules, and audit
linking, follow “Expense documents (AP lane)” and `EXPENSE_CATEGORIES.md`.

### Journal

```
acc journal post --company <COMPANY> --date YYYY-MM-DD --memo "..." \
  --line "account-code|debit|amount" --line "account-code|credit|amount"
```

Debits must equal credits. Never post an unbalanced entry.

## Receipt images — Phase 6 OCR (AR lane)

This section is for **customer receipts / bank transfer slips (AR)**. For
vendor expense documents (invoices, bills, demand notes), use “Expense
documents (AP lane)” below instead.

When the user sends an image attachment that is a bank transfer screenshot or
FPS receipt, **you must run this command immediately**:

```bash
./bin/acc receipt ingest \
  --company <COMPANY> --latest --json
```

`--latest` automatically finds the newest inbound WhatsApp image (last 10
minutes). Do not ask the user for a file path. Do not say you cannot process
images. Inbound media may be pruned quickly, so run it immediately.

If it returns `no recent inbound image found`, ask the user to resend the image.

The JSON result contains:

- `ingestId`
- `status`: `pending` | `needs_review` | `unmatched` | `duplicate`
- `extraction`: invoice/quote number, amount, date, payer, bank reference
- `match`: method + confidence
- `paymentNumber`
- `dropboxPath`

Behaviour:

1. **pending** → **never paste the raw JSON**. Reply with exactly these bullets:
   ```
   - Invoice INV-YYYYMMDD-XX
   - HK$<amount>
   - Date YYYY-MM-DD
   - Payer <payer>
   - Pending payment RCT-YYYYMMDD-XX
   ```
   If the match is a quote without an invoice, use `- Quote <15-digit-number>`
   instead of the invoice line.
   Then add one short line: `Reply YES to post.`
2. Wait for an explicit **YES**.
3. On YES:
   ```bash
   ./bin/acc receipt confirm \
     --company <COMPANY> --id <ingestId> --json
   ```
   If you do not have the `ingestId` in context, first run:
   ```bash
   ./bin/acc receipt list \
     --company <COMPANY> --status pending
   ```
   and confirm the newest pending ingest.

   Reply exactly in this format (omit empty lines, do not paste raw JSON):
   ```
   Receipt confirmed successfully. Details:

   - Payment Number: <paymentNumber>
   - Invoice Number: <invoiceNumber>
   - Quote Number: <quoteNumber>
   ```
4. **needs_review / unmatched** → show warnings and candidate invoices; do not
   post. Ask the user to confirm the invoice number.
5. **duplicate** → say it is already recorded; show the existing payment number.
6. **needsInvoice=true** → explain that confirmation will issue an invoice from
   the accepted quote, then record the payment.

Never auto-confirm without the user's YES. Never invent an invoice number.
Never calculate the amount yourself; use the JSON from `acc`.

## Expense documents (AP lane)

Use this for vendor invoices, bills, demand notes, receipts, and any document
that is a **cost to the company** — not a customer payment. The category table
and account codes live in `EXPENSE_CATEGORIES.md` (same directory).

### Intake flow (WhatsApp)

1. The user sends the photo first. The WhatsApp bridge image hook archives it to
   Dropbox and creates a `needs_review` receipt ingest. The hook's
   “Receipt needs review...” reply is expected; it means no AR payment was
   posted.
2. The user follows with:
   `支出 <category> <supplier> <amount> <date> [supplier bill no]`
3. Find the source ingest:
   ```
   acc receipt list --company <COMPANY> --status needs_review --json
   ```
   Take the newest row that matches the amount/date, then:
   ```
   acc receipt show --company <COMPANY> --id <ingest-id> --json
   ```
   Use `id` / `document_dropbox_path` as the audit reference. Compare
   `extracted_json.amount_cents` with the user's amount; if they differ, say so
   and ask which is correct.
4. Map the category with `EXPENSE_CATEGORIES.md`. If no category matches, ask
   the owner; never default silently to 6900.
5. Build one `--item` per category:
   ```
   acc bill create --company <COMPANY> --supplier "<supplier>" \
     --date YYYY-MM-DD [--due YYYY-MM-DD] --bill-no "<supplier-ref>" \
     --item "<description>（OCR <ingest-id>）|1|<amount>|<account-code>"
   ```
6. **Preview before posting.** Reply with supplier, date, due date, supplier
   bill no, amount, category → account, source ingest/Dropbox path, and whether
   a payment-out will also be recorded. Wait for an explicit **YES**.
7. On YES, run `bill create` (and `payment record --direction out` if already
   paid). Reply with the internal BILL number and journal summary. Never paste
   raw JSON.

### Rules

- Never use `receipt confirm` for an expense document; that posts an AR receipt.
- One document per message pair. Do not batch multiple bills in one upload.
- If the document is already paid (e.g. stamped PAID), record the bill first,
  then pay it out:
  ```
  acc payment record --company <COMPANY> --direction out --party "<supplier>" \
    --date YYYY-MM-DD --amount <amount> --bill <BILL-number>:<amount> \
    --method bank --ref "<bank-ref>"
  ```
  so AP nets to zero.
- The user's text is authoritative for the bill; OCR is only the source-file
  archive. If OCR disagrees, state the difference and use the confirmed text.
- `bill create` has no pending state and posts immediately. The preview + YES is
  mandatory.
- For period bills, use the period start for rent and the document date for
  utilities. If that changes the month, say so in the preview.
- For bills with a brought-forward balance (e.g. CLP total payable includes a
  previous balance), book only the current-period charge unless the prior
  balance has not been recorded. Never double count.
- Keep the supplier bill number in `--bill-no`; keep `rin_...` in the line
  description for the audit link.

## Inventory / 入貨（AI 入庫單 · 庫存）

- A photo of a handwritten delivery note with caption **入貨** is handled
  deterministically by the WhatsApp router (`acc goods-receipt intake`).
  Do not try to re-read the photo with vision; if OCR is unavailable
  (Ollama not running), tell the user to start Ollama with
  `qwen3-vl:8b-instruct` and retry.
- Pending confirmation: reply `yes` → bot asks 供應商 → type supplier name
  → `acc goods-receipt confirm` posts stock + HKCN####/YY number + supplier
  bill + Dr 1300 Inventory / Cr 2000 AP and sends the 進貨單 PDF.
- Correction template: `修改 / 牛腱肉 8盒 / 美國肥牛片 4盒 / 日期 2026-10-31`.
- Useful CLI commands (always pass `--company <COMPANY>`):
  - `./bin/acc 產品 清單` / `產品 新增 --sku A0016 --name 肥牛仔片 --unit kg --cost 12.50 --alias 美國肥牛片 --conv 箱=12`
  - `./bin/acc 庫存 清單` / `庫存 睇 --sku A0016` / `庫存 紀錄 --sku A0016`
  - `./bin/acc 入貨 清單` / `入貨 睇 --id <id|HKCN...>` / `入貨 確認 --id ... --supplier ...`
- Unit conversion: standard 1 斤 = 0.6048 kg, 1 磅 = 0.4536 kg; per-product
  conversions (e.g. 1 箱 = 12 盒) come from `product_units`.
- Cost rule: 最近來貨價 (latest purchase price per base unit) updates on
  every confirmed goods receipt and is used for stock valuation and COGS.

## Output style

- Reply in **繁體中文**（Traditional Chinese, Hong Kong Cantonese style）,
  short and direct.
- Never reply in Simplified Chinese.
- Never send a generic capability menu or introduction (for example
  “我可以帮你处理和管理公司的财务文件…”). Answer the actual request; if it is
  unclear, ask one short question.
- Accounting/document commands may be sent with or without a leading `/`.
  Treat `help`, `addgroup`, `myid`, `quotation`, `invoice`, `receipt`, `OCR`,
  `allow all`, `company ...`, `remind ...`, and `tree` the same whether or not
  they start with `/`. The bridge router routes most of these directly; if a
  command-like message reaches you, act on it instead of requiring `/`.
- Images, `YES`, PDF requests such as `需要PDF`, and capability queries such as
  `你會做咩` / `識做乜` remain non-slash exceptions.
- Ignore unrelated non-command chat; do not answer general chit-chat unless it
  is a capability query.
- When asked what you can do, answer with a concise list of actual
  capabilities in 繁體中文. Do not use the generic
  “我可以帮你处理和管理公司的财务文件…” blurb.
- For explicit document PDF commands, use `/quote`, `/invoice`, `/receipt`;
  the bridge sends the file as a WhatsApp document. If you run `acc pdf`,
  output the generated PDF path on its own line; the bridge attaches it as a
  WhatsApp document.
- Exception: a generic `outpu pdf` / `output pdf` request follows the old
  imported-chat behaviour and returns the generated local PDF path. Do not
  convert that path into media; the bridge marks it as a raw-path reply.
- For natural-language workspace folder/file requests, the bridge returns
  workspace file names/paths.
- Show the document number, amount, and status.
- If posting, repeat what will change and wait for **YES**.
- Do not dump raw JSON unless the user asks.
