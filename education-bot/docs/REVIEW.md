# Code Review Log — Phase 1–3

- Date: 2026-11-23
- Scope: Phase 1 foundation, Phase 2 accounting core, Phase 3 PDF pipeline
- Method: three reviews from different angles; fixes applied after each
- Final verification: `npm test` 13/13, `npm run typecheck` clean

---

## Review 1 — Command surface & functional completeness

**Angle:** “Can a user discover every command, and does every command actually do what its name says?”

### Findings

| # | Finding | Severity | Fix |
|---|---|---|---|
| 1 | `acc commands` showed empty descriptions for most subcommands | High (usability) | Added `.description()` to every command |
| 2 | `company bank set` was registered as `company bank` with options, so `company bank set` failed with “too many arguments” | High (broken command) | Changed to `company bank set` / `company bank show` |
| 3 | No CLI for journal reversal, even though the service existed | Medium | Added `acc journal reverse --id --reason` |
| 4 | No `payment show` command | Medium | Added `acc payment show --id` |
| 5 | No PDF commands | High (Phase 3 missing) | Added `acc pdf quote/invoice/receipt` |
| 6 | Sending a quote / issuing an invoice required a separate PDF command | Medium | Added `--pdf` to `quote send`, `quote accept`, `invoice issue` |
| 7 | Receipt PDF required a separate command | Medium | Added `payment record --receipt-pdf` |
| 8 | No single command list for users | Medium | Added `acc commands` and `docs/COMMANDS.md` |
| 9 | No `/review` workflow | Medium | Added project skill `.claude/skills/review/SKILL.md` |

### Verification

```bash
npm run acc -- commands
npm run acc -- company bank set --code LAC --bank-name HSBC ...
npm run acc -- quote accept --company LAC --number 202011230102 --pdf
```

All commands now have a one-line description. The live list matches `docs/COMMANDS.md`.

---

## Review 2 — One-minute closing workflow

**Angle:** “A busy accountant sends a receipt photo; can they be done in under 60 seconds with one confirmation?”

### Findings

| # | Finding | Severity | Action |
|---|---|---|---|
| 1 | End-to-end upload cannot be tested yet: Dropbox is Phase 4, OCR/WhatsApp is Phase 5/6 | Expected gap | Documented the contract and time budget in `docs/WORKFLOW_1MIN.md` |
| 2 | No single `receipt ingest` command | High (Phase 6) | Defined the command contract and JSON result |
| 3 | CLI only prints human tables; OpenClaw needs machine-readable output | High (Phase 5) | Added to Phase 5 plan: `--json` or local HTTP API |
| 4 | One CLI process per WhatsApp message can collide on SQLite writes | High (Phase 5) | Added requirement: long-running service with one write queue per company |
| 5 | User had to run a separate PDF command after recording a receipt | Medium | Added `payment record --receipt-pdf` |
| 6 | User had to run a separate PDF command after quote/invoice | Medium | Added `--pdf` to quote send/accept and invoice issue |
| 7 | No documented file-naming/dedup rules for uploaded images | Medium | Documented `LAC-<number>.jpg`, `_RCT-...` suffix, SHA-256 dedupe |
| 8 | No “unmatched receipt” path | Medium | Documented `INBOX` fallback and human review |

### Blocked-angle change

The first attempt at Review 2 was to time an end-to-end upload. It could not run because Phase 4 (Dropbox) and Phase 6 (OCR) do not exist yet. **Changed angle:** reviewed the foundations and defined the exact command/JSON/timing contract so the later phases cannot drift.

### Timing budget (system side)

```
Download <2s + OCR 2–5s + second OCR <1s + structure 1–3s
+ SQLite <0.2s + Dropbox 1–3s + reply <1s
= <15s before user confirmation
```

User total target: **<60s including one tap**.

Foundation already in place:

- `payments.status = pending` → `confirmed`
- `RCT-YYYYMMDD-##` / `PAY-YYYYMMDD-##`
- `documents.sha256` and `documents` audit rows
- Receipt PDF after confirmation
- Partial payments and allocations

---

## Review 3 — Security & data integrity

**Angle:** “If this handles real money, what can go wrong?”

### Findings

| # | Finding | Severity | Fix |
|---|---|---|---|
| 1 | PDF document insert + entity update + audit were not in one transaction | High (data integrity) | Wrapped in `withTransaction` |
| 2 | Dynamic SQL strings could be an injection risk | Checked | All values parameterized; dynamic WHERE clauses use fixed strings only |
| 3 | HTML injection into PDF templates | Checked | Every dynamic value goes through `escapeHtml`; verified Chinese/party/notes fields |
| 4 | Path traversal via company/document numbers | Checked | Company code is `^[A-Z0-9]{2,8}$`; quote/invoice/receipt numbers are generated formats |
| 5 | Floating-point money | Checked | All money is integer cents; PDF formatting is display-only |
| 6 | Duplicate payment numbers | Checked | `payments.number` unique partial index |
| 7 | Duplicate receipt images | Partial | `documents.sha256` index exists; Phase 6 adds duplicate detection |
| 8 | PDF artifact orphan if DB write fails | Low | Files are local; audit row is atomic with entity update; cleanup can be added |
| 9 | No role enforcement in CLI | Expected gap | CLI is local trusted use; Phase 5 WhatsApp enforces roles |
| 10 | No credit note / invoice void | Expected gap | Deferred to Phase 7; document as known gap |
| 11 | PDF text extraction tooling unavailable | Not a bug | Changed angle: visual inspection via Quick Look PNG + PDF magic/size/hash tests |
| 12 | Journal reversal had no regression test | Medium | Added test: reversal nets to zero, original stays posted |

### Verification

```bash
npm test
# 13 tests, 13 pass

npm run typecheck
# clean
```

Sample PDFs:

- `samples/phase3/quote-accepted.pdf`
- `samples/phase3/invoice.pdf`
- `samples/phase3/receipt.pdf`

Visual checks:

- Chinese text renders correctly (PingFang TC).
- Quotation v02 shows `ACCEPTED`; superseded version shows `SUPERSEDED`.
- Invoice shows `PAID`, quote reference, bank details.
- Receipt shows `RCT-20201125-01`, invoice allocation, amount received.
- Totals match HKD cents exactly.

---

## Known gaps (not Phase 3)

| Gap | Phase |
|---|---|
| Dropbox API upload / OAuth | Phase 4 |
| OpenClaw skill + WhatsApp multi-account | Phase 5 |
| OCR `receipt ingest` one-step | Phase 6 |
| JSON output / local HTTP API for OpenClaw | Phase 5 |
| Credit notes, invoice/bill void | Phase 7 |
| Month-end close, P&L, balance sheet | Phase 7 |
| Bank statement CSV import | Phase 7 |
| Real company logo | later |

---

## Review conclusion

Phase 1–3 are **functionally complete and tested** for the current scope:

- Multi-company SQLite
- Quote versioning and acceptance lock
- Invoice / supplier bill / receipt / payment
- AR/AP, double-entry journal, opening balances
- Cash book, journal, trial balance, aging
- HTML → PDF with Chinese fonts, watermarks, hashes, audit rows

The 1-minute upload workflow is **designed and contract-defined**, but not yet end-to-end testable until Phase 4 and Phase 6.
