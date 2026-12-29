import type { Db } from '../db/connection.ts';
import { daysBetween, nowISO, todayISO } from '../lib/dates.ts';
import { newId } from '../lib/ids.ts';
import { auditCompany } from './audit.ts';
import { resolveGuardian, resolveStudent } from './education.ts';
import { resolveParty, type PartyRow } from './parties.ts';
import {
  buildCustomerStatement,
  resolveStatementParty,
  type CustomerStatement,
} from './statements.ts';

export type NotificationKind =
  | 'tuition_invoice'
  | 'tuition_receipt'
  | 'overdue_reminder'
  | 'class_reminder'
  | 'parent_statement';

export type NotificationRow = {
  id: string;
  kind: NotificationKind;
  recipient_phone: string | null;
  guardian_id: string | null;
  student_id: string | null;
  enrollment_id: string | null;
  invoice_id: string | null;
  status: 'pending' | 'sent' | 'failed';
  message: string;
  reference: string | null;
  created_at: string;
  sent_at: string | null;
};

function normalizePhone(input: string | null | undefined): string | null {
  const raw = String(input ?? '').trim();
  if (!raw) return null;
  const digits = raw.replace(/[^\d]/g, '');
  if (!digits) return null;
  if (digits.length === 8) return `+852${digits}`;
  return `+${digits}`;
}

function money(cents: number): string {
  return `HK$${(cents / 100).toLocaleString('en-HK', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

// ── notification outbox ─────────────────────────────────────────────────

export function queueNotification(
  db: Db,
  input: {
    kind: NotificationKind;
    recipientPhone?: string | null;
    guardianId?: string | null;
    studentId?: string | null;
    enrollmentId?: string | null;
    invoiceId?: string | null;
    message: string;
    reference?: string | null;
    dedupe?: boolean;
    actorUserId?: string | null;
  },
): { created: boolean; notification: NotificationRow } {
  if (input.dedupe !== false && input.reference) {
    const existing = db
      .prepare(
        `SELECT * FROM notifications
         WHERE kind = ? AND reference = ?
         ORDER BY created_at DESC LIMIT 1`,
      )
      .get(input.kind, input.reference) as NotificationRow | undefined;
    if (existing) return { created: false, notification: existing };
  }
  const id = newId('ntf');
  db.prepare(
    `INSERT INTO notifications
       (id, kind, recipient_phone, guardian_id, student_id, enrollment_id,
        invoice_id, status, message, reference, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)`,
  ).run(
    id,
    input.kind,
    normalizePhone(input.recipientPhone),
    input.guardianId ?? null,
    input.studentId ?? null,
    input.enrollmentId ?? null,
    input.invoiceId ?? null,
    input.message,
    input.reference ?? null,
    nowISO(),
  );
  auditCompany(db, {
    actorUserId: input.actorUserId,
    action: 'education.notification.queue',
    entityType: 'notification',
    entityId: id,
    after: {
      kind: input.kind,
      reference: input.reference ?? null,
      recipient_phone: normalizePhone(input.recipientPhone),
    },
  });
  const notification = db
    .prepare('SELECT * FROM notifications WHERE id = ?')
    .get(id) as NotificationRow;
  return { created: true, notification };
}

export function listNotifications(
  db: Db,
  options: { status?: string; kind?: string; limit?: number } = {},
): NotificationRow[] {
  const limit = Math.min(Math.max(options.limit ?? 50, 1), 500);
  return db
    .prepare(
      `SELECT * FROM notifications
       WHERE (? IS NULL OR status = ?)
         AND (? IS NULL OR kind = ?)
       ORDER BY created_at DESC
       LIMIT ?`,
    )
    .all(
      options.status ?? null,
      options.status ?? null,
      options.kind ?? null,
      options.kind ?? null,
      limit,
    ) as NotificationRow[];
}

export function markNotificationSent(
  db: Db,
  id: string,
  actorUserId?: string | null,
): NotificationRow {
  const row = db
    .prepare('SELECT * FROM notifications WHERE id = ?')
    .get(id) as NotificationRow | undefined;
  if (!row) throw new Error(`Notification not found: ${id}`);
  db.prepare(
    "UPDATE notifications SET status = 'sent', sent_at = ? WHERE id = ?",
  ).run(nowISO(), id);
  auditCompany(db, {
    actorUserId,
    action: 'education.notification.sent',
    entityType: 'notification',
    entityId: id,
    before: { status: row.status },
    after: { status: 'sent' },
  });
  return db
    .prepare('SELECT * FROM notifications WHERE id = ?')
    .get(id) as NotificationRow;
}

export function markNotificationFailed(
  db: Db,
  id: string,
  actorUserId?: string | null,
): NotificationRow {
  const row = db
    .prepare('SELECT * FROM notifications WHERE id = ?')
    .get(id) as NotificationRow | undefined;
  if (!row) throw new Error(`Notification not found: ${id}`);
  db.prepare("UPDATE notifications SET status = 'failed' WHERE id = ?").run(id);
  auditCompany(db, {
    actorUserId,
    action: 'education.notification.failed',
    entityType: 'notification',
    entityId: id,
    before: { status: row.status },
    after: { status: 'failed' },
  });
  return db
    .prepare('SELECT * FROM notifications WHERE id = ?')
    .get(id) as NotificationRow;
}

// ── overdue tuition reminders ───────────────────────────────────────────

export type OverdueTuitionRow = {
  tuition_invoice_id: string;
  invoice_id: string;
  invoice_number: string;
  enrollment_id: string;
  enrollment_no: string;
  student_id: string;
  student_no: string;
  student_name: string;
  course_name: string;
  class_name: string | null;
  guardian_id: string | null;
  guardian_name: string | null;
  recipient_phone: string | null;
  party_name: string;
  period: string;
  due_date: string;
  days_overdue: number;
  total_cents: number;
  paid_cents: number;
  balance_cents: number;
};

export function overdueTuition(
  db: Db,
  options: { asOf?: string } = {},
): OverdueTuitionRow[] {
  const asOf = options.asOf ?? todayISO();
  const rows = db
    .prepare(
      `SELECT ti.id AS tuition_invoice_id,
              i.id AS invoice_id,
              i.number AS invoice_number,
              e.id AS enrollment_id,
              e.enrollment_no AS enrollment_no,
              s.id AS student_id,
              s.student_no AS student_no,
              s.name AS student_name,
              c.name AS course_name,
              cl.name AS class_name,
              g.id AS guardian_id,
              g.name AS guardian_name,
              COALESCE(g.whatsapp_phone, g.phone, p.phone) AS recipient_phone,
              p.name AS party_name,
              ti.period AS period,
              i.due_date AS due_date,
              i.total_cents AS total_cents,
              i.paid_cents AS paid_cents,
              (i.total_cents - i.paid_cents - i.credited_cents) AS balance_cents
       FROM tuition_invoices ti
       JOIN invoices i ON i.id = ti.invoice_id
       JOIN enrollments e ON e.id = ti.enrollment_id
       JOIN students s ON s.id = ti.student_id
       JOIN courses c ON c.id = e.course_id
       LEFT JOIN classes cl ON cl.id = e.class_id
       LEFT JOIN guardians g ON g.id = e.guardian_id
       JOIN parties p ON p.id = e.party_id
       WHERE i.status IN ('issued', 'partial')
         AND i.due_date IS NOT NULL
         AND i.due_date < ?
         AND (i.total_cents - i.paid_cents - i.credited_cents) > 0
       ORDER BY i.due_date, s.student_no`,
    )
    .all(asOf) as Array<Omit<OverdueTuitionRow, 'days_overdue'>>;
  return rows.map((row) => ({
    ...row,
    days_overdue: daysBetween(row.due_date, asOf),
  }));
}

export function buildOverdueReminderMessage(row: OverdueTuitionRow): string {
  return [
    '📚 學費催繳提醒',
    `學生：${row.student_name}（${row.student_no}）`,
    `課程：${row.course_name}${row.class_name ? `（${row.class_name}）` : ''}`,
    `學費單：${row.invoice_number}（${row.period}）`,
    `到期日：${row.due_date}（已逾期 ${row.days_overdue} 日）`,
    `未付金額：${money(row.balance_cents)}`,
    '請安排付款並回覆入數紙，多謝。',
  ].join('\n');
}

export function queueOverdueReminders(
  db: Db,
  input: { asOf?: string; actorUserId?: string | null } = {},
): {
  asOf: string;
  created: NotificationRow[];
  skipped: number;
  overdue: OverdueTuitionRow[];
} {
  const asOf = input.asOf ?? todayISO();
  const overdue = overdueTuition(db, { asOf });
  const created: NotificationRow[] = [];
  let skipped = 0;
  for (const row of overdue) {
    const result = queueNotification(db, {
      kind: 'overdue_reminder',
      recipientPhone: row.recipient_phone,
      guardianId: row.guardian_id,
      studentId: row.student_id,
      enrollmentId: row.enrollment_id,
      invoiceId: row.invoice_id,
      message: buildOverdueReminderMessage(row),
      reference: `overdue:${row.invoice_number}:${row.due_date}`,
      actorUserId: input.actorUserId,
    });
    if (result.notification.reference === `overdue:${row.invoice_number}:${row.due_date}` && result.created) {
      created.push(result.notification);
    } else {
      skipped += 1;
    }
  }
  return { asOf, created, skipped, overdue };
}

// ── parent statement ────────────────────────────────────────────────────

export type AttendanceCounts = {
  present: number;
  absent: number;
  late: number;
  leave: number;
  makeup: number;
};

export type ParentStatement = CustomerStatement & {
  students: Array<{
    studentId: string;
    studentName: string;
    studentNo: string;
    courses: string[];
    attendance: AttendanceCounts;
  }>;
  tuitionInvoices: Array<{
    tuitionInvoiceId: string;
    invoiceNumber: string | null;
    period: string;
    studentName: string;
    courseName: string;
    issueDate: string;
    dueDate: string | null;
    totalCents: number;
    paidCents: number;
    balanceCents: number;
    status: string;
  }>;
  attendanceTotals: AttendanceCounts;
};

function emptyCounts(): AttendanceCounts {
  return { present: 0, absent: 0, late: 0, leave: 0, makeup: 0 };
}

/**
 * Resolve the billing party for a parent statement from a student ref
 * (student id / no / name), guardian ref, party ref, or party name.
 */
export function resolveParentStatementParty(
  db: Db,
  reference: string,
): PartyRow {
  const text = String(reference ?? '').trim();
  if (!text) throw new Error('Parent statement reference is required.');
  try {
    const student = resolveStudent(db, text);
    const enrollment = db
      .prepare(
        `SELECT party_id FROM enrollments
         WHERE student_id = ?
         ORDER BY created_at DESC LIMIT 1`,
      )
      .get(student.id) as { party_id: string } | undefined;
    if (enrollment) {
      const party = db
        .prepare('SELECT * FROM parties WHERE id = ?')
        .get(enrollment.party_id) as PartyRow | undefined;
      if (party) return party;
    }
    const guardianLink = db
      .prepare(
        `SELECT g.party_id FROM student_guardians sg
         JOIN guardians g ON g.id = sg.guardian_id
         WHERE sg.student_id = ? AND g.party_id IS NOT NULL
         ORDER BY sg.is_primary DESC LIMIT 1`,
      )
      .get(student.id) as { party_id: string } | undefined;
    if (guardianLink) {
      const party = db
        .prepare('SELECT * FROM parties WHERE id = ?')
        .get(guardianLink.party_id) as PartyRow | undefined;
      if (party) return party;
    }
  } catch {
    // Fall through to guardian / party resolution.
  }
  try {
    const guardian = resolveGuardian(db, text);
    if (guardian.party_id) {
      const party = db
        .prepare('SELECT * FROM parties WHERE id = ?')
        .get(guardian.party_id) as PartyRow | undefined;
      if (party) return party;
    }
  } catch {
    // Fall through to party resolution.
  }
  return resolveStatementParty(db, text);
}

export function buildParentStatement(
  db: Db,
  input: { partyRef: string; month: string },
): ParentStatement {
  const party = resolveParentStatementParty(db, input.partyRef);
  const base = buildCustomerStatement(db, {
    partyRef: party.party_no ?? party.name,
    month: input.month,
  });

  const tuitionRows = db
    .prepare(
      `SELECT ti.id AS tuition_invoice_id,
              i.number AS invoice_number,
              ti.period AS period,
              s.name AS student_name,
              c.name AS course_name,
              ti.issue_date AS issue_date,
              ti.due_date AS due_date,
              ti.total_cents AS total_cents,
              COALESCE(i.paid_cents, 0) AS paid_cents,
              i.status AS invoice_status
       FROM tuition_invoices ti
       JOIN enrollments e ON e.id = ti.enrollment_id
       JOIN students s ON s.id = ti.student_id
       JOIN courses c ON c.id = e.course_id
       LEFT JOIN invoices i ON i.id = ti.invoice_id
       WHERE e.party_id = ?
         AND (ti.period = ? OR (ti.issue_date >= ? AND ti.issue_date < ?))
       ORDER BY ti.issue_date, s.student_no`,
    )
    .all(party.id, input.month, base.from, nextMonthStart(input.month)) as Array<{
    tuition_invoice_id: string;
    invoice_number: string | null;
    period: string;
    student_name: string;
    course_name: string;
    issue_date: string;
    due_date: string | null;
    total_cents: number;
    paid_cents: number;
    invoice_status: string | null;
  }>;

  const tuitionInvoices = tuitionRows.map((row) => {
    const balance = Math.max(0, row.total_cents - row.paid_cents);
    const status =
      row.invoice_status === 'void'
        ? 'void'
        : row.paid_cents >= row.total_cents
          ? 'paid'
          : row.paid_cents > 0
            ? 'partial'
            : 'issued';
    return {
      tuitionInvoiceId: row.tuition_invoice_id,
      invoiceNumber: row.invoice_number,
      period: row.period,
      studentName: row.student_name,
      courseName: row.course_name,
      issueDate: row.issue_date,
      dueDate: row.due_date,
      totalCents: row.total_cents,
      paidCents: row.paid_cents,
      balanceCents: balance,
      status,
    };
  });

  const studentRows = db
    .prepare(
      `SELECT DISTINCT s.id AS student_id, s.name AS student_name, s.student_no AS student_no
       FROM enrollments e
       JOIN students s ON s.id = e.student_id
       WHERE e.party_id = ?
       ORDER BY s.student_no`,
    )
    .all(party.id) as Array<{
    student_id: string;
    student_name: string;
    student_no: string;
  }>;

  const attendanceRows = db
    .prepare(
      `SELECT ar.student_id AS student_id,
              ar.status AS status,
              c.name AS course_name
       FROM attendance_records ar
       JOIN enrollments e ON e.id = ar.enrollment_id
       JOIN courses c ON c.id = e.course_id
       WHERE e.party_id = ?
         AND ar.session_date >= ? AND ar.session_date < ?`,
    )
    .all(party.id, base.from, nextMonthStart(input.month)) as Array<{
    student_id: string;
    status: keyof AttendanceCounts;
    course_name: string;
  }>;

  const attendanceTotals = emptyCounts();
  const perStudent = new Map<string, AttendanceCounts>();
  const coursesPerStudent = new Map<string, Set<string>>();
  for (const row of attendanceRows) {
    if (row.status in attendanceTotals) {
      attendanceTotals[row.status] += 1;
    }
    const counts = perStudent.get(row.student_id) ?? emptyCounts();
    if (row.status in counts) counts[row.status] += 1;
    perStudent.set(row.student_id, counts);
    const set = coursesPerStudent.get(row.student_id) ?? new Set<string>();
    set.add(row.course_name);
    coursesPerStudent.set(row.student_id, set);
  }
  for (const invoice of tuitionInvoices) {
    const student = studentRows.find((s) => s.student_name === invoice.studentName);
    if (!student) continue;
    const set = coursesPerStudent.get(student.student_id) ?? new Set<string>();
    set.add(invoice.courseName);
    coursesPerStudent.set(student.student_id, set);
  }

  const students = studentRows.map((student) => ({
    studentId: student.student_id,
    studentName: student.student_name,
    studentNo: student.student_no,
    courses: [...(coursesPerStudent.get(student.student_id) ?? new Set<string>())],
    attendance: perStudent.get(student.student_id) ?? emptyCounts(),
  }));

  return {
    ...base,
    students,
    tuitionInvoices,
    attendanceTotals,
  };
}

function nextMonthStart(month: string): string {
  const year = Number(month.slice(0, 4));
  const monthNumber = Number(month.slice(5, 7));
  return monthNumber === 12
    ? `${year + 1}-01-01`
    : `${year}-${String(monthNumber + 1).padStart(2, '0')}-01`;
}

export function partyForStudent(db: Db, studentRef: string): PartyRow {
  return resolveParentStatementParty(db, studentRef);
}

export function resolvePartyOrThrow(db: Db, name: string): PartyRow {
  const party = resolveParty(db, name, 'customer');
  return party;
}
