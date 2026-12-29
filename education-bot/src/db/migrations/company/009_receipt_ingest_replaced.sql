-- Phase 8: allow a newer upload for the same quote/invoice to replace an
-- earlier needs_review / pending receipt ingest.

ALTER TABLE receipt_ingests ADD COLUMN replaced_by TEXT;
ALTER TABLE receipt_ingests ADD COLUMN replaced_at TEXT;

CREATE INDEX IF NOT EXISTS idx_receipt_ingests_replaced
  ON receipt_ingests(replaced_by);
