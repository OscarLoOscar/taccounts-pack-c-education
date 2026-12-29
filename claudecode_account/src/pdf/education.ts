import path from 'node:path';
import type { Db } from '../db/connection.ts';
import type { CompanyRow } from '../repositories/platform-repo.ts';
import {
  describeClassSchedule,
  describeFeePlan,
  getClass,
  listClasses,
  listEnrollments,
  resolveClass,
  resolveStudent,
  type ClassDetail,
} from '../services/education.ts';
import {
  getTuitionInvoice,
  type TuitionInvoiceDetail,
} from '../services/tuition.ts';
import {
  buildParentStatement,
  type ParentStatement,
} from '../services/education-reminders.ts';
import { writeArtifact, type PdfArtifact, type PdfContext } from './documents.ts';
import { escapeHtml, formatMoney } from './html.ts';
import { renderStatementHtml } from './statements.ts';

function docHeader(
  title: string,
  subtitle: string,
  number: string,
  company: CompanyRow,
): string {
  const companyMeta = [
    company.br_number ? `BR ${company.br_number}` : null,
    company.address,
    company.phone,
    company.email,
  ]
    .filter(Boolean)
    .map((value) => escapeHtml(value))
    .join(' &nbsp;·&nbsp; ');
  return `<header class="doc-header">
    <div class="company-block">
      <div class="logo">${escapeHtml((company.code || 'EC').slice(0, 2).toUpperCase())}</div>
      <div>
        <div class="company-name">${escapeHtml(company.legal_name)}</div>
        <div class="company-meta">${companyMeta}</div>
      </div>
    </div>
    <div class="doc-title">
      <div class="doc-kind">${escapeHtml(title)}</div>
      <div class="doc-number">${escapeHtml(number)}</div>
      <div class="doc-status">${escapeHtml(subtitle)}</div>
    </div>
  </header>`;
}

function bankBlock(company: CompanyRow): string {
  const rows = [
    ['銀行', company.bank_name],
    ['戶名', company.bank_account_name],
    ['帳號', company.bank_account_number],
    ['FPS', company.fps_id],
  ].filter(([, value]) => Boolean(value));
  if (!rows.length) return '';
  return `<div class="section">
    <h3>收款資料 / Payment details</h3>
    <table class="grid">
      <tbody>${rows
        .map(
          ([label, value]) =>
            `<tr><td style="width:22%"><strong>${escapeHtml(label)}</strong></td><td>${escapeHtml(value)}</td></tr>`,
        )
        .join('')}</tbody>
    </table>
  </div>`;
}

function tuitionItems(tuition: TuitionInvoiceDetail): Array<{
  description: string;
  qty: number;
  unitPriceCents: number;
  amountCents: number;
}> {
  if (tuition.plan_type === 'per_lesson') {
    const qty = tuition.lessons_per_period ?? 1;
    return [
      {
        description: `${tuition.course_name}${tuition.class_name ? `（${tuition.class_name}）` : ''} 學費（${tuition.period}，${qty} 堂）`,
        qty,
        unitPriceCents: tuition.fee_cents,
        amountCents: tuition.subtotal_cents,
      },
    ];
  }
  return [
    {
      description: `${tuition.course_name}${tuition.class_name ? `（${tuition.class_name}）` : ''} 學費（${tuition.period}）`,
      qty: 1,
      unitPriceCents: tuition.subtotal_cents,
      amountCents: tuition.subtotal_cents,
    },
  ];
}

const BASE_CSS = `
  @page { size: A4; margin: 15mm 13mm 18mm 13mm; }
  * { box-sizing: border-box; }
  body {
    margin: 0; color: #1f2933;
    font-family: "PingFang HK","Hiragino Sans GB","Arial Unicode MS",sans-serif;
    font-size: 11pt; line-height: 1.45;
    -webkit-print-color-adjust: exact; print-color-adjust: exact;
  }
  .doc-header {
    display: flex; justify-content: space-between; align-items: flex-start;
    gap: 20px; padding-bottom: 10px; border-bottom: 2px solid #0f2f3f;
  }
  .company-block { display: flex; gap: 10px; align-items: flex-start; }
  .logo {
    width: 46px; height: 46px; border-radius: 10px; background: #0f2f3f;
    color: #fff; display: flex; align-items: center; justify-content: center;
    font-size: 16pt; font-weight: 700; flex: 0 0 auto;
  }
  .company-name { font-size: 17pt; font-weight: 700; line-height: 1.15; }
  .company-meta { margin-top: 3px; color: #52606d; font-size: 9.5pt; }
  .doc-title { text-align: right; min-width: 190px; }
  .doc-kind { font-size: 17pt; font-weight: 800; color: #0f2f3f; }
  .doc-number { margin-top: 2px; font-size: 12pt; font-weight: 700; }
  .doc-status {
    display: inline-block; margin-top: 4px; padding: 2px 8px; border-radius: 999px;
    background: #e8f1f5; color: #0f2f3f; font-size: 9pt; font-weight: 700;
  }
  .section { margin-top: 14px; page-break-inside: avoid; }
  .section h3 { margin: 0 0 4px; font-size: 11.5pt; color: #0f2f3f; }
  .parties { margin: 14px 0 4px; }
  .label { font-size: 8.5pt; font-weight: 700; color: #6b7280; text-transform: uppercase; letter-spacing: 0.8pt; margin-bottom: 3px; }
  .party-name { font-size: 13pt; font-weight: 700; }
  .party-meta { margin-top: 2px; color: #52606d; font-size: 10pt; }
  table.grid { width: 100%; border-collapse: collapse; margin-top: 6px; }
  table.grid thead { background: #0f2f3f; color: #fff; }
  table.grid th { padding: 6px; text-align: left; font-size: 9.5pt; font-weight: 600; }
  table.grid td { padding: 5px 6px; border-bottom: 1px solid #e5e7eb; font-size: 10pt; vertical-align: top; }
  table.grid tbody tr:nth-child(even) { background: #f8fafc; }
  .num { text-align: right; white-space: nowrap; }
  .muted { color: #6b7280; }
  .totals { display: flex; justify-content: flex-end; margin-top: 8px; }
  .totals table { min-width: 260px; border-collapse: collapse; }
  .totals th { text-align: left; font-weight: 500; color: #52606d; padding: 4px 10px 4px 0; }
  .totals td { text-align: right; padding: 4px 0; font-weight: 600; }
  .totals .total-row th, .totals .total-row td { border-top: 2px solid #0f2f3f; padding-top: 7px; font-size: 13pt; font-weight: 800; color: #0f2f3f; }
  .footer {
    margin-top: 22px; padding-top: 6px; border-top: 1px solid #e5e7eb;
    color: #9aa5b1; font-size: 8.5pt; text-align: center;
  }
`;

function tuitionHtml(tuition: TuitionInvoiceDetail, company: CompanyRow): string {
  const items = tuitionItems(tuition);
  const itemRows = items
    .map(
      (item) => `<tr>
        <td>${escapeHtml(item.description)}</td>
        <td class="num">${item.qty}</td>
        <td class="num">HK$ ${formatMoney(item.unitPriceCents)}</td>
        <td class="num">HK$ ${formatMoney(item.amountCents)}</td>
      </tr>`,
    )
    .join('');
  const planDescription = describeFeePlan({
    plan_type: tuition.plan_type,
    fee_cents: tuition.fee_cents,
    discount_type: tuition.discount_type,
    discount_value: tuition.discount_value,
    lessons_per_period: tuition.lessons_per_period,
    term_name: tuition.term_name,
  });
  const statusLabel =
    tuition.status === 'paid'
      ? '已付清 PAID'
      : tuition.status === 'partial'
        ? '部分付款 PARTIAL'
        : tuition.status === 'void'
          ? '已作廢 VOID'
          : '已發出 ISSUED';
  return `<!doctype html>
<html lang="zh-Hant">
<head>
  <meta charset="utf-8">
  <title>Tuition Invoice ${escapeHtml(tuition.invoice_number ?? tuition.id)}</title>
  <style>${BASE_CSS}</style>
</head>
<body>
  ${docHeader('學費單 · TUITION INVOICE', statusLabel, tuition.invoice_number ?? tuition.id, company)}
  <section class="parties">
    <div class="party-block">
      <div class="label">學生 / Student</div>
      <div class="party-name">${escapeHtml(tuition.student_name)} <span class="muted">（${escapeHtml(tuition.student_no)}）</span></div>
      <div class="party-meta">家長／付款人：${escapeHtml(tuition.guardian_name ?? tuition.party_name)}${tuition.guardian_whatsapp ? ` · ${escapeHtml(tuition.guardian_whatsapp)}` : ''}</div>
    </div>
  </section>
  <div class="section">
    <table class="grid">
      <tbody>
        <tr><td style="width:26%"><strong>課程 / Course</strong></td><td>${escapeHtml(tuition.course_name)}（${escapeHtml(tuition.course_code)}）${tuition.class_name ? ` · ${escapeHtml(tuition.class_name)}` : ''}</td></tr>
        <tr><td><strong>期別 / Period</strong></td><td>${escapeHtml(tuition.period)}</td></tr>
        <tr><td><strong>收費計劃 / Fee plan</strong></td><td>${escapeHtml(planDescription)}</td></tr>
        <tr><td><strong>發票日期 / Issue date</strong></td><td>${escapeHtml(tuition.issue_date)}</td></tr>
        <tr><td><strong>到期日 / Due date</strong></td><td>${escapeHtml(tuition.due_date ?? '-')}</td></tr>
      </tbody>
    </table>
  </div>
  <div class="section">
    <h3>收費明細 / Fee details</h3>
    <table class="grid">
      <thead><tr>
        <th>項目 Description</th><th class="num" style="width:10%">數量</th>
        <th class="num" style="width:20%">單價 Unit</th><th class="num" style="width:20%">金額 Amount</th>
      </tr></thead>
      <tbody>${itemRows}</tbody>
    </table>
    <div class="totals"><table>
      <tr><th>小計 / Subtotal</th><td>HK$ ${formatMoney(tuition.subtotal_cents)}</td></tr>
      ${tuition.discount_cents > 0 ? `<tr><th>折扣 / Discount</th><td>- HK$ ${formatMoney(tuition.discount_cents)}</td></tr>` : ''}
      <tr class="total-row"><th>應繳總額 / Amount due</th><td>HK$ ${formatMoney(tuition.total_cents)}</td></tr>
    </table></div>
  </div>
  ${tuition.balance_cents < tuition.total_cents && tuition.status !== 'void' ? `<div class="section"><h3>付款紀錄 / Payments</h3><table class="grid"><tbody><tr><td>已付 / Paid</td><td class="num">HK$ ${formatMoney(tuition.paid_cents)}</td></tr><tr><td>尚欠 / Balance</td><td class="num"><strong>HK$ ${formatMoney(tuition.balance_cents)}</strong></td></tr></tbody></table></div>` : ''}
  ${bankBlock(company)}
  <div class="section"><div class="muted">請於付款時註明學費單號 ${escapeHtml(tuition.invoice_number ?? '')}，並回覆入數紙。Please quote the invoice number with your payment.</div></div>
  <footer class="footer">政行助手 · 學費單 Tuition Invoice · ${escapeHtml(tuition.student_name)} · ${escapeHtml(tuition.period)}</footer>
</body>
</html>`;
}

export async function renderTuitionInvoicePdf(
  context: PdfContext,
  tuitionRef: string,
  outputPath?: string,
): Promise<PdfArtifact & { tuitionInvoice: TuitionInvoiceDetail }> {
  const tuition = getTuitionInvoice(context.db, tuitionRef);
  if (!tuition.invoice_id) {
    throw new Error('Tuition invoice has not been issued yet.');
  }
  const html = tuitionHtml(tuition, context.company);
  const artifact = await writeArtifact({
    context,
    docType: 'tuition_invoice_pdf',
    entityType: 'tuition_invoice',
    entityId: `${context.company.code}:${tuition.id}`,
    filenameBase: `${context.company.code}-tuition-${tuition.invoice_number ?? tuition.id}`,
    subdirectory: path.join('tuition', tuition.period),
    html,
    data: {
      type: 'tuition_invoice',
      company: context.company,
      tuitionInvoice: tuition,
    },
    outputPath,
  });
  return { ...artifact, tuitionInvoice: tuition };
}

function parentStatementExtraHtml(statement: ParentStatement): string {
  const tuitionRows = statement.tuitionInvoices.length
    ? statement.tuitionInvoices
        .map(
          (row) => `<tr>
            <td>${escapeHtml(row.period)}</td>
            <td>${escapeHtml(row.studentName)}</td>
            <td>${escapeHtml(row.courseName)}</td>
            <td>${escapeHtml(row.invoiceNumber ?? '-')}</td>
            <td>${escapeHtml(row.dueDate ?? '-')}</td>
            <td class="num">${formatMoney(row.totalCents)}</td>
            <td class="num">${formatMoney(row.paidCents)}</td>
            <td class="num">${formatMoney(row.balanceCents)}</td>
          </tr>`,
        )
        .join('')
    : `<tr><td colspan="8" class="muted">本期無學費單 / No tuition invoices in this period</td></tr>`;
  const studentRows = statement.students.length
    ? statement.students
        .map(
          (student) => `<tr>
            <td>${escapeHtml(student.studentName)}（${escapeHtml(student.studentNo)}）</td>
            <td>${escapeHtml(student.courses.join('、') || '-')}</td>
            <td class="num">${student.attendance.present}</td>
            <td class="num">${student.attendance.late}</td>
            <td class="num">${student.attendance.absent}</td>
            <td class="num">${student.attendance.leave}</td>
            <td class="num">${student.attendance.makeup}</td>
          </tr>`,
        )
        .join('')
    : `<tr><td colspan="7" class="muted">未有任何學生 / No students</td></tr>`;
  return `
  <div class="section">
    <h3>學費單明細 / Tuition invoices</h3>
    <table class="grid">
      <thead><tr>
        <th>期別 Period</th><th>學生 Student</th><th>課程 Course</th>
        <th>發票號 Invoice</th><th>到期日 Due</th>
        <th class="num">應繳 Total</th><th class="num">已付 Paid</th><th class="num">尚欠 Balance</th>
      </tr></thead>
      <tbody>${tuitionRows}</tbody>
    </table>
  </div>
  <div class="section">
    <h3>學生及點名紀錄 / Students &amp; attendance（${escapeHtml(statement.from)} ~ ${escapeHtml(statement.to)}）</h3>
    <table class="grid">
      <thead><tr>
        <th>學生 Student</th><th>課程 Courses</th>
        <th class="num">出席</th><th class="num">遲到</th><th class="num">缺席</th>
        <th class="num">請假</th><th class="num">補堂</th>
      </tr></thead>
      <tbody>${studentRows}</tbody>
    </table>
  </div>`;
}

export async function renderParentStatementPdf(
  context: PdfContext,
  input: { partyRef: string; month: string },
  outputPath?: string,
): Promise<PdfArtifact & { statement: ParentStatement }> {
  const statement = buildParentStatement(context.db, input);
  const baseHtml = renderStatementHtml(statement, context.company);
  const extra = parentStatementExtraHtml(statement);
  const html = baseHtml.replace(
    '<footer class="footer">',
    `${extra}\n  <footer class="footer">`,
  );
  const partyKey = statement.party.party_no ?? 'party';
  const artifact = await writeArtifact({
    context,
    docType: 'parent_statement_pdf',
    entityType: 'statement',
    entityId: `${context.company.code}:parent:${statement.party.id}:${statement.month}`,
    filenameBase: `${context.company.code}-parent-statement-${partyKey}-${statement.month}`,
    subdirectory: path.join('statements', statement.month),
    html,
    data: {
      type: 'parent_statement',
      company: context.company,
      ...statement,
    },
    outputPath,
  });
  return { ...artifact, statement };
}

export type TimetableEntry = {
  classId: string;
  classCode: string;
  className: string;
  courseName: string;
  tutorName: string | null;
  room: string | null;
  schedule: string;
  startDate: string | null;
  endDate: string | null;
  status: string;
};

export function buildTimetableEntries(
  db: Db,
  input: { classRef?: string; studentRef?: string },
): { title: string; entries: TimetableEntry[] } {
  let classes: ClassDetail[] = [];
  let title = '全部班別時間表 / All classes timetable';
  if (input.classRef) {
    classes = [resolveClass(db, input.classRef)];
    title = `${classes[0]!.name}（${classes[0]!.code}）時間表`;
  } else if (input.studentRef) {
    const student = resolveStudent(db, input.studentRef);
    const enrollments = listEnrollments(db, {
      studentRef: student.id,
      status: 'active',
    });
    const ids = new Set(
      enrollments
        .map((enrollment) => enrollment.class_id)
        .filter((id): id is string => Boolean(id)),
    );
    classes = [...ids].map((id) => getClass(db, id));
    title = `${student.name}（${student.student_no}）時間表`;
  } else {
    classes = listClasses(db, { status: 'active' });
  }
  const entries: TimetableEntry[] = classes.map((klass) => ({
    classId: klass.id,
    classCode: klass.code,
    className: klass.name,
    courseName: klass.course_name,
    tutorName: klass.tutor_name,
    room: klass.room,
    schedule: describeClassSchedule(klass.schedules),
    startDate: klass.start_date,
    endDate: klass.end_date,
    status: klass.status,
  }));
  entries.sort(
    (a, b) =>
      a.schedule.localeCompare(b.schedule) || a.classCode.localeCompare(b.classCode),
  );
  return { title, entries };
}

export function renderTimetableHtml(entries: TimetableEntry[], title: string, company: CompanyRow): string {
  const rows = entries.length
    ? entries
        .map(
          (entry) => `<tr>
            <td><strong>${escapeHtml(entry.classCode)}</strong></td>
            <td>${escapeHtml(entry.className)}</td>
            <td>${escapeHtml(entry.courseName)}</td>
            <td>${escapeHtml(entry.tutorName ?? '-')}</td>
            <td>${escapeHtml(entry.schedule)}</td>
            <td>${escapeHtml(entry.room ?? '-')}</td>
            <td>${escapeHtml(entry.startDate ?? '-')} ~ ${escapeHtml(entry.endDate ?? '-')}</td>
          </tr>`,
        )
        .join('')
    : `<tr><td colspan="7" class="muted">未有任何班別 / No classes</td></tr>`;
  return `<!doctype html>
<html lang="zh-Hant">
<head>
  <meta charset="utf-8">
  <title>${escapeHtml(title)}</title>
  <style>${BASE_CSS}</style>
</head>
<body>
  ${docHeader('時間表 · TIMETABLE', title, new Date().toISOString().slice(0, 10), company)}
  <div class="section">
    <table class="grid">
      <thead><tr>
        <th>班別 Code</th><th>班名 Class</th><th>課程 Course</th>
        <th>導師 Tutor</th><th>時間表 Schedule</th><th>地點 Room</th><th>日期範圍 Dates</th>
      </tr></thead>
      <tbody>${rows}</tbody>
    </table>
  </div>
  <footer class="footer">政行助手 · 時間表 Timetable · ${escapeHtml(title)}</footer>
</body>
</html>`;
}

export async function renderTimetablePdf(
  context: PdfContext,
  input: { classRef?: string; studentRef?: string },
  outputPath?: string,
): Promise<PdfArtifact & { title: string; entries: TimetableEntry[] }> {
  const { title, entries } = buildTimetableEntries(context.db, input);
  const html = renderTimetableHtml(entries, title, context.company);
  const artifact = await writeArtifact({
    context,
    docType: 'timetable_pdf',
    entityType: 'timetable',
    entityId: `${context.company.code}:timetable:${input.classRef ?? input.studentRef ?? 'all'}`,
    filenameBase: `${context.company.code}-timetable`,
    subdirectory: path.join('education', 'timetables'),
    html,
    data: {
      type: 'timetable',
      company: context.company,
      title,
      entries,
    },
    outputPath,
  });
  return { ...artifact, title, entries };
}
