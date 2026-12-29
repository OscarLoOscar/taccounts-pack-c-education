import path from 'node:path';
import type { CompanyRow } from '../repositories/platform-repo.ts';
import {
  buildCustomerStatement,
  type CustomerStatement,
} from '../services/statements.ts';
import { writeArtifact, type PdfArtifact, type PdfContext } from './documents.ts';
import { escapeHtml, formatMoney } from './html.ts';

function partyMeta(statement: CustomerStatement, company: CompanyRow): string {
  const party = statement.party;
  const lines = [
    party.br_number ? `BR ${party.br_number}` : null,
    party.address,
    party.phone,
    party.email,
    party.party_no ? `客戶編號 ${party.party_no}` : null,
  ]
    .filter(Boolean)
    .map((value) => escapeHtml(value))
    .join(' · ');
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
      <div class="logo">${escapeHtml((company.code || 'TC').slice(0, 2).toUpperCase())}</div>
      <div>
        <div class="company-name">${escapeHtml(company.legal_name)}</div>
        <div class="company-meta">${companyMeta}</div>
      </div>
    </div>
    <div class="doc-title">
      <div class="doc-kind">月結對帳單 · STATEMENT</div>
      <div class="doc-number">${escapeHtml(statement.month)}</div>
      <div class="doc-status">${escapeHtml(statement.from)} ~ ${escapeHtml(statement.to)}</div>
    </div>
  </header>
  <section class="parties">
    <div class="party-block">
      <div class="label">客戶 / Customer</div>
      <div class="party-name">${escapeHtml(party.name)}</div>
      <div class="party-meta">${lines}</div>
    </div>
  </section>`;
}

export function renderStatementHtml(
  statement: CustomerStatement,
  company: CompanyRow,
): string {
  const txRows = statement.transactions.length
    ? statement.transactions
        .map(
          (tx) => `<tr>
            <td>${escapeHtml(tx.date)}</td>
            <td>${escapeHtml(
              tx.type === 'invoice'
                ? '發票 Invoice'
                : tx.type === 'receipt'
                  ? '收款 Receipt'
                  : '退款單 Credit note',
            )}</td>
            <td>${escapeHtml(tx.ref)}</td>
            <td>${escapeHtml(tx.description)}</td>
            <td class="num">${tx.debitCents ? formatMoney(tx.debitCents) : ''}</td>
            <td class="num">${tx.creditCents ? formatMoney(tx.creditCents) : ''}</td>
            <td class="num">${formatMoney(tx.balanceCents)}</td>
          </tr>`,
        )
        .join('')
    : `<tr><td colspan="7" class="muted">本期無交易 / No transactions in this period</td></tr>`;

  const outstanding = statement.outstandingInvoices.length
    ? statement.outstandingInvoices
        .map(
          (item) => `<tr>
            <td>${escapeHtml(item.number)}</td>
            <td>${escapeHtml(item.documentDate)}</td>
            <td>${escapeHtml(item.dueDate)}</td>
            <td class="num">${item.daysOverdue > 0 ? item.daysOverdue : 0}</td>
            <td>${escapeHtml(item.bucket)}</td>
            <td class="num">${formatMoney(item.balanceCents)}</td>
          </tr>`,
        )
        .join('')
    : `<tr><td colspan="6" class="muted">無未收發票 / No outstanding invoices</td></tr>`;

  const aging = statement.aging;
  return `<!doctype html>
<html lang="zh-Hant">
<head>
  <meta charset="utf-8">
  <title>Statement ${escapeHtml(statement.party.name)} ${escapeHtml(statement.month)}</title>
  <style>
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
    .parties { margin: 14px 0 4px; }
    .label, .section-title {
      font-size: 8.5pt; font-weight: 700; color: #6b7280;
      text-transform: uppercase; letter-spacing: 0.8pt; margin-bottom: 3px;
    }
    .party-name { font-size: 13pt; font-weight: 700; }
    .party-meta { margin-top: 2px; color: #52606d; font-size: 10pt; }
    .section { margin-top: 14px; page-break-inside: avoid; }
    .section h3 { margin: 0 0 4px; font-size: 11.5pt; color: #0f2f3f; }
    .kpis { display: flex; flex-wrap: wrap; gap: 8px; margin: 8px 0 4px; }
    .kpi {
      flex: 1 1 140px; border: 1px solid #d9e2ec; border-radius: 8px;
      padding: 8px 10px; background: #f8fafc;
    }
    .kpi .k-label { font-size: 8.5pt; color: #6b7280; }
    .kpi .k-value { font-size: 13pt; font-weight: 800; color: #0f2f3f; margin-top: 2px; }
    table.grid { width: 100%; border-collapse: collapse; margin-top: 6px; }
    table.grid thead { background: #0f2f3f; color: #fff; }
    table.grid th { padding: 6px; text-align: left; font-size: 9.5pt; font-weight: 600; }
    table.grid td { padding: 5px 6px; border-bottom: 1px solid #e5e7eb; font-size: 10pt; vertical-align: top; }
    table.grid tbody tr:nth-child(even) { background: #f8fafc; }
    .num { text-align: right; white-space: nowrap; }
    .muted { color: #6b7280; }
    .footer {
      margin-top: 22px; padding-top: 6px; border-top: 1px solid #e5e7eb;
      color: #9aa5b1; font-size: 8.5pt; text-align: center;
    }
  </style>
</head>
<body>
  ${partyMeta(statement, company)}
  <div class="section">
    <h3>月結摘要 / Account summary</h3>
    <div class="kpis">
      <div class="kpi"><div class="k-label">期初結欠 Opening（${escapeHtml(statement.from)}）</div><div class="k-value">HK$ ${formatMoney(statement.openingBalanceCents)}</div></div>
      <div class="kpi"><div class="k-label">本期發票 Invoiced</div><div class="k-value">HK$ ${formatMoney(statement.totalInvoicedCents)}</div></div>
      <div class="kpi"><div class="k-label">本期收款 Received</div><div class="k-value">HK$ ${formatMoney(statement.totalReceivedCents)}</div></div>
      <div class="kpi"><div class="k-label">期末結欠 Closing（${escapeHtml(statement.to)}）</div><div class="k-value">HK$ ${formatMoney(statement.closingBalanceCents)}</div></div>
    </div>
  </div>
  <div class="section">
    <h3>本期交易明細 / Transactions</h3>
    <table class="grid">
      <thead><tr>
        <th style="width:12%">日期 Date</th><th style="width:13%">類別 Type</th>
        <th style="width:15%">編號 Ref</th><th>摘要 Description</th>
        <th class="num" style="width:11%">借方 Dr</th><th class="num" style="width:11%">貸方 Cr</th>
        <th class="num" style="width:12%">結餘 Balance</th>
      </tr></thead>
      <tbody>${txRows}</tbody>
    </table>
  </div>
  <div class="section">
    <h3>應收帳齡 / AR aging（截至 ${escapeHtml(statement.to)}）</h3>
    <table class="grid">
      <thead><tr>
        <th class="num">未到期 Current</th><th class="num">1-30 日</th><th class="num">31-60 日</th>
        <th class="num">61-90 日</th><th class="num">90+ 日</th><th class="num">合計 Total</th>
      </tr></thead>
      <tbody><tr>
        <td class="num">${formatMoney(aging.current)}</td>
        <td class="num">${formatMoney(aging.days1to30)}</td>
        <td class="num">${formatMoney(aging.days31to60)}</td>
        <td class="num">${formatMoney(aging.days61to90)}</td>
        <td class="num">${formatMoney(aging.days90plus)}</td>
        <td class="num"><strong>${formatMoney(aging.total)}</strong></td>
      </tr></tbody>
    </table>
  </div>
  <div class="section">
    <h3>未收發票 / Outstanding invoices</h3>
    <table class="grid">
      <thead><tr>
        <th>發票號 Invoice</th><th>日期 Date</th><th>到期日 Due</th>
        <th class="num">逾期日數</th><th>帳齡 Bucket</th><th class="num">未付 Balance</th>
      </tr></thead>
      <tbody>${outstanding}</tbody>
    </table>
  </div>
  <footer class="footer">
    政行助手 · 月結對帳單 · ${escapeHtml(statement.party.name)} · ${escapeHtml(statement.month)}
  </footer>
</body>
</html>`;
}

export async function renderStatementPdf(
  context: PdfContext,
  input: { partyRef: string; month: string },
  outputPath?: string,
): Promise<PdfArtifact & { statement: CustomerStatement }> {
  const statement = buildCustomerStatement(context.db, input);
  const html = renderStatementHtml(statement, context.company);
  const partyKey = statement.party.party_no ?? 'party';
  const artifact = await writeArtifact({
    context,
    docType: 'statement_pdf',
    entityType: 'statement',
    entityId: `${context.company.code}:${statement.party.id}:${statement.month}`,
    filenameBase: `${context.company.code}-statement-${partyKey}-${statement.month}`,
    subdirectory: path.join('statements', statement.month),
    html,
    data: {
      type: 'statement',
      company: context.company,
      ...statement,
    },
    outputPath,
  });
  return { ...artifact, statement };
}
