CREATE TABLE upload_events_new (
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
    'confirm',
    'edit',
    'match'
  )),
  actor_external_id TEXT,
  before_json TEXT,
  after_json TEXT,
  created_at TEXT NOT NULL
);

INSERT INTO upload_events_new
  (id, upload_id, action, actor_external_id, before_json, after_json, created_at)
SELECT id, upload_id, action, actor_external_id, before_json, after_json, created_at
FROM upload_events;

DROP TABLE upload_events;
ALTER TABLE upload_events_new RENAME TO upload_events;

CREATE INDEX idx_upload_events_upload
  ON upload_events(upload_id, created_at);
