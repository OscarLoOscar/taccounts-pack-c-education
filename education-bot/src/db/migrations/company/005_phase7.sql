-- Phase 7: credit notes, invoice credit tracking, bank statement import.

ALTER TABLE invoices ADD COLUMN credited_cents INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS credit_notes (
  id TEXT PRIMARY KEY,
  party_id TEXT NOT NULL REFERENCES parties(id),
  invoice_id TEXT NOT NULL REFERENCES invoices(id),
  number TEXT NOT NULL UNIQUE,
  issue_date TEXT NOT NULL,
  reason TEXT,
  currency TEXT NOT NULL DEFAULT 'HKD',
  subtotal_cents INTEGER NOT NULL CHECK (subtotal_cents >= 0),
  total_cents INTEGER NOT NULL CHECK (total_cents >= 0),
  status TEXT NOT NULL CHECK (status IN ('issued', 'void')),
  pdf_path TEXT,
  data_hash TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS credit_note_items (
  id TEXT PRIMARY KEY,
  credit_note_id TEXT NOT NULL REFERENCES credit_notes(id) ON DELETE CASCADE,
  line_no INTEGER NOT NULL,
  description TEXT NOT NULL,
  qty NUMERIC NOT NULL CHECK (qty >= 0),
  unit_price_cents INTEGER NOT NULL CHECK (unit_price_cents >= 0),
  amount_cents INTEGER NOT NULL CHECK (amount_cents >= 0),
  account_id TEXT NOT NULL REFERENCES accounts(id),
  UNIQUE (credit_note_id, line_no)
);

CREATE INDEX IF NOT EXISTS idx_credit_notes_invoice
  ON credit_notes(invoice_id);

CREATE TABLE IF NOT EXISTS bank_transactions (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id),
  txn_date TEXT NOT NULL,
  description TEXT NOT NULL,
  amount_cents INTEGER NOT NULL,
  reference TEXT,
  status TEXT NOT NULL CHECK (status IN ('unmatched', 'matched', 'ignored')),
  matched_entry_id TEXT REFERENCES journal_entries(id),
  source_hash TEXT NOT NULL,
  imported_at TEXT NOT NULL,
  UNIQUE (account_id, source_hash)
);

CREATE INDEX IF NOT EXISTS idx_bank_transactions_account_date
  ON bank_transactions(account_id, txn_date);

CREATE INDEX IF NOT EXISTS idx_bank_transactions_status
  ON bank_transactions(status, txn_date);
