import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { openDatabase } from '../src/db/connection.ts';
import { initializeProject } from '../src/db/seed.ts';
import { companyDbPath, getProjectPaths } from '../src/lib/paths.ts';
import { getCompanyByCode } from '../src/repositories/platform-repo.ts';
import {
  createClass,
  createCourse,
  createStudent,
  createTutor,
  enrollStudent,
} from '../src/services/education.ts';
import { generateTuitionInvoice } from '../src/services/tuition.ts';
import {
  confirmTuitionReceipt,
  ingestTuitionReceipt,
} from '../src/services/education-receipts.ts';
import {
  rollCall,
  scheduleMakeup,
  completeMakeup,
} from '../src/services/education-classroom.ts';
import {
  renderParentStatementPdf,
  renderTimetablePdf,
  renderTuitionInvoicePdf,
} from '../src/pdf/education.ts';
import { closePdfRenderer } from '../src/pdf/render.ts';

function isPdf(filePath: string): boolean {
  return fs.readFileSync(filePath).subarray(0, 5).toString('utf8') === '%PDF-';
}

function sha256(filePath: string): string {
  return createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

async function setupSchool(root: string) {
  const paths = getProjectPaths(root);
  initializeProject(paths);
  const platformDb = openDatabase(paths.platformDb);
  const db = openDatabase(companyDbPath(root, 'TEST01'));
  const company = getCompanyByCode(platformDb, 'TEST01');
  assert.ok(company);
  const tutor = createTutor(db, { name: 'Miss Wong' });
  const course = createCourse(db, {
    name: 'English Grammar',
    planType: 'monthly',
    feeCents: 120_000,
    discountType: 'percent',
    discountValue: 10,
  });
  const klass = createClass(db, {
    courseRef: course.code,
    name: 'P4 English A',
    tutorRef: tutor.tutor_no,
    room: 'Room 1',
    schedules: [
      { weekday: 1, startTime: '16:00', endTime: '17:00' },
      { weekday: 3, startTime: '16:00', endTime: '17:00' },
    ],
  });
  const { student, guardian } = createStudent(db, {
    name: 'Chan Siu Ming',
    guardian: { name: 'Chan Tai Man', phone: '98765432', relationship: '父親' },
  });
  const enrollment = enrollStudent(db, {
    studentRef: student.id,
    courseRef: course.code,
    classRef: klass.code,
    startDate: '2026-11-01',
  });
  return { paths, platformDb, db, company, tutor, course, klass, student, guardian, enrollment };
}

test('PDFs: tuition invoice, parent statement, timetable and receipt', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lobster-edu-pdf-'));
  const ctx = await setupSchool(root);
  try {
    const { paths, db, company, klass, student, enrollment, course } = ctx;
    const generated = generateTuitionInvoice(db, {
      enrollmentRef: enrollment.id,
      period: '2026-11',
      issueDate: '2026-11-01',
      dueDate: '2026-11-07',
    });
    rollCall(db, {
      classRef: klass.id,
      sessionDate: '2026-11-02',
      entries: [{ studentRef: student.id, status: 'present' }],
    });
    const makeup = scheduleMakeup(db, {
      enrollmentRef: enrollment.id,
      originalDate: '2026-11-04',
      makeupDate: '2026-11-07',
    });
    completeMakeup(db, { makeupId: makeup.id });

    const pdfContext = { root, db, company };

    // Tuition invoice PDF
    const tuitionArtifact = await renderTuitionInvoicePdf(
      pdfContext,
      generated.tuitionInvoice.id,
    );
    assert.ok(isPdf(tuitionArtifact.pdfPath));
    assert.ok(
      tuitionArtifact.pdfPath.includes(
        path.join('companies', 'TEST01', 'exports', 'tuition', '2026-11'),
      ),
    );
    assert.match(tuitionArtifact.sha256, /^[0-9a-f]{64}$/);
    assert.equal(tuitionArtifact.sha256, sha256(tuitionArtifact.pdfPath));
    const tuitionHtml = fs.readFileSync(tuitionArtifact.htmlPath, 'utf8');
    assert.match(tuitionHtml, /學費單 · TUITION INVOICE/);
    assert.match(tuitionHtml, /Chan Siu Ming/);
    assert.match(tuitionHtml, /Chan Tai Man/);
    assert.match(tuitionHtml, /English Grammar/);
    assert.match(tuitionHtml, /1,080\.00/);
    assert.match(tuitionHtml, /INV-/);
    const storedDoc = db
      .prepare("SELECT doc_type, sha256 FROM documents WHERE doc_type = 'tuition_invoice_pdf' ORDER BY created_at DESC LIMIT 1")
      .get() as { doc_type: string; sha256: string };
    assert.equal(storedDoc.sha256, tuitionArtifact.sha256);

    // Parent statement PDF
    const statementArtifact = await renderParentStatementPdf(pdfContext, {
      partyRef: student.id,
      month: '2026-11',
    });
    assert.ok(isPdf(statementArtifact.pdfPath));
    assert.ok(
      statementArtifact.pdfPath.includes(
        path.join('companies', 'TEST01', 'exports', 'statements', '2026-11'),
      ),
    );
    assert.match(statementArtifact.sha256, /^[0-9a-f]{64}$/);
    const statementHtml = fs.readFileSync(statementArtifact.htmlPath, 'utf8');
    assert.match(statementHtml, /月結對帳單/);
    assert.match(statementHtml, /Chan Tai Man/);
    assert.match(statementHtml, /學費單明細/);
    assert.match(statementHtml, /Chan Siu Ming/);
    assert.match(statementHtml, /English Grammar/);
    assert.match(statementHtml, /學生及點名紀錄/);
    assert.equal(statementArtifact.statement.students[0]!.attendance.present, 1);
    assert.equal(statementArtifact.statement.students[0]!.attendance.makeup, 1);
    assert.equal(statementArtifact.statement.closingBalanceCents, 108_000);

    // Timetable PDF
    const timetableArtifact = await renderTimetablePdf(pdfContext, {
      classRef: klass.code,
    });
    assert.ok(isPdf(timetableArtifact.pdfPath));
    assert.ok(
      timetableArtifact.pdfPath.includes(
        path.join('companies', 'TEST01', 'exports', 'education', 'timetables'),
      ),
    );
    assert.equal(timetableArtifact.entries.length, 1);
    const timetableHtml = fs.readFileSync(timetableArtifact.htmlPath, 'utf8');
    assert.match(timetableHtml, /時間表 · TIMETABLE/);
    assert.match(timetableHtml, /P4 English A/);
    assert.match(timetableHtml, /星期一 16:00-17:00/);
    assert.match(timetableHtml, /Miss Wong/);

    // Receipt PDF via confirmed tuition receipt
    const receiptResult = await ingestTuitionReceipt({
      db,
      ocrJson: {
        amount: '1080.00',
        payment_date: '2026-11-05',
        payer: 'Chan Tai Man',
        bank_reference: 'FPS-123',
      },
    });
    assert.equal(receiptResult.receipt.status, 'pending');
    const confirmed = await confirmTuitionReceipt({
      db,
      receiptId: receiptResult.receipt.id,
      pdfContext,
    });
    assert.ok(confirmed.receiptPdfPath);
    assert.ok(isPdf(confirmed.receiptPdfPath!));
    assert.ok(
      confirmed.receiptPdfPath!.includes(
        path.join('companies', 'TEST01', 'exports', 'receipts'),
      ),
    );
    const receiptHtml = fs.readFileSync(
      confirmed.receiptPdfPath!.replace(/\.pdf$/, '.html'),
      'utf8',
    );
    assert.match(receiptHtml, /Receipt/);
    assert.match(receiptHtml, new RegExp(confirmed.invoiceNumber));
    const receiptRow = db
      .prepare('SELECT pdf_path FROM tuition_receipts WHERE id = ?')
      .get(receiptResult.receipt.id) as { pdf_path: string | null };
    assert.ok(receiptRow.pdf_path);
    assert.match(receiptRow.pdf_path!, /exports\/receipts\//);

    // Timetable for the whole school + student filter
    const studentTimetable = await renderTimetablePdf(pdfContext, {
      studentRef: student.id,
    });
    assert.equal(studentTimetable.entries.length, 1);
    assert.match(studentTimetable.title, /Chan Siu Ming/);
    assert.equal(course.code, 'CRS-001');
    assert.ok(paths.root);
  } finally {
    await closePdfRenderer();
    ctx.db.close();
    ctx.platformDb.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('CLI: education commands with Chinese aliases', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lobster-edu-cli-'));
  const repoRoot = path.resolve(
    path.dirname(new URL(import.meta.url).pathname),
    '..',
  );
  const paths = getProjectPaths(root);
  initializeProject(paths);
  const platformDb = openDatabase(paths.platformDb);
  const db = openDatabase(companyDbPath(root, 'TEST01'));
  const company = getCompanyByCode(platformDb, 'TEST01');
  assert.ok(company);
  createTutor(db, { name: 'Miss Wong' });
  const course = createCourse(db, {
    name: 'English Grammar',
    planType: 'monthly',
    feeCents: 120_000,
    discountType: 'percent',
    discountValue: 10,
  });
  createClass(db, {
    courseRef: course.code,
    name: 'P4 English A',
    schedules: [{ weekday: 1, startTime: '16:00', endTime: '17:00' }],
  });
  createStudent(db, {
    name: 'Chan Siu Ming',
    guardian: { name: 'Chan Tai Man', phone: '98765432', relationship: '父親' },
  });
  db.close();
  platformDb.close();

  const env = { ...process.env, LOBSTER_HOME: root };
  const run = (args: string[]): string =>
    execFileSync(process.execPath, ['src/cli/index.ts', ...args], {
      cwd: repoRoot,
      env,
      encoding: 'utf8',
    });

  try {
    const students = JSON.parse(
      run(['學生', '清單', '--company', 'TEST01', '--json']),
    );
    assert.equal(students.students.length, 1);
    assert.equal(students.students[0].student_no, 'STU-0001');

    const courses = JSON.parse(
      run(['課程', '清單', '--company', 'TEST01', '--json']),
    );
    assert.equal(courses.courses.length, 1);
    assert.equal(courses.courses[0].code, 'CRS-001');

    const enroll = JSON.parse(
      run([
        '報讀',
        '--company',
        'TEST01',
        '--student',
        'STU-0001',
        '--course',
        'CRS-001',
        '--class',
        'CLS-001',
        '--start',
        '2026-11-01',
        '--json',
      ]),
    );
    assert.equal(enroll.enrollment.net_fee_cents, 108_000);
    assert.equal(enroll.enrollment.enrollment_no, 'ENR-20261101-01');

    const billing = JSON.parse(
      run([
        '學費單',
        '產生',
        '--company',
        'TEST01',
        '--period',
        '2026-11',
        '--issue-date',
        '2026-11-01',
        '--due-date',
        '2026-11-07',
        '--json',
      ]),
    );
    assert.equal(billing.created.length, 1);
    assert.equal(billing.created[0].total_cents, 108_000);
    const invoiceNumber = billing.created[0].invoice_number as string;

    const list = JSON.parse(
      run(['學費單', '清單', '--company', 'TEST01', '--period', '2026-11', '--json']),
    );
    assert.equal(list.invoices.length, 1);
    assert.equal(list.invoices[0].invoice_number, invoiceNumber);

    const receipt = JSON.parse(
      run([
        '收據核對',
        '掃描',
        '--company',
        'TEST01',
        '--amount',
        '1080',
        '--payer',
        'Chan Tai Man',
        '--date',
        '2026-11-05',
        '--invoice',
        invoiceNumber,
        '--json',
      ]),
    );
    assert.equal(receipt.receipt.status, 'pending');
    const receiptId = receipt.receipt.id as string;

    const confirmed = JSON.parse(
      run([
        '收據核對',
        '確認',
        '--company',
        'TEST01',
        '--id',
        receiptId,
        '--json',
      ]),
    );
    assert.equal(confirmed.receipt.status, 'confirmed');
    assert.match(confirmed.paymentNumber, /^RCT-/);

    const paid = JSON.parse(
      run(['學費單', '睇', '--company', 'TEST01', '--ref', invoiceNumber, '--json']),
    );
    assert.equal(paid.tuitionInvoice.status, 'paid');

    const attendance = JSON.parse(
      run([
        '點名',
        '記錄',
        '--company',
        'TEST01',
        '--enrollment',
        'ENR-20261101-01',
        '--date',
        '2026-11-02',
        '--status',
        'present',
        '--json',
      ]),
    );
    assert.equal(attendance.attendance.status, 'present');

    const summary = JSON.parse(
      run(['點名', '統計', '--company', 'TEST01', '--student', 'STU-0001', '--json']),
    );
    assert.equal(summary.summary.present, 1);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
