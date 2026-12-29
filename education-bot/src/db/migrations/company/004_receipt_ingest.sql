-- Receipt ingest pipeline: OCR result, matched invoice/quote, pending payment.
CREATE TABLE IF NOT EXISTS receipt_ingests (
  id TEXT PRIMARY KEY,
  document_id TEXT NOT NULL REFERENCES documents(id),
  payment_id TEXT REFERENCES payments(id),
  matched_by TEXT NOT NULL CHECK (matched_by IN (
    'invoice_number', 'quote_number', 'fuzzy', 'manual', 'none'
  )),
  quote_id TEXT REFERENCES quotations(id),
  invoice_id TEXT REFERENCES invoices(id),
  confidence REAL NOT NULL DEFAULT 0 CHECK (confidence >= 0 AND confidence <= 1),
  status TEXT NOT NULL CHECK (status IN (
    'pending', 'confirmed', 'needs_review', 'unmatched', 'duplicate'
  )),
  extracted_json TEXT NOT NULL,
  raw_text TEXT,
  final_dropbox_path TEXT,
  created_at TEXT NOT NULL,
  confirmed_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_receipt_ingests_status
  ON receipt_ingests(status, created_at);

CREATE INDEX IF NOT EXISTS idx_receipt_ingests_payment
  ON receipt_ingests(payment_id);
