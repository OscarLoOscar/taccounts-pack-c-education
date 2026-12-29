-- Company database: one file per company.
-- All money columns are integer HKD cents.

CREATE TABLE IF NOT EXISTS accounts (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  name_en TEXT NOT NULL,
  name_zh TEXT,
  type TEXT NOT NULL CHECK (type IN (
    'asset', 'liability', 'equity', 'income', 'expense'
  )),
  normal_balance TEXT NOT NULL CHECK (normal_balance IN ('debit', 'credit')),
  parent_id TEXT REFERENCES accounts(id),
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1))
);

CREATE TABLE IF NOT EXISTS parties (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL CHECK (type IN ('customer', 'supplier', 'both')),
  code TEXT,
  name TEXT NOT NULL,
  br_number TEXT,
  address TEXT,
  phone TEXT,
  email TEXT,
  payment_terms_days INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled'))
);

CREATE TABLE IF NOT EXISTS quote_cases (
  id TEXT PRIMARY KEY,
  party_id TEXT NOT NULL REFERENCES parties(id),
  case_date TEXT NOT NULL,
  case_seq INTEGER NOT NULL CHECK (case_seq BETWEEN 1 AND 99),
  status TEXT NOT NULL CHECK (status IN ('open', 'accepted', 'cancelled')),
  accepted_quote_id TEXT,
  accepted_number TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (case_date, case_seq)
);

CREATE TABLE IF NOT EXISTS quotations (
  id TEXT PRIMARY KEY,
  case_id TEXT NOT NULL REFERENCES quote_cases(id) ON DELETE CASCADE,
  version INTEGER NOT NULL CHECK (version BETWEEN 1 AND 99),
  number TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL CHECK (status IN (
    'draft', 'sent', 'accepted', 'rejected', 'superseded'
  )),
  issue_date TEXT NOT NULL,
  valid_until TEXT,
  currency TEXT NOT NULL DEFAULT 'HKD',
  subtotal_cents INTEGER NOT NULL CHECK (subtotal_cents >= 0),
  discount_cents INTEGER NOT NULL DEFAULT 0 CHECK (discount_cents >= 0),
  total_cents INTEGER NOT NULL CHECK (total_cents >= 0),
  notes TEXT,
  pdf_path TEXT,
  html_path TEXT,
  data_hash TEXT,
  accepted_at TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (case_id, version)
);

CREATE TABLE IF NOT EXISTS quote_items (
  id TEXT PRIMARY KEY,
  quotation_id TEXT NOT NULL REFERENCES quotations(id) ON DELETE CASCADE,
  line_no INTEGER NOT NULL,
  description TEXT NOT NULL,
  qty NUMERIC NOT NULL CHECK (qty >= 0),
  unit_price_cents INTEGER NOT NULL CHECK (unit_price_cents >= 0),
  amount_cents INTEGER NOT NULL CHECK (amount_cents >= 0),
  account_id TEXT REFERENCES accounts(id),
  UNIQUE (quotation_id, line_no)
);

CREATE TABLE IF NOT EXISTS invoices (
  id TEXT PRIMARY KEY,
  party_id TEXT NOT NULL REFERENCES parties(id),
  quote_id TEXT REFERENCES quotations(id),
  number TEXT NOT NULL UNIQUE,
  issue_date TEXT NOT NULL,
  due_date TEXT,
  status TEXT NOT NULL CHECK (status IN (
    'draft', 'issued', 'partial', 'paid', 'void'
  )),
  currency TEXT NOT NULL DEFAULT 'HKD',
  subtotal_cents INTEGER NOT NULL CHECK (subtotal_cents >= 0),
  discount_cents INTEGER NOT NULL DEFAULT 0 CHECK (discount_cents >= 0),
  total_cents INTEGER NOT NULL CHECK (total_cents >= 0),
  paid_cents INTEGER NOT NULL DEFAULT 0 CHECK (paid_cents >= 0),
  pdf_path TEXT,
  data_hash TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS invoice_items (
  id TEXT PRIMARY KEY,
  invoice_id TEXT NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
  line_no INTEGER NOT NULL,
  description TEXT NOT NULL,
  qty NUMERIC NOT NULL CHECK (qty >= 0),
  unit_price_cents INTEGER NOT NULL CHECK (unit_price_cents >= 0),
  amount_cents INTEGER NOT NULL CHECK (amount_cents >= 0),
  account_id TEXT NOT NULL REFERENCES accounts(id),
  UNIQUE (invoice_id, line_no)
);

CREATE TABLE IF NOT EXISTS bills (
  id TEXT PRIMARY KEY,
  party_id TEXT NOT NULL REFERENCES parties(id),
  supplier_bill_no TEXT,
  number TEXT NOT NULL UNIQUE,
  bill_date TEXT NOT NULL,
  due_date TEXT,
  status TEXT NOT NULL CHECK (status IN (
    'draft', 'received', 'partial', 'paid', 'void'
  )),
  currency TEXT NOT NULL DEFAULT 'HKD',
  subtotal_cents INTEGER NOT NULL CHECK (subtotal_cents >= 0),
  total_cents INTEGER NOT NULL CHECK (total_cents >= 0),
  paid_cents INTEGER NOT NULL DEFAULT 0 CHECK (paid_cents >= 0),
  pdf_path TEXT,
  data_hash TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (party_id, supplier_bill_no)
);

CREATE TABLE IF NOT EXISTS bill_items (
  id TEXT PRIMARY KEY,
  bill_id TEXT NOT NULL REFERENCES bills(id) ON DELETE CASCADE,
  line_no INTEGER NOT NULL,
  description TEXT NOT NULL,
  qty NUMERIC NOT NULL CHECK (qty >= 0),
  unit_price_cents INTEGER NOT NULL CHECK (unit_price_cents >= 0),
  amount_cents INTEGER NOT NULL CHECK (amount_cents >= 0),
  account_id TEXT NOT NULL REFERENCES accounts(id),
  UNIQUE (bill_id, line_no)
);

CREATE TABLE IF NOT EXISTS payments (
  id TEXT PRIMARY KEY,
  direction TEXT NOT NULL CHECK (direction IN ('in', 'out')),
  party_id TEXT REFERENCES parties(id),
  payment_date TEXT NOT NULL,
  amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
  currency TEXT NOT NULL DEFAULT 'HKD',
  method TEXT,
  bank_ref TEXT,
  status TEXT NOT NULL CHECK (status IN ('pending', 'confirmed', 'void')),
  dropbox_path TEXT,
  ocr_json_path TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS payment_allocations (
  id TEXT PRIMARY KEY,
  payment_id TEXT NOT NULL REFERENCES payments(id) ON DELETE CASCADE,
  invoice_id TEXT REFERENCES invoices(id),
  bill_id TEXT REFERENCES bills(id),
  amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
  CHECK ((invoice_id IS NOT NULL) <> (bill_id IS NOT NULL))
);

CREATE TABLE IF NOT EXISTS journal_entries (
  id TEXT PRIMARY KEY,
  entry_no TEXT NOT NULL UNIQUE,
  entry_date TEXT NOT NULL,
  memo TEXT,
  source_type TEXT NOT NULL,
  source_id TEXT,
  status TEXT NOT NULL CHECK (status IN ('draft', 'posted', 'void')),
  created_at TEXT NOT NULL,
  posted_at TEXT
);

CREATE TABLE IF NOT EXISTS journal_lines (
  id TEXT PRIMARY KEY,
  entry_id TEXT NOT NULL REFERENCES journal_entries(id) ON DELETE CASCADE,
  account_id TEXT NOT NULL REFERENCES accounts(id),
  party_id TEXT REFERENCES parties(id),
  description TEXT,
  debit_cents INTEGER NOT NULL DEFAULT 0 CHECK (debit_cents >= 0),
  credit_cents INTEGER NOT NULL DEFAULT 0 CHECK (credit_cents >= 0),
  CHECK (debit_cents = 0 OR credit_cents = 0),
  CHECK (debit_cents + credit_cents > 0)
);

CREATE TABLE IF NOT EXISTS documents (
  id TEXT PRIMARY KEY,
  doc_type TEXT NOT NULL,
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
);

CREATE TABLE IF NOT EXISTS opening_balances (
  id TEXT PRIMARY KEY,
  fiscal_year INTEGER NOT NULL,
  account_id TEXT NOT NULL REFERENCES accounts(id),
  amount_cents INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (fiscal_year, account_id)
);

CREATE TABLE IF NOT EXISTS opening_items (
  id TEXT PRIMARY KEY,
  fiscal_year INTEGER NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('ar', 'ap')),
  party_id TEXT NOT NULL REFERENCES parties(id),
  reference_no TEXT,
  doc_date TEXT NOT NULL,
  due_date TEXT,
  amount_cents INTEGER NOT NULL CHECK (amount_cents > 0)
);

CREATE TABLE IF NOT EXISTS month_closings (
  year_month TEXT PRIMARY KEY,
  status TEXT NOT NULL CHECK (status IN ('open', 'closed')),
  closed_at TEXT,
  closed_by TEXT
);

CREATE TABLE IF NOT EXISTS sequences (
  key TEXT PRIMARY KEY,
  next_value INTEGER NOT NULL CHECK (next_value > 0)
);

CREATE TABLE IF NOT EXISTS audit_log (
  id TEXT PRIMARY KEY,
  actor_user_id TEXT,
  action TEXT NOT NULL,
  entity_type TEXT,
  entity_id TEXT,
  before_json TEXT,
  after_json TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_parties_name ON parties(name);
CREATE INDEX IF NOT EXISTS idx_quote_cases_date ON quote_cases(case_date);
CREATE INDEX IF NOT EXISTS idx_quotations_case ON quotations(case_id);
CREATE INDEX IF NOT EXISTS idx_invoices_party_status ON invoices(party_id, status);
CREATE INDEX IF NOT EXISTS idx_invoices_due ON invoices(due_date);
CREATE INDEX IF NOT EXISTS idx_bills_party_status ON bills(party_id, status);
CREATE INDEX IF NOT EXISTS idx_bills_due ON bills(due_date);
CREATE INDEX IF NOT EXISTS idx_payments_party_date ON payments(party_id, payment_date);
CREATE INDEX IF NOT EXISTS idx_payment_allocations_payment ON payment_allocations(payment_id);
CREATE INDEX IF NOT EXISTS idx_journal_entries_date ON journal_entries(entry_date);
CREATE INDEX IF NOT EXISTS idx_journal_lines_entry ON journal_lines(entry_id);
CREATE INDEX IF NOT EXISTS idx_journal_lines_account ON journal_lines(account_id);
CREATE INDEX IF NOT EXISTS idx_documents_entity ON documents(entity_type, entity_id);
CREATE INDEX IF NOT EXISTS idx_documents_sha ON documents(sha256);
CREATE INDEX IF NOT EXISTS idx_opening_items_year ON opening_items(fiscal_year, type);
CREATE INDEX IF NOT EXISTS idx_audit_log_created ON audit_log(created_at);
