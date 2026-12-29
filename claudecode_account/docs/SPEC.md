# 政行助手（Lobster Accounting）— Final Spec v1.0

- Date: 2026-11-23 (migration note added 2026-11-28)
- Status: Implemented. Front door is now a self-hosted Baileys bridge with a
  Claude Code natural-language fallback; OpenClaw is no longer a runtime
  dependency. See `docs/CLAUDECODE_MIGRATION.md`.
- Market: Hong Kong SMEs; HKD; no VAT.
- Product model: multi-company, multi-user, WhatsApp-first.

---

## 0. Scope

Build an accounting system on top of a WhatsApp bridge + Claude Code that:

1. Generates quotation, invoice/bill, receipt, and credit note from HTML → PDF.
2. Keeps double-entry books in five categories: asset, liability, equity/capital, income, expense.
3. Manages AR (accounts receivable) and AP (accounts payable).
4. Produces a monthly Cash Book and General Journal for reconciliation.
5. Supports multiple companies, each with its own users, WhatsApp number, and Dropbox folder.
6. Uses local models only:
   - `gpt-oss:120b` for text reasoning / structuring.
   - `qwen3-vl:8b-instruct` for image and receipt OCR.
7. Saves all source documents and generated PDFs to Dropbox via the Dropbox API.

Out of scope for v1:

- Payroll / MPF / employer’s return.
- VAT / GST (Hong Kong has none).
- Multi-currency and FX revaluation.
- Statutory audit or tax filing (CPA still required).
- Subscription billing for the product itself.
- Full official WhatsApp Cloud API integration (test uses the Baileys WhatsApp Web bridge; production migration is a separate workstream).

---

## 1. Locked decisions

| Item | Decision |
|---|---|
| Database | SQLite |
| Tenancy | One `platform.db` + one `accounting.db` per company (see §2.2) |
| Text model | `gpt-oss:120b` via Ollama; text-only |
| Vision model | `qwen3-vl:8b-instruct` via Ollama |
| Quote number | `YYYYMMDD` + `CC` + `VV` (12 digits), e.g. `202011230103` |
| Case sequence | Per company per day, starts at `01` |
| Version date | First version date; never changes on revision |
| Accepted version | Store accepted number; keep all old versions as `superseded` |
| Invoice number | `INV-YYYYMMDD-NNN-##` |
| Receipt number | `RCT-YYYYMMDD-NNN-##` |
| Supplier bill | `BILL-YYYYMMDD-##` + supplier’s own bill number |
| Credit note | `CN-YYYYMMDD-##` |
| Printed quote reference | `COMPANY-QUOTE`, e.g. `ACME-202011230103` |
| Currency / tax | HKD only; no VAT |
| Receipt matching | Quote/invoice number first; fallback amount + date + payer; human confirms |
| Real company opening date | 1 January of the next fiscal year (default 2027-01-01) |
| Test company opening date | 2026-01-01, dummy data |
| Opening balance scope | Full account-level trial balance + opening AR/AP items |
| Roles | `platform_admin`, `company_admin`, `accountant`, `viewer` |
| WhatsApp | One number per company; test uses one company + one number on the Baileys bridge |
| Storage | Dropbox API in both test and production |
| Accounting books | Cash Book + General Journal |
| File naming | Company code + quote number, e.g. `ACME-202011230103.jpg` |

### Roles and permissions

| Action | platform_admin | company_admin | accountant | viewer |
|---|---:|---:|---:|---:|
| Create / suspend companies | ✅ | — | — | — |
| Manage company users | ✅ | ✅ | — | — |
| Edit opening balances | ✅ | ✅ | — | — |
| Create / revise / accept quotes | ✅ | ✅ | ✅ | — |
| Issue invoices / bills / credit notes | ✅ | ✅ | ✅ | — |
| Ingest / confirm receipts | ✅ | ✅ | ✅ | — |
| Post manual journals | ✅ | ✅ | ✅ | — |
| Month-end close | ✅ | ✅ | — | — |
| View reports | ✅ | ✅ | ✅ | ✅ |
| View audit log | ✅ | ✅ | — | — |

Opening balance changes require two-step confirmation and are written to the audit log. Once a company has its first posted transaction or a month-end lock, opening balances cannot be edited directly; an adjustment journal is required.

---

## 2. Architecture

### 2.1 Components

```
WhatsApp (one account per company)
            │  Baileys 7 (WhatsApp Web protocol)
            ▼
    WhatsApp Bridge (Node.js / TypeScript)
    - inbound text/image/PDF normalization
    - deterministic command router + ACL
    - upload intake / filing workflow
    - reminders / recurring invoices
    - Claude Code fallback for natural language
    - local models: gpt-oss:120b, qwen3-vl:8b-instruct (OCR pipeline)
            │  bin/acc CLI / local HTTP control port
            ▼
    Accounting Core (Node.js / TypeScript)
    - quotation versioning
    - invoices / bills / receipts
    - double-entry journal
    - AR / AP subledgers
    - reports / month-end
    - Dropbox sync
            │
            ├── SQLite: platform.db + companies/<code>/accounting.db
            ├── Playwright: HTML → PDF
            └── Dropbox API: documents / PDFs / OCR JSON / backups
```

Principles:

- The bridge is the front door, not the ledger. It may call tools, but it never computes balances.
- The Accounting Core is the single source of truth.
- All money is stored as integer HKD cents.
- All dates are ISO `YYYY-MM-DD`; timestamps are UTC ISO 8601.
- The LLM may propose; code validates and posts.
- Every state change is audited.

### 2.2 SQLite tenancy

Use:

```
platform.db
companies/<company_code>/accounting.db
```

- `platform.db`: users, companies, memberships, WhatsApp channel mappings, Dropbox connections, platform audit.
- Each company’s `accounting.db`: chart of accounts, parties, quotes, invoices, bills, payments, journals, documents, opening balances, month closings, company audit.

Why per-company database:

- Strong tenant isolation.
- Easy per-company backup, export, and deletion.
- Natural mapping to `companies/<code>/` and Dropbox folders.
- Parallel writes across companies do not contend on one file.

SQLite settings:

```sql
PRAGMA journal_mode = WAL;
PRAGMA synchronous = FULL;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;
```

Concurrency rules:

- SQLite allows one writer per database file. Route all writes for a company through a single write queue / transaction service.
- Reads may run concurrently.
- If a company grows beyond small-team concurrency, migrate that company to PostgreSQL behind the same repository interface.
- The domain layer must avoid SQLite-specific SQL so a PostgreSQL adapter can be added later.

Backups:

- Nightly `sqlite3 accounting.db ".backup ..."` per company.
- Encrypt the backup, then upload to Dropbox `/backups/<company>/`.
- Keep 90 daily, 12 monthly.
- Test restore monthly.
- Never place a live SQLite database inside a Dropbox sync folder.

### 2.3 Dropbox

Test and production use separate Dropbox apps and folders.

| Environment | Dropbox app | API root |
|---|---|---|
| Test | Dedicated test app (scoped access, **App Folder**) | `/` (the app folder itself) |
| Production | Dedicated production app; each company authorises its own Dropbox | `/` for App Folder apps, or `/Apps/LobsterAccounting/` for Full Dropbox |

For App Folder apps, Dropbox API paths are relative to the app folder; use `DROPBOX_TEST_ROOT=/`. For Full Dropbox apps, set `DROPBOX_TEST_ROOT=/Apps/LobsterAccounting-Test`.

Production default: each company connects its own Dropbox account. If a company does not use Dropbox, the platform’s central Dropbox Business folder is the fallback, with one folder per company and a written data-processing agreement.

API scopes:

- `account_info.read`
- `files.content.read`
- `files.content.write`
- `files.metadata.read`
- `files.metadata.write`

OAuth / credentials:

- Supports two shapes:
  - PKCE/public client: `DROPBOX_CLIENT_ID` + `DROPBOX_REFRESH_TOKEN` (no client secret).
  - Confidential app: `DROPBOX_APP_KEY` + `DROPBOX_APP_SECRET` / `DROPBOX_CLIENT_SECRET`.
- Authorization Code with PKCE when a browser flow is needed.
- `acc dropbox connect` imports an existing refresh token directly when `DROPBOX_REFRESH_TOKEN` is set; otherwise it runs the local OAuth flow.
- Store refresh tokens encrypted with AES-256-GCM using `LOBSTER_SECRET_KEY` (auto-generated in `.env`, 0600).
- Never write Dropbox secrets/tokens to Dropbox, logs, chat, or the repository.
- Test and production tokens are separate.

Upload rules:

- Upload originals to an inbox path first.
- Use `mode: add` and `autorename: false`; generate an explicit unique name if a conflict exists.
- Deduplicate by Dropbox `content_hash` (or SHA-256 stored locally).
- Move files from inbox to final folder with `files/move_v2`.
- Store `path_lower`, `rev`, `content_hash`, `size`, and `server_modified` in the database.

Backup / restore:

- Encrypted SQLite backup (AES-256-GCM) is written to Dropbox `/backups/<company>/` and a local `companies/<company>/backups/` copy.
- `acc dropbox restore` downloads, decrypts, and runs SQLite `PRAGMA integrity_check` before declaring success.
- Losing `LOBSTER_SECRET_KEY` makes backups undecryptable; protect it separately.
- Retry with exponential backoff on 429/5xx.
- Do not overwrite an existing document. Generated PDFs get a new revision only through an explicit reissue action.

### 2.4 WhatsApp

The bridge runs one Baileys (WhatsApp Web protocol) account per process:

- The account is configured through `LOBSTER_WA_ACCOUNT` (default `test01`).
- Auth lives in `$LOBSTER_BRIDGE_HOME/whatsapp/<account>/` with QR login and
  can be migrated from the old OpenClaw credentials.
- The bridge normalizes inbound messages into the router's event shape; the
  router does not know or care about Baileys.

Test:

- One company: `LAC`.
- One WhatsApp account: `test01`.
- Extra phone numbers may be used as test senders / customers.

Production:

- One WhatsApp account per company (one bridge instance per number).
- The account ID maps to exactly one company in `company_channels`.
- Company identity comes from the authenticated account binding, never from free text.
- If a user belongs to multiple companies, they must switch explicitly with `/company <code>`, and the server checks membership.

Access control:

- DM policy: pairing or allowlist; unknown senders cannot issue commands.
- Group policy: allowlist; group ID may be mapped to one company.
- Admin commands require `company_admin` or `platform_admin`.
- Media is downloaded immediately (WhatsApp media URLs expire), stored under
  `$LOBSTER_BRIDGE_HOME/media/inbound/`, then processed.

Commercial note:

- Baileys is WhatsApp Web, suitable for the test and low-volume internal use.
- For a commercial multi-tenant product, plan a migration to the official WhatsApp Business Cloud API (per-company WABA / phone number, templates, opt-in), or become a Meta Tech Provider. Unofficial multi-tenant use carries ban and compliance risk.

### 2.5 Models

| Model | Role | Notes |
|---|---|---|
| `gpt-oss:120b` | Structure OCR text, draft descriptions, explain reports | Text-only; never used for arithmetic |
| `qwen3-vl:8b-instruct` | Read receipt / bank-transfer images and screenshots | Vision; outputs text/JSON with confidence |
| Claude Code (headless) | Natural-language fallback when the deterministic router lets a message through | Tool-restricted: `acc` CLI + accounting skill only; per-message budget; no filesystem/secrets access |

Rules:

- Ollama native API, no `/v1` path.
- Claude Code never replaces the router for deterministic commands and never computes balances; it calls the same `acc` CLI.
- Use JSON-schema / structured output and validate with Zod.
- Cross-check amounts, dates, and reference numbers against a second OCR pass (macOS Vision or Tesseract).
- If confidence is low or the two engines disagree, mark `needs_review` and ask a human.
- No local fine-tuning of `gpt-oss:120b` in v1. The Mac is an inference machine; 120B LoRA training requires multi-GPU hardware.
- If `qwen3-vl:8b-instruct` proves insufficient, evaluate a larger Qwen3-VL variant later; do not change models mid-test without recording the version.

---

## 3. Numbering

### 3.1 Quotation

Format:

```
YYYYMMDD + NNN + CC + VV
```

- `YYYYMMDD` = date of the first version of the quote case.
- `NNN` = the customer/party’s stable 3-digit number (`/company list`
  displays it; `ABC` = `001`, `ABVD` = `002`).
- `CC` = case sequence for the active tenant on that date, `01`–`99`.
- `VV` = version number, `01`–`99`.
- Total length: **15 digits**.

Example, customer `ABVD` (`002`), first version on 2026-11-28:

| Event | Number |
|---|---|
| Case 01, version 01 | `202011280020101` |
| Case 01, version 02 | `202011280020102` |
| Case 01, version 03 (accepted) | `202011280020103` |
| Case 02 same day, version 01 | `202011280020201` |

Rules:

- The number uses the customer/party number, not the tenant’s `000`.
- Case sequence resets daily per tenant.
- Version date is always the first version date.
- Every revision creates a new row; old versions are never overwritten.
- Accepting version N sets `accepted_quote_id`, `accepted_number`, and locks the case.
- All other versions become `superseded`.
- The accepted number is used on invoices, receipts, statements, and file paths.
- Exceeding 99 cases/day or 99 versions requires manual intervention.
- Legacy 12-digit quote numbers remain readable.

### 3.2 Other documents

| Document | Format | Sequence |
|---|---|---|
| Invoice | `INV-YYYYMMDD-NNN-##` | Daily per customer/party |
| Receipt | `RCT-YYYYMMDD-NNN-##` | Daily per customer/party |
| Supplier bill | `BILL-YYYYMMDD-##` | Daily per tenant |
| Credit note | `CN-YYYYMMDD-##` | Daily per tenant |

`NNN` is the customer/party number, for example `INV-20201128-002-01` for
`ABVD`. Legacy `INV-YYYYMMDD-##` and `RCT-YYYYMMDD-##` numbers remain
readable; existing documents are not renumbered automatically.

The supplier’s own bill number is stored separately and printed on the bill record.

Invoice numbers are separate from quote numbers. A quote number is not a tax invoice number.

---

## 4. Accounting model

### 4.1 Five categories

| Category | Normal increase | Examples |
|---|---|---|
| Asset | Debit | Bank, cash, AR, fixed assets, prepayments |
| Liability | Credit | AP, accruals, loans |
| Equity / capital | Credit | Share capital, retained earnings |
| Income | Credit | Sales, service income |
| Expense | Debit | Rent, salaries, MPF, utilities, marketing |

Equation:

```
Assets = Liabilities + Equity + (Income − Expenses)
```

Every journal entry must satisfy:

```
sum(debits) = sum(credits)
```

### 4.2 Posting rules

| Event | Debit | Credit |
|---|---|---|
| Issue invoice | Accounts Receivable (party) | Revenue (line account) |
| Receive customer payment | Bank | Accounts Receivable (party) |
| Record supplier bill | Expense / Asset | Accounts Payable (party) |
| Pay supplier | Accounts Payable (party) | Bank |
| Issue credit note | Revenue / Sales Returns | Accounts Receivable (party) |
| Capital injection | Bank | Share Capital |
| Purchase fixed asset | Fixed Asset | Bank / Accounts Payable |
| Depreciation | Depreciation Expense | Accumulated Depreciation |
| Opening balances | Assets | Liabilities / Equity / Opening Balance Equity |

Quotations do not create journal entries. Only invoices, bills, payments, credit notes, and manual journals do.

### 4.3 AR / AP

- AR is an asset subledger keyed by customer.
- AP is a liability subledger keyed by supplier.
- An invoice can receive multiple partial payments.
- A payment can be allocated to one or more invoices/bills through `payment_allocations`.
- Overpayment becomes a customer credit / supplier prepayment.
- Aging buckets: current, 1–30, 31–60, 61–90, 90+ days.

### 4.4 Cash Book and General Journal

Cash Book:

- One row per bank/cash transaction, sorted by date.
- Columns: date, document number, description, money in (left), money out (right), running balance.
- Opening balance + inflows − outflows = closing balance.
- Can be filtered by bank account.

General Journal:

- One row per journal line, grouped by entry.
- Columns: date, entry number, account, description, debit, credit, party, source document.
- Totals must balance.

### 4.5 Opening balances

- Per company, per fiscal year.
- Account-level trial balance plus opening AR/AP items.
- System builds an opening journal:
  - Debit asset accounts.
  - Credit liability and equity accounts.
  - Difference posted to `Opening Balance Equity`.
- Posting is blocked unless debits = credits.
- Opening AR/AP items are stored separately so aging works from day one.
- After the first posted transaction or month-end lock, direct edits are disabled; use adjustment journals.

### 4.6 Month-end

- Close a month: lock all entries with `entry_date` up to the month end.
- Closing checks:
  - No unbalanced entries.
  - No unposted drafts.
  - Bank reconciliation completed or explicitly waived.
  - AR/AP aging reviewed.
- Adjustments after close use a new journal entry dated in the next open period.
- Closing is audited.

---

## 5. Data model

### 5.1 Platform database (`platform.db`)

```sql
users (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  phone_e164 TEXT UNIQUE,
  email TEXT,
  status TEXT NOT NULL DEFAULT 'active',
  created_at TEXT NOT NULL
)

companies (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,          -- e.g. LAC, ACME
  legal_name TEXT NOT NULL,
  display_name TEXT,
  br_number TEXT,
  address TEXT,
  phone TEXT,
  email TEXT,
  fiscal_year_start_month INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'active',
  bank_name TEXT,
  bank_account_name TEXT,
  bank_account_number TEXT,
  fps_id TEXT,
  created_at TEXT NOT NULL
)

company_users (
  company_id TEXT NOT NULL REFERENCES companies(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  role TEXT NOT NULL CHECK (role IN ('platform_admin','company_admin','accountant','viewer')),
  status TEXT NOT NULL DEFAULT 'active',
  created_at TEXT NOT NULL,
  PRIMARY KEY (company_id, user_id)
)

company_channels (
  company_id TEXT NOT NULL REFERENCES companies(id),
  channel TEXT NOT NULL,              -- 'whatsapp'
  account_id TEXT NOT NULL,           -- WhatsApp bridge account ID
  phone_e164 TEXT,
  status TEXT NOT NULL DEFAULT 'active',
  created_at TEXT NOT NULL,
  UNIQUE (channel, account_id)
)

dropbox_connections (
  company_id TEXT PRIMARY KEY REFERENCES companies(id),
  dropbox_account_id TEXT NOT NULL,
  encrypted_refresh_token TEXT NOT NULL,
  root_path TEXT NOT NULL,            -- e.g. /Apps/LobsterAccounting/companies/LAC
  status TEXT NOT NULL DEFAULT 'active',
  connected_at TEXT NOT NULL
)

platform_audit (
  id TEXT PRIMARY KEY,
  actor_user_id TEXT,
  action TEXT NOT NULL,
  company_id TEXT,
  payload_json TEXT,
  created_at TEXT NOT NULL
)
```

### 5.2 Company database (`companies/<code>/accounting.db`)

```sql
accounts (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,          -- e.g. 1000, 1100, 4000
  name_en TEXT NOT NULL,
  name_zh TEXT,
  type TEXT NOT NULL CHECK (type IN ('asset','liability','equity','income','expense')),
  normal_balance TEXT NOT NULL CHECK (normal_balance IN ('debit','credit')),
  parent_id TEXT REFERENCES accounts(id),
  is_active INTEGER NOT NULL DEFAULT 1
)

parties (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL CHECK (type IN ('customer','supplier','both')),
  code TEXT,
  party_no TEXT,                      -- stable 3-digit number, e.g. 002
  name TEXT NOT NULL,
  br_number TEXT,
  address TEXT,
  phone TEXT,
  email TEXT,
  payment_terms_days INTEGER DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'active'
)

quote_cases (
  id TEXT PRIMARY KEY,
  party_id TEXT NOT NULL REFERENCES parties(id),
  case_date TEXT NOT NULL,            -- YYYY-MM-DD, first version date
  case_seq INTEGER NOT NULL,          -- 1..99 per day
  status TEXT NOT NULL CHECK (status IN ('open','accepted','cancelled')),
  accepted_quote_id TEXT,
  accepted_number TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (case_date, case_seq)
)

quotations (
  id TEXT PRIMARY KEY,
  case_id TEXT NOT NULL REFERENCES quote_cases(id),
  version INTEGER NOT NULL,
  number TEXT NOT NULL UNIQUE,        -- YYYYMMDDCCVV
  status TEXT NOT NULL CHECK (status IN ('draft','sent','accepted','rejected','superseded')),
  issue_date TEXT NOT NULL,           -- always the case date
  valid_until TEXT,
  currency TEXT NOT NULL DEFAULT 'HKD',
  subtotal_cents INTEGER NOT NULL,
  discount_cents INTEGER NOT NULL DEFAULT 0,
  total_cents INTEGER NOT NULL,
  notes TEXT,
  pdf_path TEXT,
  html_path TEXT,
  data_hash TEXT,
  accepted_at TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (case_id, version)
)

quote_items (
  id TEXT PRIMARY KEY,
  quotation_id TEXT NOT NULL REFERENCES quotations(id),
  line_no INTEGER NOT NULL,
  description TEXT NOT NULL,
  qty NUMERIC NOT NULL,
  unit_price_cents INTEGER NOT NULL,
  amount_cents INTEGER NOT NULL,
  account_id TEXT REFERENCES accounts(id)
)

invoices (
  id TEXT PRIMARY KEY,
  party_id TEXT NOT NULL REFERENCES parties(id),
  quote_id TEXT REFERENCES quotations(id),
  number TEXT NOT NULL UNIQUE,        -- INV-YYYYMMDD-NNN-##
  issue_date TEXT NOT NULL,
  due_date TEXT,
  status TEXT NOT NULL CHECK (status IN ('draft','issued','partial','paid','void')),
  currency TEXT NOT NULL DEFAULT 'HKD',
  subtotal_cents INTEGER NOT NULL,
  discount_cents INTEGER NOT NULL DEFAULT 0,
  total_cents INTEGER NOT NULL,
  paid_cents INTEGER NOT NULL DEFAULT 0,
  pdf_path TEXT,
  data_hash TEXT,
  created_at TEXT NOT NULL
)

invoice_items (
  id TEXT PRIMARY KEY,
  invoice_id TEXT NOT NULL REFERENCES invoices(id),
  line_no INTEGER NOT NULL,
  description TEXT NOT NULL,
  qty NUMERIC NOT NULL,
  unit_price_cents INTEGER NOT NULL,
  amount_cents INTEGER NOT NULL,
  account_id TEXT NOT NULL REFERENCES accounts(id)
)

bills (
  id TEXT PRIMARY KEY,
  party_id TEXT NOT NULL REFERENCES parties(id),
  supplier_bill_no TEXT,
  number TEXT NOT NULL UNIQUE,        -- BILL-YYYYMMDD-##
  bill_date TEXT NOT NULL,
  due_date TEXT,
  status TEXT NOT NULL CHECK (status IN ('draft','received','partial','paid','void')),
  currency TEXT NOT NULL DEFAULT 'HKD',
  subtotal_cents INTEGER NOT NULL,
  total_cents INTEGER NOT NULL,
  paid_cents INTEGER NOT NULL DEFAULT 0,
  pdf_path TEXT,
  data_hash TEXT,
  created_at TEXT NOT NULL
)

bill_items (
  id TEXT PRIMARY KEY,
  bill_id TEXT NOT NULL REFERENCES bills(id),
  line_no INTEGER NOT NULL,
  description TEXT NOT NULL,
  qty NUMERIC NOT NULL,
  unit_price_cents INTEGER NOT NULL,
  amount_cents INTEGER NOT NULL,
  account_id TEXT NOT NULL REFERENCES accounts(id)
)

payments (
  id TEXT PRIMARY KEY,
  number TEXT UNIQUE,                 -- RCT-YYYYMMDD-NNN-## or PAY-YYYYMMDD-##
  direction TEXT NOT NULL CHECK (direction IN ('in','out')),
  party_id TEXT REFERENCES parties(id),
  payment_date TEXT NOT NULL,
  amount_cents INTEGER NOT NULL,
  currency TEXT NOT NULL DEFAULT 'HKD',
  method TEXT,                        -- bank transfer, FPS, cash, cheque
  bank_ref TEXT,
  bank_account_code TEXT NOT NULL DEFAULT '1010',
  status TEXT NOT NULL CHECK (status IN ('pending','confirmed','void')),
  dropbox_path TEXT,
  pdf_path TEXT,
  ocr_json_path TEXT,
  created_at TEXT NOT NULL
)

payment_allocations (
  id TEXT PRIMARY KEY,
  payment_id TEXT NOT NULL REFERENCES payments(id),
  invoice_id TEXT REFERENCES invoices(id),
  bill_id TEXT REFERENCES bills(id),
  amount_cents INTEGER NOT NULL,
  CHECK ((invoice_id IS NOT NULL) <> (bill_id IS NOT NULL))
)

journal_entries (
  id TEXT PRIMARY KEY,
  entry_no TEXT NOT NULL UNIQUE,
  entry_date TEXT NOT NULL,
  memo TEXT,
  source_type TEXT NOT NULL,          -- invoice, bill, payment, credit_note, opening, manual, reversal
  source_id TEXT,
  status TEXT NOT NULL CHECK (status IN ('draft','posted','void')),
  created_at TEXT NOT NULL,
  posted_at TEXT
)

journal_lines (
  id TEXT PRIMARY KEY,
  entry_id TEXT NOT NULL REFERENCES journal_entries(id),
  account_id TEXT NOT NULL REFERENCES accounts(id),
  party_id TEXT REFERENCES parties(id),
  description TEXT,
  debit_cents INTEGER NOT NULL DEFAULT 0,
  credit_cents INTEGER NOT NULL DEFAULT 0,
  CHECK (debit_cents >= 0 AND credit_cents >= 0),
  CHECK (debit_cents = 0 OR credit_cents = 0)
)

documents (
  id TEXT PRIMARY KEY,
  doc_type TEXT NOT NULL,             -- quotation_pdf, invoice_pdf, receipt_image, supplier_bill, credit_note, report
  entity_type TEXT,
  entity_id TEXT,
  original_filename TEXT,
  mime_type TEXT,
  size_bytes INTEGER,
  sha256 TEXT NOT NULL,
  dropbox_path TEXT,
  dropbox_rev TEXT,
  ocr_json_path TEXT,
  ocr_model TEXT,
  uploaded_by TEXT,
  created_at TEXT NOT NULL
)

opening_balances (
  id TEXT PRIMARY KEY,
  fiscal_year INTEGER NOT NULL,
  account_id TEXT NOT NULL REFERENCES accounts(id),
  amount_cents INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (fiscal_year, account_id)
)

opening_items (
  id TEXT PRIMARY KEY,
  fiscal_year INTEGER NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('ar','ap')),
  party_id TEXT NOT NULL REFERENCES parties(id),
  reference_no TEXT,
  doc_date TEXT NOT NULL,
  due_date TEXT,
  amount_cents INTEGER NOT NULL
)

month_closings (
  year_month TEXT PRIMARY KEY,        -- YYYY-MM
  status TEXT NOT NULL CHECK (status IN ('open','closed')),
  closed_at TEXT,
  closed_by TEXT
)

sequences (
  key TEXT PRIMARY KEY,               -- e.g. invoice:20261123
  next_value INTEGER NOT NULL
)

audit_log (
  id TEXT PRIMARY KEY,
  actor_user_id TEXT,
  action TEXT NOT NULL,
  entity_type TEXT,
  entity_id TEXT,
  before_json TEXT,
  after_json TEXT,
  created_at TEXT NOT NULL
)
```

Notes:

- Money is stored in integer cents. No floating-point arithmetic for money.
- `audit_log` is append-only. No UPDATE or DELETE.
- Posted journal entries are immutable. Corrections use reversal entries.
- Every business table is scoped to one company by living in that company’s database.

### 5.3 Default Hong Kong SME chart of accounts (starting point)

| Code | Name | Type |
|---|---|---|
| 1000 | Cash | Asset |
| 1010 | Bank – HKD Current | Asset |
| 1100 | Accounts Receivable | Asset |
| 1200 | Prepayments | Asset |
| 1500 | Fixed Assets – Cost | Asset |
| 1510 | Accumulated Depreciation | Asset (contra) |
| 2000 | Accounts Payable | Liability |
| 2100 | Accruals | Liability |
| 2200 | Loans | Liability |
| 3000 | Share Capital | Equity |
| 3100 | Retained Earnings | Equity |
| 3900 | Opening Balance Equity | Equity |
| 4000 | Sales Revenue | Income |
| 4100 | Service Income | Income |
| 4900 | Other Income | Income |
| 5000 | Cost of Sales | Expense |
| 6000 | Rent | Expense |
| 6100 | Salaries | Expense |
| 6110 | MPF Contributions | Expense |
| 6200 | Utilities | Expense |
| 6300 | Marketing | Expense |
| 6400 | Professional Fees | Expense |
| 6500 | Bank Charges | Expense |
| 6600 | Depreciation Expense | Expense |
| 6900 | Other Expenses | Expense |

The chart is configurable per company.

---

## 6. Folder structure

### 6.1 Local application

```
~/claudecode-accounting/
├── docs/
│   └── SPEC.md
├── platform/
│   └── platform.db
├── companies/
│   └── LAC/
│       ├── accounting.db
│       ├── backups/
│       └── exports/
├── data/
│   └── inbox/                         # temporary WhatsApp media
├── templates/
│   ├── quotation.html
│   ├── invoice.html
│   ├── receipt.html
│   ├── credit-note.html
│   └── reports/
├── skills/
│   └── accounting/
│       └── SKILL.md
└── tests/
```

### 6.2 Dropbox (test)

```
/Apps/LobsterAccounting-Test/
├── inbox/
│   └── LAC/
│       └── 20261123/
├── companies/
│   └── LAC/
│       ├── quotations/
│       │   └── 202011230103/
│       │       ├── LAC-202011230103.pdf
│       │       ├── LAC-202011230103.html
│       │       ├── LAC-202011230103.json
│       │       ├── receipts/
│       │       │   ├── LAC-202011230103.jpg
│       │       │   └── LAC-202011230103.ocr.json
│       │       └── manifest.json
│       ├── invoices/
│       ├── bills/
│       ├── credit-notes/
│       ├── reports/
│       └── backups/
└── backups/
    └── LAC/
```

Production uses the same layout under `/Apps/LobsterAccounting/`, with each company’s own Dropbox account where OAuth is connected.

### 6.3 File naming

| Document | Name |
|---|---|
| First receipt for a quote | `LAC-202011230103.jpg` |
| Additional receipt | `LAC-202011230103_RCT-20201123-02.jpg` |
| OCR sidecar | `<same basename>.ocr.json` |
| Generated quotation PDF | `LAC-202011230103.pdf` |
| Invoice | `LAC_INV-20201123-01.pdf` |
| Supplier bill | `LAC_BILL-20261123-01_SupplierName.pdf` |
| Credit note | `LAC_CN-20261123-01.pdf` |
| Unmatched image | `LAC_INBOX_20261123_<hash8>.jpg` |

Rules:

- Never rename based only on OCR. A human confirms the match.
- Unmatched files stay in `inbox/`.
- Never overwrite; use a unique suffix.
- Store the original filename and SHA-256 in the database.

---

## 7. Commands

### 7.1 CLI (`acc`)

Company / user:

```bash
acc company create --code LAC --name "政行助手" --fiscal-year-start 2026-01-01
acc company list
acc user add --company LAC --phone +852XXXXXXXX --role company_admin
acc user list --company LAC
```

Quotations:

```bash
acc quote new --company LAC --customer "ABC Ltd" --date 2026-11-23 --items items.json
acc quote revise --company LAC --case 2026112301
acc quote send --company LAC --number 202011230101
acc quote accept --company LAC --number 202011230103
acc quote show --company LAC --case 2026112301
```

Invoices / bills / credit notes:

```bash
acc invoice issue --company LAC --quote 202011230103
acc invoice list --company LAC --status unpaid
acc bill create --company LAC --supplier "Supplier Ltd" --file bill.pdf
acc bill pay --company LAC --bill BILL-20261123-01 --file payment.jpg
acc credit-note issue --company LAC --invoice INV-20201123-01
```

Receipts / documents:

```bash
acc receipt ingest --company LAC --file ~/Downloads/receipt.jpg
acc receipt confirm --company LAC --id <payment_id>
acc document list --company LAC --type receipt_image
acc dropbox connect --company LAC
acc dropbox sync --company LAC
```

Journals / opening / reports:

```bash
acc journal post --company LAC --file journal.json
acc opening set --company LAC --file opening.json
acc opening confirm --company LAC
acc report cashbook --company LAC --month 2026-11
acc report journal --company LAC --month 2026-11
acc report trial-balance --company LAC --as-of 2026-11-30
acc report pnl --company LAC --from 2026-11-01 --to 2026-11-30
acc report balance-sheet --company LAC --as-of 2026-11-30
acc report ar-aging --company LAC --as-of 2026-11-30
acc report ap-aging --company LAC --as-of 2026-11-30
```

Maintenance:

```bash
acc backup --company LAC
acc restore --company LAC --file <backup>
acc audit export --company LAC --from 2026-11-01 --to 2026-11-30
```

### 7.2 WhatsApp commands

```
/company LAC
/quote new
/quote revise 2026112301
/quote accept 202011230103
/invoice issue 202011230103
/receipt upload            (attach image)
/bill upload               (attach image)
/opening show
/opening set bank 500000
/opening confirm
/report cashbook 2026-11
/report ar-aging
/help
```

Natural-language requests are allowed, but the skill must translate them into the same CLI operations and show a confirmation before any financial posting, sending, or deletion-like action.

---

## 8. Document pipeline (OCR → Dropbox)

### 8.1 Intake

1. User sends an image or PDF via WhatsApp.
2. The bridge downloads media immediately to
   `$LOBSTER_BRIDGE_HOME/media/inbound/`.
3. Compute SHA-256 and check for duplicates.
4. Upload the original to Dropbox `inbox/<company>/<date>/` with a hash-based temporary name.
5. Create a `documents` row with status `pending`.

### 8.2 OCR and extraction

1. `qwen3-vl:8b-instruct` reads the image and returns text plus candidate fields.
2. A second OCR pass (macOS Vision or Tesseract) extracts digits.
3. `gpt-oss:120b` structures the combined text into JSON validated by Zod.
4. Cross-check:
   - Amount and currency.
   - Payment date.
   - Payer / payee.
   - Bank reference.
   - Quote / invoice number.
5. If confidence is low or engines disagree, mark `needs_review`.

Example OCR JSON:

```json
{
  "document_type": "bank_transfer_receipt",
  "company_hint": "LAC",
  "quote_number_hint": "202011230103",
  "amount": 12500.0,
  "currency": "HKD",
  "payment_date": "2026-11-23",
  "payer": "ABC Ltd",
  "payee": "政行助手",
  "bank_reference": "FPS-12345678",
  "confidence": 0.93,
  "warnings": []
}
```

### 8.3 Matching

1. Match `company` and `quote_number_hint` against the database.
2. Check the amount against the invoice balance.
3. Check the bank reference for duplicates.
4. If exact match: propose confirmation.
5. If no exact match: fuzzy match by amount + date + payer; show candidates.
6. If still no match: keep in `inbox/` and ask the user.

### 8.4 Confirmation and rename

1. User confirms in WhatsApp (`YES` or `/receipt confirm <id>`).
2. Create the `payments` row and journal entry.
3. Rename/move the file in Dropbox to its final path.
4. Write the OCR JSON sidecar.
5. Update `documents`.
6. Append to `audit_log`.

### 8.5 Failure handling

- OCR failure: keep original; ask for a clearer image.
- Duplicate: link to the existing document; do not create a second payment.
- Ambiguous match: never auto-post; require human confirmation.
- Dropbox failure: queue and retry; keep a local copy until upload succeeds.
- Conflict: add a unique suffix; never overwrite.

---

## 9. PDF templates

All templates use HTML + CSS, rendered to A4 PDF by Playwright (`page.pdf()`), with embedded Chinese fonts (Noto Sans TC or PingFang).

| Template | Required fields |
|---|---|
| Quotation | Company logo, legal name, BR number, address, phone, email; customer; quote number + version; date; valid until; line items; subtotal; discount; total; payment terms; acceptance signature; superseded watermark for old versions |
| Invoice / Bill | Company details; customer; invoice number; issue date; due date; quote reference; line items; subtotal; discount; total; bank details; payment terms; “Please quote invoice number” |
| Receipt | Receipt number; payer; amount; payment date; method; bank reference; related quote/invoice number; company stamp/signature |
| Credit Note | Credit note number; original invoice; reason; line items; total; AR adjustment |
| Customer statement | Opening balance; invoices; payments; closing balance; aging |
| Supplier statement | Opening balance; bills; payments; closing balance; aging |
| Cash Book | Date; document; description; money in; money out; running balance; totals |
| General Journal | Date; entry number; account; description; debit; credit; totals |
| Trial Balance | Account code; name; debit; credit; totals |
| P&L | Income; expenses; net profit for the period |
| Balance Sheet | Assets; liabilities; equity; as-of date |
| AR/AP aging | Party; current; 1–30; 31–60; 61–90; 90+; total |

Each generated document stores:

- HTML snapshot.
- JSON data snapshot.
- PDF.
- SHA-256 hash.
- Template version.
- Model version (if LLM was used to draft text).

Generated PDFs are immutable. Reissuing creates a new version with an audit record.

---

## 10. Reports and month-end

Reports:

- Cash Book (per bank account, per month).
- General Journal.
- Trial Balance.
- Profit & Loss.
- Balance Sheet.
- AR aging and AP aging.
- Customer/supplier statements.
- Quote conversion report (quotes → accepted → invoiced).
- Version history report (v01 → v02 → v03 → accepted).

Month-end procedure:

1. Post all drafts.
2. Reconcile bank accounts.
3. Review AR/AP aging.
4. Run trial balance and confirm debits = credits.
5. Lock the month.
6. Export PDF + CSV to Dropbox `reports/<YYYY-MM>/`.
7. Record the close in `month_closings` and `audit_log`.

---

## 11. Security and compliance

- Secrets:
  - Dropbox client secret and refresh tokens encrypted.
  - WhatsApp credentials protected; never copied to Dropbox.
  - Model API keys (if any) in environment or Keychain.
  - No secrets in chat, logs, repository, or generated PDFs.
- Access:
  - Per-company database isolation.
  - Role-based permissions.
  - Company identity from WhatsApp account binding, not free text.
  - Admin actions require two-step confirmation.
- Audit:
  - Append-only `audit_log`.
  - Posted journals immutable.
  - Document hashes stored.
- Backups:
  - Daily encrypted SQLite backups to Dropbox.
  - Monthly restore test.
- Retention:
  - Hong Kong business records: at least 7 years (Inland Revenue Ordinance s.51C).
  - Archive rather than delete.
- Privacy:
  - Receipts may contain personal data; apply PDPO principles.
  - Data-processing agreement with client companies.
  - Access only to authorised staff.
- Bridge hardening:
  - Bind the control server and WhatsApp bridge to loopback only.
  - Require the 0600 bridge token for `bin/wa` RPC.
  - Pairing / allowlist for WhatsApp.
  - Claude Code fallback: restricted tools, no `.env`/filesystem access,
    per-message budget and timeout.
  - Restrict media sends to the bridge outbound directory.
  - Do not expose the control port directly to the internet.

---

## 12. Build phases

| Phase | Deliverable | Status |
|---|---|---|
| 0 | Final spec (this document) | Complete |
| 1 | Repository skeleton, SQLite schemas, migrations, seed chart of accounts | Complete |
| 2 | Accounting core + CLI: companies, quotes, invoices, bills, payments, journal, AR/AP | Complete |
| 3 | HTML → PDF templates for quotation, invoice, receipt, credit note | Complete |
| 4 | Dropbox API integration: OAuth, upload, move, dedupe, backups | Complete |
| 5 | WhatsApp bridge + deterministic router + Claude Code fallback | Complete |
| 6 | OCR pipeline: qwen3-vl:8b-instruct + second OCR + gpt-oss:120b structuring | Complete |
| 7 | Reports, month-end close, audit exports | Complete |
| 8 | LAC end-to-end test + one real WhatsApp number; production hardening | Complete |

Implemented. See `docs/PROJECT_STATUS.md` and
`docs/CLAUDECODE_MIGRATION.md`.

---

## 13. Test plan (LAC)

Setup:

- Company: `LAC` / 政行助手.
- Fiscal year start: 2026-01-01.
- Currency: HKD.
- Users: one `company_admin`, one `accountant`, one `viewer`.
- WhatsApp: one real test number, bridge account `test01`.
- Dropbox: test app, `/Apps/LobsterAccounting-Test/`.
- Models: `gpt-oss:120b`, `qwen3-vl:8b-instruct`.

Dummy opening balances (example, must balance):

| Account | Amount (HKD) |
|---|---:|
| Bank | 500,000 |
| Accounts Receivable | 120,000 |
| Fixed Assets – Cost | 200,000 |
| Accumulated Depreciation | (40,000) |
| Accounts Payable | (80,000) |
| Share Capital | (500,000) |
| Retained Earnings | (200,000) |

Test scenarios:

1. Create quote case 01, revise to v03, accept v03; verify number `202011230103`.
2. Create a second quote case same day; verify `202011230201`.
3. Issue invoice from accepted quote; verify AR journal.
4. Upload a partial-payment receipt; verify match, rename, Dropbox path, and AR balance.
5. Upload a duplicate receipt; verify duplicate detection.
6. Create a supplier bill; upload payment proof; verify AP journal.
7. Post a manual journal; verify debits = credits enforcement.
8. Run Cash Book and General Journal for the month.
9. Close the month; verify entries are locked.
10. Verify role restrictions: viewer cannot post; accountant cannot edit opening balances.
11. Verify Dropbox files and OCR JSON sidecars.
12. Restore a backup and confirm data integrity.

Acceptance criteria:

- Every journal entry balances.
- Quote versions are never overwritten.
- Accepted number is stable and used everywhere.
- AR/AP aging is correct.
- Files are named and stored exactly as specified.
- No cross-company data access.
- Audit log records every state change.

---

## 14. Open items

1. Test company display name and logo (placeholder until provided).
2. Test WhatsApp number (user to pair via QR; do not send secrets in chat).
3. Dropbox test app credentials (user creates the app; client secret stays in Keychain/env).
4. Chart of accounts review (default table above is a starting point).
5. Sample quotation / invoice / receipt layout preferences (logo position, colours, terms).
6. Production WhatsApp decision: official Cloud API timeline.
7. Production hosting: Mac Studio vs cloud VPS; backup and uptime plan.
8. Product branding and subscription billing (later).
9. Whether to add a local HTTP API for future web dashboard (later).
