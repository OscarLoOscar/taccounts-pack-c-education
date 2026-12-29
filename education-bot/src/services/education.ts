import type { Db } from '../db/connection.ts';
import { withTransaction } from '../db/connection.ts';
import { assertISODate, nowISO, todayISO } from '../lib/dates.ts';
import { newId } from '../lib/ids.ts';
import { auditCompany } from './audit.ts';
import { nextDailyNumber } from './numbering.ts';
import { resolveParty, type PartyRow } from './parties.ts';

export type PlanType = 'per_lesson' | 'monthly' | 'per_term';
export type DiscountType = 'none' | 'percent' | 'fixed';
export type StudentStatus = 'active' | 'inactive' | 'graduated';
export type EnrollmentStatus =
  | 'active'
  | 'paused'
  | 'completed'
  | 'cancelled';

export const PLAN_TYPES: PlanType[] = ['per_lesson', 'monthly', 'per_term'];
export const DISCOUNT_TYPES: DiscountType[] = ['none', 'percent', 'fixed'];
export const WEEKDAY_LABELS = ['日', '一', '二', '三', '四', '五', '六'];

export type StudentRow = {
  id: string;
  student_no: string;
  name: string;
  name_en: string | null;
  date_of_birth: string | null;
  school: string | null;
  phone: string | null;
  email: string | null;
  notes: string | null;
  status: StudentStatus;
  created_at: string;
};

export type GuardianRow = {
  id: string;
  name: string;
  phone: string | null;
  whatsapp_phone: string | null;
  email: string | null;
  relationship: string | null;
  party_id: string | null;
  notes: string | null;
  created_at: string;
};

export type TutorRow = {
  id: string;
  tutor_no: string;
  name: string;
  phone: string | null;
  email: string | null;
  speciality: string | null;
  status: 'active' | 'inactive';
  created_at: string;
};

export type CourseRow = {
  id: string;
  code: string;
  name: string;
  description: string | null;
  subject: string | null;
  plan_type: PlanType;
  fee_cents: number;
  lessons_per_term: number | null;
  term_name: string | null;
  default_discount_type: DiscountType;
  default_discount_value: number;
  revenue_account_code: string;
  status: 'active' | 'archived';
  created_at: string;
};

export type ClassRow = {
  id: string;
  course_id: string;
  code: string;
  name: string;
  tutor_id: string | null;
  room: string | null;
  capacity: number | null;
  start_date: string | null;
  end_date: string | null;
  status: 'active' | 'archived';
  created_at: string;
};

export type ClassScheduleRow = {
  id: string;
  class_id: string;
  weekday: number;
  start_time: string;
  end_time: string;
  effective_from: string | null;
  effective_to: string | null;
  created_at: string;
};

export type ClassDetail = ClassRow & {
  course_name: string;
  course_code: string;
  tutor_name: string | null;
  schedules: ClassScheduleRow[];
};

export type EnrollmentRow = {
  id: string;
  enrollment_no: string;
  student_id: string;
  course_id: string;
  class_id: string | null;
  guardian_id: string | null;
  party_id: string;
  plan_type: PlanType;
  fee_cents: number;
  discount_type: DiscountType;
  discount_value: number;
  net_fee_cents: number;
  lessons_per_period: number | null;
  term_name: string | null;
  billing_day: number;
  start_date: string;
  end_date: string | null;
  status: EnrollmentStatus;
  created_at: string;
  updated_at: string;
};

export type EnrollmentListItem = EnrollmentRow & {
  student_name: string;
  student_no: string;
  course_name: string;
  course_code: string;
  class_name: string | null;
  guardian_name: string | null;
  guardian_whatsapp: string | null;
  party_name: string;
  revenue_account_code: string;
};

export type StudentGuardianLink = {
  id: string;
  student_id: string;
  guardian_id: string;
  relationship: string | null;
  is_primary: number;
  created_at: string;
  guardian: GuardianRow;
};

// ── helpers ─────────────────────────────────────────────────────────────

export function normalizeWhatsappPhone(input: string | null | undefined): string | null {
  const raw = String(input ?? '').trim();
  if (!raw) return null;
  const digits = raw.replace(/[^\d]/g, '');
  if (!digits) return null;
  if (digits.length === 8) return `+852${digits}`;
  if (digits.startsWith('852') && digits.length === 11) return `+${digits}`;
  return `+${digits}`;
}

function phoneDigits(input: string | null | undefined): string {
  return String(input ?? '').replace(/[^\d]/g, '');
}

function nextCode(
  db: Db,
  table: string,
  column: string,
  prefix: string,
  width: number,
  label: string,
): string {
  const pattern = `${prefix}-${'[0-9]'.repeat(width)}`;
  const row = db
    .prepare(
      `SELECT MAX(CAST(SUBSTR(${column}, ${prefix.length + 2}) AS INTEGER)) AS max_no
       FROM ${table}
       WHERE ${column} GLOB ?`,
    )
    .get(pattern) as { max_no: number | null } | undefined;
  const next = (row?.max_no ?? 0) + 1;
  const max = 10 ** width - 1;
  if (next > max) {
    throw new Error(`Maximum ${max} ${label} records reached.`);
  }
  return `${prefix}-${String(next).padStart(width, '0')}`;
}

function assertTime(value: string, field: string): string {
  const text = String(value ?? '').trim();
  const match = text.match(/^(\d{1,2}):(\d{2})$/);
  if (!match) {
    throw new Error(`${field} must be HH:MM (e.g. 16:00).`);
  }
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour > 23 || minute > 59) {
    throw new Error(`${field} is out of range: ${value}`);
  }
  return `${String(hour).padStart(2, '0')}:${match[2]}`;
}

function assertWeekday(value: number): number {
  if (!Number.isInteger(value) || value < 0 || value > 6) {
    throw new Error('weekday must be an integer 0 (Sunday) to 6 (Saturday).');
  }
  return value;
}

function assertPositiveInt(
  value: number | null | undefined,
  field: string,
): number | null {
  if (value === null || value === undefined) return null;
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`${field} must be a positive integer.`);
  }
  return value;
}

// ── fee plan math ───────────────────────────────────────────────────────

export type FeePlanComputation = {
  subtotalCents: number;
  discountCents: number;
  netFeeCents: number;
  quantity: number;
};

/**
 * Compute the per-period tuition fee for an enrollment.
 *  - per_lesson: fee is the per-lesson rate; qty = lessonsPerPeriod (default 1)
 *  - monthly / per_term: fee is the fee for that billing period; qty = 1
 *  - discount: percent (1-100) or fixed cents; never exceeds the subtotal
 */
export function computeFeePlan(input: {
  planType: PlanType;
  feeCents: number;
  lessonsPerPeriod?: number | null;
  discountType?: DiscountType;
  discountValue?: number;
}): FeePlanComputation {
  if (!Number.isSafeInteger(input.feeCents) || input.feeCents < 0) {
    throw new Error('Fee must be a non-negative integer number of cents.');
  }
  if (!PLAN_TYPES.includes(input.planType)) {
    throw new Error(`Unsupported plan type: ${input.planType}`);
  }
  const quantity =
    input.planType === 'per_lesson'
      ? (assertPositiveInt(input.lessonsPerPeriod, 'lessonsPerPeriod') ?? 1)
      : 1;
  const subtotalCents = input.feeCents * quantity;
  if (!Number.isSafeInteger(subtotalCents)) {
    throw new Error('Fee subtotal is too large.');
  }
  const discountType = input.discountType ?? 'none';
  const discountValue = input.discountValue ?? 0;
  if (!DISCOUNT_TYPES.includes(discountType)) {
    throw new Error(`Unsupported discount type: ${discountType}`);
  }
  if (!Number.isSafeInteger(discountValue) || discountValue < 0) {
    throw new Error('Discount value must be a non-negative integer.');
  }
  let discountCents = 0;
  if (discountType === 'percent') {
    if (discountValue < 1 || discountValue > 100) {
      throw new Error('Percent discount must be between 1 and 100.');
    }
    discountCents = Math.round((subtotalCents * discountValue) / 100);
  } else if (discountType === 'fixed') {
    if (discountValue > subtotalCents) {
      throw new Error('Fixed discount cannot exceed the subtotal.');
    }
    discountCents = discountValue;
  }
  return {
    subtotalCents,
    discountCents,
    netFeeCents: subtotalCents - discountCents,
    quantity,
  };
}

export function describeFeePlan(input: {
  plan_type: PlanType;
  fee_cents: number;
  discount_type: DiscountType;
  discount_value: number;
  lessons_per_period?: number | null;
  term_name?: string | null;
}): string {
  const planLabel =
    input.plan_type === 'per_lesson'
      ? `每堂 HK$${(input.fee_cents / 100).toFixed(2)}`
      : input.plan_type === 'monthly'
        ? `每月 HK$${(input.fee_cents / 100).toFixed(2)}`
        : `每期 HK$${(input.fee_cents / 100).toFixed(2)}`;
  const parts = [planLabel];
  if (input.plan_type === 'per_lesson') {
    parts.push(`每期 ${input.lessons_per_period ?? 1} 堂`);
  }
  if (input.plan_type === 'per_term' && input.term_name) {
    parts.push(`學期：${input.term_name}`);
  }
  if (input.discount_type === 'percent' && input.discount_value > 0) {
    parts.push(`折扣 ${input.discount_value}%`);
  } else if (input.discount_type === 'fixed' && input.discount_value > 0) {
    parts.push(`減免 HK$${(input.discount_value / 100).toFixed(2)}`);
  }
  return parts.join(' · ');
}

// ── students & guardians ────────────────────────────────────────────────

export function createGuardian(
  db: Db,
  input: {
    name: string;
    phone?: string;
    whatsappPhone?: string;
    email?: string;
    relationship?: string;
    notes?: string;
    actorUserId?: string | null;
  },
): GuardianRow {
  const name = input.name.trim();
  if (!name) throw new Error('Guardian name is required.');
  const id = newId('gdn');
  const rawPhone = input.phone ?? input.whatsappPhone ?? null;
  const whatsapp = normalizeWhatsappPhone(
    input.whatsappPhone ?? input.phone ?? null,
  );
  db.prepare(
    `INSERT INTO guardians
       (id, name, phone, whatsapp_phone, email, relationship, party_id, notes, created_at)
     VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
  ).run(
    id,
    name,
    rawPhone,
    whatsapp,
    input.email ?? null,
    input.relationship ?? null,
    input.notes ?? null,
    nowISO(),
  );
  auditCompany(db, {
    actorUserId: input.actorUserId,
    action: 'education.guardian.create',
    entityType: 'guardian',
    entityId: id,
    after: { name, whatsapp_phone: whatsapp },
  });
  return db
    .prepare('SELECT * FROM guardians WHERE id = ?')
    .get(id) as GuardianRow;
}

export function getGuardian(db: Db, id: string): GuardianRow {
  const row = db
    .prepare('SELECT * FROM guardians WHERE id = ?')
    .get(id) as GuardianRow | undefined;
  if (!row) throw new Error(`Guardian not found: ${id}`);
  return row;
}

export function findGuardianByPhone(
  db: Db,
  phone: string,
): GuardianRow | undefined {
  const digits = phoneDigits(phone);
  if (!digits) return undefined;
  const rows = db
    .prepare('SELECT * FROM guardians')
    .all() as GuardianRow[];
  return rows.find((row) => {
    const rowDigits = phoneDigits(row.whatsapp_phone ?? row.phone);
    return rowDigits.length > 0 && (rowDigits === digits || rowDigits.endsWith(digits) || digits.endsWith(rowDigits));
  });
}

export function resolveGuardian(db: Db, reference: string): GuardianRow {
  const text = String(reference ?? '').trim();
  if (!text) throw new Error('Guardian reference is required.');
  const byId = db
    .prepare('SELECT * FROM guardians WHERE id = ?')
    .get(text) as GuardianRow | undefined;
  if (byId) return byId;
  const byPhone = findGuardianByPhone(db, text);
  if (byPhone) return byPhone;
  const byName = db
    .prepare('SELECT * FROM guardians WHERE name = ? COLLATE NOCASE LIMIT 1')
    .get(text) as GuardianRow | undefined;
  if (byName) return byName;
  throw new Error(`Guardian not found: ${reference}`);
}

/** Ensure a guardian has a linked customer party for invoicing/statements. */
export function ensureGuardianParty(db: Db, guardianId: string): PartyRow {
  const guardian = getGuardian(db, guardianId);
  if (guardian.party_id) {
    const existing = db
      .prepare('SELECT * FROM parties WHERE id = ?')
      .get(guardian.party_id) as PartyRow | undefined;
    if (existing) return existing;
  }
  const party = resolveParty(db, guardian.name, 'customer');
  db.prepare('UPDATE guardians SET party_id = ? WHERE id = ?').run(
    party.id,
    guardian.id,
  );
  const contactPhone = guardian.whatsapp_phone ?? guardian.phone;
  if (contactPhone || guardian.email) {
    db.prepare(
      `UPDATE parties
       SET phone = COALESCE(phone, ?), email = COALESCE(email, ?)
       WHERE id = ?`,
    ).run(contactPhone, guardian.email, party.id);
  }
  auditCompany(db, {
    action: 'education.guardian.link-party',
    entityType: 'guardian',
    entityId: guardian.id,
    after: { party_id: party.id, party_no: party.party_no },
  });
  return (
    (db.prepare('SELECT * FROM parties WHERE id = ?').get(party.id) as
      | PartyRow
      | undefined) ?? party
  );
}

export function linkGuardianToStudent(
  db: Db,
  input: {
    studentId: string;
    guardianId: string;
    relationship?: string;
    isPrimary?: boolean;
    actorUserId?: string | null;
  },
): StudentGuardianLink {
  const existing = db
    .prepare(
      'SELECT * FROM student_guardians WHERE student_id = ? AND guardian_id = ?',
    )
    .get(input.studentId, input.guardianId) as
    | { id: string }
    | undefined;
  if (existing) {
    if (input.isPrimary) {
      db.prepare(
        'UPDATE student_guardians SET is_primary = 0 WHERE student_id = ?',
      ).run(input.studentId);
      db.prepare(
        'UPDATE student_guardians SET is_primary = 1 WHERE id = ?',
      ).run(existing.id);
    }
    return getStudentGuardianLink(db, existing.id);
  }
  if (input.isPrimary) {
    db.prepare(
      'UPDATE student_guardians SET is_primary = 0 WHERE student_id = ?',
    ).run(input.studentId);
  }
  const id = newId('sgd');
  const alreadyHasOne = db
    .prepare('SELECT COUNT(*) AS total FROM student_guardians WHERE student_id = ?')
    .get(input.studentId) as { total: number };
  const isPrimary =
    input.isPrimary === true || alreadyHasOne.total === 0 ? 1 : 0;
  db.prepare(
    `INSERT INTO student_guardians
       (id, student_id, guardian_id, relationship, is_primary, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    input.studentId,
    input.guardianId,
    input.relationship ?? null,
    isPrimary,
    nowISO(),
  );
  ensureGuardianParty(db, input.guardianId);
  auditCompany(db, {
    actorUserId: input.actorUserId,
    action: 'education.student.link-guardian',
    entityType: 'student',
    entityId: input.studentId,
    after: { guardian_id: input.guardianId, is_primary: isPrimary },
  });
  return getStudentGuardianLink(db, id);
}

function getStudentGuardianLink(
  db: Db,
  id: string,
): StudentGuardianLink {
  const link = db
    .prepare('SELECT * FROM student_guardians WHERE id = ?')
    .get(id) as
    | Omit<StudentGuardianLink, 'guardian'>
    | undefined;
  if (!link) throw new Error(`Student-guardian link not found: ${id}`);
  return { ...link, guardian: getGuardian(db, link.guardian_id) };
}

export function listStudentGuardians(
  db: Db,
  studentId: string,
): StudentGuardianLink[] {
  const rows = db
    .prepare(
      `SELECT * FROM student_guardians
       WHERE student_id = ?
       ORDER BY is_primary DESC, created_at`,
    )
    .all(studentId) as Array<Omit<StudentGuardianLink, 'guardian'>>;
  return rows.map((row) => ({
    ...row,
    guardian: getGuardian(db, row.guardian_id),
  }));
}

export function createStudent(
  db: Db,
  input: {
    name: string;
    nameEn?: string;
    dateOfBirth?: string;
    school?: string;
    phone?: string;
    email?: string;
    notes?: string;
    guardian?: {
      name: string;
      phone?: string;
      whatsappPhone?: string;
      email?: string;
      relationship?: string;
    };
    actorUserId?: string | null;
  },
): { student: StudentRow; guardian: GuardianRow | null } {
  const name = input.name.trim();
  if (!name) throw new Error('Student name is required.');
  if (input.dateOfBirth) assertISODate(input.dateOfBirth);
  const id = newId('stu');
  const studentNo = nextCode(db, 'students', 'student_no', 'STU', 4, 'students');
  db.prepare(
    `INSERT INTO students
       (id, student_no, name, name_en, date_of_birth, school, phone, email, notes, status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?)`,
  ).run(
    id,
    studentNo,
    name,
    input.nameEn ?? null,
    input.dateOfBirth ?? null,
    input.school ?? null,
    input.phone ?? null,
    input.email ?? null,
    input.notes ?? null,
    nowISO(),
  );
  auditCompany(db, {
    actorUserId: input.actorUserId,
    action: 'education.student.create',
    entityType: 'student',
    entityId: id,
    after: { student_no: studentNo, name },
  });
  let guardian: GuardianRow | null = null;
  if (input.guardian?.name?.trim()) {
    guardian = createGuardian(db, {
      name: input.guardian.name,
      phone: input.guardian.phone,
      whatsappPhone: input.guardian.whatsappPhone,
      email: input.guardian.email,
      relationship: input.guardian.relationship,
      actorUserId: input.actorUserId,
    });
    linkGuardianToStudent(db, {
      studentId: id,
      guardianId: guardian.id,
      relationship: input.guardian.relationship,
      isPrimary: true,
      actorUserId: input.actorUserId,
    });
    guardian = getGuardian(db, guardian.id);
  }
  return { student: getStudent(db, id), guardian };
}

export function getStudent(db: Db, id: string): StudentRow {
  const row = db
    .prepare('SELECT * FROM students WHERE id = ?')
    .get(id) as StudentRow | undefined;
  if (!row) throw new Error(`Student not found: ${id}`);
  return row;
}

export function resolveStudent(db: Db, reference: string): StudentRow {
  const text = String(reference ?? '').trim();
  if (!text) throw new Error('Student reference is required.');
  const byId = db
    .prepare('SELECT * FROM students WHERE id = ?')
    .get(text) as StudentRow | undefined;
  if (byId) return byId;
  const byNo = db
    .prepare('SELECT * FROM students WHERE student_no = ? COLLATE NOCASE')
    .get(text) as StudentRow | undefined;
  if (byNo) return byNo;
  const byName = db
    .prepare('SELECT * FROM students WHERE name = ? COLLATE NOCASE LIMIT 1')
    .get(text) as StudentRow | undefined;
  if (byName) return byName;
  const byGuardianPhone = findGuardianByPhone(db, text);
  if (byGuardianPhone) {
    const link = db
      .prepare(
        'SELECT student_id FROM student_guardians WHERE guardian_id = ? ORDER BY is_primary DESC LIMIT 1',
      )
      .get(byGuardianPhone.id) as { student_id: string } | undefined;
    if (link) return getStudent(db, link.student_id);
  }
  throw new Error(`Student not found: ${reference}`);
}

export function listStudents(
  db: Db,
  options: { status?: string } = {},
): Array<StudentRow & { guardian_name: string | null; guardian_whatsapp: string | null }> {
  const rows = db
    .prepare(
      `SELECT s.*,
              g.name AS guardian_name,
              g.whatsapp_phone AS guardian_whatsapp
       FROM students s
       LEFT JOIN student_guardians sg
         ON sg.student_id = s.id AND sg.is_primary = 1
       LEFT JOIN guardians g ON g.id = sg.guardian_id
       WHERE (? IS NULL OR s.status = ?)
       ORDER BY s.student_no`,
    )
    .all(options.status ?? null, options.status ?? null) as Array<
    StudentRow & {
      guardian_name: string | null;
      guardian_whatsapp: string | null;
    }
  >;
  return rows;
}

export function setStudentStatus(
  db: Db,
  studentRef: string,
  status: StudentStatus,
): StudentRow {
  if (!['active', 'inactive', 'graduated'].includes(status)) {
    throw new Error(`Unsupported student status: ${status}`);
  }
  const student = resolveStudent(db, studentRef);
  db.prepare('UPDATE students SET status = ? WHERE id = ?').run(
    status,
    student.id,
  );
  auditCompany(db, {
    action: 'education.student.status',
    entityType: 'student',
    entityId: student.id,
    before: { status: student.status },
    after: { status },
  });
  return getStudent(db, student.id);
}

// ── tutors ──────────────────────────────────────────────────────────────

export function createTutor(
  db: Db,
  input: {
    name: string;
    phone?: string;
    email?: string;
    speciality?: string;
    actorUserId?: string | null;
  },
): TutorRow {
  const name = input.name.trim();
  if (!name) throw new Error('Tutor name is required.');
  const id = newId('tut');
  const tutorNo = nextCode(db, 'tutors', 'tutor_no', 'TUT', 3, 'tutors');
  db.prepare(
    `INSERT INTO tutors (id, tutor_no, name, phone, email, speciality, status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, 'active', ?)`,
  ).run(
    id,
    tutorNo,
    name,
    input.phone ?? null,
    input.email ?? null,
    input.speciality ?? null,
    nowISO(),
  );
  auditCompany(db, {
    actorUserId: input.actorUserId,
    action: 'education.tutor.create',
    entityType: 'tutor',
    entityId: id,
    after: { tutor_no: tutorNo, name },
  });
  return db.prepare('SELECT * FROM tutors WHERE id = ?').get(id) as TutorRow;
}

export function resolveTutor(db: Db, reference: string): TutorRow {
  const text = String(reference ?? '').trim();
  if (!text) throw new Error('Tutor reference is required.');
  const row = db
    .prepare(
      `SELECT * FROM tutors
       WHERE id = ? OR tutor_no = ? COLLATE NOCASE OR name = ? COLLATE NOCASE
       LIMIT 1`,
    )
    .get(text, text, text) as TutorRow | undefined;
  if (!row) throw new Error(`Tutor not found: ${reference}`);
  return row;
}

export function listTutors(db: Db): TutorRow[] {
  return db.prepare('SELECT * FROM tutors ORDER BY tutor_no').all() as TutorRow[];
}

// ── courses ─────────────────────────────────────────────────────────────

export function createCourse(
  db: Db,
  input: {
    name: string;
    code?: string;
    description?: string;
    subject?: string;
    planType?: PlanType;
    feeCents: number;
    lessonsPerTerm?: number | null;
    termName?: string;
    discountType?: DiscountType;
    discountValue?: number;
    revenueAccountCode?: string;
    actorUserId?: string | null;
  },
): CourseRow {
  const name = input.name.trim();
  if (!name) throw new Error('Course name is required.');
  const planType = input.planType ?? 'monthly';
  if (!PLAN_TYPES.includes(planType)) {
    throw new Error(`Unsupported plan type: ${planType}`);
  }
  if (!Number.isSafeInteger(input.feeCents) || input.feeCents < 0) {
    throw new Error('Course fee must be a non-negative integer number of cents.');
  }
  const discountType = input.discountType ?? 'none';
  const discountValue = input.discountValue ?? 0;
  if (!DISCOUNT_TYPES.includes(discountType)) {
    throw new Error(`Unsupported discount type: ${discountType}`);
  }
  if (discountType === 'percent' && (discountValue < 1 || discountValue > 100)) {
    throw new Error('Percent discount must be between 1 and 100.');
  }
  if (discountType === 'fixed' && discountValue < 0) {
    throw new Error('Fixed discount cannot be negative.');
  }
  const revenueAccountCode = input.revenueAccountCode ?? '4100';
  if (!/^\d{4}$/.test(revenueAccountCode)) {
    throw new Error('revenueAccountCode must be a 4-digit account code.');
  }
  const account = db
    .prepare('SELECT id FROM accounts WHERE code = ?')
    .get(revenueAccountCode) as { id: string } | undefined;
  if (!account) {
    throw new Error(`Revenue account not found: ${revenueAccountCode}`);
  }
  const code =
    input.code?.trim().toUpperCase() ||
    nextCode(db, 'courses', 'code', 'CRS', 3, 'courses');
  const id = newId('crs');
  db.prepare(
    `INSERT INTO courses
       (id, code, name, description, subject, plan_type, fee_cents,
        lessons_per_term, term_name, default_discount_type,
        default_discount_value, revenue_account_code, status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?)`,
  ).run(
    id,
    code,
    name,
    input.description ?? null,
    input.subject ?? null,
    planType,
    input.feeCents,
    assertPositiveInt(input.lessonsPerTerm, 'lessonsPerTerm'),
    input.termName ?? null,
    discountType,
    discountValue,
    revenueAccountCode,
    nowISO(),
  );
  auditCompany(db, {
    actorUserId: input.actorUserId,
    action: 'education.course.create',
    entityType: 'course',
    entityId: id,
    after: { code, name, plan_type: planType, fee_cents: input.feeCents },
  });
  return getCourse(db, id);
}

export function getCourse(db: Db, id: string): CourseRow {
  const row = db
    .prepare('SELECT * FROM courses WHERE id = ?')
    .get(id) as CourseRow | undefined;
  if (!row) throw new Error(`Course not found: ${id}`);
  return row;
}

export function resolveCourse(db: Db, reference: string): CourseRow {
  const text = String(reference ?? '').trim();
  if (!text) throw new Error('Course reference is required.');
  const row = db
    .prepare(
      `SELECT * FROM courses
       WHERE id = ? OR code = ? COLLATE NOCASE OR name = ? COLLATE NOCASE
       LIMIT 1`,
    )
    .get(text, text, text) as CourseRow | undefined;
  if (!row) throw new Error(`Course not found: ${reference}`);
  return row;
}

export function listCourses(
  db: Db,
  options: { status?: string } = {},
): Array<CourseRow & { class_count: number }> {
  const rows = db
    .prepare(
      `SELECT c.*, (
         SELECT COUNT(*) FROM classes cl WHERE cl.course_id = c.id
       ) AS class_count
       FROM courses c
       WHERE (? IS NULL OR c.status = ?)
       ORDER BY c.code`,
    )
    .all(options.status ?? null, options.status ?? null) as Array<
    CourseRow & { class_count: number }
  >;
  return rows;
}

// ── classes & schedule ──────────────────────────────────────────────────

export type ScheduleInput = {
  weekday: number;
  startTime: string;
  endTime: string;
  effectiveFrom?: string;
  effectiveTo?: string;
};

export function createClass(
  db: Db,
  input: {
    courseRef: string;
    name: string;
    code?: string;
    tutorRef?: string;
    room?: string;
    capacity?: number | null;
    startDate?: string;
    endDate?: string;
    schedules?: ScheduleInput[];
    actorUserId?: string | null;
  },
): ClassDetail {
  const course = resolveCourse(db, input.courseRef);
  const name = input.name.trim();
  if (!name) throw new Error('Class name is required.');
  const id = newId('cls');
  const code =
    input.code?.trim().toUpperCase() ||
    nextCode(db, 'classes', 'code', 'CLS', 3, 'classes');
  let tutorId: string | null = null;
  if (input.tutorRef) {
    tutorId = resolveTutor(db, input.tutorRef).id;
  }
  const startDate = input.startDate ? assertISODate(input.startDate) : null;
  const endDate = input.endDate ? assertISODate(input.endDate) : null;
  if (startDate && endDate && endDate < startDate) {
    throw new Error('Class end date cannot be before its start date.');
  }
  const capacity = assertPositiveInt(input.capacity, 'capacity');
  const schedules = input.schedules ?? [];

  withTransaction(db, () => {
    db.prepare(
      `INSERT INTO classes
         (id, course_id, code, name, tutor_id, room, capacity,
          start_date, end_date, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?)`,
    ).run(
      id,
      course.id,
      code,
      name,
      tutorId,
      input.room ?? null,
      capacity,
      startDate,
      endDate,
      nowISO(),
    );
    const insertSchedule = db.prepare(
      `INSERT INTO class_schedules
         (id, class_id, weekday, start_time, end_time, effective_from, effective_to, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const schedule of schedules) {
      const weekday = assertWeekday(schedule.weekday);
      const startTime = assertTime(schedule.startTime, 'startTime');
      const endTime = assertTime(schedule.endTime, 'endTime');
      if (endTime <= startTime) {
        throw new Error(`Schedule end time (${endTime}) must be after start time (${startTime}).`);
      }
      insertSchedule.run(
        newId('sch'),
        id,
        weekday,
        startTime,
        endTime,
        schedule.effectiveFrom ? assertISODate(schedule.effectiveFrom) : null,
        schedule.effectiveTo ? assertISODate(schedule.effectiveTo) : null,
        nowISO(),
      );
    }
    auditCompany(db, {
      actorUserId: input.actorUserId,
      action: 'education.class.create',
      entityType: 'class',
      entityId: id,
      after: { code, name, course: course.code, schedules: schedules.length },
    });
  });
  return getClass(db, id);
}

export function getClass(db: Db, id: string): ClassDetail {
  const row = db
    .prepare(
      `SELECT cl.*, c.name AS course_name, c.code AS course_code,
              t.name AS tutor_name
       FROM classes cl
       JOIN courses c ON c.id = cl.course_id
       LEFT JOIN tutors t ON t.id = cl.tutor_id
       WHERE cl.id = ?`,
    )
    .get(id) as
    | (ClassRow & {
        course_name: string;
        course_code: string;
        tutor_name: string | null;
      })
    | undefined;
  if (!row) throw new Error(`Class not found: ${id}`);
  const schedules = db
    .prepare(
      'SELECT * FROM class_schedules WHERE class_id = ? ORDER BY weekday, start_time',
    )
    .all(id) as ClassScheduleRow[];
  return { ...row, schedules };
}

export function resolveClass(db: Db, reference: string): ClassDetail {
  const text = String(reference ?? '').trim();
  if (!text) throw new Error('Class reference is required.');
  const row = db
    .prepare(
      `SELECT id FROM classes
       WHERE id = ? OR code = ? COLLATE NOCASE OR name = ? COLLATE NOCASE
       LIMIT 1`,
    )
    .get(text, text, text) as { id: string } | undefined;
  if (!row) throw new Error(`Class not found: ${reference}`);
  return getClass(db, row.id);
}

export function listClasses(
  db: Db,
  options: { courseRef?: string; status?: string } = {},
): ClassDetail[] {
  let courseId: string | null = null;
  if (options.courseRef) {
    courseId = resolveCourse(db, options.courseRef).id;
  }
  const rows = db
    .prepare(
      `SELECT id FROM classes
       WHERE (? IS NULL OR course_id = ?)
         AND (? IS NULL OR status = ?)
       ORDER BY code`,
    )
    .all(
      courseId,
      courseId,
      options.status ?? null,
      options.status ?? null,
    ) as Array<{ id: string }>;
  return rows.map((row) => getClass(db, row.id));
}

export function addClassSchedule(
  db: Db,
  input: {
    classRef: string;
    weekday: number;
    startTime: string;
    endTime: string;
    actorUserId?: string | null;
  },
): ClassScheduleRow {
  const klass = resolveClass(db, input.classRef);
  const weekday = assertWeekday(input.weekday);
  const startTime = assertTime(input.startTime, 'startTime');
  const endTime = assertTime(input.endTime, 'endTime');
  if (endTime <= startTime) {
    throw new Error('Schedule end time must be after start time.');
  }
  const id = newId('sch');
  db.prepare(
    `INSERT INTO class_schedules
       (id, class_id, weekday, start_time, end_time, effective_from, effective_to, created_at)
     VALUES (?, ?, ?, ?, ?, NULL, NULL, ?)`,
  ).run(id, klass.id, weekday, startTime, endTime, nowISO());
  auditCompany(db, {
    actorUserId: input.actorUserId,
    action: 'education.class.schedule',
    entityType: 'class',
    entityId: klass.id,
    after: { weekday, start_time: startTime, end_time: endTime },
  });
  return db
    .prepare('SELECT * FROM class_schedules WHERE id = ?')
    .get(id) as ClassScheduleRow;
}

export function describeClassSchedule(schedules: ClassScheduleRow[]): string {
  if (!schedules.length) return '未設定時間表';
  return schedules
    .map(
      (schedule) =>
        `星期${WEEKDAY_LABELS[schedule.weekday] ?? schedule.weekday} ${schedule.start_time}-${schedule.end_time}`,
    )
    .join('；');
}

// ── enrollments ─────────────────────────────────────────────────────────

export function enrollStudent(
  db: Db,
  input: {
    studentRef: string;
    courseRef: string;
    classRef?: string;
    guardianRef?: string;
    planType?: PlanType;
    feeCents?: number;
    discountType?: DiscountType;
    discountValue?: number;
    lessonsPerPeriod?: number | null;
    termName?: string;
    billingDay?: number;
    startDate?: string;
    endDate?: string;
    actorUserId?: string | null;
  },
): EnrollmentListItem {
  const student = resolveStudent(db, input.studentRef);
  const course = resolveCourse(db, input.courseRef);
  const klass = input.classRef ? resolveClass(db, input.classRef) : null;
  if (klass && klass.course_id !== course.id) {
    throw new Error('The selected class does not belong to the selected course.');
  }
  const startDate = assertISODate(input.startDate ?? todayISO());
  const endDate = input.endDate ? assertISODate(input.endDate) : null;
  if (endDate && endDate < startDate) {
    throw new Error('Enrollment end date cannot be before start date.');
  }
  const billingDay = input.billingDay ?? 1;
  if (!Number.isInteger(billingDay) || billingDay < 1 || billingDay > 28) {
    throw new Error('billingDay must be between 1 and 28.');
  }
  const planType = input.planType ?? course.plan_type;
  if (!PLAN_TYPES.includes(planType)) {
    throw new Error(`Unsupported plan type: ${planType}`);
  }
  const feeCents = input.feeCents ?? course.fee_cents;
  const discountType =
    input.discountType ?? (planType === course.plan_type ? course.default_discount_type : 'none');
  const discountValue =
    input.discountValue ??
    (planType === course.plan_type ? course.default_discount_value : 0);
  const lessonsPerPeriod =
    planType === 'per_lesson'
      ? (input.lessonsPerPeriod ??
          course.lessons_per_term ??
          null)
      : input.lessonsPerPeriod ?? null;
  const feePlan = computeFeePlan({
    planType,
    feeCents,
    lessonsPerPeriod,
    discountType,
    discountValue,
  });

  // Resolve billing party: explicit guardian → student's primary guardian → student party.
  let guardian: GuardianRow | null = null;
  if (input.guardianRef) {
    guardian = resolveGuardian(db, input.guardianRef);
  } else {
    const primary = db
      .prepare(
        `SELECT g.* FROM student_guardians sg
         JOIN guardians g ON g.id = sg.guardian_id
         WHERE sg.student_id = ?
         ORDER BY sg.is_primary DESC, sg.created_at
         LIMIT 1`,
      )
      .get(student.id) as GuardianRow | undefined;
    if (primary) guardian = primary;
  }
  const party = guardian
    ? ensureGuardianParty(db, guardian.id)
    : resolveParty(db, student.name, 'customer');

  const enrollmentId = newId('enr');
  let enrollmentNo = '';
  withTransaction(db, () => {
    enrollmentNo = nextDailyNumber(db, 'ENR', startDate);
    db.prepare(
      `INSERT INTO enrollments
         (id, enrollment_no, student_id, course_id, class_id, guardian_id,
          party_id, plan_type, fee_cents, discount_type, discount_value,
          net_fee_cents, lessons_per_period, term_name, billing_day,
          start_date, end_date, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)`,
    ).run(
      enrollmentId,
      enrollmentNo,
      student.id,
      course.id,
      klass?.id ?? null,
      guardian?.id ?? null,
      party.id,
      planType,
      feeCents,
      discountType,
      discountValue,
      feePlan.netFeeCents,
      lessonsPerPeriod,
      input.termName ?? course.term_name ?? null,
      billingDay,
      startDate,
      endDate,
      nowISO(),
      nowISO(),
    );
    auditCompany(db, {
      actorUserId: input.actorUserId,
      action: 'education.enroll',
      entityType: 'enrollment',
      entityId: enrollmentId,
      after: {
        enrollment_no: enrollmentNo,
        student: student.student_no,
        course: course.code,
        class: klass?.code ?? null,
        plan_type: planType,
        fee_cents: feeCents,
        discount_type: discountType,
        discount_value: discountValue,
        net_fee_cents: feePlan.netFeeCents,
      },
    });
  });
  return getEnrollment(db, enrollmentId);
}

const ENROLLMENT_SELECT = `
  SELECT e.*,
         s.name AS student_name,
         s.student_no AS student_no,
         c.name AS course_name,
         c.code AS course_code,
         cl.name AS class_name,
         g.name AS guardian_name,
         g.whatsapp_phone AS guardian_whatsapp,
         p.name AS party_name,
         c.revenue_account_code AS revenue_account_code
  FROM enrollments e
  JOIN students s ON s.id = e.student_id
  JOIN courses c ON c.id = e.course_id
  LEFT JOIN classes cl ON cl.id = e.class_id
  LEFT JOIN guardians g ON g.id = e.guardian_id
  JOIN parties p ON p.id = e.party_id
`;

export function getEnrollment(
  db: Db,
  reference: string,
): EnrollmentListItem {
  const text = String(reference ?? '').trim();
  if (!text) throw new Error('Enrollment reference is required.');
  const row = db
    .prepare(
      `${ENROLLMENT_SELECT}
       WHERE e.id = ? OR e.enrollment_no = ? COLLATE NOCASE
       LIMIT 1`,
    )
    .get(text, text) as EnrollmentListItem | undefined;
  if (!row) throw new Error(`Enrollment not found: ${reference}`);
  return row;
}

export function listEnrollments(
  db: Db,
  options: {
    status?: string;
    studentRef?: string;
    courseRef?: string;
    classRef?: string;
  } = {},
): EnrollmentListItem[] {
  const studentId = options.studentRef
    ? resolveStudent(db, options.studentRef).id
    : null;
  const courseId = options.courseRef
    ? resolveCourse(db, options.courseRef).id
    : null;
  const classId = options.classRef ? resolveClass(db, options.classRef).id : null;
  return db
    .prepare(
      `${ENROLLMENT_SELECT}
       WHERE (? IS NULL OR e.status = ?)
         AND (? IS NULL OR e.student_id = ?)
         AND (? IS NULL OR e.course_id = ?)
         AND (? IS NULL OR e.class_id = ?)
       ORDER BY e.created_at DESC, e.enrollment_no DESC`,
    )
    .all(
      options.status ?? null,
      options.status ?? null,
      studentId,
      studentId,
      courseId,
      courseId,
      classId,
      classId,
    ) as EnrollmentListItem[];
}

export function setEnrollmentStatus(
  db: Db,
  reference: string,
  status: EnrollmentStatus,
): EnrollmentListItem {
  if (!['active', 'paused', 'completed', 'cancelled'].includes(status)) {
    throw new Error(`Unsupported enrollment status: ${status}`);
  }
  const enrollment = getEnrollment(db, reference);
  db.prepare(
    'UPDATE enrollments SET status = ?, updated_at = ? WHERE id = ?',
  ).run(status, nowISO(), enrollment.id);
  auditCompany(db, {
    action: 'education.enrollment.status',
    entityType: 'enrollment',
    entityId: enrollment.id,
    before: { status: enrollment.status },
    after: { status },
  });
  return getEnrollment(db, enrollment.id);
}

export function updateEnrollmentFeePlan(
  db: Db,
  input: {
    enrollmentRef: string;
    feeCents?: number;
    discountType?: DiscountType;
    discountValue?: number;
    lessonsPerPeriod?: number | null;
    actorUserId?: string | null;
  },
): EnrollmentListItem {
  const enrollment = getEnrollment(db, input.enrollmentRef);
  const feeCents = input.feeCents ?? enrollment.fee_cents;
  const discountType = input.discountType ?? enrollment.discount_type;
  const discountValue = input.discountValue ?? enrollment.discount_value;
  const lessonsPerPeriod =
    input.lessonsPerPeriod === undefined
      ? enrollment.lessons_per_period
      : input.lessonsPerPeriod;
  const plan = computeFeePlan({
    planType: enrollment.plan_type,
    feeCents,
    lessonsPerPeriod,
    discountType,
    discountValue,
  });
  db.prepare(
    `UPDATE enrollments
     SET fee_cents = ?, discount_type = ?, discount_value = ?,
         lessons_per_period = ?, net_fee_cents = ?, updated_at = ?
     WHERE id = ?`,
  ).run(
    feeCents,
    discountType,
    discountValue,
    lessonsPerPeriod,
    plan.netFeeCents,
    nowISO(),
    enrollment.id,
  );
  auditCompany(db, {
    actorUserId: input.actorUserId,
    action: 'education.enrollment.fee-plan',
    entityType: 'enrollment',
    entityId: enrollment.id,
    before: {
      fee_cents: enrollment.fee_cents,
      discount_type: enrollment.discount_type,
      discount_value: enrollment.discount_value,
      net_fee_cents: enrollment.net_fee_cents,
    },
    after: {
      fee_cents: feeCents,
      discount_type: discountType,
      discount_value: discountValue,
      net_fee_cents: plan.netFeeCents,
    },
  });
  return getEnrollment(db, enrollment.id);
}
