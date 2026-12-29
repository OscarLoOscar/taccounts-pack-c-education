-- 018_inventory.sql
-- AI stock-in (入庫單 / 進貨單) + product master + stock ledger.
-- Adds the Inventory (存貨) asset account for automatic supplier bills:
--   Dr 1300 Inventory / Cr 2000 Accounts Payable

INSERT OR IGNORE INTO accounts
  (id, code, name_en, name_zh, type, normal_balance, parent_id, is_active)
VALUES
  ('acct_1300', '1300', 'Inventory', '存貨', 'asset', 'debit', NULL, 1);

CREATE TABLE IF NOT EXISTS products (
  id TEXT PRIMARY KEY,
  sku TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  category TEXT,
  base_unit TEXT NOT NULL,
  default_cost_cents INTEGER NOT NULL DEFAULT 0 CHECK (default_cost_cents >= 0),
  last_cost_cents INTEGER NOT NULL DEFAULT 0 CHECK (last_cost_cents >= 0),
  last_supplier_id TEXT REFERENCES parties(id),
  last_received_at TEXT,
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  notes TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS product_aliases (
  id TEXT PRIMARY KEY,
  product_id TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  alias TEXT NOT NULL,
  alias_norm TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'staff' CHECK (source IN ('staff', 'learned', 'ai')),
  created_at TEXT NOT NULL,
  UNIQUE (product_id, alias_norm)
);

CREATE INDEX IF NOT EXISTS idx_product_aliases_norm
  ON product_aliases(alias_norm);

CREATE TABLE IF NOT EXISTS product_units (
  id TEXT PRIMARY KEY,
  product_id TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  unit TEXT NOT NULL,
  unit_norm TEXT NOT NULL,
  factor_to_base REAL NOT NULL CHECK (factor_to_base > 0),
  created_at TEXT NOT NULL,
  UNIQUE (product_id, unit_norm)
);

CREATE TABLE IF NOT EXISTS goods_receipts (
  id TEXT PRIMARY KEY,
  number TEXT UNIQUE,
  supplier_id TEXT REFERENCES parties(id),
  supplier_name_text TEXT,
  invoice_date TEXT,
  received_date TEXT NOT NULL,
  handler TEXT,
  operator TEXT,
  remark TEXT,
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'posted', 'void')),
  source_kind TEXT NOT NULL DEFAULT 'manual'
    CHECK (source_kind IN ('whatsapp', 'cli', 'web', 'manual')),
  source_message_id TEXT,
  source_document_id TEXT,
  source_image_path TEXT,
  ai_raw_json TEXT,
  ai_model TEXT,
  ocr_status TEXT,
  pdf_path TEXT,
  bill_id TEXT REFERENCES bills(id),
  journal_entry_id TEXT REFERENCES journal_entries(id),
  total_qty REAL NOT NULL DEFAULT 0,
  total_cents INTEGER NOT NULL DEFAULT 0 CHECK (total_cents >= 0),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  confirmed_at TEXT,
  voided_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_goods_receipts_status
  ON goods_receipts(status, received_date);

CREATE TABLE IF NOT EXISTS goods_receipt_items (
  id TEXT PRIMARY KEY,
  receipt_id TEXT NOT NULL REFERENCES goods_receipts(id) ON DELETE CASCADE,
  line_no INTEGER NOT NULL,
  ai_text TEXT NOT NULL,
  ai_qty_text TEXT,
  product_id TEXT REFERENCES products(id),
  match_status TEXT NOT NULL DEFAULT 'unmatched'
    CHECK (match_status IN ('auto', 'manual', 'unmatched', 'needs_review')),
  matched_candidates_json TEXT,
  qty REAL NOT NULL CHECK (qty > 0),
  unit TEXT NOT NULL,
  base_qty REAL NOT NULL CHECK (base_qty > 0),
  base_unit TEXT,
  unit_cost_cents INTEGER NOT NULL DEFAULT 0 CHECK (unit_cost_cents >= 0),
  discount_pct REAL NOT NULL DEFAULT 0 CHECK (discount_pct >= 0),
  amount_cents INTEGER NOT NULL DEFAULT 0 CHECK (amount_cents >= 0),
  stock_before REAL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (receipt_id, line_no)
);

CREATE INDEX IF NOT EXISTS idx_goods_receipt_items_receipt
  ON goods_receipt_items(receipt_id, line_no);

CREATE TABLE IF NOT EXISTS stock_balances (
  product_id TEXT PRIMARY KEY REFERENCES products(id),
  qty_on_hand REAL NOT NULL DEFAULT 0,
  last_cost_cents INTEGER NOT NULL DEFAULT 0 CHECK (last_cost_cents >= 0),
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS stock_movements (
  id TEXT PRIMARY KEY,
  product_id TEXT NOT NULL REFERENCES products(id),
  direction TEXT NOT NULL CHECK (direction IN ('in', 'out', 'adjustment')),
  qty REAL NOT NULL,
  unit TEXT NOT NULL,
  qty_base REAL NOT NULL,
  unit_cost_cents INTEGER NOT NULL DEFAULT 0 CHECK (unit_cost_cents >= 0),
  amount_cents INTEGER NOT NULL DEFAULT 0,
  ref_type TEXT NOT NULL,
  ref_id TEXT,
  ref_no TEXT,
  occurred_at TEXT NOT NULL,
  note TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_stock_movements_product
  ON stock_movements(product_id, occurred_at);
CREATE INDEX IF NOT EXISTS idx_stock_movements_ref
  ON stock_movements(ref_type, ref_id);
