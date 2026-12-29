import type { Db } from '../db/connection.ts';
import { withTransaction } from '../db/connection.ts';
import {
  addDays,
  assertISODate,
  monthRange,
  nowISO,
  todayISO,
} from '../lib/dates.ts';
import { newId } from '../lib/ids.ts';
import { auditCompany } from './audit.ts';
import {
  computeFeePlan,
  getEnrollment,
  listEnrollments,
  type EnrollmentListItem,
} from './education.ts';
import { acceptQuote, createQuote } from './quotes.ts';
import { issueInvoice } from './invoices.ts';

export type TuitionInvoiceStatus =
  | 'pending'
  | 'issued'
  | 'paid'
  | 'partial'
  | 'void';

export type TuitionInvoiceRow = {
  id: string;
  enrollment_id: string;
  student_id: string;
  period: string;
  invoice_id: string | null;
  quote_id: string | null;
  issue_date: string;
  due_date: string | null;
  subtotal_cents: number;
  discount_cents: number;
  total_cents: number;
  status: TuitionInvoiceStatus;
  created_at: string;
};

export type TuitionInvoiceDetail = TuitionInvoiceRow & {
  invoice_number: string | null;
  invoice_status: string | null;
  paid_cents: number;
  credited_cents: number;
  balance_cents: number;
  student_name: string;
  student_no: string;
  course_name: string;
  course_code: string;
  class_name: string | null;
  guardian_name: string | null;
  guardian_whatsapp: string | null;
  party_id: string;
  party_name: string;
  plan_type: 'per_lesson' | 'monthly' | 'per_term';
  term_name: string | null;
  fee_cents: number;
  discount_type: 'none' | 'percent' | 'fixed';
  discount_value: number;
  lessons_per_period: number | null;
  revenue_account_code: string;
};

const PERIOD_RE = /^\d{4}-\d{2}$/;

export function normalizeTuitionPeriod(
  period: string,
  options: { allowTermLabel?: boolean } = {},
): string {
  const text = String(period ?? '').trim();
  if (!text) throw new Error('Tuition period is required.');
  if (PERIOD_RE.test(text)) {
    const month = Number(text.slice(5, 7));
    if (month < 1 || month > 12) {
      throw new Error(`Invalid tuition period month: ${text}`);
    }
    return text;
  }
  if (options.allowTermLabel && /^[A-Za-z0-9][A-Za-z0-9 _-]{0,39}$/.test(text)) {
    return text;
  }
  throw new Error(
    `Invalid tuition period (expected YYYY-MM): ${period}`,
  );
}

export function tuitionPeriodRange(
  period: string,
): { start: string; end: string } | null {
  if (!PERIOD_RE.test(period)) return null;
  const range = monthRange(period);
  return { start: range.start, end: addDays(range.endExclusive, -1) };
}

/**
 * Whether an enrollment should be billed for `period` in the automatic run.
 */
export function enrollmentBilledInPeriod(
  enrollment: Pick<
    EnrollmentListItem,
    'plan_type' | 'term_name' | 'start_date' | 'end_date'
  >,
  period: string,
): boolean {
  if (enrollment.plan_type === 'per_term') {
    const key = enrollment.term_name ?? enrollment.start_date.slice(0, 7);
    return period === key;
  }
  const range = tuitionPeriodRange(period);
  if (!range) return false;
  const end = enrollment.end_date ?? '9999-12-31';
  return range.start <= end && range.end >= enrollment.start_date;
}

const TUITION_SELECT = `
  SELECT ti.*,
         i.number AS invoice_number,
         i.status AS invoice_status,
         COALESCE(i.paid_cents, 0) AS paid_cents,
         COALESCE(i.credited_cents, 0) AS credited_cents,
         s.name AS student_name,
         s.student_no AS student_no,
         c.name AS course_name,
         c.code AS course_code,
         c.revenue_account_code AS revenue_account_code,
         cl.name AS class_name,
         g.name AS guardian_name,
         g.whatsapp_phone AS guardian_whatsapp,
         e.party_id AS party_id,
         p.name AS party_name,
         e.plan_type AS plan_type,
         e.term_name AS term_name,
         e.fee_cents AS fee_cents,
         e.discount_type AS discount_type,
         e.discount_value AS discount_value,
         e.lessons_per_period AS lessons_per_period
  FROM tuition_invoices ti
  JOIN enrollments e ON e.id = ti.enrollment_id
  LEFT JOIN invoices i ON i.id = ti.invoice_id
  JOIN students s ON s.id = ti.student_id
  JOIN courses c ON c.id = e.course_id
  LEFT JOIN classes cl ON cl.id = e.class_id
  LEFT JOIN guardians g ON g.id = e.guardian_id
  JOIN parties p ON p.id = e.party_id
`;

type RawTuitionRow = Omit<
  TuitionInvoiceDetail,
  'status' | 'balance_cents'
> & { status: string };

function mapTuitionRow(row: RawTuitionRow): TuitionInvoiceDetail {
  const total = row.total_cents;
  const paid = row.paid_cents;
  const credited = row.credited_cents;
  let status: TuitionInvoiceStatus;
  if (!row.invoice_id || row.status === 'pending') {
    status = 'pending';
  } else if (row.invoice_status === 'void' || row.status === 'void') {
    status = 'void';
  } else if (paid >= total) {
    status = 'paid';
  } else if (paid > 0) {
    status = 'partial';
  } else {
    status = 'issued';
  }
  return {
    ...row,
    status,
    balance_cents: Math.max(0, total - paid - credited),
  };
}

export function getTuitionInvoice(
  db: Db,
  reference: string,
): TuitionInvoiceDetail {
  const text = String(reference ?? '').trim();
  if (!text) throw new Error('Tuition invoice reference is required.');
  const row = db
    .prepare(
      `${TUITION_SELECT}
       WHERE ti.id = ?
          OR i.number = ? COLLATE NOCASE
          OR ti.id = (SELECT id FROM tuition_invoices WHERE invoice_id IN (
               SELECT id FROM invoices WHERE number = ? COLLATE NOCASE))
          OR ti.id = (SELECT id FROM tuition_invoices WHERE quote_id IN (
               SELECT id FROM quotations WHERE number = ?))
       LIMIT 1`,
    )
    .get(text, text, text, text) as RawTuitionRow | undefined;
  if (!row) throw new Error(`Tuition invoice not found: ${reference}`);
  return mapTuitionRow(row);
}

export function getTuitionInvoiceById(
  db: Db,
  id: string,
): TuitionInvoiceDetail | null {
  const row = db
    .prepare(`${TUITION_SELECT} WHERE ti.id = ? LIMIT 1`)
    .get(id) as RawTuitionRow | undefined;
  return row ? mapTuitionRow(row) : null;
}

export function listTuitionInvoices(
  db: Db,
  options: {
    period?: string;
    status?: string;
    studentRef?: string;
    enrollmentRef?: string;
  } = {},
): TuitionInvoiceDetail[] {
  const clauses: string[] = ['1 = 1'];
  const params: Array<string | number> = [];
  if (options.period) {
    clauses.push('ti.period = ?');
    params.push(options.period);
  }
  if (options.enrollmentRef) {
    const enrollment = getEnrollment(db, options.enrollmentRef);
    clauses.push('ti.enrollment_id = ?');
    params.push(enrollment.id);
  }
  if (options.studentRef) {
    const student = db
      .prepare(
        `SELECT id FROM students
         WHERE id = ? OR student_no = ? COLLATE NOCASE OR name = ? COLLATE NOCASE
         LIMIT 1`,
      )
      .get(options.studentRef, options.studentRef, options.studentRef) as
      | { id: string }
      | undefined;
    if (!student) return [];
    clauses.push('ti.student_id = ?');
    params.push(student.id);
  }
  const rows = db
    .prepare(
      `${TUITION_SELECT}
       WHERE ${clauses.join(' AND ')}
       ORDER BY ti.period DESC, ti.created_at DESC`,
    )
    .all(...params) as RawTuitionRow[];
  const mapped = rows.map(mapTuitionRow);
  if (options.status) {
    return mapped.filter((row) => row.status === options.status);
  }
  return mapped;
}

export function tuitionSummary(
  db: Db,
  options: { period?: string } = {},
): {
  count: number;
  totalBilledCents: number;
  totalPaidCents: number;
  totalOutstandingCents: number;
  byStatus: Record<string, number>;
} {
  const rows = listTuitionInvoices(db, { period: options.period });
  const byStatus: Record<string, number> = {};
  let totalBilledCents = 0;
  let totalPaidCents = 0;
  let totalOutstandingCents = 0;
  for (const row of rows) {
    byStatus[row.status] = (byStatus[row.status] ?? 0) + 1;
    if (row.status === 'void' || row.status === 'pending') continue;
    totalBilledCents += row.total_cents;
    totalPaidCents += Math.min(row.paid_cents, row.total_cents);
    totalOutstandingCents += row.balance_cents;
  }
  return {
    count: rows.length,
    totalBilledCents,
    totalPaidCents,
    totalOutstandingCents,
    byStatus,
  };
}

function refreshTuitionInvoiceStatusRow(db: Db, id: string): void {
  const row = db
    .prepare(
      `SELECT ti.id, ti.status, ti.total_cents, i.status AS invoice_status,
              i.paid_cents, i.credited_cents
       FROM tuition_invoices ti
       LEFT JOIN invoices i ON i.id = ti.invoice_id
       WHERE ti.id = ?`,
    )
    .get(id) as
    | {
        id: string;
        status: string;
        total_cents: number;
        invoice_status: string | null;
        paid_cents: number | null;
        credited_cents: number | null;
      }
    | undefined;
  if (!row || !row.invoice_status) return;
  let status: TuitionInvoiceStatus = 'issued';
  if (row.invoice_status === 'void') status = 'void';
  else if ((row.paid_cents ?? 0) >= row.total_cents) status = 'paid';
  else if ((row.paid_cents ?? 0) > 0) status = 'partial';
  if (status !== row.status) {
    db.prepare('UPDATE tuition_invoices SET status = ? WHERE id = ?').run(
      status,
      id,
    );
  }
}

/**
 * Generate a tuition invoice for one enrollment + period.
 * Idempotent: an existing tuition invoice for the same enrollment + period
 * is returned unchanged (created: false).
 *
 * Reuses Core T1 flows: quote → accept → invoice (with the balanced
 * Dr AR / Cr revenue journal posted by issueInvoice()).
 */
export function generateTuitionInvoice(
  db: Db,
  input: {
    enrollmentRef: string;
    period: string;
    issueDate?: string;
    dueDate?: string;
    actorUserId?: string | null;
  },
): { created: boolean; tuitionInvoice: TuitionInvoiceDetail } {
  const enrollment = getEnrollment(db, input.enrollmentRef);
  if (enrollment.status !== 'active') {
    throw new Error(
      `Enrollment ${enrollment.enrollment_no} is not active (status: ${enrollment.status}).`,
    );
  }
  const period = normalizeTuitionPeriod(input.period, {
    allowTermLabel: enrollment.plan_type === 'per_term',
  });
  const existing = db
    .prepare(
      'SELECT id, status FROM tuition_invoices WHERE enrollment_id = ? AND period = ?',
    )
    .get(enrollment.id, period) as
    | { id: string; status: string }
    | undefined;
  if (existing) {
    if (existing.status === 'pending' && !existing.id) {
      throw new Error('Tuition invoice generation already in progress.');
    }
    if (existing.status === 'pending') {
      throw new Error(
        'A tuition invoice for this enrollment and period is already being generated.',
      );
    }
    return {
      created: false,
      tuitionInvoice: getTuitionInvoice(db, existing.id),
    };
  }

  const feePlan = computeFeePlan({
    planType: enrollment.plan_type,
    feeCents: enrollment.fee_cents,
    lessonsPerPeriod: enrollment.lessons_per_period,
    discountType: enrollment.discount_type,
    discountValue: enrollment.discount_value,
  });
  if (feePlan.netFeeCents <= 0) {
    throw new Error(
      `Tuition total for ${enrollment.enrollment_no} is zero; adjust the fee plan first.`,
    );
  }
  const issueDate = assertISODate(input.issueDate ?? todayISO());
  const dueDate = assertISODate(
    input.dueDate ?? addDays(issueDate, 7),
  );
  const tuitionId = newId('tin');
  withTransaction(db, () => {
    db.prepare(
      `INSERT INTO tuition_invoices
         (id, enrollment_id, student_id, period, invoice_id, quote_id,
          issue_date, due_date, subtotal_cents, discount_cents, total_cents,
          status, created_at)
       VALUES (?, ?, ?, ?, NULL, NULL, ?, ?, ?, ?, ?, 'pending', ?)`,
    ).run(
      tuitionId,
      enrollment.id,
      enrollment.student_id,
      period,
      issueDate,
      dueDate,
      feePlan.subtotalCents,
      feePlan.discountCents,
      feePlan.netFeeCents,
      nowISO(),
    );
  });

  try {
    const periodLabel =
      enrollment.plan_type === 'per_lesson'
        ? `${period}（${feePlan.quantity} 堂）`
        : enrollment.plan_type === 'per_term'
          ? `${period} 學期`
          : `${period} 月費`;
    const descriptionParts = [enrollment.course_name];
    if (enrollment.class_name) descriptionParts.push(enrollment.class_name);
    const notes = [
      `學費單｜${enrollment.student_name}（${enrollment.student_no}）`,
      `課程：${enrollment.course_name}${enrollment.class_name ? `（${enrollment.class_name}）` : ''}`,
      `期別：${periodLabel}`,
    ].join('\n');
    const quote = createQuote(db, {
      partyName: enrollment.party_name,
      caseDate: issueDate,
      items: [
        {
          description: `${descriptionParts.join(' · ')} 學費（${periodLabel}）`,
          qty: feePlan.quantity,
          unitPriceCents: enrollment.fee_cents,
          accountCode: enrollment.revenue_account_code,
        },
      ],
      discountCents: feePlan.discountCents,
      notes,
      actorUserId: input.actorUserId,
    });
    const accepted = acceptQuote(db, {
      quoteNumber: quote.quotation.number,
      actorUserId: input.actorUserId,
    });
    const invoice = issueInvoice(db, {
      quoteNumber: accepted.quotation.number,
      issueDate,
      dueDate,
      actorUserId: input.actorUserId,
    });
    withTransaction(db, () => {
      db.prepare(
        `UPDATE tuition_invoices
         SET invoice_id = ?, quote_id = ?, status = 'issued'
         WHERE id = ?`,
      ).run(invoice.invoice.id, quote.quotation.id, tuitionId);
      auditCompany(db, {
        actorUserId: input.actorUserId,
        action: 'education.tuition.generate',
        entityType: 'tuition_invoice',
        entityId: tuitionId,
        after: {
          enrollment: enrollment.enrollment_no,
          student: enrollment.student_no,
          period,
          invoice: invoice.invoice.number,
          quote: quote.quotation.number,
          total_cents: invoice.invoice.total_cents,
          journal_entry: invoice.journal?.entry_no ?? null,
        },
      });
    });
  } catch (error) {
    db.prepare(
      "DELETE FROM tuition_invoices WHERE id = ? AND status = 'pending'",
    ).run(tuitionId);
    throw error;
  }

  return {
    created: true,
    tuitionInvoice: getTuitionInvoice(db, tuitionId),
  };
}

/**
 * Monthly / per-term billing run. Generates one tuition invoice per due
 * active enrollment for `period`; already-billed enrollments are reported
 * as existing (idempotent).
 */
export function runTuitionBilling(
  db: Db,
  input: {
    period: string;
    issueDate?: string;
    dueDate?: string;
    actorUserId?: string | null;
  },
): {
  period: string;
  created: TuitionInvoiceDetail[];
  existing: TuitionInvoiceDetail[];
  skipped: Array<{ enrollment_no: string; student_name: string; reason: string }>;
  errors: Array<{ enrollment_no: string; student_name: string; error: string }>;
} {
  const period = normalizeTuitionPeriod(input.period, {
    allowTermLabel: true,
  });
  const enrollments = listEnrollments(db, { status: 'active' });
  const created: TuitionInvoiceDetail[] = [];
  const existing: TuitionInvoiceDetail[] = [];
  const skipped: Array<{
    enrollment_no: string;
    student_name: string;
    reason: string;
  }> = [];
  const errors: Array<{
    enrollment_no: string;
    student_name: string;
    error: string;
  }> = [];
  for (const enrollment of enrollments) {
    if (!enrollmentBilledInPeriod(enrollment, period)) {
      skipped.push({
        enrollment_no: enrollment.enrollment_no,
        student_name: enrollment.student_name,
        reason: 'not_in_period',
      });
      continue;
    }
    try {
      const result = generateTuitionInvoice(db, {
        enrollmentRef: enrollment.id,
        period,
        issueDate: input.issueDate,
        dueDate: input.dueDate,
        actorUserId: input.actorUserId,
      });
      if (result.created) created.push(result.tuitionInvoice);
      else existing.push(result.tuitionInvoice);
    } catch (error) {
      errors.push({
        enrollment_no: enrollment.enrollment_no,
        student_name: enrollment.student_name,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return { period, created, existing, skipped, errors };
}

export function syncTuitionInvoiceStatus(
  db: Db,
  tuitionInvoiceId: string,
): TuitionInvoiceDetail {
  refreshTuitionInvoiceStatusRow(db, tuitionInvoiceId);
  return getTuitionInvoice(db, tuitionInvoiceId);
}
