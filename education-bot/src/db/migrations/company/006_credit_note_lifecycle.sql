-- Phase 8 M1: credit note lifecycle (applications + void).

ALTER TABLE credit_notes ADD COLUMN applied_cents INTEGER NOT NULL DEFAULT 0;
ALTER TABLE credit_notes ADD COLUMN void_reason TEXT;
ALTER TABLE credit_notes ADD COLUMN voided_at TEXT;
ALTER TABLE credit_notes ADD COLUMN voided_by TEXT;

CREATE TABLE IF NOT EXISTS credit_note_applications (
  id TEXT PRIMARY KEY,
  credit_note_id TEXT NOT NULL REFERENCES credit_notes(id) ON DELETE CASCADE,
  invoice_id TEXT NOT NULL REFERENCES invoices(id),
  amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
  applied_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_cn_applications_cn
  ON credit_note_applications(credit_note_id);

CREATE INDEX IF NOT EXISTS idx_cn_applications_invoice
  ON credit_note_applications(invoice_id);

-- Every credit note created before this migration was applied immediately to
-- the invoice it was issued against.
UPDATE credit_notes
SET applied_cents = total_cents
WHERE applied_cents = 0;

INSERT INTO credit_note_applications
  (id, credit_note_id, invoice_id, amount_cents, applied_at, created_at)
SELECT
  'cna_migrate_' || id,
  id,
  invoice_id,
  total_cents,
  issue_date || 'T00:00:00.000Z',
  created_at
FROM credit_notes
WHERE applied_cents > 0;
