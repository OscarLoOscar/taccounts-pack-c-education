-- Company-scoped profile used by document number generators.

CREATE TABLE IF NOT EXISTS company_profile (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  company_no TEXT NOT NULL CHECK (length(company_no) = 3),
  updated_at TEXT NOT NULL
);
