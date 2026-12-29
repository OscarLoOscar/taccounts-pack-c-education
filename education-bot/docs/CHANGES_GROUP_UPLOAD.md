# Group Upload / Filing / Dropbox — Implemented

> 2026-11-26  
> Covers: group binding, client_user/they_admin, batch intake, /file, /confirm, Dropbox, dedup.

## Implemented

- Group → company binding
- Group roles (`client_user`, `they_admin`, `we_super_admin`, `viewer`)
- Client upload batch with OCR
- `/file` prepare only (no Dropbox)
- `/confirm` accounting + Dropbox filing
- SHA-256 / pHash / OCR fingerprint duplicate detection
- Auto-upload generated quotation / invoice / receipt PDFs to service Dropbox
- Upload original 過數單 + receipt PDF at `/confirm`
- One-time group onboarding prompt
- Company number 15-digit quote/invoice numbering

## Database

Platform:

```text
src/db/migrations/platform/004_group_bindings.sql
src/db/migrations/platform/005_group_roles.sql
```

Company:

```text
src/db/migrations/company/012_upload_intake.sql
```

Tables:

```text
group_bindings
group_roles
upload_batches
upload_items
upload_events
```

## Commands

### Group / onboarding

```text
/group bind <公司名或CODE> [label]
/group show
公司名稱：ABC Ltd
/company name ABC Ltd
```

### Upload / filing

```text
/file list
/file
/file 1,3
/skip 2
/confirm
```

### Roles (CLI)

```bash
acc group role set --account test01 --group-jid <jid> \
  --external-id <phone> --phone +852... --role they_admin
```

Default for a non-admin member of a bound group is `client_user`.

## Permission model

| Action | ITE | 會計 | B / client |
|---|---|---|---|
| Upload image | ignored auto-intake | ignored auto-intake | ✅ intake |
| `/file` | ✅ | ✅ | ❌ |
| `/skip` | ✅ | ✅ | ❌ |
| `/confirm` | ✅ | ✅ | ❌ |
| Dropbox | ✅ | ✅ | ❌ |

- `they_admin` role can `/file` / `/confirm` even if not in legacy `access.json` admins.
- Owner/admins are also `they_admin` effectively.

## Workflow

### 1. Group start

```text
/group bind B "B + 會計"
```

First bind prompts once:

```text
請先設定公司名稱，例如：公司名稱：ABC Ltd，設定後才可以繼續出報價單、發票及收據。
```

B replies:

```text
公司名稱：B Company Ltd
```

### 2. Generated documents

When 會計 creates quotation / invoice / receipt:

- DB + local PDF saved
- PDF uploaded automatically to the shared service Dropbox
- No client Dropbox connection used

### 3. Client uploads

Client sends 1+ receipt images.

Bot:

- OCR
- SHA-256
- pHash
- OCR fingerprint
- Creates upload batch
- Sends batch card after 2.5s:

```text
📥 已收到 2 張上傳
Batch: ub_xxx

#1 HK$*** 2026-11-25 FPS-TEST-001
#2 HK$*** 2026-11-25 ref 123456

會計:
/file
/file 1,3
/skip 2
```

No Dropbox upload at this stage.

### 4. 會計 `/file`

```text
/file
```

Bot:

- Checks admin role
- Sets file type
- status = `ready_to_confirm`
- **Does not upload Dropbox**
- Reply:
  ```text
  ✅ 已準備 filing（未上 Dropbox）
  Batch: ub_xxx
  - 已準備：2
  /confirm
  ```

### 5. 會計 `/confirm`

```text
/confirm
```

Bot:

- For `receipt`:
  - Finds/allocates invoice
  - If quote accepted but no invoice, issues invoice
  - Creates and posts incoming payment
  - Generates receipt PDF
  - Uploads original to Dropbox
- For other types:
  - Uploads to Dropbox classification folder
- status = `filed`
- Reply includes payment numbers, no Dropbox absolute path

Dropbox path:

```text
/companies/<CODE>/receipts/YYYY/MM/<date>_<amount>_<ref>_<hash>.<ext>
```

## Duplicate handling

### Exact duplicate

- SHA-256 identical
- New upload item status = `duplicate`
- No OCR payment
- No Dropbox
- `/file` / `/confirm` skip

### OCR fingerprint duplicate

Normalized:

```text
bank_ref + payment_date + amount_cents + payer + payee
```

- status = `duplicate`
- no new Dropbox/payment

### pHash possible duplicate

- Hamming distance ≤ 5/64
- status remains `needs_review`
- extraction warning `Possible duplicate of ...`
- batch card shows `⚠️ 可能重複`
- 會計 can `/skip` or proceed

> `/link` and `/replace` commands are not implemented yet.

## Dropbox requirement

Dropbox is owned by the shared **會計 / BOT service account**, not by each client.

```bash
acc dropbox connect --service
```

- Client companies A/B/C/D do not connect Dropbox.
- `/confirm` uploads the original slip to the service Dropbox under:
  ```text
  /companies/A/receipts/YYYY/MM/
  ```
- Generated documents are uploaded automatically:
  ```text
  /companies/A/quotations/<quote-number>/...
  /companies/A/invoices/<invoice-number>/...
  /companies/A/receipts/<receipt-number>/...
  ```
- Without the service connection, `/confirm` fails; `/file` still works.

## Current live state

- TEST01 = company number `000`
- 18 legacy quotes renumbered to 15-digit
- Group bindings: none yet
- Migrations applied
- Backups:
  ```text
  platform/backups/platform-upload-20261126-110747.db
  companies/TEST01/backups/accounting-upload-20261126-110747.db
  ```

## Physical test

1. Create A:
   ```text
   /company A
   ```
   A = 001.
2. Connect the shared 會計/BOT Dropbox:
   ```bash
   acc dropbox connect --service
   ```
3. In A + 會計 + BOT group:
   ```text
   /group bind A "A + 會計"
   ```
4. A sets name:
   ```text
   公司名稱：A Company Ltd
   ```
5. A uploads receipt image(s).
6. 會計:
   ```text
   /file
   /confirm
   ```
7. A tries `/file` → denied.
8. 會計 uploads an image → ignored auto-intake.
9. A re-uploads same image → duplicate; no Dropbox/payment.

## Not yet implemented

- `/link` / `/replace` duplicate resolution
- Manual reclassify command
- Expense bill accounting on `/confirm` (only archive for non-receipt)
- Email sending on `/confirm`
- Full generic group ACL for all accounting commands

## Verification

```text
97/97 tests pass
typecheck clean
Plugin reloaded
```
