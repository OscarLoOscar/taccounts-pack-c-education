-- Phase 8 M3: fiscal year closing + retained earnings rollover.

CREATE TABLE IF NOT EXISTS fiscal_year_closings (
  fiscal_year INTEGER PRIMARY KEY,
  start_date TEXT NOT NULL,
  end_date TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('closed')),
  net_income_cents INTEGER NOT NULL,
  closing_entry_id TEXT REFERENCES journal_entries(id),
  closed_at TEXT NOT NULL,
  closed_by TEXT
);

CREATE INDEX IF NOT EXISTS idx_fiscal_year_range
  ON fiscal_year_closings(start_date, end_date);
