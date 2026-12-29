# Flowauto (TAccounts) integration — claudecode-accounting

## Setup

```bash
# 1. Create API client on flowauto (prints keyId + secret once)
#    npx tsx --env-file=.env scripts/create-integration-client.ts --company TRY01 --external-code LAC ...

# 2. Configure claudecode company integration
./bin/acc 同步 設定 --company LAC --url https://www.flowauto.fit \
  --key-id tacc_xxx --secret <secret> --external-code LAC \
  --notify-target +8529xxxxxxx --fetch

# 3. Map chart of accounts (claudecode code -> flowauto code) and push
./bin/acc 同步 對應 --company LAC --set 1010=1102 --set 1100=1120 \
  --set 2000=2101 --set 4000=4101 --set 4100=4201 --push

# 4. Queue & push
./bin/acc 同步 狀態 --company LAC
./bin/acc 同步 執行 --company LAC
./bin/acc 同步 對帳 --company LAC

# 5. Documents
./bin/acc 同步 文件 --company LAC --file ./out.pdf --type invoice --number INV-... --entry <local-je-id>
./bin/acc 同步 執行 --company LAC

# 6. Webhook receiver (HMAC verified + WhatsApp notification)
./bin/acc 同步 網頁鉤 --company LAC --port 8790
```

## Behaviour

- Every posted journal entry (from invoices, bills, receipts, credit notes, opening, manual journals, reversals) is queued in `sync_outbox` inside the same SQLite transaction.
- `同步 執行` sends pending items with HMAC-signed requests and idempotency key `sourceEntryId = claudecode:<local-entry-id>`.
- `PERIOD_CLOSED`, `ACCOUNT_NOT_MAPPED`, auth/network failures are stored in `last_error` and shown by `同步 狀態`; payloads are never lost.
- Documents are uploaded to flowauto document registry under company-scoped paths.
- Webhook events (`journal.approved`, `journal.rejected`, `period.locked`, `subscription.changed`, ...) are verified, deduplicated, update local outbox/links, and notify the configured WhatsApp target.

## P1 commands

```bash
# User mapping / role check by WhatsApp phone
./bin/acc 同步 用戶 --company LAC --phone 91234567

# Pull approval statuses from flowauto into local outbox
./bin/acc 同步 批核 --company LAC

# Backfill historical posted entries into outbox (idempotent)
./bin/acc 同步 回填 --company LAC --from 2026-01-01 --to 2026-12-31

# Subscription / company status
./bin/acc 同步 訂閱 --company LAC

# Provision local workspace + link to an existing flowauto company
./bin/acc 同步 開戶 --company NEWCO --name "NEW CO LTD" \
  --url https://www.flowauto.fit --key-id tacc_xxx --secret <secret> --external-code NEWCO
```

- Reversals (`sourceType = reversal`) are queued as `journal.reversal`; the worker calls
  flowauto `void` on the original source entry instead of double-posting.
- Approval workflow: submit with `require_approval=1` (config `--require-approval`) or
  request `submitForApproval`; outbox goes `pending_approval` until `journal.approved` /
  `journal.rejected` webhook or `同步 批核` updates it.
- Document numbering remains authoritative in claudecode (quote/invoice/receipt/CN/bill);
  flowauto stores `sourceNumber` / `documentNo` for traceability.
