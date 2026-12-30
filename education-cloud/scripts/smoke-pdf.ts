/**
 * PDF 模板 smoke test（唔需要 Postgres）：
 *   npx tsx scripts/smoke-pdf.ts
 *
 * 驗證所有貿易文件模板（QUOTE / INVOICE / RECEIPT / STATEMENT）及 7 款 T0 報告模板：
 *  - HTML 可渲染成 PDF
 *  - 輸出以 "%PDF-" 開頭
 *  - sha256 為 64 位 hex 且與檔案內容一致
 */
import { createHash } from "node:crypto";
import { renderTradeDocumentHtml, renderReportHtml } from "../src/server/pdf/html";
import {
  buildAdSpendView,
  buildAssetClassificationView,
  buildAutomationEfficiencyView,
  buildCompanyWorkflowView,
  buildCostReductionView,
  buildJournalLogicView,
  buildProfitabilityView,
} from "../src/server/pdf/report-templates";
import {
  renderParentStatementHtml,
  renderTimetableHtml,
  renderTimetableMonthHtml,
  renderTuitionInvoiceHtml,
} from "../src/server/pdf/education";
import { renderHtmlToPdf, closePdfRenderer } from "../src/server/pdf/render";

const company = {
  name: "易系統有限公司 ECST Limited",
  code: "ECST",
  brNumber: "12345678",
  address: "香港九龍旺角測試道 1 號",
  phone: "+852 2123 4567",
  email: "hello@ecst.example",
};

const party = {
  name: "示範客戶有限公司",
  brNumber: "87654321",
  address: "香港中環皇后大道中 1 號",
  phone: "+852 9876 5432",
  email: "ap@client.example",
};

const generatedAt = "2026-12-29 10:00:00 UTC";

const cases: { name: string; html: string }[] = [];

// ---- Trade documents ----
cases.push({
  name: "QUOTE",
  html: renderTradeDocumentHtml({
    docType: "QUOTE",
    docNo: "Q-2026-0001",
    status: "ISSUED",
    issueDate: "2026-12-01",
    dueDate: "2026-12-31",
    currency: "HKD",
    party,
    company,
    lines: [
      { description: "AI 文件識別系統 顧問服務", qty: "1.000", unit: "式", unitPrice: "12000.00", amount: "12000.00" },
      { description: "WhatsApp 整合開發", qty: "10.000", unit: "小時", unitPrice: "800.00", amount: "8000.00" },
    ],
    subtotal: "20000.00",
    discount: "1000.00",
    total: "19000.00",
    notes: "報價有效期 30 日。",
    terms: "付款條款：分期付款，每期 30 日。",
    installments: [
      { seq: 1, dueDate: "2026-12-01", amount: "6333.33", paidAt: null },
      { seq: 2, dueDate: "2027-01-01", amount: "6333.33", paidAt: null },
      { seq: 3, dueDate: "2027-02-01", amount: "6333.34", paidAt: null },
    ],
    generatedAt,
  }),
});

cases.push({
  name: "INVOICE",
  html: renderTradeDocumentHtml({
    docType: "INVOICE",
    docNo: "INV-2026-0001",
    status: "ISSUED",
    issueDate: "2026-12-05",
    dueDate: "2027-01-04",
    currency: "HKD",
    party,
    company,
    lines: [
      { description: "ERP 系統月費", qty: "1.000", unit: "月", unitPrice: "3800.00", amount: "3800.00" },
    ],
    subtotal: "3800.00",
    discount: "0.00",
    total: "3800.00",
    notes: "請於付款時註明發票號碼。",
    generatedAt,
  }),
});

cases.push({
  name: "RECEIPT",
  html: renderTradeDocumentHtml({
    docType: "RECEIPT",
    docNo: "RCT-2026-0001",
    status: "ISSUED",
    issueDate: "2026-12-10",
    dueDate: null,
    currency: "HKD",
    party,
    company,
    lines: [
      { description: "收款（沖銷 INV-2026-0001）", qty: "1.000", unit: null, unitPrice: "3800.00", amount: "3800.00" },
    ],
    subtotal: "3800.00",
    discount: "0.00",
    total: "3800.00",
    notes: "銀行轉帳 FPS-12345",
    generatedAt,
  }),
});

cases.push({
  name: "STATEMENT",
  html: renderTradeDocumentHtml({
    docType: "STATEMENT",
    docNo: "ST-2026-12-0001",
    status: "ISSUED",
    issueDate: "2026-12-31",
    dueDate: null,
    currency: "HKD",
    party,
    company,
    lines: [],
    subtotal: "0.00",
    discount: "0.00",
    total: "0.00",
    statement: {
      period: "2026-12",
      monthStart: "2026-12-01",
      monthEnd: "2026-12-31",
      openingBalance: "5000.00",
      rows: [
        {
          date: "2026-12-05",
          type: "發票 Invoice",
          ref: "INV-2026-0001",
          description: "ERP 系統月費",
          debit: "3800.00",
          credit: "",
          balance: "8800.00",
        },
        {
          date: "2026-12-10",
          type: "收款 Receipt",
          ref: "RCT-2026-0001",
          description: "銀行轉帳",
          debit: "",
          credit: "3800.00",
          balance: "5000.00",
        },
      ],
      totalInvoiced: "3800.00",
      totalReceived: "3800.00",
      closingBalance: "5000.00",
      aging: {
        current: "2000.00",
        d1_30: "1000.00",
        d31_60: "1000.00",
        d61_90: "500.00",
        d90plus: "500.00",
        total: "5000.00",
      },
      invoices: [
        {
          docNo: "INV-2026-0001",
          issueDate: "2026-12-05",
          dueDate: "2027-01-04",
          total: "3800.00",
          paid: "0.00",
          balance: "3800.00",
        },
      ],
    },
    generatedAt,
  }),
});

// ---- T0 reports ----
const journalView = buildJournalLogicView({
  company,
  period: "2026-12",
  generatedAt,
  entries: [
    {
      entryNo: 1,
      entryDate: "2026-12-05",
      description: "發票 INV-2026-0001",
      lines: [
        { accountCode: "1120", accountName: "應收帳款", debit: "3800.00", credit: "0.00" },
        { accountCode: "4101", accountName: "銷貨收入", debit: "0.00", credit: "3800.00" },
      ],
    },
    {
      entryNo: 2,
      entryDate: "2026-12-10",
      description: "收據 RCT-2026-0001",
      lines: [
        { accountCode: "1102", accountName: "銀行存款", debit: "3800.00", credit: "0.00" },
        { accountCode: "1120", accountName: "應收帳款", debit: "0.00", credit: "3800.00" },
      ],
    },
  ],
  trialBalance: {
    rows: [
      { code: "1102", name: "銀行存款", debit: "3800.00", credit: "0.00" },
      { code: "1120", name: "應收帳款", debit: "0.00", credit: "0.00" },
      { code: "4101", name: "銷貨收入", debit: "0.00", credit: "3800.00" },
    ],
    totalDebit: "3800.00",
    totalCredit: "3800.00",
    balanced: true,
  },
});
cases.push({ name: "report:journal-logic", html: renderReportHtml(journalView) });

cases.push({
  name: "report:asset-classification",
  html: renderReportHtml(
    buildAssetClassificationView({
      company,
      period: "2026-12",
      generatedAt,
      assets: [
        { code: "1102", name: "銀行存款", balance: "120000.00" },
        { code: "1201", name: "設備", balance: "50000.00" },
        { code: "1202", name: "累計折舊", balance: "-10000.00" },
        { code: "1801", name: "無形資產", balance: "30000.00" },
      ],
    }),
  ),
});

cases.push({
  name: "report:ad-spend",
  html: renderReportHtml(
    buildAdSpendView({
      company,
      period: "2026-12",
      generatedAt,
      account: { code: "6202", name: "廣告費" },
      adSpend: "8500.00",
      revenue: "120000.00",
      previousSpend: "5000.00",
      entries: [
        { entryNo: 5, entryDate: "2026-12-03", description: "FB 廣告", amount: "5000.00" },
        { entryNo: 8, entryDate: "2026-12-18", description: "IG 廣告", amount: "3500.00" },
      ],
    }),
  ),
});

cases.push({
  name: "report:cost-reduction",
  html: renderReportHtml(
    buildCostReductionView({
      company,
      period: "2026-12",
      generatedAt,
      rows: [
        { code: "6101", name: "薪資費用", current: "50000.00", previous: "48000.00" },
        { code: "6102", name: "租金費用", current: "15000.00", previous: "15000.00" },
        { code: "6202", name: "廣告費", current: "8500.00", previous: "5000.00" },
      ],
    }),
  ),
});

cases.push({
  name: "report:profitability",
  html: renderReportHtml(
    buildProfitabilityView({
      company,
      period: "2026-12",
      generatedAt,
      rows: [
        { code: "4101", name: "銷貨收入", revenue: "100000.00" },
        { code: "4201", name: "服務收入", revenue: "20000.00" },
      ],
      cogsRows: [{ code: "5101", name: "銷貨成本", amount: "36000.00" }],
    }),
  ),
});

cases.push({
  name: "report:automation-efficiency",
  html: renderReportHtml(
    buildAutomationEfficiencyView({
      company,
      period: "2026-12",
      generatedAt,
      stats: {
        journalEntries: 12,
        postedEntries: 11,
        voidEntries: 1,
        integrationDocuments: 4,
        tradeDocuments: 9,
        tradeDocumentPdfs: 8,
        reportPdfs: 1,
        auditEvents: 30,
        activeUsers: 3,
      },
    }),
  ),
});

cases.push({
  name: "report:company-workflow",
  html: renderReportHtml(
    buildCompanyWorkflowView({
      company,
      period: "2026-12",
      generatedAt,
      users: [
        { name: "陳大文", email: "admin@ecst.example", role: "OWNER", isFrozen: false },
        { name: "李小明", email: "acc@ecst.example", role: "ACCOUNTANT", isFrozen: false },
      ],
      locks: [{ period: "2026-11", note: "月結", lockedAt: "2026-12-01T00:00:00.000Z" }],
      approvals: { pending: 1, approved: 2, rejected: 0 },
      auditByAction: [
        { action: "TRADE_DOC_ISSUE", count: 6 },
        { action: "JOURNAL_POST", count: 4 },
      ],
      recentAudit: [
        {
          createdAt: "2026-12-10T08:00:00.000Z",
          action: "TRADE_DOC_ISSUE",
          entity: "TradeDocument",
          userName: "陳大文",
        },
      ],
    }),
  ),
});

// ---- Pack C: 教育／課程管理 ----
cases.push({
  name: "EDU:tuition-invoice",
  html: renderTuitionInvoiceHtml({
    docNo: "INV-20261201-001-01",
    status: "ISSUED",
    period: "2026-12",
    studentName: "陳小明",
    studentNo: "STU-0001",
    guardianName: "陳大文",
    guardianPhone: "+852 9876 5432",
    courseName: "English Grammar",
    className: "P4 English A",
    planDescription: "每月 HK$1,200.00 · 折扣 10%",
    issueDate: "2026-12-01",
    dueDate: "2026-12-07",
    lines: [
      {
        description: "English Grammar · P4 English A 學費（2026-12 月費）",
        qty: 1,
        unitPrice: "1200.00",
        amount: "1200.00",
      },
    ],
    subtotal: "1200.00",
    discount: "120.00",
    total: "1080.00",
    notes: "請於付款時註明發票號碼。",
    party,
    company,
    generatedAt,
  }),
});

cases.push({
  name: "EDU:parent-statement",
  html: renderParentStatementHtml({
    period: "2026-12",
    party: { ...party, name: "陳大文" },
    company,
    students: [
      {
        studentNo: "STU-0001",
        studentName: "陳小明",
        courses: ["English Grammar", "Piano Beginner"],
        present: 7,
        absent: 1,
        late: 0,
        leave: 1,
        makeup: 1,
      },
    ],
    tuitionInvoices: [
      {
        docNo: "INV-20261201-001-01",
        period: "2026-12",
        studentName: "陳小明",
        courseName: "English Grammar",
        issueDate: "2026-12-01",
        dueDate: "2026-12-07",
        total: "1080.00",
        status: "ISSUED",
      },
    ],
    generatedAt,
  }),
});

cases.push({
  name: "EDU:timetable",
  html: renderTimetableHtml({
    title: "P4 English A 時間表",
    company,
    entries: [
      {
        classCode: "CLS-001",
        className: "P4 English A",
        courseName: "English Grammar",
        tutorName: "Miss Wong",
        room: "Room 1",
        enrolled: 8,
        schedule: "星期一 16:00-17:00；星期三 16:00-17:00",
        startDate: "2026-09-01",
        endDate: "2027-06-30",
      },
    ],
    generatedAt,
  }),
});

cases.push({
  name: "EDU:timetable-month",
  html: renderTimetableMonthHtml({
    title: "ABC 教育中心 月曆時間表 2026-12",
    month: "2026-12",
    company,
    filterLabel: null,
    cells: [
      null,
      {
        date: "2026-12-01",
        weekday: 2,
        lessons: [
          {
            startTime: "16:00",
            endTime: "17:00",
            classCode: "CLS-001",
            className: "小學數學 P4 A 班",
            courseName: "小學數學補習班",
            tutorName: "陳老師",
            room: "Room 1",
            kind: "schedule",
            note: null,
          },
        ],
      },
      {
        date: "2026-12-02",
        weekday: 3,
        lessons: [
          {
            startTime: "16:00",
            endTime: "17:00",
            classCode: "CLS-002",
            className: "英文拼音 P2 A 班",
            courseName: "英文拼音班",
            tutorName: "黃老師",
            room: "Room 2",
            kind: "exception",
            note: "由 12 月 1 日調堂",
          },
          {
            startTime: "18:00",
            endTime: "19:00",
            classCode: "CLS-003",
            className: "中文寫作 P5 A 班",
            courseName: "中文寫作班",
            tutorName: "李老師",
            room: "Room 3",
            kind: "extra",
            note: "單日落堂",
          },
        ],
      },
      { date: "2026-12-03", weekday: 4, lessons: [] },
      { date: "2026-12-04", weekday: 5, lessons: [] },
      { date: "2026-12-05", weekday: 6, lessons: [] },
      { date: "2026-12-06", weekday: 0, lessons: [] },
    ],
    totalLessons: 3,
    activeDays: 2,
    generatedAt,
  }),
});

cases.push({
  name: "EDU:timetable-month-class",
  html: renderTimetableMonthHtml({
    title: "小學數學 P4 A 班 月曆時間表 2026-12",
    month: "2026-12",
    company,
    filterLabel: "班別：小學數學 P4 A 班（CLS-001）",
    cells: [
      null,
      {
        date: "2026-12-08",
        weekday: 2,
        lessons: [
          {
            startTime: "16:00",
            endTime: "17:00",
            classCode: "CLS-001",
            className: "小學數學 P4 A 班",
            courseName: "小學數學補習班",
            tutorName: "陳老師",
            room: "Room 1",
            kind: "schedule",
            note: null,
          },
        ],
      },
      null,
      null,
      null,
      null,
      null,
    ],
    totalLessons: 1,
    activeDays: 1,
    generatedAt,
  }),
});

async function main(): Promise<void> {
  let failed = 0;
  for (const item of cases) {
    try {
      const buffer = await renderHtmlToPdf(item.html);
      const head = buffer.subarray(0, 5).toString("utf8");
      const sha256 = createHash("sha256").update(buffer).digest("hex");
      const ok =
        head === "%PDF-" && /^[0-9a-f]{64}$/.test(sha256) && buffer.length > 1000;
      console.log(
        `${ok ? "PASS" : "FAIL"}  ${item.name.padEnd(32)} ${String(buffer.length).padStart(7)} bytes  sha256=${sha256.slice(0, 16)}…`,
      );
      if (!ok) failed += 1;
    } catch (e) {
      failed += 1;
      console.error(`FAIL  ${item.name}:`, e);
    }
  }

  await closePdfRenderer();
  if (failed > 0) {
    console.error(`\n${failed} template(s) failed`);
    process.exit(1);
  }
  console.log(`\nAll ${cases.length} PDF templates OK`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
