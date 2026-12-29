import type { Db } from '../db/connection.ts';
import { withTransaction } from '../db/connection.ts';
import { assertISODate, nowISO } from '../lib/dates.ts';
import { newId } from '../lib/ids.ts';
import { auditCompany } from './audit.ts';
import {
  describeClassSchedule,
  getEnrollment,
  listEnrollments,
  resolveClass,
  resolveStudent,
  WEEKDAY_LABELS,
  type ClassDetail,
  type EnrollmentListItem,
} from './education.ts';
import {
  getTuitionInvoiceById,
  type TuitionInvoiceDetail,
} from './tuition.ts';
import {
  queueNotification,
  type NotificationRow,
} from './education-reminders.ts';
import type { TuitionReceiptDetail } from './education-receipts.ts';

export type AttendanceStatus =
  | 'present'
  | 'absent'
  | 'late'
  | 'leave'
  | 'makeup';

export const ATTENDANCE_STATUSES: AttendanceStatus[] = [
  'present',
  'absent',
  'late',
  'leave',
  'makeup',
];

export type AttendanceRow = {
  id: string;
  class_id: string | null;
  enrollment_id: string;
  student_id: string;
  session_date: string;
  status: AttendanceStatus;
  remark: string | null;
  recorded_by: string | null;
  created_at: string;
};

export type AttendanceListItem = AttendanceRow & {
  student_name: string;
  student_no: string;
  enrollment_no: string;
  class_name: string | null;
  course_name: string;
};

export type AttendanceSummary = {
  total: number;
  present: number;
  absent: number;
  late: number;
  leave: number;
  makeup: number;
  attendanceRate: number;
};

export type MakeupLessonRow = {
  id: string;
  enrollment_id: string;
  student_id: string;
  original_date: string | null;
  makeup_date: string;
  class_id: string | null;
  status: 'scheduled' | 'completed' | 'cancelled';
  remark: string | null;
  created_at: string;
  updated_at: string;
};

export type MakeupLessonDetail = MakeupLessonRow & {
  student_name: string;
  student_no: string;
  enrollment_no: string;
  class_name: string | null;
  course_name: string;
};

function assertAttendanceStatus(status: string): AttendanceStatus {
  if (!ATTENDANCE_STATUSES.includes(status as AttendanceStatus)) {
    throw new Error(
      `Unsupported attendance status: ${status} (expected present/absent/late/leave/makeup)`,
    );
  }
  return status as AttendanceStatus;
}

function weekdayOf(date: string): number {
  return new Date(`${date}T00:00:00.000Z`).getUTCDay();
}

function money(cents: number): string {
  return `HK$${(cents / 100).toLocaleString('en-HK', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

// ── attendance / roll-call / leave ──────────────────────────────────────

export function recordAttendance(
  db: Db,
  input: {
    enrollmentRef: string;
    sessionDate: string;
    status: AttendanceStatus | string;
    remark?: string | null;
    recordedBy?: string | null;
    actorUserId?: string | null;
  },
): AttendanceRow {
  const enrollment = getEnrollment(db, input.enrollmentRef);
  const sessionDate = assertISODate(input.sessionDate);
  const status = assertAttendanceStatus(input.status);
  const existing = db
    .prepare(
      'SELECT * FROM attendance_records WHERE enrollment_id = ? AND session_date = ?',
    )
    .get(enrollment.id, sessionDate) as AttendanceRow | undefined;
  const id = existing?.id ?? newId('att');
  withTransaction(db, () => {
    if (existing) {
      db.prepare(
        `UPDATE attendance_records
         SET status = ?, remark = ?, recorded_by = ?
         WHERE id = ?`,
      ).run(status, input.remark ?? null, input.recordedBy ?? null, id);
    } else {
      db.prepare(
        `INSERT INTO attendance_records
           (id, class_id, enrollment_id, student_id, session_date, status,
            remark, recorded_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        id,
        enrollment.class_id,
        enrollment.id,
        enrollment.student_id,
        sessionDate,
        status,
        input.remark ?? null,
        input.recordedBy ?? null,
        nowISO(),
      );
    }
    auditCompany(db, {
      actorUserId: input.actorUserId,
      action: existing ? 'education.attendance.update' : 'education.attendance.record',
      entityType: 'attendance',
      entityId: id,
      before: existing ? { status: existing.status, remark: existing.remark } : undefined,
      after: {
        enrollment: enrollment.enrollment_no,
        student: enrollment.student_no,
        session_date: sessionDate,
        status,
        remark: input.remark ?? null,
      },
    });
  });
  return db
    .prepare('SELECT * FROM attendance_records WHERE id = ?')
    .get(id) as AttendanceRow;
}

export function recordLeave(
  db: Db,
  input: {
    enrollmentRef: string;
    sessionDate: string;
    reason?: string;
    actorUserId?: string | null;
  },
): AttendanceRow {
  return recordAttendance(db, {
    enrollmentRef: input.enrollmentRef,
    sessionDate: input.sessionDate,
    status: 'leave',
    remark: input.reason ?? null,
    actorUserId: input.actorUserId,
  });
}

export function rollCall(
  db: Db,
  input: {
    classRef: string;
    sessionDate: string;
    entries: Array<{ studentRef: string; status: string; remark?: string }>;
    recordedBy?: string | null;
    actorUserId?: string | null;
  },
): { klass: ClassDetail; sessionDate: string; records: AttendanceRow[] } {
  const klass = resolveClass(db, input.classRef);
  const sessionDate = assertISODate(input.sessionDate);
  if (!input.entries.length) {
    throw new Error('Roll-call requires at least one student entry.');
  }
  const records: AttendanceRow[] = [];
  for (const entry of input.entries) {
    const student = resolveStudent(db, entry.studentRef);
    const enrollment = db
      .prepare(
        `SELECT id FROM enrollments
         WHERE student_id = ? AND class_id = ? AND status = 'active'
         ORDER BY created_at DESC LIMIT 1`,
      )
      .get(student.id, klass.id) as { id: string } | undefined;
    if (!enrollment) {
      throw new Error(
        `Student ${student.name} (${student.student_no}) is not actively enrolled in class ${klass.code}.`,
      );
    }
    records.push(
      recordAttendance(db, {
        enrollmentRef: enrollment.id,
        sessionDate,
        status: entry.status,
        remark: entry.remark ?? null,
        recordedBy: input.recordedBy ?? null,
        actorUserId: input.actorUserId,
      }),
    );
  }
  return { klass, sessionDate, records };
}

const ATTENDANCE_SELECT = `
  SELECT ar.*,
         s.name AS student_name,
         s.student_no AS student_no,
         e.enrollment_no AS enrollment_no,
         cl.name AS class_name,
         c.name AS course_name
  FROM attendance_records ar
  JOIN enrollments e ON e.id = ar.enrollment_id
  JOIN students s ON s.id = ar.student_id
  JOIN courses c ON c.id = e.course_id
  LEFT JOIN classes cl ON cl.id = ar.class_id
`;

export function listAttendance(
  db: Db,
  options: {
    classRef?: string;
    studentRef?: string;
    enrollmentRef?: string;
    date?: string;
    from?: string;
    to?: string;
    status?: string;
  } = {},
): AttendanceListItem[] {
  const clauses: string[] = ['1 = 1'];
  const params: Array<string | number> = [];
  if (options.classRef) {
    clauses.push('ar.class_id = ?');
    params.push(resolveClass(db, options.classRef).id);
  }
  if (options.enrollmentRef) {
    clauses.push('ar.enrollment_id = ?');
    params.push(getEnrollment(db, options.enrollmentRef).id);
  }
  if (options.studentRef) {
    clauses.push('ar.student_id = ?');
    params.push(resolveStudent(db, options.studentRef).id);
  }
  if (options.date) {
    clauses.push('ar.session_date = ?');
    params.push(assertISODate(options.date));
  }
  if (options.from) {
    clauses.push('ar.session_date >= ?');
    params.push(assertISODate(options.from));
  }
  if (options.to) {
    clauses.push('ar.session_date <= ?');
    params.push(assertISODate(options.to));
  }
  if (options.status) {
    clauses.push('ar.status = ?');
    params.push(assertAttendanceStatus(options.status));
  }
  return db
    .prepare(
      `${ATTENDANCE_SELECT}
       WHERE ${clauses.join(' AND ')}
       ORDER BY ar.session_date DESC, s.student_no`,
    )
    .all(...params) as AttendanceListItem[];
}

export function attendanceSummary(
  db: Db,
  options: Parameters<typeof listAttendance>[1] = {},
): AttendanceSummary {
  const rows = listAttendance(db, options);
  const summary: AttendanceSummary = {
    total: rows.length,
    present: 0,
    absent: 0,
    late: 0,
    leave: 0,
    makeup: 0,
    attendanceRate: 0,
  };
  for (const row of rows) {
    if (row.status in summary) {
      summary[row.status] += 1;
    }
  }
  const counted = summary.present + summary.absent + summary.late + summary.makeup;
  summary.attendanceRate =
    counted > 0
      ? Math.round(((summary.present + summary.late + summary.makeup) / counted) * 1000) / 1000
      : 0;
  return summary;
}

// ── make-up lessons ─────────────────────────────────────────────────────

const MAKEUP_SELECT = `
  SELECT m.*,
         s.name AS student_name,
         s.student_no AS student_no,
         e.enrollment_no AS enrollment_no,
         cl.name AS class_name,
         c.name AS course_name
  FROM makeup_lessons m
  JOIN enrollments e ON e.id = m.enrollment_id
  JOIN students s ON s.id = m.student_id
  JOIN courses c ON c.id = e.course_id
  LEFT JOIN classes cl ON cl.id = m.class_id
`;

export function scheduleMakeup(
  db: Db,
  input: {
    enrollmentRef: string;
    originalDate: string;
    makeupDate: string;
    classRef?: string;
    remark?: string;
    actorUserId?: string | null;
  },
): MakeupLessonDetail {
  const enrollment = getEnrollment(db, input.enrollmentRef);
  const originalDate = assertISODate(input.originalDate);
  const makeupDate = assertISODate(input.makeupDate);
  const classId = input.classRef
    ? resolveClass(db, input.classRef).id
    : enrollment.class_id;
  const id = newId('mkp');
  withTransaction(db, () => {
    db.prepare(
      `INSERT INTO makeup_lessons
         (id, enrollment_id, student_id, original_date, makeup_date, class_id,
          status, remark, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 'scheduled', ?, ?, ?)`,
    ).run(
      id,
      enrollment.id,
      enrollment.student_id,
      originalDate,
      makeupDate,
      classId,
      input.remark ?? null,
      nowISO(),
      nowISO(),
    );
    auditCompany(db, {
      actorUserId: input.actorUserId,
      action: 'education.makeup.schedule',
      entityType: 'makeup_lesson',
      entityId: id,
      after: {
        enrollment: enrollment.enrollment_no,
        student: enrollment.student_no,
        original_date: originalDate,
        makeup_date: makeupDate,
      },
    });
  });
  return getMakeup(db, id);
}

function getMakeup(db: Db, id: string): MakeupLessonDetail {
  const row = db
    .prepare(`${MAKEUP_SELECT} WHERE m.id = ? LIMIT 1`)
    .get(id) as MakeupLessonDetail | undefined;
  if (!row) throw new Error(`Make-up lesson not found: ${id}`);
  return row;
}

export function listMakeups(
  db: Db,
  options: {
    enrollmentRef?: string;
    studentRef?: string;
    status?: string;
  } = {},
): MakeupLessonDetail[] {
  const clauses: string[] = ['1 = 1'];
  const params: Array<string | number> = [];
  if (options.enrollmentRef) {
    clauses.push('m.enrollment_id = ?');
    params.push(getEnrollment(db, options.enrollmentRef).id);
  }
  if (options.studentRef) {
    clauses.push('m.student_id = ?');
    params.push(resolveStudent(db, options.studentRef).id);
  }
  if (options.status) {
    clauses.push('m.status = ?');
    params.push(options.status);
  }
  return db
    .prepare(
      `${MAKEUP_SELECT}
       WHERE ${clauses.join(' AND ')}
       ORDER BY m.makeup_date DESC`,
    )
    .all(...params) as MakeupLessonDetail[];
}

export function completeMakeup(
  db: Db,
  input: {
    makeupId: string;
    recordAttendance?: boolean;
    actorUserId?: string | null;
  },
): MakeupLessonDetail {
  const makeup = getMakeup(db, input.makeupId);
  if (makeup.status !== 'scheduled') {
    throw new Error(`Make-up lesson is not scheduled (status: ${makeup.status}).`);
  }
  db.prepare(
    "UPDATE makeup_lessons SET status = 'completed', updated_at = ? WHERE id = ?",
  ).run(nowISO(), makeup.id);
  if (input.recordAttendance !== false) {
    recordAttendance(db, {
      enrollmentRef: makeup.enrollment_id,
      sessionDate: makeup.makeup_date,
      status: 'makeup',
      remark: `補堂（原堂 ${makeup.original_date ?? '-'}）`,
      actorUserId: input.actorUserId,
    });
  }
  auditCompany(db, {
    actorUserId: input.actorUserId,
    action: 'education.makeup.complete',
    entityType: 'makeup_lesson',
    entityId: makeup.id,
    before: { status: 'scheduled' },
    after: { status: 'completed' },
  });
  return getMakeup(db, makeup.id);
}

export function cancelMakeup(
  db: Db,
  input: { makeupId: string; actorUserId?: string | null },
): MakeupLessonDetail {
  const makeup = getMakeup(db, input.makeupId);
  if (makeup.status === 'completed') {
    throw new Error('A completed make-up lesson cannot be cancelled.');
  }
  db.prepare(
    "UPDATE makeup_lessons SET status = 'cancelled', updated_at = ? WHERE id = ?",
  ).run(nowISO(), makeup.id);
  auditCompany(db, {
    actorUserId: input.actorUserId,
    action: 'education.makeup.cancel',
    entityType: 'makeup_lesson',
    entityId: makeup.id,
    before: { status: makeup.status },
    after: { status: 'cancelled' },
  });
  return getMakeup(db, makeup.id);
}

// ── WhatsApp notifications ──────────────────────────────────────────────

function recipientForEnrollment(
  db: Db,
  enrollment: EnrollmentListItem,
): string | null {
  if (enrollment.guardian_whatsapp) return enrollment.guardian_whatsapp;
  const row = db
    .prepare('SELECT phone, email FROM parties WHERE id = ?')
    .get(enrollment.party_id) as { phone: string | null; email: string | null } | undefined;
  return row?.phone ?? null;
}

export function buildTuitionInvoiceMessage(
  tuition: TuitionInvoiceDetail,
): string {
  const planLabel =
    tuition.plan_type === 'per_lesson'
      ? `每堂 ${money(tuition.fee_cents)}`
      : tuition.plan_type === 'monthly'
        ? `每月 ${money(tuition.fee_cents)}`
        : `每期 ${money(tuition.fee_cents)}`;
  return [
    '📄 學費單',
    `學生：${tuition.student_name}（${tuition.student_no}）`,
    `課程：${tuition.course_name}${tuition.class_name ? `（${tuition.class_name}）` : ''}`,
    `期別：${tuition.period}`,
    `收費計劃：${planLabel}`,
    `學費單號：${tuition.invoice_number ?? tuition.id}`,
    `應繳金額：${money(tuition.total_cents)}`,
    tuition.due_date ? `到期日：${tuition.due_date}` : null,
    '請於付款時註明學費單號，多謝。',
  ]
    .filter((line): line is string => line !== null)
    .join('\n');
}

export function queueTuitionInvoiceNotification(
  db: Db,
  input: { tuitionInvoiceId: string; actorUserId?: string | null },
): { created: boolean; notification: NotificationRow } {
  const tuition = getTuitionInvoiceById(db, input.tuitionInvoiceId);
  if (!tuition) throw new Error(`Tuition invoice not found: ${input.tuitionInvoiceId}`);
  const enrollment = getEnrollment(db, tuition.enrollment_id);
  return queueNotification(db, {
    kind: 'tuition_invoice',
    recipientPhone: enrollment.guardian_whatsapp,
    guardianId: enrollment.guardian_id,
    studentId: tuition.student_id,
    enrollmentId: tuition.enrollment_id,
    invoiceId: tuition.invoice_id,
    message: buildTuitionInvoiceMessage(tuition),
    reference: `tuition_invoice:${tuition.invoice_number ?? tuition.id}`,
    actorUserId: input.actorUserId,
  });
}

export function buildTuitionReceiptMessage(
  receipt: TuitionReceiptDetail,
  tuition: TuitionInvoiceDetail,
): string {
  return [
    '✅ 學費收據',
    `學生：${tuition.student_name}（${tuition.student_no}）`,
    `課程：${tuition.course_name}${tuition.class_name ? `（${tuition.class_name}）` : ''}`,
    `學費單號：${tuition.invoice_number ?? '-'}`,
    `已收金額：${money(receipt.amount_cents)}`,
    `收據日期：${receipt.payment_date ?? '-'}`,
    receipt.payment_number ? `收據編號：${receipt.payment_number}` : null,
    '多謝，已確認入帳。',
  ]
    .filter((line): line is string => line !== null)
    .join('\n');
}

export function queueTuitionReceiptNotification(
  db: Db,
  input: { receiptId: string; actorUserId?: string | null },
): { created: boolean; notification: NotificationRow } {
  const receipt = db
    .prepare('SELECT * FROM tuition_receipts WHERE id = ?')
    .get(input.receiptId) as
    | { id: string; tuition_invoice_id: string | null; payment_id: string | null }
    | undefined;
  if (!receipt) throw new Error(`Tuition receipt not found: ${input.receiptId}`);
  if (!receipt.tuition_invoice_id) {
    throw new Error('Tuition receipt has no matched invoice.');
  }
  const tuition = getTuitionInvoiceById(db, receipt.tuition_invoice_id);
  if (!tuition) throw new Error('Matched tuition invoice not found.');
  const enrollment = getEnrollment(db, tuition.enrollment_id);
  const payment = receipt.payment_id
    ? (db
        .prepare('SELECT number FROM payments WHERE id = ?')
        .get(receipt.payment_id) as { number: string | null } | undefined)
    : undefined;
  const amountRow = db
    .prepare('SELECT amount_cents, payment_date FROM tuition_receipts WHERE id = ?')
    .get(receipt.id) as { amount_cents: number; payment_date: string | null };
  const message = buildTuitionReceiptMessage(
    {
      amount_cents: amountRow.amount_cents,
      payment_date: amountRow.payment_date,
      payment_number: payment?.number ?? null,
    } as TuitionReceiptDetail,
    tuition,
  );
  return queueNotification(db, {
    kind: 'tuition_receipt',
    recipientPhone: enrollment.guardian_whatsapp,
    guardianId: enrollment.guardian_id,
    studentId: tuition.student_id,
    enrollmentId: tuition.enrollment_id,
    invoiceId: tuition.invoice_id,
    message,
    reference: `tuition_receipt:${receipt.payment_id ?? receipt.id}`,
    actorUserId: input.actorUserId,
  });
}

export function buildClassReminderMessage(
  db: Db,
  input: { enrollmentRef: string; sessionDate: string },
): string {
  const enrollment = getEnrollment(db, input.enrollmentRef);
  const sessionDate = assertISODate(input.sessionDate);
  const weekday = weekdayOf(sessionDate);
  const klass = enrollment.class_id
    ? (() => {
        try {
          return resolveClass(db, enrollment.class_id);
        } catch {
          return null;
        }
      })()
    : null;
  const daySchedules = klass?.schedules.filter((s) => s.weekday === weekday) ?? [];
  const timeText = daySchedules.length
    ? daySchedules.map((s) => `${s.start_time}-${s.end_time}`).join('、')
    : klass
      ? describeClassSchedule(klass.schedules)
      : '請向中心查詢上課時間';
  return [
    '📚 上堂提醒',
    `學生：${enrollment.student_name}（${enrollment.student_no}）`,
    `課程：${enrollment.course_name}${enrollment.class_name ? `（${enrollment.class_name}）` : ''}`,
    `日期：${sessionDate}（星期${WEEKDAY_LABELS[weekday] ?? weekday}）`,
    `時間：${timeText}`,
    klass?.room ? `地點：${klass.room}` : null,
    klass?.tutor_name ? `導師：${klass.tutor_name}` : null,
    '請準時上堂，如需請假請盡早通知。',
  ]
    .filter((line): line is string => line !== null)
    .join('\n');
}

export function queueClassReminders(
  db: Db,
  input: { classRef: string; sessionDate: string; actorUserId?: string | null },
): {
  klass: ClassDetail;
  sessionDate: string;
  created: NotificationRow[];
  skipped: number;
} {
  const klass = resolveClass(db, input.classRef);
  const sessionDate = assertISODate(input.sessionDate);
  const enrollments = listEnrollments(db, {
    classRef: klass.id,
    status: 'active',
  });
  const created: NotificationRow[] = [];
  let skipped = 0;
  for (const enrollment of enrollments) {
    const result = queueNotification(db, {
      kind: 'class_reminder',
      recipientPhone: recipientForEnrollment(db, enrollment),
      guardianId: enrollment.guardian_id,
      studentId: enrollment.student_id,
      enrollmentId: enrollment.id,
      message: buildClassReminderMessage(db, {
        enrollmentRef: enrollment.id,
        sessionDate,
      }),
      reference: `class_reminder:${klass.id}:${sessionDate}:${enrollment.id}`,
      actorUserId: input.actorUserId,
    });
    if (result.created) created.push(result.notification);
    else skipped += 1;
  }
  return { klass, sessionDate, created, skipped };
}
