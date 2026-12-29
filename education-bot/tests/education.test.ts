import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase, type Db } from '../src/db/connection.ts';
import { initializeProject } from '../src/db/seed.ts';
import { companyDbPath, getProjectPaths } from '../src/lib/paths.ts';
import { getCompanyByCode } from '../src/repositories/platform-repo.ts';
import {
  computeFeePlan,
  createClass,
  createCourse,
  createStudent,
  createTutor,
  describeClassSchedule,
  describeFeePlan,
  enrollStudent,
  getEnrollment,
  linkGuardianToStudent,
  listEnrollments,
  listStudentGuardians,
  resolveClass,
  resolveCourse,
  resolveStudent,
  setEnrollmentStatus,
  updateEnrollmentFeePlan,
} from '../src/services/education.ts';
import {
  generateTuitionInvoice,
  getTuitionInvoice,
  listTuitionInvoices,
  runTuitionBilling,
  tuitionSummary,
} from '../src/services/tuition.ts';
import {
  attachTuitionReceiptInvoice,
  confirmTuitionReceipt,
  ingestTuitionReceipt,
  listTuitionReceipts,
  rejectTuitionReceipt,
} from '../src/services/education-receipts.ts';
import {
  buildOverdueReminderMessage,
  buildParentStatement,
  listNotifications,
  markNotificationSent,
  overdueTuition,
  queueOverdueReminders,
} from '../src/services/education-reminders.ts';
import {
  attendanceSummary,
  buildClassReminderMessage,
  cancelMakeup,
  completeMakeup,
  listAttendance,
  listMakeups,
  queueClassReminders,
  queueTuitionInvoiceNotification,
  queueTuitionReceiptNotification,
  recordLeave,
  rollCall,
  scheduleMakeup,
} from '../src/services/education-classroom.ts';
import { getInvoiceByNumber } from '../src/services/invoices.ts';
import { getPayment } from '../src/services/payments.ts';

function setup(root: string) {
  const paths = getProjectPaths(root);
  initializeProject(paths);
  const platformDb = openDatabase(paths.platformDb);
  const db = openDatabase(companyDbPath(root, 'TEST01'));
  const company = getCompanyByCode(platformDb, 'TEST01');
  assert.ok(company);
  return { paths, platformDb, db, company };
}

function assertBalanced(journal: { lines: Array<{ debit_cents: number; credit_cents: number }> }): void {
  const debit = journal.lines.reduce((sum, line) => sum + line.debit_cents, 0);
  const credit = journal.lines.reduce((sum, line) => sum + line.credit_cents, 0);
  assert.equal(debit, credit);
  assert.ok(debit > 0);
}

function seedSchool(db: Db) {
  const tutor = createTutor(db, { name: 'Miss Wong', phone: '91230000', speciality: 'English' });
  const monthly = createCourse(db, {
    name: 'English Grammar',
    planType: 'monthly',
    feeCents: 120_000,
    discountType: 'percent',
    discountValue: 10,
  });
  const klass = createClass(db, {
    courseRef: monthly.code,
    name: 'P4 English A',
    tutorRef: tutor.tutor_no,
    room: 'Room 1',
    capacity: 8,
    schedules: [
      { weekday: 1, startTime: '16:00', endTime: '17:00' },
      { weekday: 3, startTime: '16:00', endTime: '17:00' },
    ],
  });
  const { student, guardian } = createStudent(db, {
    name: 'Chan Siu Ming',
    nameEn: 'Chan Siu Ming',
    school: 'Kowloon Primary',
    guardian: {
      name: 'Chan Tai Man',
      phone: '98765432',
      relationship: '父親',
    },
  });
  return { tutor, monthly, klass, student, guardian: guardian! };
}

test('education master data: students, guardians, tutors, courses, classes, schedules', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lobster-edu-master-'));
  const { db, platformDb } = setup(root);
  try {
    const { tutor, monthly, klass, student, guardian } = seedSchool(db);
    assert.equal(student.student_no, 'STU-0001');
    assert.equal(tutor.tutor_no, 'TUT-001');
    assert.equal(monthly.code, 'CRS-001');
    assert.equal(klass.code, 'CLS-001');
    assert.equal(guardian.whatsapp_phone, '+85298765432');

    // Guardian is linked to a customer party (reusing Core invoicing).
    const links = listStudentGuardians(db, student.id);
    assert.equal(links.length, 1);
    assert.equal(links[0]!.is_primary, 1);
    const party = db
      .prepare('SELECT * FROM parties WHERE id = ?')
      .get(guardian.party_id) as { name: string; type: string; phone: string | null };
    assert.equal(party.name, 'Chan Tai Man');
    assert.equal(party.type, 'customer');
    assert.equal(party.phone, '+85298765432');

    // Resolution helpers
    assert.equal(resolveStudent(db, 'STU-0001').id, student.id);
    assert.equal(resolveStudent(db, 'chan siu ming').id, student.id);
    assert.equal(resolveStudent(db, '98765432').id, student.id);
    assert.equal(resolveCourse(db, 'CRS-001').id, monthly.id);
    assert.equal(resolveCourse(db, 'English Grammar').id, monthly.id);
    const resolvedClass = resolveClass(db, 'CLS-001');
    assert.equal(resolvedClass.id, klass.id);
    assert.equal(resolvedClass.schedules.length, 2);
    assert.equal(resolvedClass.tutor_name, 'Miss Wong');
    assert.match(describeClassSchedule(resolvedClass.schedules), /星期一 16:00-17:00/);

    // Second student + linking an additional guardian
    const second = createStudent(db, { name: 'Lee Ka Yan' });
    assert.equal(second.student.student_no, 'STU-0002');
    const link = linkGuardianToStudent(db, {
      studentId: second.student.id,
      guardianId: guardian.id,
      relationship: '母親',
    });
    assert.equal(link.guardian.id, guardian.id);

    // Audit trail for key actions
    const actions = (
      db.prepare("SELECT action FROM audit_log WHERE action LIKE 'education.%'").all() as Array<{
        action: string;
      }>
    ).map((row) => row.action);
    for (const expected of [
      'education.student.create',
      'education.guardian.create',
      'education.guardian.link-party',
      'education.tutor.create',
      'education.course.create',
      'education.class.create',
    ]) {
      assert.ok(actions.includes(expected), `missing audit action ${expected}`);
    }
  } finally {
    db.close();
    platformDb.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('fee plans and enrollment: per lesson / monthly / per term with discounts', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lobster-edu-fee-'));
  const { db, platformDb } = setup(root);
  try {
    assert.deepEqual(
      computeFeePlan({ planType: 'monthly', feeCents: 120_000, discountType: 'percent', discountValue: 10 }),
      { subtotalCents: 120_000, discountCents: 12_000, netFeeCents: 108_000, quantity: 1 },
    );
    assert.deepEqual(
      computeFeePlan({
        planType: 'per_lesson',
        feeCents: 25_000,
        lessonsPerPeriod: 4,
        discountType: 'fixed',
        discountValue: 10_000,
      }),
      { subtotalCents: 100_000, discountCents: 10_000, netFeeCents: 90_000, quantity: 4 },
    );
    assert.deepEqual(
      computeFeePlan({ planType: 'per_term', feeCents: 360_000, discountType: 'percent', discountValue: 5 }),
      { subtotalCents: 360_000, discountCents: 18_000, netFeeCents: 342_000, quantity: 1 },
    );
    assert.throws(() => computeFeePlan({ planType: 'monthly', feeCents: 100, discountType: 'percent', discountValue: 101 }), /between 1 and 100/);
    assert.throws(() => computeFeePlan({ planType: 'monthly', feeCents: 100, discountType: 'fixed', discountValue: 101 }), /cannot exceed/);

    const { student, monthly, klass } = seedSchool(db);

    // Monthly with the course default 10% discount.
    const monthlyEnrollment = enrollStudent(db, {
      studentRef: student.student_no,
      courseRef: monthly.code,
      classRef: klass.code,
      startDate: '2026-11-01',
    });
    assert.equal(monthlyEnrollment.plan_type, 'monthly');
    assert.equal(monthlyEnrollment.fee_cents, 120_000);
    assert.equal(monthlyEnrollment.discount_type, 'percent');
    assert.equal(monthlyEnrollment.discount_value, 10);
    assert.equal(monthlyEnrollment.net_fee_cents, 108_000);
    assert.equal(monthlyEnrollment.party_name, 'Chan Tai Man');
    assert.equal(monthlyEnrollment.guardian_whatsapp, '+85298765432');
    assert.match(monthlyEnrollment.enrollment_no, /^ENR-\d{8}-\d{2}$/);
    assert.match(describeFeePlan(monthlyEnrollment), /每月 HK\$1200\.00 · 折扣 10%/);

    // Per-lesson course with 4 lessons and fixed rebate.
    const perLesson = createCourse(db, {
      name: 'Piano Beginner',
      planType: 'per_lesson',
      feeCents: 25_000,
    });
    const plEnrollment = enrollStudent(db, {
      studentRef: student.id,
      courseRef: perLesson.code,
      planType: 'per_lesson',
      feeCents: 25_000,
      lessonsPerPeriod: 4,
      discountType: 'fixed',
      discountValue: 10_000,
      startDate: '2026-11-01',
    });
    assert.equal(plEnrollment.net_fee_cents, 90_000);
    assert.equal(plEnrollment.lessons_per_period, 4);

    // Per-term course.
    const perTerm = createCourse(db, {
      name: 'Primary Maths Term',
      planType: 'per_term',
      feeCents: 360_000,
      termName: '2027-T1',
      discountType: 'percent',
      discountValue: 5,
    });
    const ptEnrollment = enrollStudent(db, {
      studentRef: student.id,
      courseRef: perTerm.code,
      startDate: '2027-01-05',
    });
    assert.equal(ptEnrollment.net_fee_cents, 342_000);
    assert.equal(ptEnrollment.term_name, '2027-T1');

    // Updating a fee plan recalculates net fee + audit.
    const updated = updateEnrollmentFeePlan(db, {
      enrollmentRef: monthlyEnrollment.enrollment_no,
      discountType: 'fixed',
      discountValue: 20_000,
    });
    assert.equal(updated.net_fee_cents, 100_000);

    // Enrollment status transitions
    const paused = setEnrollmentStatus(db, ptEnrollment.enrollment_no, 'paused');
    assert.equal(paused.status, 'paused');
    assert.equal(listEnrollments(db, { status: 'active' }).length, 2);
    assert.equal(getEnrollment(db, 'ENR-20261101-01').id, monthlyEnrollment.id);

    // Independent students get their own party fallback (no guardian)
    const solo = createStudent(db, { name: 'Solo Student' });
    const soloEnrollment = enrollStudent(db, {
      studentRef: solo.student.id,
      courseRef: perTerm.code,
      startDate: '2027-01-05',
    });
    assert.equal(soloEnrollment.party_name, 'Solo Student');
  } finally {
    db.close();
    platformDb.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('tuition invoicing automation: monthly / per-term runs, idempotent, balanced ledger', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lobster-edu-tuition-'));
  const { db, platformDb } = setup(root);
  try {
    const { student, monthly } = seedSchool(db);
    const monthlyEnrollment = enrollStudent(db, {
      studentRef: student.student_no,
      courseRef: monthly.code,
      startDate: '2026-11-01',
    });
    const lateEnrollment = enrollStudent(db, {
      studentRef: student.id,
      courseRef: monthly.code,
      startDate: '2026-12-15',
    });
    const perTerm = createCourse(db, {
      name: 'Primary Maths Term',
      planType: 'per_term',
      feeCents: 360_000,
      termName: '2027-T1',
      discountType: 'percent',
      discountValue: 5,
    });
    const termEnrollment = enrollStudent(db, {
      studentRef: student.id,
      courseRef: perTerm.code,
      startDate: '2027-01-05',
    });

    const november = runTuitionBilling(db, {
      period: '2026-11',
      issueDate: '2026-11-01',
      dueDate: '2026-11-07',
    });
    assert.equal(november.created.length, 1);
    assert.equal(november.created[0]!.enrollment_id, monthlyEnrollment.id);
    assert.equal(november.created[0]!.student_id, student.id);
    assert.equal(november.created[0]!.total_cents, 108_000);
    assert.equal(november.created[0]!.discount_cents, 12_000);
    assert.equal(november.created[0]!.status, 'issued');
    assert.match(november.created[0]!.invoice_number ?? '', /^INV-\d{8}-\d{3}-\d{2}$/);
    assert.ok(november.skipped.some((row) => row.enrollment_no === lateEnrollment.enrollment_no));

    const invoice = getInvoiceByNumber(db, november.created[0]!.invoice_number!);
    assert.equal(invoice.invoice.total_cents, 108_000);
    assert.equal(invoice.party.name, 'Chan Tai Man');
    assert.ok(invoice.journal);
    assertBalanced(invoice.journal);
    const lines = Object.fromEntries(
      invoice.journal.lines.map((line) => [
        line.account_code,
        { debit: line.debit_cents, credit: line.credit_cents },
      ]),
    );
    assert.equal(lines['1100']!.debit, 108_000);
    assert.equal(lines['4100']!.credit, 108_000);

    // Idempotent same period
    const again = runTuitionBilling(db, { period: '2026-11' });
    assert.equal(again.created.length, 0);
    assert.equal(again.existing.length, 1);
    const direct = generateTuitionInvoice(db, {
      enrollmentRef: monthlyEnrollment.id,
      period: '2026-11',
    });
    assert.equal(direct.created, false);

    // December run bills both active monthly enrollments
    const december = runTuitionBilling(db, { period: '2026-12', issueDate: '2026-12-01' });
    assert.equal(december.created.length, 2);
    for (const row of december.created) {
      const detail = getInvoiceByNumber(db, row.invoice_number!);
      assertBalanced(detail.journal!);
      assert.equal(detail.invoice.total_cents, 108_000);
    }

    // Per-term billing
    const termRun = runTuitionBilling(db, {
      period: '2027-T1',
      issueDate: '2027-01-05',
      dueDate: '2027-01-12',
    });
    assert.equal(termRun.created.length, 1);
    assert.equal(termRun.created[0]!.enrollment_id, termEnrollment.id);
    assert.equal(termRun.created[0]!.total_cents, 342_000);
    assertBalanced(getInvoiceByNumber(db, termRun.created[0]!.invoice_number!).journal!);

    // Manual generation + show by invoice number + summary
    const manual = generateTuitionInvoice(db, {
      enrollmentRef: monthlyEnrollment.enrollment_no,
      period: '2027-01',
      issueDate: '2027-01-01',
    });
    assert.equal(manual.created, true);
    assert.equal(getTuitionInvoice(db, manual.tuitionInvoice.invoice_number!).id, manual.tuitionInvoice.id);
    const all = listTuitionInvoices(db);
    assert.equal(all.length, 5);
    const summary = tuitionSummary(db, { period: '2026-11' });
    assert.equal(summary.count, 1);
    assert.equal(summary.totalBilledCents, 108_000);
    assert.equal(summary.totalOutstandingCents, 108_000);

    // Audit log records generation
    const audit = db
      .prepare("SELECT COUNT(*) AS total FROM audit_log WHERE action = 'education.tuition.generate'")
      .get() as { total: number };
    assert.equal(audit.total, 5);

    // Inactive enrollment cannot be billed
    setEnrollmentStatus(db, monthlyEnrollment.id, 'paused');
    assert.throws(
      () => generateTuitionInvoice(db, { enrollmentRef: monthlyEnrollment.id, period: '2027-02' }),
      /not active/,
    );
  } finally {
    db.close();
    platformDb.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('tuition receipt matching: OCR → match → confirm → payment posted + receipt PDF data', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lobster-edu-receipt-'));
  const { db, platformDb } = setup(root);
  try {
    const { student, monthly } = seedSchool(db);
    const enrollment = enrollStudent(db, {
      studentRef: student.student_no,
      courseRef: monthly.code,
      startDate: '2026-11-01',
      discountType: 'none',
      discountValue: 0,
    });
    const generated = generateTuitionInvoice(db, {
      enrollmentRef: enrollment.id,
      period: '2026-11',
      issueDate: '2026-11-01',
      dueDate: '2026-11-07',
    });
    const invoiceNumber = generated.tuitionInvoice.invoice_number!;
    assert.equal(generated.tuitionInvoice.total_cents, 120_000);

    // 1) Match by amount + payer (guardian name) → pending
    const matched = await ingestTuitionReceipt({
      db,
      ocrJson: {
        amount: '1200.00',
        payment_date: '2026-11-05',
        payer: 'Chan Tai Man',
        bank_reference: 'FPS123456',
      },
    });
    assert.equal(matched.duplicate, false);
    assert.equal(matched.receipt.status, 'pending');
    assert.equal(matched.match.method, 'name_amount');
    assert.ok(matched.match.confidence >= 0.8);
    assert.equal(matched.receipt.tuition_invoice_id, generated.tuitionInvoice.id);
    assert.equal(matched.receipt.invoice_number, invoiceNumber);
    assert.equal(matched.receipt.amount_cents, 120_000);
    assert.equal(matched.receipt.payment_date, '2026-11-05');

    const confirmed = await confirmTuitionReceipt({ db, receiptId: matched.receipt.id });
    assert.equal(confirmed.receipt.status, 'confirmed');
    assert.equal(confirmed.invoiceNumber, invoiceNumber);
    assert.match(confirmed.paymentNumber ?? '', /^RCT-\d{8}-/);
    const payment = getPayment(db, confirmed.paymentId);
    assert.equal(payment.payment.status, 'confirmed');
    assert.equal(payment.payment.amount_cents, 120_000);
    assert.ok(payment.journal);
    assertBalanced(payment.journal);
    const paymentLines = Object.fromEntries(
      payment.journal.lines.map((line) => [
        line.account_code,
        { debit: line.debit_cents, credit: line.credit_cents },
      ]),
    );
    assert.equal(paymentLines['1010']!.debit, 120_000);
    assert.equal(paymentLines['1100']!.credit, 120_000);
    assert.equal(getTuitionInvoice(db, invoiceNumber).status, 'paid');
    assert.equal(getTuitionInvoice(db, invoiceNumber).balance_cents, 0);

    // Confirming again is idempotent
    const confirmedAgain = await confirmTuitionReceipt({ db, receiptId: matched.receipt.id });
    assert.equal(confirmedAgain.paymentId, confirmed.paymentId);
    assert.equal(confirmedAgain.receipt.status, 'confirmed');

    // 2) Partial receipt matched by name only → needs_review → attach → confirm partial
    const second = generateTuitionInvoice(db, {
      enrollmentRef: enrollment.id,
      period: '2026-12',
      issueDate: '2026-12-01',
      dueDate: '2026-12-07',
    });
    const partial = await ingestTuitionReceipt({
      db,
      ocrJson: {
        amount: '600.00',
        payment_date: '2026-12-03',
        payer: 'Chan Siu Ming',
      },
    });
    assert.equal(partial.receipt.status, 'needs_review');
    assert.equal(partial.match.method, 'name');
    assert.equal(partial.receipt.tuition_invoice_id, null);
    await assert.rejects(
      () => confirmTuitionReceipt({ db, receiptId: partial.receipt.id }),
      /no matched invoice/i,
    );
    const attached = attachTuitionReceiptInvoice(db, {
      receiptId: partial.receipt.id,
      invoiceRef: second.tuitionInvoice.invoice_number!,
    });
    assert.equal(attached.status, 'pending');
    assert.equal(attached.invoice_number, second.tuitionInvoice.invoice_number);
    const partialConfirm = await confirmTuitionReceipt({ db, receiptId: partial.receipt.id });
    assert.equal(partialConfirm.receipt.status, 'confirmed');
    assert.equal(getTuitionInvoice(db, second.tuitionInvoice.id).status, 'partial');
    assert.equal(getTuitionInvoice(db, second.tuitionInvoice.id).balance_cents, 60_000);

    // 3) Invoice-number reference match for the remaining balance
    const rest = await ingestTuitionReceipt({
      db,
      ocrJson: {
        amount_cents: 60_000,
        payment_date: '2026-12-10',
        invoice_number: second.tuitionInvoice.invoice_number,
        bank_reference: 'ATM-99',
      },
    });
    assert.equal(rest.match.method, 'invoice_number');
    assert.equal(rest.match.confidence, 1);
    assert.equal(rest.receipt.status, 'pending');
    const restConfirm = await confirmTuitionReceipt({ db, receiptId: rest.receipt.id });
    assert.equal(restConfirm.receipt.status, 'confirmed');
    assert.equal(getTuitionInvoice(db, second.tuitionInvoice.id).status, 'paid');

    // 4) Reject flow + over-payment validation + duplicate image
    const third = generateTuitionInvoice(db, {
      enrollmentRef: enrollment.id,
      period: '2027-01',
      issueDate: '2027-01-01',
      dueDate: '2027-01-07',
    });
    const tooMuch = await ingestTuitionReceipt({
      db,
      ocrJson: {
        amount: '2000.00',
        payment_date: '2027-01-02',
        invoice_number: third.tuitionInvoice.invoice_number,
      },
    });
    assert.equal(tooMuch.receipt.status, 'pending');
    await assert.rejects(
      () => confirmTuitionReceipt({ db, receiptId: tooMuch.receipt.id }),
      /exceeds invoice/,
    );
    const rejected = rejectTuitionReceipt(db, { receiptId: tooMuch.receipt.id, reason: 'wrong amount' });
    assert.equal(rejected.status, 'rejected');
    await assert.rejects(
      () => confirmTuitionReceipt({ db, receiptId: tooMuch.receipt.id }),
      /rejected/,
    );

    const imagePath = path.join(root, 'receipt.png');
    fs.writeFileSync(imagePath, Buffer.from('fake-png-bytes-for-hash'));
    const ocr = async () => ({
      extraction: {
        document_type: 'bank_transfer',
        company_name: null,
        quote_number: null,
        invoice_number: third.tuitionInvoice.invoice_number,
        amount_cents: 120_000,
        currency: 'HKD',
        payment_date: '2027-01-03',
        payer: 'Chan Tai Man',
        payee: null,
        bank_reference: 'FPS-777',
        confidence: 0.95,
        warnings: [],
      },
      visionText: '',
      tesseractText: '',
      model: 'test',
    });
    const firstIngest = await ingestTuitionReceipt({ db, imagePath, ocr });
    assert.equal(firstIngest.duplicate, false);
    assert.equal(firstIngest.receipt.status, 'pending');
    const duplicate = await ingestTuitionReceipt({ db, imagePath, ocr });
    assert.equal(duplicate.duplicate, true);
    assert.equal(duplicate.receipt.id, firstIngest.receipt.id);

    const receipts = listTuitionReceipts(db);
    assert.ok(receipts.length >= 5);
    const audit = db
      .prepare("SELECT COUNT(*) AS total FROM audit_log WHERE action = 'education.receipt.confirm'")
      .get() as { total: number };
    assert.equal(audit.total, 3);
  } finally {
    db.close();
    platformDb.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('overdue reminders, notification outbox and parent statement', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lobster-edu-remind-'));
  const { db, platformDb } = setup(root);
  try {
    const { student, monthly, klass } = seedSchool(db);
    const enrollment = enrollStudent(db, {
      studentRef: student.student_no,
      courseRef: monthly.code,
      classRef: klass.code,
      startDate: '2026-11-01',
    });
    const generated = generateTuitionInvoice(db, {
      enrollmentRef: enrollment.id,
      period: '2026-11',
      issueDate: '2026-11-01',
      dueDate: '2026-11-07',
    });

    // Not overdue before due date
    assert.equal(overdueTuition(db, { asOf: '2026-11-07' }).length, 0);
    const overdue = overdueTuition(db, { asOf: '2026-11-10' });
    assert.equal(overdue.length, 1);
    assert.equal(overdue[0]!.days_overdue, 3);
    assert.equal(overdue[0]!.balance_cents, 108_000);
    assert.equal(overdue[0]!.recipient_phone, '+85298765432');
    const message = buildOverdueReminderMessage(overdue[0]!);
    assert.match(message, /學費催繳提醒/);
    assert.match(message, /Chan Siu Ming/);
    assert.match(message, /1,080\.00/);

    const queued = queueOverdueReminders(db, { asOf: '2026-11-10' });
    assert.equal(queued.created.length, 1);
    assert.equal(queued.created[0]!.kind, 'overdue_reminder');
    assert.equal(queued.created[0]!.recipient_phone, '+85298765432');
    assert.equal(queued.created[0]!.status, 'pending');
    const queuedAgain = queueOverdueReminders(db, { asOf: '2026-11-11' });
    assert.equal(queuedAgain.created.length, 0);
    assert.equal(queuedAgain.skipped, 1);

    const invoiceNotice = queueTuitionInvoiceNotification(db, {
      tuitionInvoiceId: generated.tuitionInvoice.id,
    });
    assert.equal(invoiceNotice.created, true);
    assert.equal(invoiceNotice.notification.kind, 'tuition_invoice');
    assert.match(invoiceNotice.notification.message, /學費單/);
    assert.match(invoiceNotice.notification.message, new RegExp(generated.tuitionInvoice.invoice_number!));
    assert.equal(
      queueTuitionInvoiceNotification(db, { tuitionInvoiceId: generated.tuitionInvoice.id }).created,
      false,
    );

    const pending = listNotifications(db, { status: 'pending' });
    assert.equal(pending.length, 2);
    const sent = markNotificationSent(db, pending[0]!.id);
    assert.equal(sent.status, 'sent');
    assert.ok(sent.sent_at);

    // Classroom records feed the parent statement
    rollCall(db, {
      classRef: klass.id,
      sessionDate: '2026-11-02',
      entries: [{ studentRef: student.student_no, status: 'present' }],
    });
    rollCall(db, {
      classRef: klass.id,
      sessionDate: '2026-11-04',
      entries: [{ studentRef: student.student_no, status: 'absent' }],
    });

    const statement = buildParentStatement(db, {
      partyRef: student.student_no,
      month: '2026-11',
    });
    assert.equal(statement.party.name, 'Chan Tai Man');
    assert.equal(statement.totalInvoicedCents, 108_000);
    assert.equal(statement.closingBalanceCents, 108_000);
    assert.equal(statement.students.length, 1);
    assert.equal(statement.students[0]!.studentName, 'Chan Siu Ming');
    assert.equal(statement.students[0]!.attendance.present, 1);
    assert.equal(statement.students[0]!.attendance.absent, 1);
    assert.equal(statement.attendanceTotals.present, 1);
    assert.equal(statement.tuitionInvoices.length, 1);
    assert.equal(statement.tuitionInvoices[0]!.invoiceNumber, generated.tuitionInvoice.invoice_number);
    assert.equal(statement.tuitionInvoices[0]!.balanceCents, 108_000);

    // After a confirmed receipt the statement reflects the payment
    const receipt = await ingestTuitionReceipt({
      db,
      ocrJson: {
        amount: '1080.00',
        payment_date: '2026-11-05',
        payer: 'Chan Tai Man',
      },
    });
    await confirmTuitionReceipt({ db, receiptId: receipt.receipt.id });
    const afterPay = buildParentStatement(db, { partyRef: '001', month: '2026-11' });
    assert.equal(afterPay.totalReceivedCents, 108_000);
    assert.equal(afterPay.closingBalanceCents, 0);
    assert.equal(afterPay.aging.total, 0);
  } finally {
    db.close();
    platformDb.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('classroom management: roll-call, leave, make-up lessons and reminders', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lobster-edu-class-'));
  const { db, platformDb } = setup(root);
  try {
    const { student, monthly, klass, guardian } = seedSchool(db);
    const second = createStudent(db, {
      name: 'Lee Ka Yan',
      guardian: { name: 'Lee Siu Fung', phone: '91112222', relationship: '母親' },
    });
    const e1 = enrollStudent(db, {
      studentRef: student.id,
      courseRef: monthly.code,
      classRef: klass.code,
      startDate: '2026-11-01',
    });
    const e2 = enrollStudent(db, {
      studentRef: second.student.id,
      courseRef: monthly.code,
      classRef: klass.code,
      startDate: '2026-11-01',
    });

    const roll = rollCall(db, {
      classRef: klass.code,
      sessionDate: '2026-11-02',
      entries: [
        { studentRef: student.id, status: 'present' },
        { studentRef: second.student.id, status: 'late', remark: '5 mins' },
      ],
    });
    assert.equal(roll.records.length, 2);
    assert.equal(roll.records[0]!.class_id, klass.id);

    // Invalid student not enrolled in the class
    const outsider = createStudent(db, { name: 'Outsider Kid' });
    assert.throws(
      () =>
        rollCall(db, {
          classRef: klass.code,
          sessionDate: '2026-11-02',
          entries: [{ studentRef: outsider.student.id, status: 'present' }],
        }),
      /not actively enrolled/,
    );

    // Leave + make-up
    const leave = recordLeave(db, {
      enrollmentRef: e1.id,
      sessionDate: '2026-11-04',
      reason: 'sick',
    });
    assert.equal(leave.status, 'leave');
    const makeup = scheduleMakeup(db, {
      enrollmentRef: e1.id,
      originalDate: '2026-11-04',
      makeupDate: '2026-11-07',
      remark: 'Saturday make-up',
    });
    assert.equal(makeup.status, 'scheduled');
    const completed = completeMakeup(db, { makeupId: makeup.id });
    assert.equal(completed.status, 'completed');
    const makeupAttendance = listAttendance(db, {
      enrollmentRef: e1.id,
      date: '2026-11-07',
    });
    assert.equal(makeupAttendance.length, 1);
    assert.equal(makeupAttendance[0]!.status, 'makeup');

    const cancelledMakeup = scheduleMakeup(db, {
      enrollmentRef: e2.id,
      originalDate: '2026-11-04',
      makeupDate: '2026-11-08',
    });
    assert.equal(cancelMakeup(db, { makeupId: cancelledMakeup.id }).status, 'cancelled');
    assert.equal(listMakeups(db, { enrollmentRef: e1.id }).length, 1);

    const summary = attendanceSummary(db, { enrollmentRef: e1.id });
    assert.equal(summary.present, 1);
    assert.equal(summary.leave, 1);
    assert.equal(summary.makeup, 1);
    assert.equal(summary.total, 3);
    // leave is excluded from the rate denominator: (1 present + 1 makeup) / 2
    assert.equal(summary.attendanceRate, 1);
    const classSummary = attendanceSummary(db, { classRef: klass.code, date: '2026-11-02' });
    assert.equal(classSummary.present, 1);
    assert.equal(classSummary.late, 1);
    assert.equal(classSummary.attendanceRate, 1);

    // Class reminders queued for every active enrollment, deduped
    const reminders = queueClassReminders(db, {
      classRef: klass.code,
      sessionDate: '2026-11-09',
    });
    assert.equal(reminders.created.length, 2);
    assert.equal(reminders.skipped, 0);
    const reminderText = buildClassReminderMessage(db, {
      enrollmentRef: e1.id,
      sessionDate: '2026-11-09',
    });
    assert.match(reminderText, /上堂提醒/);
    assert.match(reminderText, /星期一/);
    assert.match(reminderText, /16:00-17:00/);
    assert.match(reminderText, /Room 1/);
    assert.equal(
      queueClassReminders(db, { classRef: klass.code, sessionDate: '2026-11-09' }).created.length,
      0,
    );

    // Receipt notification after confirming a receipt
    const generated = generateTuitionInvoice(db, {
      enrollmentRef: e1.id,
      period: '2026-11',
      issueDate: '2026-11-01',
      dueDate: '2026-11-07',
    });
    const receiptResult = await ingestTuitionReceipt({
      db,
      ocrJson: {
        amount: '1080.00',
        payment_date: '2026-11-05',
        invoice_number: generated.tuitionInvoice.invoice_number,
      },
    });
    await confirmTuitionReceipt({ db, receiptId: receiptResult.receipt.id });
    const receiptNotice = queueTuitionReceiptNotification(db, {
      receiptId: receiptResult.receipt.id,
    });
    assert.equal(receiptNotice.created, true);
    assert.equal(receiptNotice.notification.kind, 'tuition_receipt');
    assert.match(receiptNotice.notification.message, /學費收據/);
    assert.equal(receiptNotice.notification.recipient_phone, guardian.whatsapp_phone);
    assert.equal(
      queueTuitionReceiptNotification(db, { receiptId: receiptResult.receipt.id }).created,
      false,
    );
  } finally {
    db.close();
    platformDb.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
