# 政行助手 — Phase 1–6 執行計劃

- Date: 2026-11-23
- Status: Phase 1 complete; Phase 2 complete; Phase 3 complete; 3 reviews done; Phase 4 complete; Phase 5 complete (WhatsApp linked + paired + end-to-end verified); Phase 6 complete + polish complete (OCR receipt ingest, auto image hook, 21.7s ingest); Phase 7 complete (credit notes, void, month-end, P&L, balance sheet, bank import); command router complete (`company` select/create, list/current/show, bank set/show, custom help, reminders, legacy admin ACL)
- Related: `docs/SPEC.md`
- Rule: Phase 1–5 use placeholders and defaults. Real WhatsApp number, Dropbox production app, and real company data can be supplied later.

---

## Phase 1 — Foundation / Schema

**Goal:** 建立可運行嘅 project skeleton、SQLite schema、migration、seed、基本 CLI 同測試。

### Work

1. Create project skeleton:
   ```
   openclaw-accounting/
   ├── package.json
   ├── tsconfig.json
   ├── .env.example
   ├── .gitignore
   ├── src/
   │   ├── cli/index.ts
   │   ├── config.ts
   │   ├── db/connection.ts
   │   ├── db/migrate.ts
   │   ├── db/seed.ts
   │   ├── db/migrations/platform/001_init.sql
   │   ├── db/migrations/company/001_init.sql
   │   ├── domain/chart-of-accounts.ts
   │   └── lib/{money,dates,ids,paths}.ts
   └── tests/
   ```
2. Platform schema: users, companies, company_users, company_channels, dropbox_connections, platform_audit.
3. Company schema: accounts, parties, quote_cases, quotations, quote_items, invoices, invoice_items, bills, bill_items, payments, payment_allocations, journal_entries, journal_lines, documents, opening_balances, opening_items, month_closings, sequences, audit_log.
4. Migration runner:
   - `platform.db` migrations from `migrations/platform/`.
   - Each company DB migrations from `migrations/company/`.
   - `schema_migrations` table; idempotent.
5. SQLite settings: WAL, foreign_keys ON, busy_timeout 5000, synchronous FULL.
6. Seed: default HK SME chart of accounts + `TEST01` company.
7. CLI skeleton:
   ```bash
   acc doctor
   acc migrate --all
   acc company create --code TEST01 --name "openclaw_account"
   acc company list
   ```
8. Money helpers: integer HKD cents, parse/format, no floating point money.
9. Tests: money parsing, migration idempotency, seed counts, foreign keys.

### Acceptance

- `acc doctor` shows Node, SQLite, paths OK.
- `platform/platform.db` and `companies/TEST01/accounting.db` are created.
- Tables match SPEC.
- Migration re-run is safe.
- Seed chart of accounts and TEST01.
- `npm test` green.

### Placeholders/defaults

- TEST01 = openclaw_account.
- Fiscal year start = 2026-01-01.
- Chart of accounts = SPEC default.
- No real user data.

---

## Phase 2 — Accounting Core + CLI

**Goal:** 實作報價版本、發票、供應商單、付款、double-entry journal、AR/AP、opening balance、基本報表。

### Work

1. Repositories: companies, users, parties, accounts, quotes, invoices, bills, payments, journals, opening.
2. Quote engine:
   - `quote new` → case_seq + version `01`.
   - `quote revise` → version +1; old version `superseded`.
   - `quote accept` → lock case, store accepted number.
   - Number: `YYYYMMDDCCVV`.
3. Invoice engine:
   - Issue from accepted quote.
   - Number `INV-YYYYMMDD-##`.
   - Post Dr AR / Cr Revenue.
4. Supplier bill / AP:
   - Number `BILL-YYYYMMDD-##`.
   - Post Dr Expense/Asset / Cr AP.
5. Payment engine:
   - Manual entry or file attachment (OCR in Phase 6).
   - Partial payments and allocation.
   - Post Dr Bank / Cr AR or Dr AP / Cr Bank.
6. Journal engine:
   - Enforce Dr = Cr.
   - Posted entries immutable; void via reversal.
7. Opening balance:
   - Account-level trial balance.
   - Opening AR/AP items.
   - Post only when Dr = Cr.
   - Lock after first posting or month-end close.
8. Reports (JSON/CSV first):
   - Trial Balance.
   - Cash Book.
   - General Journal.
   - AR/AP Aging.
9. CLI commands for all above.
10. Tests: numbering, version lock, partial payment, opening balance, journal balance.

### Acceptance

- TEST01 end-to-end: quote v01→v03, accept, invoice, partial receipt, supplier bill, payment, manual journal.
- All journal entries balance.
- Quote versions never overwritten.
- Trial Balance balances.
- Locks enforced.

### Placeholders/defaults

- Dummy customers/suppliers: `ABC Ltd`, `XYZ Ltd`, `Supplier A`.
- Dummy amounts.
- No real bank data.

---

## Phase 3 — HTML → PDF

**Goal:** 出 quotation、invoice、receipt、credit note PDF。

### Work

1. HTML templates:
   - Quotation.
   - Invoice / Bill.
   - Receipt.
   - Credit Note.
2. Shared layout:
   - Logo, legal name, BR number, address, phone, email.
   - Customer/supplier.
   - Document number, dates, quote reference.
   - Line items, subtotal, discount, total.
   - Bank details, payment terms, signature.
3. `SUPERSEDED` watermark on old quote versions.
4. Chinese fonts: Noto Sans TC / PingFang, embedded.
5. Playwright A4 PDF generation.
6. Store HTML snapshot, JSON snapshot, PDF, SHA-256, template version.
7. CLI: `acc pdf quote/invoice/receipt/credit-note`.
8. Tests: Chinese rendering, totals, watermark, text extraction.

### Acceptance

- Sample PDFs for TEST01 quote v01/v03, invoice, receipt, credit note.
- Chinese not tofu.
- Numbers/dates correct.
- Old quote has watermark.
- PDFs stored with hashes.

### Placeholders/defaults

- Placeholder logo.
- Default colours and terms.
- Dummy company/customer details.

---

## Phase 4 — Dropbox API

**Goal:** 用 Dropbox API 儲存原檔、PDF、OCR JSON、backup。

### Work

1. Dropbox test app integration:
   - OAuth PKCE.
   - Encrypted refresh token.
2. `acc dropbox connect --company TEST01`.
3. Upload/move/dedupe:
   - Inbox first.
   - Move to final company folder after confirmation.
   - Content hash dedupe.
   - `mode: add`; never overwrite.
4. Upload generated PDF/HTML/JSON/OCR sidecar.
5. Backup:
   - Daily SQLite `.backup`.
   - Encrypt and upload to `/backups/TEST01/`.
6. Retry, conflict, rate-limit handling.
7. DB never stored in Dropbox.

### Acceptance

- Upload a sample file to test Dropbox.
- Move to correct company folder.
- Duplicate detection works.
- Backup uploads and can be downloaded.
- No secrets in logs/repo/PDFs.

### Placeholders/defaults

- Dropbox test app key placeholder in `.env.example`.
- Test folder `/Apps/LobsterAccounting-Test/`.
- No production Dropbox yet.

---

## Phase 5 — OpenClaw Skill + WhatsApp

**Goal:** 用一個真實 WhatsApp test 號碼，經 OpenClaw 操作 TEST01。

### Work

1. Install OpenClaw in a local prefix (with user approval).
2. Configure WhatsApp account `test01` under `channels.whatsapp.accounts.test01`.
3. Map `TEST01` ↔ `test01` in `company_channels`; binding routes to TEST01 agent.
4. Write `~/.openclaw/workspace/skills/accounting/SKILL.md`:
   - Only use `acc` CLI.
   - Never calculate balances.
   - Confirm before issuing/accepting/posting.
   - No delete; use void/reversal.
   - Company-scoped commands.
5. WhatsApp commands:
   - `/company TEST01`
   - `/quote new`, `/quote revise`, `/quote accept`
   - `/invoice issue`
   - `/receipt upload`
   - `/report cashbook`, `/opening show`
6. Access control: pairing/allowlist; unknown senders blocked.
7. QR login and pairing approval.

### Acceptance

- One real WhatsApp number, one TEST01 company.
- WhatsApp: quote → accept → invoice → upload receipt.
- Unknown sender blocked.
- Viewer cannot post; accountant cannot edit opening.
- OpenClaw security audit baseline; gateway loopback only.

### Placeholders/defaults

- Company: TEST01.
- WhatsApp number: user supplies at Phase 5.
- Extra numbers: reserved for later multi-account tests.

---

## Phase 6 — OCR Pipeline

**Goal:** 收據／銀行截圖 → OCR → 配對 → rename → Dropbox → payment/journal。

### Work

1. Pull `qwen3-vl:8b-instruct` (with user approval).
2. `acc receipt ingest --file`:
   - Download/copy image to temp.
   - SHA-256 + duplicate check.
   - qwen3-vl:8b-instruct extracts text/fields/confidence.
   - Second OCR (Tesseract or macOS Vision) cross-checks amount/date/reference.
   - gpt-oss:120b structures JSON; Zod validates.
3. Matching:
   - Quote/invoice number first.
   - Fallback amount + date + payer fuzzy match.
   - Still unmatched → `INBOX`.
4. After human confirmation:
   - Rename `TEST01-202011230103.jpg`.
   - Move to correct Dropbox folder.
   - Write OCR JSON sidecar.
   - Create payment + journal.
   - Audit log.
5. Low confidence / OCR disagreement / duplicate → require review; no auto-post.

### Acceptance

- 10–20 redacted real receipts processed.
- Extract company, quote number, amount, date, payer, bank ref.
- Low confidence flagged.
- Duplicates blocked.
- Filenames and Dropbox paths correct.
- Partial payments allocate correctly.
- No posting without human confirmation.

### Placeholders/defaults

- Redacted sample receipts.
- Test WhatsApp number from Phase 5.
- Model download requires approval.

---

## Execution rules

1. Each phase ends with a demo and tests; wait for approval before next phase.
2. Phase 5/6 installs require separate approval.
3. Only TEST01 dummy data; no real books.
4. Secrets in `.env` / Keychain; never in chat, repo, logs, or Dropbox.
5. If the spec needs changing, update `docs/SPEC.md` and ask first.
6. Phase 7 (month-end/full reports) and Phase 8 (production hardening) are planned after Phase 6.
