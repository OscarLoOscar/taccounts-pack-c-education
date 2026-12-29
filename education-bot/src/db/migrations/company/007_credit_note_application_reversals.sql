-- Phase 8 M2: keep a full history of credit note applications while allowing
-- an application to be reversed.

ALTER TABLE credit_note_applications ADD COLUMN reversed_at TEXT;
ALTER TABLE credit_note_applications ADD COLUMN reversed_by TEXT;

CREATE INDEX IF NOT EXISTS idx_cn_applications_active
  ON credit_note_applications(credit_note_id)
  WHERE reversed_at IS NULL;
