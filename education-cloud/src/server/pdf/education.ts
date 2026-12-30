/**
 * Pack C — 教育 PDF 模板（純函數，無 DB 依賴 → 可獨立 smoke test）
 *  - 學費單 Tuition invoice
 *  - 家長月結對帳單 Parent statement
 *  - 班別時間表 Timetable
 */
import {
  escapeHtml,
  formatMoney,
  formatQty,
  PDF_FONT_STACK,
  type PdfCompanyView,
  type PdfPartyView,
} from "@/server/pdf/html";

const EDUCATION_CSS = `
  @page { size: A4; margin: 15mm 13mm 18mm 13mm; }
  * { box-sizing: border-box; }
  body {
    margin: 0; color: #1f2933;
    font-family: ${PDF_FONT_STACK};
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
  .prewrap { white-space: pre-wrap; }
  .totals { display: flex; justify-content: flex-end; margin-top: 8px; }
  .totals table { min-width: 260px; border-collapse: collapse; }
  .totals th { text-align: left; font-weight: 500; color: #52606d; padding: 4px 10px 4px 0; }
  .totals td { text-align: right; padding: 4px 0; font-weight: 600; }
  .totals .total-row th, .totals .total-row td { border-top: 2px solid #0f2f3f; padding-top: 7px; font-size: 13pt; font-weight: 800; color: #0f2f3f; }
  .notes {
    margin-top: 14px; padding: 10px 12px; background: #f8fafc;
    border-left: 3px solid #0f2f3f; page-break-inside: avoid;
  }
  .footer {
    margin-top: 22px; padding-top: 6px; border-top: 1px solid #e5e7eb;
    color: #9aa5b1; font-size: 8.5pt; text-align: center;
  }
`;

function docHeaderHtml(input: {
  company: PdfCompanyView;
  kind: string;
  number: string;
  statusLabel?: string | null;
}): string {
  const { company } = input;
  const companyMeta = [
    company.brNumber ? `BR ${company.brNumber}` : null,
    company.address,
    company.phone,
    company.email,
  ]
    .filter(Boolean)
    .map((value) => escapeHtml(value))
    .join(" &nbsp;·&nbsp; ");
  return `<header class="doc-header">
    <div class="company-block">
      <div class="logo">${escapeHtml((company.code || "EC").slice(0, 2).toUpperCase())}</div>
      <div>
        <div class="company-name">${escapeHtml(company.name)}</div>
        <div class="company-meta">${companyMeta}</div>
      </div>
    </div>
    <div class="doc-title">
      <div class="doc-kind">${escapeHtml(input.kind)}</div>
      <div class="doc-number">${escapeHtml(input.number)}</div>
      ${input.statusLabel ? `<div class="doc-status">${escapeHtml(input.statusLabel)}</div>` : ""}
    </div>
  </header>`;
}

// ---------- Tuition invoice ----------

export type TuitionInvoiceLineView = {
  description: string;
  qty: string | number;
  unitPrice: string | number;
  amount: string | number;
};

export type TuitionInvoiceView = {
  docNo: string;
  status: string;
  period: string;
  studentName: string;
  studentNo: string;
  guardianName?: string | null;
  guardianPhone?: string | null;
  courseName: string;
  className?: string | null;
  planDescription: string;
  issueDate: string;
  dueDate?: string | null;
  lines: TuitionInvoiceLineView[];
  subtotal: string | number;
  discount: string | number;
  total: string | number;
  notes?: string | null;
  party: PdfPartyView;
  company: PdfCompanyView;
  generatedAt: string;
};

export function renderTuitionInvoiceHtml(view: TuitionInvoiceView): string {
  const rows = view.lines
    .map(
      (line, index) => `<tr>
        <td>${index + 1}</td>
        <td class="prewrap">${escapeHtml(line.description)}</td>
        <td class="num">${escapeHtml(formatQty(line.qty))}</td>
        <td class="num">HK$ ${formatMoney(line.unitPrice)}</td>
        <td class="num">HK$ ${formatMoney(line.amount)}</td>
      </tr>`,
    )
    .join("");
  return `<!doctype html>
<html lang="zh-Hant">
<head>
  <meta charset="utf-8">
  <title>學費單 Tuition Invoice ${escapeHtml(view.docNo)}</title>
  <style>${EDUCATION_CSS}</style>
</head>
<body>
  ${docHeaderHtml({
    company: view.company,
    kind: "學費單 · TUITION INVOICE",
    number: view.docNo,
    statusLabel: view.status,
  })}
  <section class="parties">
    <div class="party-block">
      <div class="label">學生 / Student</div>
      <div class="party-name">${escapeHtml(view.studentName)} <span class="muted">（${escapeHtml(view.studentNo)}）</span></div>
      <div class="party-meta">家長／付款人：${escapeHtml(view.guardianName ?? view.party.name)}${view.guardianPhone ? ` · ${escapeHtml(view.guardianPhone)}` : ""}</div>
    </div>
  </section>
  <div class="section">
    <table class="grid">
      <tbody>
        <tr><td style="width:26%"><strong>課程 / Course</strong></td><td>${escapeHtml(view.courseName)}${view.className ? ` · ${escapeHtml(view.className)}` : ""}</td></tr>
        <tr><td><strong>期別 / Period</strong></td><td>${escapeHtml(view.period)}</td></tr>
        <tr><td><strong>收費計劃 / Fee plan</strong></td><td>${escapeHtml(view.planDescription)}</td></tr>
        <tr><td><strong>發票日期 / Issue date</strong></td><td>${escapeHtml(view.issueDate)}</td></tr>
        <tr><td><strong>到期日 / Due date</strong></td><td>${escapeHtml(view.dueDate ?? "-")}</td></tr>
      </tbody>
    </table>
  </div>
  <div class="section">
    <h3>收費明細 / Fee details</h3>
    <table class="grid">
      <thead><tr>
        <th style="width:6%">#</th><th>項目 Description</th>
        <th class="num" style="width:10%">數量</th>
        <th class="num" style="width:20%">單價 Unit</th>
        <th class="num" style="width:20%">金額 Amount</th>
      </tr></thead>
      <tbody>${rows}</tbody>
    </table>
    <div class="totals"><table>
      <tr><th>小計 Subtotal</th><td class="num">HK$ ${formatMoney(view.subtotal)}</td></tr>
      ${Number(view.discount) !== 0 ? `<tr><th>折扣 Discount</th><td class="num">- HK$ ${formatMoney(view.discount)}</td></tr>` : ""}
      <tr class="total-row"><th>應繳總額 Amount due</th><td class="num">HK$ ${formatMoney(view.total)}</td></tr>
    </table></div>
  </div>
  ${view.notes ? `<section class="notes"><div class="label">備註 / Notes</div><div class="prewrap">${escapeHtml(view.notes)}</div></section>` : ""}
  <footer class="footer">
    TAccount_J · 學費單 Tuition Invoice · ${escapeHtml(view.studentName)} · ${escapeHtml(view.period)}
    &nbsp;·&nbsp; 產生時間 ${escapeHtml(view.generatedAt)}
  </footer>
</body>
</html>`;
}

// ---------- Parent statement ----------

export type ParentStatementView = {
  period: string;
  party: PdfPartyView;
  company: PdfCompanyView;
  students: Array<{
    studentNo: string;
    studentName: string;
    courses: string[];
    present: number;
    absent: number;
    late: number;
    leave: number;
    makeup: number;
  }>;
  tuitionInvoices: Array<{
    docNo: string;
    period: string;
    studentName: string;
    courseName: string;
    issueDate: string;
    dueDate: string;
    total: string;
    status: string;
  }>;
  generatedAt: string;
};

export function renderParentStatementHtml(view: ParentStatementView): string {
  const studentRows = view.students.length
    ? view.students
        .map(
          (student) => `<tr>
            <td>${escapeHtml(student.studentName)}（${escapeHtml(student.studentNo)}）</td>
            <td>${escapeHtml(student.courses.join("、") || "-")}</td>
            <td class="num">${student.present}</td>
            <td class="num">${student.late}</td>
            <td class="num">${student.absent}</td>
            <td class="num">${student.leave}</td>
            <td class="num">${student.makeup}</td>
          </tr>`,
        )
        .join("")
    : `<tr><td colspan="7" class="muted">未有任何學生 / No students</td></tr>`;
  const invoiceRows = view.tuitionInvoices.length
    ? view.tuitionInvoices
        .map(
          (row) => `<tr>
            <td>${escapeHtml(row.period)}</td>
            <td>${escapeHtml(row.studentName)}</td>
            <td>${escapeHtml(row.courseName)}</td>
            <td>${escapeHtml(row.docNo)}</td>
            <td>${escapeHtml(row.dueDate)}</td>
            <td class="num">HK$ ${formatMoney(row.total)}</td>
            <td>${escapeHtml(row.status)}</td>
          </tr>`,
        )
        .join("")
    : `<tr><td colspan="7" class="muted">本期無學費單 / No tuition invoices</td></tr>`;
  return `<!doctype html>
<html lang="zh-Hant">
<head>
  <meta charset="utf-8">
  <title>家長月結對帳單 Parent Statement ${escapeHtml(view.period)}</title>
  <style>${EDUCATION_CSS}</style>
</head>
<body>
  ${docHeaderHtml({
    company: view.company,
    kind: "家長月結對帳單 · PARENT STATEMENT",
    number: view.period,
  })}
  <section class="parties">
    <div class="party-block">
      <div class="label">家長 / Parent</div>
      <div class="party-name">${escapeHtml(view.party.name)}</div>
      <div class="party-meta">${[view.party.phone, view.party.email].filter(Boolean).map((v) => escapeHtml(v)).join(" · ")}</div>
    </div>
  </section>
  <div class="section">
    <h3>學費單明細 / Tuition invoices</h3>
    <table class="grid">
      <thead><tr>
        <th>期別 Period</th><th>學生 Student</th><th>課程 Course</th>
        <th>發票號 Invoice</th><th>到期日 Due</th>
        <th class="num">應繳 Total</th><th>狀態 Status</th>
      </tr></thead>
      <tbody>${invoiceRows}</tbody>
    </table>
  </div>
  <div class="section">
    <h3>學生及點名紀錄 / Students &amp; attendance（${escapeHtml(view.period)}）</h3>
    <table class="grid">
      <thead><tr>
        <th>學生 Student</th><th>課程 Courses</th>
        <th class="num">出席</th><th class="num">遲到</th><th class="num">缺席</th>
        <th class="num">請假</th><th class="num">補堂</th>
      </tr></thead>
      <tbody>${studentRows}</tbody>
    </table>
  </div>
  <footer class="footer">
    TAccount_J · 家長月結對帳單 Parent Statement · ${escapeHtml(view.party.name)} · ${escapeHtml(view.period)}
    &nbsp;·&nbsp; 產生時間 ${escapeHtml(view.generatedAt)}
  </footer>
</body>
</html>`;
}

// ---------- Timetable ----------

export type TimetablePdfView = {
  title: string;
  company: PdfCompanyView;
  entries: Array<{
    classCode: string;
    className: string;
    courseName: string;
    tutorName?: string | null;
    room?: string | null;
    enrolled?: number;
    schedule: string;
    startDate?: string | null;
    endDate?: string | null;
  }>;
  generatedAt: string;
};

export function renderTimetableHtml(view: TimetablePdfView): string {
  const rows = view.entries.length
    ? view.entries
        .map(
          (entry) => `<tr>
            <td><strong>${escapeHtml(entry.classCode)}</strong></td>
            <td>${escapeHtml(entry.className)}</td>
            <td>${escapeHtml(entry.courseName)}</td>
            <td>${escapeHtml(entry.tutorName ?? "-")}</td>
            <td>${escapeHtml(entry.schedule)}</td>
            <td>${escapeHtml(entry.room ?? "-")}</td>
            <td class="num">${entry.enrolled ?? 0}</td>
          </tr>`,
        )
        .join("")
    : `<tr><td colspan="7" class="muted">未有任何班別 / No classes</td></tr>`;
  return `<!doctype html>
<html lang="zh-Hant">
<head>
  <meta charset="utf-8">
  <title>${escapeHtml(view.title)}</title>
  <style>${EDUCATION_CSS}</style>
</head>
<body>
  ${docHeaderHtml({
    company: view.company,
    kind: "時間表 · TIMETABLE",
    number: view.title,
  })}
  <div class="section">
    <table class="grid">
      <thead><tr>
        <th>班別 Code</th><th>班名 Class</th><th>課程 Course</th>
        <th>導師 Tutor</th><th>時間表 Schedule</th><th>地點 Room</th>
        <th class="num">人數</th>
      </tr></thead>
      <tbody>${rows}</tbody>
    </table>
  </div>
  <footer class="footer">
    TAccount_J · 時間表 Timetable · ${escapeHtml(view.title)}
    &nbsp;·&nbsp; 產生時間 ${escapeHtml(view.generatedAt)}
  </footer>
</body>
</html>`;
}

// ---------- Month-grid timetable（月曆時間表） ----------

const MONTH_TIMETABLE_CSS = `
  @page { size: A4 landscape; margin: 9mm 9mm 11mm 9mm; }
  body { font-size: 9pt; }
  .month-summary {
    display: flex; flex-wrap: wrap; gap: 8px 16px; margin-top: 10px;
    padding: 7px 10px; background: #f1f5f9; border-radius: 6px; font-size: 9.5pt;
  }
  .month-summary strong { color: #0f2f3f; }
  table.month-grid { width: 100%; border-collapse: collapse; table-layout: fixed; margin-top: 10px; }
  table.month-grid th.weekday {
    padding: 5px 4px; background: #0f2f3f; color: #fff; font-size: 9pt;
    font-weight: 700; border: 1px solid #0f2f3f; text-align: center;
  }
  table.month-grid th.weekday.weekend { background: #334e5c; border-color: #334e5c; }
  table.month-grid tr.month-row { page-break-inside: avoid; }
  table.month-grid td.day-cell {
    border: 1px solid #cbd5e1; vertical-align: top; padding: 3px 4px 4px;
    height: 92px; width: 14.28%; background: #fff;
  }
  table.month-grid td.day-cell.empty { background: #f8fafc; }
  table.month-grid td.day-cell.sunday { background: #fbfbfd; }
  .day-head { display: flex; align-items: baseline; gap: 4px; border-bottom: 1px solid #e2e8f0; padding-bottom: 2px; margin-bottom: 3px; }
  .day-num { font-size: 10pt; font-weight: 800; color: #0f2f3f; }
  .day-wd { font-size: 7pt; color: #64748b; }
  .lesson {
    margin-top: 3px; padding: 2px 3px; border-left: 2.5px solid #0f2f3f;
    background: #f8fafc; border-radius: 2px; font-size: 7.2pt; line-height: 1.3;
  }
  .lesson.exception { border-left-color: #b45309; background: #fffbeb; }
  .lesson.extra { border-left-color: #047857; background: #ecfdf5; }
  .lesson-time { font-weight: 700; color: #0f2f3f; }
  .lesson-course { font-weight: 600; color: #1f2933; }
  .lesson-meta { color: #52606d; }
  .lesson-tag { display: inline-block; margin-left: 3px; padding: 0 3px; border-radius: 3px; background: #e2e8f0; color: #475569; font-size: 6.5pt; }
  .month-empty { margin-top: 14px; padding: 16px; text-align: center; color: #64748b; border: 1px dashed #cbd5e1; border-radius: 6px; }
`;

const WEEKDAY_HEADERS = ["星期一", "星期二", "星期三", "星期四", "星期五", "星期六", "星期日"];
const WEEKDAY_SHORT = ["日", "一", "二", "三", "四", "五", "六"];

export type TimetableMonthLesson = {
  startTime: string;
  endTime: string;
  classCode: string;
  className: string;
  courseName: string;
  tutorName?: string | null;
  room?: string | null;
  kind: "schedule" | "exception" | "extra";
  note?: string | null;
};

export type TimetableMonthCell = {
  /** YYYY-MM-DD */
  date: string;
  weekday: number;
  lessons: TimetableMonthLesson[];
};

export type TimetableMonthPdfView = {
  title: string;
  /** YYYY-MM */
  month: string;
  company: PdfCompanyView;
  /** 例如「班別：P4 English A（CLS-001）」；null = 全部班別 */
  filterLabel?: string | null;
  /** 星期一至日排列；空格用 null；長度為 7 的倍數 */
  cells: Array<TimetableMonthCell | null>;
  totalLessons: number;
  activeDays: number;
  generatedAt: string;
};

function renderMonthCell(cell: TimetableMonthCell | null): string {
  if (!cell) return `<td class="day-cell empty"></td>`;
  const [, m, d] = cell.date.split("-");
  const monthNum = Number(m);
  const dayNum = Number(d);
  const isSunday = cell.weekday === 0;
  const lessons = cell.lessons.length
    ? cell.lessons
        .map((lesson) => {
          const kindClass = lesson.kind === "schedule" ? "" : ` ${lesson.kind}`;
          const tag =
            lesson.kind === "exception"
              ? `<span class="lesson-tag">調堂</span>`
              : lesson.kind === "extra"
                ? `<span class="lesson-tag">加堂</span>`
                : "";
          const metas = [
            `班別：${escapeHtml(lesson.className)}（${escapeHtml(lesson.classCode)}）`,
            lesson.tutorName ? `導師：${escapeHtml(lesson.tutorName)}` : null,
            lesson.room ? `房：${escapeHtml(lesson.room)}` : null,
          ].filter(Boolean) as string[];
          return `<div class="lesson${kindClass}">
            <div class="lesson-time">⏰ ${escapeHtml(lesson.startTime)}–${escapeHtml(lesson.endTime)}${tag}</div>
            <div class="lesson-course">${escapeHtml(lesson.courseName)}</div>
            <div class="lesson-meta">${metas.join(" · ")}</div>
            ${lesson.note ? `<div class="lesson-meta">📝 ${escapeHtml(lesson.note)}</div>` : ""}
          </div>`;
        })
        .join("")
    : "";
  return `<td class="day-cell${isSunday ? " sunday" : ""}">
    <div class="day-head">
      <span class="day-num">${monthNum}月${dayNum}日</span>
      <span class="day-wd">星期${WEEKDAY_SHORT[cell.weekday] ?? ""}</span>
    </div>
    ${lessons}
  </td>`;
}

export function renderTimetableMonthHtml(view: TimetableMonthPdfView): string {
  const rows: string[] = [];
  const safeCells = view.cells.length ? view.cells : [];
  // 補齊至 7 的倍數
  const padded = [...safeCells];
  while (padded.length % 7 !== 0) padded.push(null);
  for (let i = 0; i < padded.length; i += 7) {
    const week = padded.slice(i, i + 7);
    rows.push(
      `<tr class="month-row">${week.map((cell) => renderMonthCell(cell)).join("")}</tr>`,
    );
  }
  const headerCells = WEEKDAY_HEADERS.map(
    (label, index) =>
      `<th class="weekday${index >= 5 ? " weekend" : ""}">${label}</th>`,
  ).join("");
  const [year, month] = view.month.split("-");
  const headerRight = view.filterLabel
    ? `月份：${escapeHtml(view.month)} · ${escapeHtml(view.filterLabel)}`
    : `月份：${escapeHtml(view.month)}`;
  return `<!doctype html>
<html lang="zh-Hant">
<head>
  <meta charset="utf-8">
  <title>${escapeHtml(view.title)}</title>
  <style>${EDUCATION_CSS}${MONTH_TIMETABLE_CSS}</style>
</head>
<body>
  ${docHeaderHtml({
    company: view.company,
    kind: "月曆時間表 · MONTH TIMETABLE",
    number: `${year} 年 ${Number(month)} 月`,
  })}
  <div class="month-summary">
    <span><strong>中心：</strong>${escapeHtml(view.company.name)}</span>
    <span><strong>${headerRight}</strong></span>
    ${view.filterLabel ? "" : `<span><strong>範圍：</strong>全部班別</span>`}
    <span><strong>本月堂數：</strong>${view.totalLessons} 堂</span>
    <span><strong>上課日數：</strong>${view.activeDays} 日</span>
  </div>
  ${
    rows.length
      ? `<table class="month-grid">
          <thead><tr>${headerCells}</tr></thead>
          <tbody>${rows.join("")}</tbody>
        </table>`
      : `<div class="month-empty">本月未有堂（No lessons in this month）</div>`
  }
  <footer class="footer">
    TAccount_J · 月曆時間表 Month Timetable · ${escapeHtml(view.title)} · ${escapeHtml(view.month)}
    &nbsp;·&nbsp; 產生時間 ${escapeHtml(view.generatedAt)}
  </footer>
</body>
</html>`;
}
