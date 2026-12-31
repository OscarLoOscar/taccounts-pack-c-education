-- Keep the earliest RECEIPT row for each tuition-receipt sourceId.
-- Later duplicates came from the confirm race; rename their sourceId so the
-- unique index can be created without deleting posted documents.
WITH ranked AS (
  SELECT
    id,
    ROW_NUMBER() OVER (
      PARTITION BY "companyId", "sourceId"
      ORDER BY "createdAt" ASC, id ASC
    ) AS rn
  FROM "trade_documents"
  WHERE "sourceId" LIKE 'tuition-receipt:%'
)
UPDATE "trade_documents" AS doc
SET "sourceId" = 'dup-tuition-receipt:' || doc.id
FROM ranked
WHERE doc.id = ranked.id
  AND ranked.rn > 1;

-- One RECEIPT TradeDocument per tuition receipt. confirmTuitionReceipt
-- stores sourceId = 'tuition-receipt:<receiptId>' and reuses that row on retry.
CREATE UNIQUE INDEX "trade_documents_tuition_receipt_source_uidx"
ON "trade_documents" ("companyId", "sourceId")
WHERE "sourceId" LIKE 'tuition-receipt:%';
