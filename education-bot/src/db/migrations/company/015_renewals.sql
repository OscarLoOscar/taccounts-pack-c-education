CREATE TABLE IF NOT EXISTS renewals (
  id TEXT PRIMARY KEY,
  upload_item_id TEXT,
  document_id TEXT,
  document_type TEXT NOT NULL DEFAULT 'br',
  reference_no TEXT,
  entity_name TEXT,
  expiry_date TEXT NOT NULL,
  remind_days TEXT NOT NULL DEFAULT '30,14,7',
  target_group_jid TEXT,
  account_id TEXT,
  status TEXT NOT NULL DEFAULT 'active',
  last_reminded_for TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_renewals_upload_item
  ON renewals(upload_item_id);

CREATE INDEX IF NOT EXISTS idx_renewals_due
  ON renewals(status, expiry_date);
