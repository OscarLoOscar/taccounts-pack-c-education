# 政行助手 — Command List

> **指令中文化（2026-12-24）**：所有命令同時接受純中文名（例：`acc 報表 損益表`、
> `acc 公司 清單`、`acc 對數 匯出`、`acc 續期 清單`）。
> 下面列出嘅英文命令仍然有效（作為別名）；執行 `npm run acc -- 指令清單` 可睇中文對照。

> Run `npm run acc -- commands` for the live list.
> All dates are `YYYY-MM-DD`. All money is HKD unless stated otherwise.
> `--company` is required on every company-scoped command.

---

## 0. Setup / diagnostics

| Command | What it does | Side effects |
|---|---|---|
| `acc doctor` | Check Node, SQLite, paths, model names, Dropbox config status, company DBs | Creates missing project directories; read-only otherwise |
| `acc init` | Create `platform.db` + `LAC` + default chart of accounts | Creates DB files and seed data |
| `acc migrate [--all]` | Apply pending platform/company migrations | Alters DB schema |
| `acc commands` | Print every CLI command and its description | None |
| `acc accounts list --company LAC` | Show the company chart of accounts | None |

Examples:

```bash
npm run acc -- doctor
npm run acc -- init
npm run acc -- migrate --all
npm run acc -- commands
```

---

## 1. Companies

| Command | What it does |
|---|---|
| `acc company create --code ACME --name "ACME Ltd"` | Create a company workspace and seed its chart |
| `acc company create ... --bank-name HSBC --bank-account-name "ACME Ltd" --bank-account-number "123-456-789" --fps-id "FPS-123"` | Create with bank details |
| `acc company ensure --code ACME [--name "ACME Ltd"] [--json]` | Create if missing; safe to re-run |
| `acc company list [--json]` | List companies and the active company |
| `acc company show --code ACME [--json]` | Show one company |
| `acc company use --code ACME [--json]` | Set the active company |
| `acc company current [--json]` | Show the active company |
| `acc company rename --code ACME --name "ACME Trading Ltd" [--json]` | Rename legal/display name |
| `acc company bank set --code ACME ... [--json]` | Set bank details printed on invoices/receipts |
| `acc company bank show --code ACME [--json]` | Show bank details |
| `acc company channel set --company LAC --channel whatsapp --account test01 --phone +15550009010` | Map a company to a WhatsApp bridge account |
| `acc company channel list --company LAC` | Show channel mappings |

Bank details are stored in `platform.db.companies` and printed on PDFs.

The WhatsApp bridge command router also supports:

```text
company list
company current
company <CODE>                  select; create if missing (owner)
company <CODE> show
company <CODE> rename <name>
company <CODE> bank show
company <CODE> bank set --bank-name "HSBC" --account-name "ACME Ltd" \
  --account-number "123-456-789" --fps-id "FPS-123"
company help
```

Bare `company ...` only auto-creates for an uppercase code (for example
`company ACME`). Use `/company <code>` when typing a lowercase code.

### WhatsApp reminders

```text
/remind 9-Mar-2027 10:00 開會
/remind everyday 09:00 飲水
/remind weekly 週一 09:00 開會
/remind monthly 1號 09:00 交租
/remind news 08:00 AI 新聞
/remind list
/remind Del <index|text|time>
/remind <text> 改為 <date> <time>
```

Times are HKT. One-off reminders catch up within 24 hours after a gateway
restart. News reminders send the top 3 RSS headlines from Google News, with
Bing News as fallback.

### WhatsApp admin / access control

```text
/admin <phone>       add admin
/unadmin <phone>     remove admin (owner protected)
/allow <phone>       add to allowlist
/allow all           authorise + open the current group
/closeall            close the current group
/remove <phone>      remove allowlist entry
/ban <phone>         block (owner protected)
/unban <phone>       unblock
/list                show admins / allowlist / blocklist / groups
/addgroup            authorise the current group
/ungroup             remove the current group authorisation
/leave               remove group authorisation (manual WhatsApp leave required)
/myid                show sender/chat/account ids
/help                command menu
```

Access state is stored at `~/.claudecode-accounting/accounting/access.json` (mode `0600`).
The owner is always an admin. Unauthorised DMs and groups are silently ignored.

Group onboarding:

1. Add the bot to the WhatsApp group.
2. `/myid` — get the group JID (`...@g.us`).
3. `/addgroup` — authorise the group (owner/admin; works before authorisation).
4. `/allow all` — let every group member use the bot, or `/allow <phone>` for
   specific members.
5. `/closeall` — close the group again.

The bridge group policy is open by default; group messages
reach the router; the router ACL above still decides who gets a response.
Document commands (`/quote`, `/invoice`, `/receipt`) remain owner/admin-only.

### WhatsApp document PDFs

Admin only. The bot creates the document in the active company, generates an
A4 PDF from the HTML template, and sends it back as a WhatsApp document.
Commands work with or without a leading `/`; non-command text is ignored
(images, `YES`, PDF requests, and workspace folder/file requests are the
exceptions). Letter case is optional.

Quote items use qty@price (one item per line):

```text
/quote <客戶> <服務> <數量>@<單價> [每行一個 item]
/quote testtest service 200@2
SSERVER 500@1
POPO 1000@5
```

Lines without `@` continue the previous item's Description.
The old one-line `<service> <price> <qty>` groups are still accepted.

Multi-line quote (optional):

```text
/quote
客戶: ABC Ltd
日期: 2026-11-24
項目: Consulting service | 1 | 10000
項目: Software | 2 | 2500
有效期: 2026-12-24（可選）
備註: 30 日有效（可選）
折扣: 500（可選）
```

```text
/quote <15-digit-quote-number>     existing quote PDF
/invoice INV-YYYYMMDD-NNN-##           invoice PDF
/receipt RCT-YYYYMMDD-NNN-##       receipt PDF
```

---

## 2. Parties (customers / suppliers)

| Command | What it does |
|---|---|
| `acc party create --company LAC --name "ABC Ltd" --type customer` | Create a customer |
| `acc party create --company LAC --name "Supplier A" --type supplier` | Create a supplier |
| `acc party list --company LAC` | List parties |

`type` = `customer`, `supplier`, or `both`.

Example:

```bash
npm run acc -- party create --company LAC --name "ABC Trading Ltd" --type customer
```

---

## 3. Quotations

| Command | What it does | Side effects |
|---|---|---|
| `acc quote new --company LAC --customer "ABC Ltd" --date 2026-11-23 --item "Consulting\|1\|10000\|4100"` | Create case + version 01 | Inserts `quote_cases`, `quotations`, `quote_items` |
| `acc quote revise --company LAC --number 202011230000101` | Create version 02 (copies lines) | Marks previous version `superseded`; inserts new version |
| `acc quote send --company LAC --number 202011230000102` | Mark as sent | Updates status; optional `--pdf` |
| `acc quote accept --company LAC --number 202011230000102` | Accept and lock the case | Stores `accepted_number`; marks other versions `superseded`; optional `--pdf` |
| `acc quote show --company LAC --number 202011230000102` | Show quote + lines | None |
| `acc quote list --company LAC` | List all versions | None |

Item spec: `description|qty|unit-price|account-code` (account optional on quotes).
Number format: `YYYYMMDD + case(2) + version(2)`, e.g. `202011230000103`.

Examples:

```bash
npm run acc -- quote new --company LAC --customer "ABC Ltd" --date 2026-11-23 \
  --item "Consulting|1|10000|4100" \
  --item "Software|2|2500|4000"

npm run acc -- quote revise --company LAC --number 202011230000101
npm run acc -- quote accept --company LAC --number 202011230000102 --pdf
```

---

## 4. Sales invoices (AR)

| Command | What it does | Side effects |
|---|---|---|
| `acc invoice issue --company LAC --quote 202011230000102 [--date 2026-11-24] [--due 2026-12-24] [--pdf]` | Issue invoice from accepted quote | Inserts `invoices`, items, journal Dr AR / Cr Revenue; optional PDF |
| `acc invoice list --company LAC` | List invoices + balances | None |
| `acc invoice show --company LAC --number INV-20201124-000-01` | Show invoice + journal | None |
| `acc invoice void --company LAC --number INV-20201124-000-01 --reason "Duplicate"` | Void an unpaid invoice and reverse its journal | Invoice status `void`; reversal entry |
| `acc invoice plan --company LAC --quote 202011240000104 --json` | Preview invoicing a specific quote version, including replacement action | None (read-only) |
| `acc invoice issue-version --company LAC --quote 202011240000104 [--date 2026-11-25] [--due 2026-12-25] [--pdf] [--json]` | Issue an invoice from a chosen quote version; replace the existing case invoice | Void unpaid old invoice, or confirm pending receipts + issue credit note + apply it to the new invoice |

Invoice number: `INV-YYYYMMDD-NNN-##` (customer/party number is the 3-digit segment).
Invoice PDF: `acc pdf invoice --company LAC --number INV-20201124-000-01`.
A paid invoice cannot be voided; issue a credit note instead.

### Quote-version invoice choice

Quote numbers are full 12 digits: `YYYYMMDD` + case 2 digits + version 2
digits, e.g. `202011240000104` is version 04.

`invoice plan` returns one of:

- `issue` — no existing invoice for the quote case
- `existing` — the selected version already has an invoice
- `void` — existing unpaid invoice will be voided
- `credit_note` — existing paid invoice will get a full credit note
- `confirm_then_credit_note` — confirm pending receipts first, then credit note
- `block` — partial payment, multiple invoices, or existing credit notes; manual
  resolution required

`invoice issue-version` performs the plan. It allows a `superseded` version only
when the quote case is already accepted. A credit note is issued
**unapplied**, then applied to the new invoice, so AR nets to the new version.
Each step is audited as `invoice.version-issue`.

---

## 5. Supplier bills (AP)

| Command | What it does | Side effects |
|---|---|---|
| `acc bill create --company LAC --supplier "Supplier A" --date 2026-11-23 --bill-no SUP-001 --item "Rent\|1\|5000\|6000"` | Record a supplier bill | Inserts `bills`, items, journal Dr Expense / Cr AP |
| `acc bill list --company LAC` | List supplier bills + balances | None |
| `acc bill show --company LAC --number BILL-20261123-01` | Show bill + journal | None |
| `acc bill void --company LAC --number BILL-20261123-01 --reason "Wrong supplier"` | Void an unpaid supplier bill and reverse its journal | Bill status `void`; reversal entry |

Bill number: `BILL-YYYYMMDD-##`. Supplier’s own number is stored separately.
A paid bill cannot be voided; post an adjustment instead.

---

## 5.5 Credit notes

| Command | What it does |
|---|---|
| `acc credit-note issue --company LAC --invoice INV-20201124-000-01 [--amount 100] [--no-apply] --date 2026-11-25 --reason "Discount"` | Issue a full or partial credit note |
| `acc credit-note apply --company LAC --number CN-20261125-01 --invoice INV-20201124-000-02 [--amount 100]` | Apply unapplied credit to an invoice (same customer) |
| `acc credit-note unapply --company LAC --number CN-20261125-01 (--application <id> \| --invoice INV-20201124-000-02)` | Reverse a credit note application |
| `acc credit-note void --company LAC --number CN-20261125-01 --reason "Issued by mistake" [--date YYYY-MM-DD]` | Void an unapplied credit note and reverse its journal |
| `acc credit-note list --company LAC [--unapplied]` | List credit notes; `--unapplied` shows open customer credits |
| `acc credit-note show --company LAC --number CN-20261125-01` | Show a credit note with applications |
| `acc pdf credit-note --company LAC --number CN-20261125-01` | Generate the credit note PDF |

Number: `CN-YYYYMMDD-##`.
Journal: Dr revenue account(s), Cr AR. By default the invoice `credited_cents`
is updated immediately. `--no-apply` leaves the amount as an unapplied customer
credit; `applied_cents` and `unapplied` are shown by `list` / `show`.
`apply` moves unapplied credit to a future invoice for the same customer;
`unapply` reverses an application. Apply/unapply do **not** post a journal — they
are AR subledger reclassifications. A credit note with `applied_cents > 0` must
be unapplied before it can be voided. AR aging shows invoice balances, unapplied
credits, and net AR.

---

## 6. Receipts and payments

| Command | What it does | Side effects |
|---|---|---|
| `acc payment record --company LAC --direction in --party "ABC Ltd" --date 2026-11-25 --amount 15000 --invoice INV-20201124-000-01:15000 --receipt-pdf` | Record a receipt, allocate to invoice, post journal, optionally generate receipt PDF | Inserts `payments`, allocations, journal Dr Bank / Cr AR; updates invoice paid/status |
| `acc payment record --direction out --party "Supplier A" --bill BILL-20261123-01:5000 ...` | Pay a supplier bill | Journal Dr AP / Cr Bank |
| `acc payment record ... --pending` | Create pending payment without posting | No journal yet |
| `acc payment confirm --company LAC --id <payment-id>` | Confirm a pending payment and post | Journal + invoice/bill updates |
| `acc payment show --company LAC --id <payment-id>` | Show payment + allocations + journal | None |
| `acc payment list --company LAC` | List receipts/payments | None |

Payment numbers: incoming `RCT-YYYYMMDD-NNN-##`; outgoing `PAY-YYYYMMDD-##`.

---

## 6.5 Receipt OCR (Phase 6)

| Command | What it does |
|---|---|
| `acc receipt ingest --company LAC --latest --json` | OCR the newest inbound WhatsApp image, match, upload to Dropbox, stage a pending payment |
| `acc receipt ingest --company LAC --file receipt.jpg --json` | Same, for a local file |
| `acc receipt ingest --company LAC --latest --invoice INV-20201124-000-03 --json` | Force match to an invoice |
| `acc receipt confirm --company LAC --id <ingest-id> --json` | Post the pending payment, rename Dropbox original, generate + sync receipt PDF |
| `acc receipt list --company LAC --status pending` | List pending receipt ingests |
| `acc receipt show --company LAC --id <ingest-id>` | Show one receipt ingest |

The WhatsApp agent uses `--json`, then replies to the user with a short bullet
summary (never the raw JSON). Pending summary format:

```
- Invoice INV-YYYYMMDD-XX
- HK$<amount>
- Date YYYY-MM-DD
- Payer <payer>
- Pending payment RCT-YYYYMMDD-NNN-XX
Reply YES to post.
```

After `YES`, the confirmation format is the six-line
“Receipt confirmed successfully. Details:” bullet list.

---

## 7. Journal

| Command | What it does | Side effects |
|---|---|---|
| `acc journal post --company LAC --date 2026-11-30 --memo "Adjustment" --line "6500\|debit\|125" --line "1010\|credit\|125"` | Post a balanced manual journal | Inserts entry + lines; rejects Dr != Cr |
| `acc journal list --company LAC --month 2026-11` | List entries for a month | None |
| `acc journal show --company LAC --id <entry-id>` | Show entry + lines | None |
| `acc journal reverse --company LAC --id <entry-id> --reason "Posted in error"` | Post the opposite entry | Original stays posted; reversal nets to zero |

Posted entries are immutable. Use reversal, not edit.

---

## 8. Opening balances

| Command | What it does | Side effects |
|---|---|---|
| `acc opening set --company LAC --year 2026 --balance "1010\|debit\|500000" --balance "3000\|credit\|500000" --ar "ABC Ltd\|INV-OPEN-1\|2026-01-01\|50000" --ap "Supplier A\|BILL-OPEN-1\|2026-01-01\|80000"` | Set opening trial balance + opening AR/AP items | Replaces unposted opening data |
| `acc opening import --company LAC --year 2027 --file opening.csv [--dry-run]` | Import opening balances + AR/AP items from CSV | Replaces unposted opening data |
| `acc opening template --year 2027 [--out opening.csv]` | Print or write a CSV template | Writes file only with `--out` |
| `acc opening show --company LAC --year 2026` | Show opening data | None |
| `acc opening confirm --company LAC --year 2026` | Post opening journal and lock | Journal source_type `opening`; auto-balances to 3900 if needed |

Opening CSV columns:

```csv
type,account_code,side,amount,party,reference_no,doc_date,due_date
balance,1010,debit,500000,,,,
balance,3000,credit,500000,,,,
ar,1100,debit,50000,ABC Ltd,INV-OPEN-1,2027-01-01,2027-02-01
ap,2000,credit,80000,Supplier A,BILL-OPEN-1,2027-01-01,2027-02-01
```

Rules:

- Opening AR/AP items must tie to account 1100/2000 balances.
- Import requires the CSV to be balanced (Dr = Cr); `confirm` posts it.
- `--dry-run` validates and reports totals without writing.
- After confirmation, direct edits are blocked; use adjustment journals.

---

## 9. Reports

| Command | What it does |
|---|---|
| `acc report trial-balance --company LAC --as-of 2026-11-30` | Trial balance |
| `acc report cashbook --company LAC --month 2026-11 --account 1010` | Cash book with running balance |
| `acc report journal --company LAC --month 2026-11` | General journal |
| `acc report ar-aging --company LAC --as-of 2026-11-30` | AR aging |
| `acc report ap-aging --company LAC --as-of 2026-11-30` | AP aging |
| `acc report pnl --company LAC --from 2026-11-01 --to 2026-11-30 [--compare-from 2026-10-01 --compare-to 2026-10-31]` | Profit & Loss (optionally comparative) |
| `acc report balance-sheet --company LAC --as-of 2026-11-30 [--compare-as-of 2026-10-31]` | Balance Sheet (optionally comparative) |

Aging buckets: current, 1–30, 31–60, 61–90, 90+.
AR aging also shows unapplied customer credits; net AR = invoice balances −
unapplied credits, and ties to the GL account 1100 balance.

### Month-end close

| Command | What it does |
|---|---|
| `acc month check --company LAC --month 2026-11 [--bank-account 1010]` | Check ledger, drafts, and bank reconciliation |
| `acc month close --company LAC --month 2026-11 [--require-bank-recon] [--allow-unreconciled] [--bank-account 1010]` | Close the month and lock journal entries |
| `acc month list --company LAC` | List month-end closings |

Closing validates the ledger is balanced and rejects draft journal entries.
Postings dated in a closed month are blocked; post adjustments in an open period.
With `--require-bank-recon`, closing also requires a clean bank reconciliation
(difference 0, unmatched 0); `--allow-unreconciled` overrides this and writes an
audit entry.

### Year-end close

| Command | What it does |
|---|---|
| `acc year close --company LAC --year 2026` | Close the fiscal year and roll P&L into Retained Earnings (3100) |
| `acc year list --company LAC` | List fiscal year closings |
| `acc year show --company LAC --year 2026` | Show the closing journal and net income |

The fiscal year start month comes from the company
(`company create --fiscal-year-start`). All 12 months must be closed first. The
closing journal is dated the first day of the next fiscal year with source type
`year_close`; P&L reports exclude it. Postings dated inside a closed fiscal year
are blocked. A year with no P&L activity is still marked closed but has no
closing journal.

### Bank statement import

Standard CSV:

```csv
date,description,amount,reference
2026-11-25,Receipt,1000.00,RCT-1
2026-11-26,Rent,-400.00,PAY-1
2026-11-27,Bank fee,-10.00,FEE-1
```

Positive amount = money in; negative = money out. `debit`/`credit` columns are
also accepted (debit = out, credit = in).

Built-in adapters are `standard`, `hsbc`, and `hang-seng` (best-effort). For a
different export layout, provide a mapping JSON:

```json
{
  "name": "my-bank",
  "date": ["Transaction Date"],
  "description": ["Details"],
  "debit": ["Withdrawal"],
  "credit": ["Deposit"],
  "reference": ["Reference"]
}
```

| Command | What it does |
|---|---|
| `acc bank import --company LAC --file statement.csv [--account 1010] [--adapter standard\|hsbc\|hang-seng] [--mapping mapping.json]` | Import + dedupe bank statement rows |
| `acc bank adapters` | List built-in adapters and their column aliases |
| `acc bank list --company LAC --month 2026-11 [--status unmatched]` | List imported transactions |
| `acc bank auto-match --company LAC --account 1010 --month 2026-11 [--tolerance-days 2] [--amount-tolerance 0.50] [--no-reference] [--dry-run]` | Match within date/amount tolerance; use reference/document numbers when available |
| `acc bank match --company LAC --txn <id> --entry <entry-id>` | Manual match |
| `acc bank reconciliation --company LAC --month 2026-11` | Ledger vs statement movement + unmatched count |

Auto-match only matches when a candidate is unique (or uniquely identified by a
reference / RCT / PAY / INV / BILL / CN number). Ambiguous cases stay unmatched.
`--dry-run` lists matches without writing them.

---

## 9.5 Audit log

| Command | What it does |
|---|---|
| `acc audit list --company LAC [--from 2026-11-01] [--to 2026-11-30] [--action opening.] [--entity-type opening] [--entity-id opening:2027] [--limit 500] [--json]` | List audit entries (newest first) |
| `acc audit export --company LAC --from 2026-11-01 --to 2026-11-30 [--action prefix] [--out audit.csv]` | Export audit log to CSV |

CSV columns: `created_at,action,entity_type,entity_id,actor_user_id,before_json,after_json`.
CSV escaping follows RFC 4180 (quotes, commas, newlines).

---

## 9.6 Document renewals (BR / NAR1 / other)

| Command | What it does |
|---|---|
| `acc renewal list --company LAC [--status active\|done\|cancelled\|all] [--json]` | List renewal dates |
| `acc renewal add --company LAC --expiry 2027-03-31 [--type br] [--name "ABC Ltd"] [--reference 12345678] [--remind-days 30,14,7] [--group-jid ...] [--account ...] [--json]` | Add a renewal manually |
| `acc renewal due --company LAC [--as-of YYYY-MM-DD] [--json]` | Show renewals whose reminder checkpoint has been reached |
| `acc renewal due --all [--json]` | Check every company (used by the WhatsApp bridge) |
| `acc renewal mark --company LAC --id ren_... --checkpoint 30 [--json]` | Mark a reminder checkpoint as sent |
| `acc renewal done --company LAC --id ren_... [--json]` | Mark as renewed |
| `acc renewal cancel --company LAC --id ren_... [--json]` | Cancel the renewal and its reminders |

BR documents uploaded through the group upload flow are detected during OCR
(Word/Excel text extraction or image/PDF OCR). The detected expiry date is
shown on the batch card for human review; `/edit <item> expiry=YYYY-MM-DD`
corrects it. `/confirm` creates the renewal record. The bridge sends reminders
at 30/14/7 days before expiry (09:00 HKT) to the group where the document was
confirmed.

---

## 10. PDFs

| Command | What it does | Output |
|---|---|---|
| `acc pdf quote --company LAC --number 202011230000102` | Quotation PDF | `companies/LAC/exports/quotations/<number>/LAC-<number>.pdf` |
| `acc pdf invoice --company LAC --number INV-20201124-000-01` | Invoice PDF | `companies/LAC/exports/invoices/<number>/LAC_<number>.pdf` |
| `acc pdf bill --company LAC --number BILL-20261123-01` | Supplier bill PDF | `companies/LAC/exports/bills/<number>/LAC_<number>_<Supplier>.pdf` |
| `acc pdf receipt --company LAC --id <payment-id>` or `--number RCT-20201125-001-01` | Receipt PDF for incoming payment | `companies/LAC/exports/receipts/<number>/LAC_<number>.pdf` |
| `acc pdf credit-note --company LAC --number CN-20261125-01` | Credit note PDF | `companies/LAC/exports/credit-notes/<number>/LAC_<number>.pdf` |

Each PDF also writes:

- `.html` snapshot
- `.json` data snapshot
- SHA-256 in `documents` and the entity row

Old quotation versions get a `SUPERSEDED` watermark. Accepted quotes get `ACCEPTED`. Paid invoices get `PAID`.

---

## 10.5 Dropbox

Credentials live in `.env`:

- PKCE/public client (current): `DROPBOX_CLIENT_ID` + `DROPBOX_REFRESH_TOKEN`
- Confidential app: `DROPBOX_APP_KEY` + `DROPBOX_APP_SECRET` / `DROPBOX_CLIENT_SECRET`

`DROPBOX_TEST_ROOT=/` for an App Folder app; use `/Apps/LobsterAccounting-Test` for Full Dropbox.

| Command | What it does |
|---|---|
| `acc dropbox connect --company LAC` | Connect using `DROPBOX_REFRESH_TOKEN` (no browser), or OAuth if no refresh token |
| `acc dropbox status --company LAC [--verify]` | Show credentials, root, account; `--verify` calls Dropbox |
| `acc dropbox test --company LAC` | Upload + delete a tiny test file |
| `acc dropbox upload --company LAC --file local.pdf --path inbox/local.pdf [--overwrite]` | Upload a local file |
| `acc dropbox list --company LAC [--path quotations/202011230000101]` | List a folder (relative to company root) |
| `acc dropbox move --company LAC --from inbox/a.pdf --to inbox/b.pdf` | Move a file |
| `acc dropbox tree --company LAC [--path other/2026] [--out tree.md] [--json]` | Write a Markdown tree of the company Dropbox folder |
| `acc dropbox find --company LAC --query AAA [--json]` | Find a file by name (extension optional) |
| `acc dropbox download --company LAC --path /companies/LAC/... --out local.pdf [--json]` | Download a file from the company Dropbox root |
| `acc dropbox sync --company LAC` | Upload generated PDFs that are not yet in Dropbox |
| `acc dropbox backup --company LAC` | Encrypted SQLite backup → Dropbox + local `companies/LAC/backups/` |
| `acc dropbox backups --company LAC` | List encrypted backups in Dropbox |
| `acc dropbox restore --company LAC --path /backups/LAC/....db.enc --out restored.db` | Download, decrypt, and `integrity_check` a backup |
| `acc dropbox disconnect --company LAC` | Remove the stored connection |

Examples:

```bash
npm run acc -- dropbox status --company LAC --verify
npm run acc -- dropbox test --company LAC
npm run acc -- dropbox sync --company LAC
npm run acc -- dropbox backup --company LAC
npm run acc -- dropbox backups --company LAC
```

Backups are AES-256-GCM encrypted with `LOBSTER_SECRET_KEY` (auto-generated in `.env`).

---

## 11. Not implemented yet

| Gap | Phase |
|---|---|
| Verify built-in HSBC / Hang Seng adapters against real bank samples | Pending sample |
| Batch receipt benchmark / better Chinese OCR | Future |

---

## 12. One-minute receipt workflow (implemented)

```text
WhatsApp photo
→ acc receipt ingest --company LAC --latest --json
→ OCR (qwen3-vl) + Tesseract cross-check + gpt-oss structuring
→ SQLite pending payment + document hash
→ Dropbox inbox upload
→ user replies YES
→ acc receipt confirm --id <ingest-id>
→ journal + Dropbox rename (company-quote.jpg) + receipt PDF
```

See `docs/WORKFLOW_1MIN.md` and `docs/PHASE_6_REPORT.md`.
