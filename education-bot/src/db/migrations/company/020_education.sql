-- Pack C — 教育／課程管理
-- 學生、家長／監護人、導師、課程、班別、時間表、報讀／收費計劃、
-- 學費單、收據核對、點名／請假／補堂、家長通知。
-- 所有金額為整數 HKD cents；帳目一律經 Core 會計服務（quote → invoice → payment / journal）。

CREATE TABLE IF NOT EXISTS students (
  id TEXT PRIMARY KEY,
  student_no TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  name_en TEXT,
  date_of_birth TEXT,
  school TEXT,
  phone TEXT,
  email TEXT,
  notes TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive', 'graduated')),
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_students_name ON students(name);

CREATE TABLE IF NOT EXISTS guardians (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  phone TEXT,
  whatsapp_phone TEXT,
  email TEXT,
  relationship TEXT,
  party_id TEXT REFERENCES parties(id),
  notes TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_guardians_phone ON guardians(whatsapp_phone);
CREATE INDEX IF NOT EXISTS idx_guardians_party ON guardians(party_id);

CREATE TABLE IF NOT EXISTS student_guardians (
  id TEXT PRIMARY KEY,
  student_id TEXT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  guardian_id TEXT NOT NULL REFERENCES guardians(id) ON DELETE CASCADE,
  relationship TEXT,
  is_primary INTEGER NOT NULL DEFAULT 0 CHECK (is_primary IN (0, 1)),
  created_at TEXT NOT NULL,
  UNIQUE (student_id, guardian_id)
);
CREATE INDEX IF NOT EXISTS idx_student_guardians_student ON student_guardians(student_id);
CREATE INDEX IF NOT EXISTS idx_student_guardians_guardian ON student_guardians(guardian_id);

CREATE TABLE IF NOT EXISTS tutors (
  id TEXT PRIMARY KEY,
  tutor_no TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  phone TEXT,
  email TEXT,
  speciality TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS courses (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  description TEXT,
  subject TEXT,
  plan_type TEXT NOT NULL DEFAULT 'monthly' CHECK (plan_type IN ('per_lesson', 'monthly', 'per_term')),
  fee_cents INTEGER NOT NULL CHECK (fee_cents >= 0),
  lessons_per_term INTEGER CHECK (lessons_per_term IS NULL OR lessons_per_term > 0),
  term_name TEXT,
  default_discount_type TEXT NOT NULL DEFAULT 'none' CHECK (default_discount_type IN ('none', 'percent', 'fixed')),
  default_discount_value INTEGER NOT NULL DEFAULT 0 CHECK (default_discount_value >= 0),
  revenue_account_code TEXT NOT NULL DEFAULT '4100',
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS classes (
  id TEXT PRIMARY KEY,
  course_id TEXT NOT NULL REFERENCES courses(id),
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  tutor_id TEXT REFERENCES tutors(id),
  room TEXT,
  capacity INTEGER CHECK (capacity IS NULL OR capacity > 0),
  start_date TEXT,
  end_date TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_classes_course ON classes(course_id);
CREATE INDEX IF NOT EXISTS idx_classes_tutor ON classes(tutor_id);

CREATE TABLE IF NOT EXISTS class_schedules (
  id TEXT PRIMARY KEY,
  class_id TEXT NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
  weekday INTEGER NOT NULL CHECK (weekday BETWEEN 0 AND 6),
  start_time TEXT NOT NULL,
  end_time TEXT NOT NULL,
  effective_from TEXT,
  effective_to TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_class_schedules_class ON class_schedules(class_id);

CREATE TABLE IF NOT EXISTS enrollments (
  id TEXT PRIMARY KEY,
  enrollment_no TEXT NOT NULL UNIQUE,
  student_id TEXT NOT NULL REFERENCES students(id),
  course_id TEXT NOT NULL REFERENCES courses(id),
  class_id TEXT REFERENCES classes(id),
  guardian_id TEXT REFERENCES guardians(id),
  party_id TEXT NOT NULL REFERENCES parties(id),
  plan_type TEXT NOT NULL CHECK (plan_type IN ('per_lesson', 'monthly', 'per_term')),
  fee_cents INTEGER NOT NULL CHECK (fee_cents >= 0),
  discount_type TEXT NOT NULL DEFAULT 'none' CHECK (discount_type IN ('none', 'percent', 'fixed')),
  discount_value INTEGER NOT NULL DEFAULT 0 CHECK (discount_value >= 0),
  net_fee_cents INTEGER NOT NULL CHECK (net_fee_cents >= 0),
  lessons_per_period INTEGER CHECK (lessons_per_period IS NULL OR lessons_per_period > 0),
  term_name TEXT,
  billing_day INTEGER NOT NULL DEFAULT 1 CHECK (billing_day BETWEEN 1 AND 28),
  start_date TEXT NOT NULL,
  end_date TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'completed', 'cancelled')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_enrollments_student ON enrollments(student_id);
CREATE INDEX IF NOT EXISTS idx_enrollments_course ON enrollments(course_id);
CREATE INDEX IF NOT EXISTS idx_enrollments_class ON enrollments(class_id);
CREATE INDEX IF NOT EXISTS idx_enrollments_party ON enrollments(party_id);
CREATE INDEX IF NOT EXISTS idx_enrollments_status ON enrollments(status);

-- 學費單：每張對應 Core 的一張 quotation + invoice（正式分錄經 Core invoice/payment 服務）。
CREATE TABLE IF NOT EXISTS tuition_invoices (
  id TEXT PRIMARY KEY,
  enrollment_id TEXT NOT NULL REFERENCES enrollments(id),
  student_id TEXT NOT NULL REFERENCES students(id),
  period TEXT NOT NULL,
  invoice_id TEXT REFERENCES invoices(id),
  quote_id TEXT REFERENCES quotations(id),
  issue_date TEXT NOT NULL,
  due_date TEXT,
  subtotal_cents INTEGER NOT NULL CHECK (subtotal_cents >= 0),
  discount_cents INTEGER NOT NULL DEFAULT 0 CHECK (discount_cents >= 0),
  total_cents INTEGER NOT NULL CHECK (total_cents >= 0),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'issued', 'paid', 'partial', 'void')),
  created_at TEXT NOT NULL,
  UNIQUE (enrollment_id, period)
);
CREATE INDEX IF NOT EXISTS idx_tuition_invoices_period ON tuition_invoices(period);
CREATE INDEX IF NOT EXISTS idx_tuition_invoices_invoice ON tuition_invoices(invoice_id);
CREATE INDEX IF NOT EXISTS idx_tuition_invoices_student ON tuition_invoices(student_id);

-- 收據核對：家長上傳入數紙／收據 → OCR → 配對學生／學費單 → 待確認 → 確認入帳。
CREATE TABLE IF NOT EXISTS tuition_receipts (
  id TEXT PRIMARY KEY,
  student_id TEXT REFERENCES students(id),
  guardian_id TEXT REFERENCES guardians(id),
  tuition_invoice_id TEXT REFERENCES tuition_invoices(id),
  invoice_number TEXT,
  amount_cents INTEGER NOT NULL DEFAULT 0 CHECK (amount_cents >= 0),
  payment_date TEXT,
  payer_name TEXT,
  bank_ref TEXT,
  source_filename TEXT,
  source_sha256 TEXT,
  extracted_json TEXT,
  match_method TEXT NOT NULL DEFAULT 'none',
  match_confidence REAL NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'needs_review', 'confirmed', 'rejected')),
  payment_id TEXT REFERENCES payments(id),
  pdf_path TEXT,
  created_at TEXT NOT NULL,
  confirmed_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_tuition_receipts_status ON tuition_receipts(status);
CREATE INDEX IF NOT EXISTS idx_tuition_receipts_sha ON tuition_receipts(source_sha256);

CREATE TABLE IF NOT EXISTS attendance_records (
  id TEXT PRIMARY KEY,
  class_id TEXT REFERENCES classes(id),
  enrollment_id TEXT NOT NULL REFERENCES enrollments(id),
  student_id TEXT NOT NULL REFERENCES students(id),
  session_date TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('present', 'absent', 'late', 'leave', 'makeup')),
  remark TEXT,
  recorded_by TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (enrollment_id, session_date)
);
CREATE INDEX IF NOT EXISTS idx_attendance_class_date ON attendance_records(class_id, session_date);
CREATE INDEX IF NOT EXISTS idx_attendance_student ON attendance_records(student_id);

CREATE TABLE IF NOT EXISTS makeup_lessons (
  id TEXT PRIMARY KEY,
  enrollment_id TEXT NOT NULL REFERENCES enrollments(id),
  student_id TEXT NOT NULL REFERENCES students(id),
  original_date TEXT,
  makeup_date TEXT NOT NULL,
  class_id TEXT REFERENCES classes(id),
  status TEXT NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled', 'completed', 'cancelled')),
  remark TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_makeup_enrollment ON makeup_lessons(enrollment_id);

-- 家長通知 outbox（WhatsApp bridge 取 pending 發送並標記 sent）。
CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('tuition_invoice', 'tuition_receipt', 'overdue_reminder', 'class_reminder', 'parent_statement')),
  recipient_phone TEXT,
  guardian_id TEXT REFERENCES guardians(id),
  student_id TEXT REFERENCES students(id),
  enrollment_id TEXT REFERENCES enrollments(id),
  invoice_id TEXT REFERENCES invoices(id),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'failed')),
  message TEXT NOT NULL,
  reference TEXT,
  created_at TEXT NOT NULL,
  sent_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_notifications_status ON notifications(status);
CREATE INDEX IF NOT EXISTS idx_notifications_reference ON notifications(reference);
