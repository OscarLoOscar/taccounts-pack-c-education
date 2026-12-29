-- Client upload intake, batch filing, and duplicate tracking.

CREATE TABLE IF NOT EXISTS upload_batches (
  id TEXT PRIMARY KEY,
  group_jid TEXT NOT NULL,
  account_id TEXT NOT NULL,
  uploader_external_id TEXT NOT NULL,
  uploader_phone TEXT,
  status TEXT NOT NULL DEFAULT 'open'
    CHECK (status IN (
      'open',
      'awaiting_review',
      'partially_filed',
      'filed',
      'skipped',
      'expired'
    )),
  source_message_ids TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  expires_at TEXT,
  filed_by TEXT,
  filed_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_upload_batches_group
  ON upload_batches(group_jid, status, created_at);

CREATE TABLE IF NOT EXISTS upload_items (
  id TEXT PRIMARY KEY,
  batch_id TEXT NOT NULL REFERENCES upload_batches(id) ON DELETE CASCADE,
  sequence_no INTEGER NOT NULL CHECK (sequence_no > 0),
  group_jid TEXT NOT NULL,
  account_id TEXT NOT NULL,

  source_message_id TEXT NOT NULL,
  source_media_id TEXT,
  uploader_external_id TEXT NOT NULL,
  uploader_phone TEXT,

  original_filename TEXT,
  mime_type TEXT,
  size_bytes INTEGER,
  local_path TEXT,

  sha256 TEXT NOT NULL,
  phash TEXT,
  ocr_fingerprint TEXT,

  document_id TEXT REFERENCES documents(id),
  receipt_ingest_id TEXT REFERENCES receipt_ingests(id),
  payment_id TEXT REFERENCES payments(id),

  file_type TEXT CHECK (file_type IN (
    'receipt',
    'invoice',
    'quotation',
    'bill',
    'statement',
    'other'
  )),
  status TEXT NOT NULL DEFAULT 'received'
    CHECK (status IN (
      'received',
      'ocr_pending',
      'needs_review',
      'ready_to_confirm',
      'filed',
      'skipped',
      'duplicate',
      'failed'
    )),
  confidence REAL CHECK (confidence >= 0 AND confidence <= 1),
  extraction_json TEXT,
  raw_text TEXT,
  ocr_model TEXT,

  dropbox_path TEXT,
  duplicate_of TEXT REFERENCES upload_items(id),
  filed_by TEXT,
  filed_at TEXT,

  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,

  UNIQUE (batch_id, sequence_no),
  UNIQUE (account_id, source_message_id)
);

CREATE INDEX IF NOT EXISTS idx_upload_items_batch
  ON upload_items(batch_id, sequence_no);
CREATE INDEX IF NOT EXISTS idx_upload_items_sha
  ON upload_items(sha256);
CREATE INDEX IF NOT EXISTS idx_upload_items_fingerprint
  ON upload_items(ocr_fingerprint);
CREATE INDEX IF NOT EXISTS idx_upload_items_status
  ON upload_items(status, created_at);
CREATE INDEX IF NOT EXISTS idx_upload_items_duplicate
  ON upload_items(duplicate_of);

CREATE TABLE IF NOT EXISTS upload_events (
  id TEXT PRIMARY KEY,
  upload_id TEXT NOT NULL REFERENCES upload_items(id) ON DELETE CASCADE,
  action TEXT NOT NULL CHECK (action IN (
    'received',
    'ocr',
    'file',
    'skip',
    'duplicate',
    'link',
    'replace',
    'confirm'
  )),
  actor_external_id TEXT,
  before_json TEXT,
  after_json TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_upload_events_upload
  ON upload_events(upload_id, created_at);
