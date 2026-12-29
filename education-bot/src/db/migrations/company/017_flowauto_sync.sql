-- Outbox + mapping tables for syncing with flowauto.fit.
CREATE TABLE IF NOT EXISTS sync_outbox (
  id TEXT PRIMARY KEY,
  event_type TEXT NOT NULL,
  source_id TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'pending_approval', 'synced', 'failed', 'skipped')),
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  remote_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (event_type, source_id)
);

CREATE INDEX IF NOT EXISTS idx_sync_outbox_status
  ON sync_outbox(status, created_at);

CREATE TABLE IF NOT EXISTS account_mappings (
  source_code TEXT PRIMARY KEY,
  target_code TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sync_links (
  entity_type TEXT NOT NULL,
  local_id TEXT NOT NULL,
  remote_id TEXT,
  remote_entry_no INTEGER,
  remote_hash TEXT,
  status TEXT,
  synced_at TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (entity_type, local_id)
);

CREATE TABLE IF NOT EXISTS webhook_events (
  event_id TEXT PRIMARY KEY,
  event_type TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  received_at TEXT NOT NULL
);
