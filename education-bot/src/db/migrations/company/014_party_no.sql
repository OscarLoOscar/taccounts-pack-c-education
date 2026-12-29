-- Stable 3-digit customer/supplier number used in document numbers.
-- Existing parties are numbered alphabetically, so the first customer is 001,
-- the second 002, and so on. New parties take the next free number.

ALTER TABLE parties ADD COLUMN party_no TEXT;

UPDATE parties
SET party_no = (
  SELECT printf('%03d', COUNT(*))
  FROM parties p2
  WHERE p2.name < parties.name COLLATE NOCASE
     OR (
       p2.name = parties.name COLLATE NOCASE
       AND p2.rowid <= parties.rowid
     )
)
WHERE party_no IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_parties_party_no
  ON parties(party_no);
