/**
 * TAccount_J PDF HTML 模板（純函數，無 DB 依賴 → 可獨立 smoke test）
 * 字體：PingFang HK / Hiragino Sans GB / Arial Unicode MS
 */

export const PDF_FONT_STACK =
  '"PingFang HK","Hiragino Sans GB","Arial Unicode MS",sans-serif';

export function escapeHtml(value: unknown): string {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/** 格式化金額字串（支援負數；避免浮點誤差，輸入建議用 Decimal.toFixed(2)） */
export function formatMoney(value: string | number): string {
  let s: string;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return "0.00";
    s = value.toFixed(2);
  } else {
    s = String(value).trim() || "0";
  }
  const negative = s.startsWith("-");
  if (negative) s = s.slice(1);
  const [wholeRaw = "0", fracRaw = ""] = s.split(".");
  const whole = wholeRaw.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const frac = (fracRaw + "00").slice(0, 2);
  return `${negative ? "-" : ""}${whole}.${frac}`;
}

export function formatQty(value: string | number): string {
  const s = typeof value === "number" ? String(Number(value.toFixed(3))) : String(value);
  const n = Number(s);
  if (!Number.isFinite(n)) return escapeHtml(s);
  return String(Number(n.toFixed(3)));
}

export function formatDateDisplay(value: string | null | undefined): string {
  if (!value) return "-";
  return String(value).slice(0, 10);
}

export const TRADE_DOC_TITLES: Record<string, string> = {
  QUOTE: "報價單 · QUOTATION",
  INVOICE: "發票 · INVOICE",
  RECEIPT: "收據 · RECEIPT",
  STATEMENT: "月結對帳單 · STATEMENT",
};

export const TRADE_DOC_STATUS_LABELS: Record<string, string> = {
  DRAFT: "草稿 Draft",
  ISSUED: "已發出 Issued",
  ACCEPTED: "已接受 Accepted",
  PAID: "已付款 Paid",
  VOID: "已作廢 Void",
};

export type PdfPartyView = {
  name: string;
  brNumber?: string | null;
  address?: string | null;
  phone?: string | null;
  email?: string | null;
};

export type PdfCompanyView = {
  name: string;
  code: string;
  brNumber?: string | null;
  address?: string | null;
  phone?: string | null;
  email?: string | null;
};

export type TradeDocumentLineView = {
  description: string;
  qty: string;
  unit?: string | null;
  unitPrice: string;
  amount: string;
};

export type InstallmentView = {
  seq: number;
  dueDate: string;
  amount: string;
  paidAt?: string | null;
};

export type StatementRowView = {
  date: string;
  type: string;
  ref: string;
  description: string;
  debit: string;
  credit: string;
  balance: string;
};

export type StatementView = {
  period: string;
  monthStart: string;
  monthEnd: string;
  openingBalance: string;
  rows: StatementRowView[];
  totalInvoiced: string;
  totalReceived: string;
  closingBalance: string;
  aging: {
    current: string;
    d1_30: string;
    d31_60: string;
    d61_90: string;
    d90plus: string;
    total: string;
  };
  invoices: {
    docNo: string;
    issueDate: string;
    dueDate?: string | null;
    total: string;
    paid: string;
    balance: string;
  }[];
};

export type TradeDocumentPdfView = {
  docType: "QUOTE" | "INVOICE" | "RECEIPT" | "STATEMENT";
  docNo: string;
  status: string;
  issueDate: string;
  dueDate?: string | null;
  currency: string;
  party: PdfPartyView;
  company: PdfCompanyView;
  lines: TradeDocumentLineView[];
  subtotal: string;
  discount: string;
  total: string;
  notes?: string | null;
  terms?: string | null;
  installments?: InstallmentView[];
  statement?: StatementView | null;
  meta?: { label: string; value: string }[];
  generatedAt: string;
};

const BASE_CSS = `
  @page { size: A4; margin: 15mm 13mm 18mm 13mm; }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    color: #1f2933;
    font-family: ${PDF_FONT_STACK};
    font-size: 11pt;
    line-height: 1.45;
    -webkit-print-color-adjust: exact;
    print-color-adjust: exact;
  }
  .watermark {
    position: fixed; top: 40%; left: 4%; right: 4%;
    text-align: center; font-size: 84pt; font-weight: 800;
    letter-spacing: 6pt; color: #0f2f3f; opacity: 0.07;
    transform: rotate(-22deg); z-index: 0;
  }
  .content { position: relative; z-index: 1; }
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
  .doc-kind { font-size: 17pt; font-weight: 800; color: #0f2f3f; letter-spacing: 0.5pt; }
  .doc-number { margin-top: 2px; font-size: 12pt; font-weight: 700; }
  .doc-status {
    display: inline-block; margin-top: 4px; padding: 2px 8px; border-radius: 999px;
    background: #e8f1f5; color: #0f2f3f; font-size: 9pt; font-weight: 700;
  }
  .parties { display: flex; justify-content: space-between; gap: 22px; margin: 14px 0 4px; }
  .party-block { max-width: 55%; }
  .label, .section-title {
    font-size: 8.5pt; font-weight: 700; color: #6b7280;
    text-transform: uppercase; letter-spacing: 0.8pt; margin-bottom: 3px;
  }
  .party-name { font-size: 13pt; font-weight: 700; }
  .party-meta { margin-top: 2px; color: #52606d; font-size: 10pt; }
  .meta-table { border-collapse: collapse; min-width: 210px; }
  .meta-table th {
    text-align: left; font-weight: 500; color: #6b7280;
    padding: 2px 10px 2px 0; font-size: 10pt; white-space: nowrap;
  }
  .meta-table td { text-align: right; padding: 2px 0; font-size: 10pt; font-weight: 600; white-space: nowrap; }
  table.items, table.grid { width: 100%; border-collapse: collapse; margin-top: 12px; }
  table.items thead, table.grid thead { background: #0f2f3f; color: #fff; }
  table.items th, table.grid th {
    padding: 6px 6px; text-align: left; font-size: 9.5pt; font-weight: 600;
  }
  table.items td, table.grid td {
    padding: 5px 6px; border-bottom: 1px solid #e5e7eb; vertical-align: top; font-size: 10pt;
  }
  table.items tbody tr:nth-child(even), table.grid tbody tr:nth-child(even) { background: #f8fafc; }
  table.items tr, table.grid tr { page-break-inside: avoid; }
  .num { text-align: right; white-space: nowrap; }
  .totals { display: flex; justify-content: flex-end; margin-top: 8px; }
  .totals table { min-width: 250px; border-collapse: collapse; }
  .totals th { text-align: left; font-weight: 500; color: #52606d; padding: 3px 10px 3px 0; font-size: 10.5pt; }
  .totals td { text-align: right; padding: 3px 0; font-weight: 600; }
  .totals .total-row th, .totals .total-row td {
    border-top: 2px solid #0f2f3f; padding-top: 6px; font-size: 13pt; font-weight: 800; color: #0f2f3f;
  }
  .notes {
    margin-top: 14px; padding: 8px 10px; background: #f8fafc;
    border-left: 3px solid #0f2f3f; page-break-inside: avoid;
  }
  .prewrap { white-space: pre-wrap; font-size: 10pt; color: #3e4c59; }
  .section { margin-top: 14px; page-break-inside: avoid; }
  .section h3 { margin: 0 0 4px; font-size: 11.5pt; color: #0f2f3f; }
  .section .hint { color: #52606d; font-size: 9.5pt; margin-bottom: 4px; }
  .footer {
    margin-top: 22px; padding-top: 6px; border-top: 1px solid #e5e7eb;
    color: #9aa5b1; font-size: 8.5pt; text-align: center;
  }
  .kpis { display: flex; flex-wrap: wrap; gap: 8px; margin: 12px 0; }
  .kpi {
    flex: 1 1 140px; border: 1px solid #d9e2ec; border-radius: 8px;
    padding: 8px 10px; background: #f8fafc;
  }
  .kpi .k-label { font-size: 8.5pt; color: #6b7280; }
  .kpi .k-value { font-size: 14pt; font-weight: 800; color: #0f2f3f; margin-top: 2px; }
  .badge { display: inline-block; padding: 1px 6px; border-radius: 999px; background: #e8f1f5; font-size: 8.5pt; }
  .muted { color: #6b7280; }
  .right { text-align: right; }
  ul.plain { margin: 4px 0 0 16px; padding: 0; }
  ul.plain li { margin: 2px 0; }
`;

function companyContact(company: PdfCompanyView): string {
  return [
    company.brNumber ? `BR ${company.brNumber}` : null,
    company.address,
    company.phone,
    company.email,
  ]
    .filter(Boolean)
    .map((v) => escapeHtml(v))
    .join(" &nbsp;·&nbsp; ");
}

function partyContact(party: PdfPartyView): string {
  return [
    party.brNumber ? `BR ${party.brNumber}` : null,
    party.address,
    party.phone,
    party.email,
  ]
    .filter(Boolean)
    .map((v) => escapeHtml(v))
    .join("<br>");
}

function docHeaderHtml(input: {
  company: PdfCompanyView;
  kind: string;
  number: string;
  statusLabel?: string;
}): string {
  const initials = (input.company.code || "TC").slice(0, 2).toUpperCase();
  return `<header class="doc-header">
    <div class="company-block">
      <div class="logo">${escapeHtml(initials)}</div>
      <div>
        <div class="company-name">${escapeHtml(input.company.name)}</div>
        <div class="company-meta">${companyContact(input.company)}</div>
      </div>
    </div>
    <div class="doc-title">
      <div class="doc-kind">${escapeHtml(input.kind)}</div>
      <div class="doc-number">${escapeHtml(input.number)}</div>
      ${input.statusLabel ? `<div class="doc-status">${escapeHtml(input.statusLabel)}</div>` : ""}
    </div>
  </header>`;
}

function statementSectionHtml(s: StatementView): string {
  const rows = s.rows.length
    ? s.rows
        .map(
          (r) => `<tr>
            <td>${escapeHtml(r.date)}</td>
            <td>${escapeHtml(r.type)}</td>
            <td>${escapeHtml(r.ref)}</td>
            <td>${escapeHtml(r.description)}</td>
            <td class="num">${r.debit ? formatMoney(r.debit) : ""}</td>
            <td class="num">${r.credit ? formatMoney(r.credit) : ""}</td>
            <td class="num">${formatMoney(r.balance)}</td>
          </tr>`,
        )
        .join("")
    : `<tr><td colspan="7" class="muted">本期無交易 / No transactions in this period</td></tr>`;

  const invoices = s.invoices.length
    ? s.invoices
        .map(
          (i) => `<tr>
            <td>${escapeHtml(i.docNo)}</td>
            <td>${escapeHtml(i.issueDate)}</td>
            <td>${escapeHtml(formatDateDisplay(i.dueDate))}</td>
            <td class="num">${formatMoney(i.total)}</td>
            <td class="num">${formatMoney(i.paid)}</td>
            <td class="num">${formatMoney(i.balance)}</td>
          </tr>`,
        )
        .join("")
    : `<tr><td colspan="6" class="muted">無未收發票 / No outstanding invoices</td></tr>`;

  return `
  <div class="section">
    <h3>月結摘要 / Account summary（${escapeHtml(s.period)}）</h3>
    <table class="grid">
      <tbody>
        <tr><th style="width:45%">期初結欠 Opening balance（${escapeHtml(s.monthStart)}）</th><td class="num">${formatMoney(s.openingBalance)}</td></tr>
        <tr><th>本期發票 Invoiced</th><td class="num">${formatMoney(s.totalInvoiced)}</td></tr>
        <tr><th>本期收款 Received</th><td class="num">${formatMoney(s.totalReceived)}</td></tr>
        <tr><th>期末結欠 Closing balance（${escapeHtml(s.monthEnd)}）</th><td class="num"><strong>${formatMoney(s.closingBalance)}</strong></td></tr>
      </tbody>
    </table>
  </div>
  <div class="section">
    <h3>本期交易明細 / Transactions</h3>
    <table class="grid">
      <thead><tr>
        <th style="width:12%">日期 Date</th><th style="width:10%">類別</th><th style="width:13%">編號 Ref</th>
        <th>摘要 Description</th><th class="num" style="width:12%">借方 Dr</th>
        <th class="num" style="width:12%">貸方 Cr</th><th class="num" style="width:13%">結餘 Balance</th>
      </tr></thead>
      <tbody>${rows}</tbody>
    </table>
  </div>
  <div class="section">
    <h3>應收帳齡 / AR aging（截至 ${escapeHtml(s.monthEnd)}）</h3>
    <table class="grid">
      <thead><tr>
        <th class="num">未到期 Current</th><th class="num">1-30 日</th><th class="num">31-60 日</th>
        <th class="num">61-90 日</th><th class="num">90+ 日</th><th class="num">合計 Total</th>
      </tr></thead>
      <tbody><tr>
        <td class="num">${formatMoney(s.aging.current)}</td>
        <td class="num">${formatMoney(s.aging.d1_30)}</td>
        <td class="num">${formatMoney(s.aging.d31_60)}</td>
        <td class="num">${formatMoney(s.aging.d61_90)}</td>
        <td class="num">${formatMoney(s.aging.d90plus)}</td>
        <td class="num"><strong>${formatMoney(s.aging.total)}</strong></td>
      </tr></tbody>
    </table>
  </div>
  <div class="section">
    <h3>未收發票 / Outstanding invoices</h3>
    <table class="grid">
      <thead><tr>
        <th>發票號 Invoice</th><th>日期 Date</th><th>到期日 Due</th>
        <th class="num">總額 Total</th><th class="num">已付 Paid</th><th class="num">未付 Balance</th>
      </tr></thead>
      <tbody>${invoices}</tbody>
    </table>
  </div>`;
}

export function renderTradeDocumentHtml(view: TradeDocumentPdfView): string {
  const title = TRADE_DOC_TITLES[view.docType] ?? view.docType;
  const statusLabel = TRADE_DOC_STATUS_LABELS[view.status] ?? view.status;
  const watermark =
    view.status === "VOID" ? "VOID" : view.status === "PAID" ? "PAID" : null;

  const meta: { label: string; value: string }[] = [
    { label: "文件日期 Issue date", value: formatDateDisplay(view.issueDate) },
    ...(view.docType !== "STATEMENT" && view.dueDate
      ? [{ label: "到期日 Due date", value: formatDateDisplay(view.dueDate) }]
      : []),
    { label: "貨幣 Currency", value: view.currency },
    ...(view.meta ?? []),
  ];

  const itemsSection =
    view.docType !== "STATEMENT" && view.lines.length > 0
      ? `<table class="items">
      <thead><tr>
        <th style="width:6%">#</th>
        <th>項目 / Description</th>
        <th class="num" style="width:11%">數量 Qty</th>
        <th class="num" style="width:16%">單價 Unit price</th>
        <th class="num" style="width:16%">金額 Amount</th>
      </tr></thead>
      <tbody>
        ${view.lines
          .map(
            (line, index) => `<tr>
              <td>${index + 1}</td>
              <td class="prewrap">${escapeHtml(line.description)}</td>
              <td class="num">${formatQty(line.qty)}${line.unit ? ` ${escapeHtml(line.unit)}` : ""}</td>
              <td class="num">HK$ ${formatMoney(line.unitPrice)}</td>
              <td class="num">HK$ ${formatMoney(line.amount)}</td>
            </tr>`,
          )
          .join("")}
      </tbody>
    </table>`
      : "";

  const totalsSection =
    view.docType !== "STATEMENT"
      ? `<div class="totals"><table>
        <tr><th>小計 Subtotal</th><td class="num">HK$ ${formatMoney(view.subtotal)}</td></tr>
        ${
          Number(view.discount) !== 0
            ? `<tr><th>折扣 Discount</th><td class="num">- HK$ ${formatMoney(view.discount)}</td></tr>`
            : ""
        }
        <tr class="total-row"><th>${view.docType === "QUOTE" ? "報價總額 Quote total" : "總額 Total"}</th><td class="num">HK$ ${formatMoney(view.total)}</td></tr>
      </table></div>`
      : "";

  const installmentsSection =
    view.installments && view.installments.length > 0
      ? `<div class="section">
      <h3>分期付款 / Installment plan（${view.installments.length} 期）</h3>
      <table class="grid">
        <thead><tr>
          <th style="width:10%">期數 #</th><th>到期日 Due date</th>
          <th class="num">金額 Amount</th><th class="num" style="width:18%">狀態 Status</th>
        </tr></thead>
        <tbody>
          ${view.installments
            .map(
              (it) => `<tr>
                <td>${it.seq}</td>
                <td>${escapeHtml(formatDateDisplay(it.dueDate))}</td>
                <td class="num">HK$ ${formatMoney(it.amount)}</td>
                <td class="num">${it.paidAt ? `已付 ${escapeHtml(formatDateDisplay(it.paidAt))}` : "未付"}</td>
              </tr>`,
            )
            .join("")}
        </tbody>
      </table>
    </div>`
      : "";

  const statementSection =
    view.docType === "STATEMENT" && view.statement
      ? statementSectionHtml(view.statement)
      : "";

  const notes = view.notes
    ? `<section class="notes"><div class="section-title">備註 / Notes</div><div class="prewrap">${escapeHtml(view.notes)}</div></section>`
    : "";
  const terms = view.terms
    ? `<section class="notes"><div class="section-title">條款 / Terms</div><div class="prewrap">${escapeHtml(view.terms)}</div></section>`
    : "";

  return `<!doctype html>
<html lang="zh-Hant">
<head>
  <meta charset="utf-8">
  <title>${escapeHtml(title)} ${escapeHtml(view.docNo)}</title>
  <style>${BASE_CSS}</style>
</head>
<body>
  ${watermark ? `<div class="watermark">${escapeHtml(watermark)}</div>` : ""}
  <div class="content">
    ${docHeaderHtml({
      company: view.company,
      kind: title,
      number: view.docNo,
      statusLabel,
    })}
    <section class="parties">
      <div class="party-block">
        <div class="label">客戶 / Customer</div>
        <div class="party-name">${escapeHtml(view.party.name)}</div>
        <div class="party-meta">${partyContact(view.party)}</div>
      </div>
      <table class="meta-table"><tbody>
        ${meta
          .map(
            (row) =>
              `<tr><th>${escapeHtml(row.label)}</th><td>${escapeHtml(row.value)}</td></tr>`,
          )
          .join("")}
      </tbody></table>
    </section>
    ${itemsSection}
    ${totalsSection}
    ${installmentsSection}
    ${statementSection}
    ${notes}
    ${terms}
    <footer class="footer">
      TAccount_J · ${escapeHtml(title)} · ${escapeHtml(view.docNo)}
      &nbsp;·&nbsp; 產生時間 ${escapeHtml(view.generatedAt)}
    </footer>
  </div>
</body>
</html>`;
}

// ============================================================
// T0 報告 PDF 模板（營商智庫）
// ============================================================

export type ReportColumn = {
  key: string;
  label: string;
  align?: "left" | "right";
  width?: string;
};

export type ReportSection = {
  heading: string;
  description?: string;
  kpis?: { label: string; value: string }[];
  paragraphs?: string[];
  columns?: ReportColumn[];
  rows?: Record<string, string>[];
  totals?: Record<string, string>;
  bullets?: string[];
};

export type ReportView = {
  type: string;
  title: string;
  subtitle: string;
  period: string;
  company: PdfCompanyView;
  generatedAt: string;
  sections: ReportSection[];
  notes?: string[];
};

function reportSectionHtml(section: ReportSection): string {
  const kpis = section.kpis?.length
    ? `<div class="kpis">${section.kpis
        .map(
          (k) =>
            `<div class="kpi"><div class="k-label">${escapeHtml(k.label)}</div><div class="k-value">${escapeHtml(k.value)}</div></div>`,
        )
        .join("")}</div>`
    : "";

  const paragraphs = section.paragraphs?.length
    ? section.paragraphs
        .map((p) => `<div class="prewrap" style="margin:4px 0">${escapeHtml(p)}</div>`)
        .join("")
    : "";

  const table =
    section.columns && section.columns.length
      ? `<table class="grid">
      <thead><tr>${section.columns
        .map(
          (c) =>
            `<th${c.align === "right" ? ' class="num"' : ""}${c.width ? ` style="width:${escapeHtml(c.width)}"` : ""}>${escapeHtml(c.label)}</th>`,
        )
        .join("")}</tr></thead>
      <tbody>
        ${
          section.rows && section.rows.length
            ? section.rows
                .map(
                  (row) =>
                    `<tr>${section.columns!
                      .map(
                        (c) =>
                          `<td${c.align === "right" ? ' class="num"' : ""}>${escapeHtml(row[c.key] ?? "")}</td>`,
                      )
                      .join("")}</tr>`,
                )
                .join("")
            : `<tr><td colspan="${section.columns.length}" class="muted">無資料 / No data</td></tr>`
        }
      </tbody>
      ${
        section.totals
          ? `<tfoot><tr>${section.columns
              .map(
                (c, i) =>
                  `<th${c.align === "right" ? ' class="num"' : ""}>${
                    i === 0 ? escapeHtml(section.totals![c.key] ?? "合計 Total") : escapeHtml(section.totals![c.key] ?? "")
                  }</th>`,
              )
              .join("")}</tr></tfoot>`
          : ""
      }
    </table>`
      : "";

  const bullets = section.bullets?.length
    ? `<ul class="plain">${section.bullets.map((b) => `<li>${escapeHtml(b)}</li>`).join("")}</ul>`
    : "";

  return `<div class="section">
    <h3>${escapeHtml(section.heading)}</h3>
    ${section.description ? `<div class="hint">${escapeHtml(section.description)}</div>` : ""}
    ${kpis}
    ${paragraphs}
    ${table}
    ${bullets}
  </div>`;
}

export function renderReportHtml(view: ReportView): string {
  return `<!doctype html>
<html lang="zh-Hant">
<head>
  <meta charset="utf-8">
  <title>${escapeHtml(view.title)} ${escapeHtml(view.period)}</title>
  <style>${BASE_CSS}</style>
</head>
<body>
  <div class="content">
    ${docHeaderHtml({
      company: view.company,
      kind: view.title,
      number: `期間 ${view.period}`,
      statusLabel: view.subtitle,
    })}
    ${view.sections.map(reportSectionHtml).join("")}
    ${
      view.notes && view.notes.length
        ? `<section class="notes"><div class="section-title">備註 / Notes</div><ul class="plain">${view.notes
            .map((n) => `<li>${escapeHtml(n)}</li>`)
            .join("")}</ul></section>`
        : ""
    }
    <footer class="footer">
      TAccount_J · ${escapeHtml(view.title)} · ${escapeHtml(view.period)}
      &nbsp;·&nbsp; 產生時間 ${escapeHtml(view.generatedAt)}
    </footer>
  </div>
</body>
</html>`;
}
