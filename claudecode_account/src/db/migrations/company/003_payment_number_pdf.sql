-- Receipt / payment number and generated PDF path.
ALTER TABLE payments ADD COLUMN number TEXT;
ALTER TABLE payments ADD COLUMN pdf_path TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_payments_number
  ON payments(number) WHERE number IS NOT NULL;
