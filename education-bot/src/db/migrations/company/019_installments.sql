-- Installment plans on quotations (ECST #10: 一分鐘生成報價 PDF 及分期付款設定).
-- One active plan per quotation version; items are the per-installment schedule.

CREATE TABLE IF NOT EXISTS installment_plans (
  id TEXT PRIMARY KEY,
  quotation_id TEXT NOT NULL UNIQUE REFERENCES quotations(id) ON DELETE CASCADE,
  count INTEGER NOT NULL CHECK (count BETWEEN 1 AND 120),
  first_due_date TEXT,
  interval_months INTEGER NOT NULL DEFAULT 1 CHECK (interval_months BETWEEN 1 AND 12),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS installment_items (
  id TEXT PRIMARY KEY,
  plan_id TEXT NOT NULL REFERENCES installment_plans(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  due_date TEXT NOT NULL,
  amount_cents INTEGER NOT NULL CHECK (amount_cents >= 0),
  UNIQUE (plan_id, seq)
);

CREATE INDEX IF NOT EXISTS idx_installment_plans_quotation
  ON installment_plans(quotation_id);
CREATE INDEX IF NOT EXISTS idx_installment_items_plan
  ON installment_items(plan_id);
