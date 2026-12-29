ALTER TABLE upload_batches ADD COLUMN batch_no TEXT;

UPDATE upload_batches
SET batch_no = (
  SELECT 'AA' || printf('%04d', numbered.rn)
  FROM (
    SELECT id, ROW_NUMBER() OVER (ORDER BY created_at, id) AS rn
    FROM upload_batches
  ) AS numbered
  WHERE numbered.id = upload_batches.id
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_upload_batches_batch_no
  ON upload_batches(batch_no);
