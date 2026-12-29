import type { CompanyRow } from '../repositories/platform-repo.ts';

export type PdfParty = {
  name: string;
  brNumber?: string | null;
  address?: string | null;
  phone?: string | null;
  email?: string | null;
};

export type PdfLine = {
  description: string;
  qty: number;
  unit?: string | null;
  unitPriceCents: number;
  amountCents: number;
};

export type PdfMeta = {
  label: string;
  value: string;
};

export type PdfInstallmentItem = {
  seq: number;
  dueDate: string;
  amountCents: number;
};

export type PdfInstallmentPlan = {
  title?: string;
  items: PdfInstallmentItem[];
  totalCents?: number;
};

export type PdfDocument = {
  title: string;
  number: string;
  statusLabel?: string;
  watermark?: string | null;
  partyLabel: string;
  party: PdfParty;
  meta: PdfMeta[];
  lines: PdfLine[];
  subtotalCents?: number;
  discountCents?: number;
  totalCents: number;
  totalLabel?: string;
  notes?: string | null;
  terms?: string | null;
  footerNote?: string | null;
  installments?: PdfInstallmentPlan | null;
};

export function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function formatMoney(cents: number): string {
  const sign = cents < 0 ? '-' : '';
  const absolute = Math.abs(cents);
  const whole = Math.floor(absolute / 100);
  const fraction = String(absolute % 100).padStart(2, '0');
  return `${sign}${whole.toLocaleString('en-HK')}.${fraction}`;
}

export function formatItemDescription(
  description: unknown,
): string {
  const lines = String(description ?? '').split('\n');
  const [first = '', ...rest] = lines;
  const head = `<strong>${escapeHtml(first)}</strong>`;
  const tail = rest.length
    ? `\n${escapeHtml(rest.join('\n'))}`
    : '';
  return `${head}${tail}`;
}

export function formatQty(qty: number): string {
  if (Number.isInteger(qty)) {
    return String(qty);
  }
  return String(Number(qty.toFixed(3)));
}

function companyInitials(code: string): string {
  return code.slice(0, 2).toUpperCase();
}

function companyContact(company: CompanyRow): string {
  return [
    company.br_number ? `BR ${company.br_number}` : null,
    company.address,
    company.phone,
    company.email,
  ]
    .filter(Boolean)
    .map((value) => escapeHtml(value))
    .join(' &nbsp;·&nbsp; ');
}

function partyContact(party: PdfParty): string {
  return [
    party.brNumber ? `BR ${party.brNumber}` : null,
    party.address,
    party.phone,
    party.email,
  ]
    .filter(Boolean)
    .map((value) => escapeHtml(value))
    .join('<br>');
}

function bankBlock(company: CompanyRow): string {
  const rows = [
    ['銀行', company.bank_name],
    ['戶名', company.bank_account_name],
    ['帳號', company.bank_account_number],
    ['FPS', company.fps_id],
  ].filter(([, value]) => Boolean(value));

  if (!rows.length) {
    return '';
  }

  return `
    <section class="bank">
      <div class="section-title">收款資料 / Payment details</div>
      <table class="bank-table">
        ${rows
          .map(
            ([label, value]) =>
              `<tr><th>${escapeHtml(label)}</th><td>${escapeHtml(value)}</td></tr>`,
          )
          .join('')}
      </table>
    </section>
  `;
}

function totalsBlock(doc: PdfDocument): string {
  const rows: string[] = [];
  if (doc.subtotalCents !== undefined) {
    rows.push(
      `<tr><th>小計 / Subtotal</th><td class="num">HK$ ${formatMoney(doc.subtotalCents)}</td></tr>`,
    );
  }
  if (doc.discountCents !== undefined && doc.discountCents > 0) {
    rows.push(
      `<tr><th>折扣 / Discount</th><td class="num">- HK$ ${formatMoney(doc.discountCents)}</td></tr>`,
    );
  }
  rows.push(
    `<tr class="total-row"><th>${escapeHtml(doc.totalLabel ?? '總額 / Total')}</th><td class="num">HK$ ${formatMoney(doc.totalCents)}</td></tr>`,
  );

  return `
    <div class="totals">
      <table>${rows.join('')}</table>
    </div>
  `;
}

function installmentBlock(doc: PdfDocument): string {
  const plan = doc.installments;
  if (!plan || plan.items.length === 0) {
    return '';
  }
  const total =
    plan.totalCents !== undefined
      ? plan.totalCents
      : plan.items.reduce((sum, item) => sum + item.amountCents, 0);
  const rows = plan.items
    .map(
      (item) => `<tr>
        <td>${escapeHtml(item.seq)}</td>
        <td>${escapeHtml(item.dueDate)}</td>
        <td class="num">HK$ ${formatMoney(item.amountCents)}</td>
      </tr>`,
    )
    .join('');
  return `
    <section class="installments">
      <div class="section-title">${escapeHtml(plan.title ?? `分期付款 / Installment plan（${plan.items.length} 期）`)}</div>
      <table class="installment-table">
        <thead>
          <tr><th style="width:14%">期數 #</th><th>到期日 / Due date</th><th class="num" style="width:26%">金額 / Amount</th></tr>
        </thead>
        <tbody>${rows}</tbody>
        <tfoot>
          <tr><th colspan="2">合計 / Total</th><th class="num">HK$ ${formatMoney(total)}</th></tr>
        </tfoot>
      </table>
    </section>
  `;
}

export function renderDocumentHtml(
  doc: PdfDocument,
  company: CompanyRow,
): string {
  const status = doc.statusLabel
    ? `<div class="doc-status">${escapeHtml(doc.statusLabel)}</div>`
    : '';
  const watermark = doc.watermark
    ? `<div class="watermark">${escapeHtml(doc.watermark)}</div>`
    : '';
  const notes = doc.notes
    ? `<section class="notes"><div class="section-title">備註 / Notes</div><div class="prewrap">${escapeHtml(doc.notes)}</div></section>`
    : '';
  const terms = doc.terms
    ? `<section class="notes"><div class="section-title">條款 / Terms</div><div class="prewrap">${escapeHtml(doc.terms)}</div></section>`
    : '';

  return `<!doctype html>
<html lang="zh-Hant">
<head>
  <meta charset="utf-8">
  <title>${escapeHtml(doc.title)} ${escapeHtml(doc.number)}</title>
  <style>
    @page {
      size: A4;
      margin: 16mm 14mm 20mm 14mm;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      color: #1f2933;
      font-family: "PingFang TC", "Noto Sans TC", "Microsoft JhengHei", "Helvetica Neue", Arial, sans-serif;
      font-size: 12.5pt;
      line-height: 1.45;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }
    .watermark {
      position: fixed;
      top: 38%;
      left: 5%;
      right: 5%;
      text-align: center;
      font-size: 94pt;
      font-weight: 800;
      letter-spacing: 4pt;
      color: #0f2f3f;
      opacity: 0.06;
      transform: rotate(-24deg);
      z-index: 0;
    }
    .content { position: relative; z-index: 1; }
    .doc-header {
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      gap: 24px;
      padding-bottom: 14px;
      border-bottom: 2px solid #0f2f3f;
    }
    .company-block { display: flex; gap: 12px; align-items: flex-start; }
    .logo {
      width: 54px;
      height: 54px;
      border-radius: 12px;
      background: #0f2f3f;
      color: #ffffff;
      display: flex;
      align-items: center;
      justify-content: center;
      font-size: 20pt;
      font-weight: 700;
      letter-spacing: 1pt;
      flex: 0 0 auto;
    }
    .company-name { font-size: 20pt; font-weight: 700; line-height: 1.15; }
    .company-meta { margin-top: 4px; color: #52606d; font-size: 10.5pt; }
    .doc-title { text-align: right; min-width: 190px; }
    .doc-kind {
      font-size: 22pt;
      font-weight: 800;
      color: #0f2f3f;
      text-transform: uppercase;
      letter-spacing: 1pt;
    }
    .doc-number { margin-top: 2px; font-size: 13pt; font-weight: 700; }
    .doc-status {
      display: inline-block;
      margin-top: 5px;
      padding: 2px 8px;
      border-radius: 999px;
      background: #e8f1f5;
      color: #0f2f3f;
      font-size: 10pt;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.5pt;
    }
    .parties {
      display: flex;
      justify-content: space-between;
      gap: 28px;
      margin: 18px 0 6px;
    }
    .party-block { max-width: 58%; }
    .label, .section-title {
      font-size: 9.5pt;
      font-weight: 700;
      color: #6b7280;
      text-transform: uppercase;
      letter-spacing: 1pt;
      margin-bottom: 4px;
    }
    .party-name { font-size: 14pt; font-weight: 700; }
    .party-meta { margin-top: 2px; color: #52606d; font-size: 11pt; }
    .meta-table { border-collapse: collapse; min-width: 220px; }
    .meta-table th {
      text-align: left;
      font-weight: 500;
      color: #6b7280;
      padding: 2px 10px 2px 0;
      font-size: 11pt;
      white-space: nowrap;
    }
    .meta-table td {
      text-align: right;
      padding: 2px 0;
      font-size: 11pt;
      font-weight: 600;
      white-space: nowrap;
    }
    table.items {
      width: 100%;
      border-collapse: collapse;
      margin-top: 14px;
    }
    table.items thead {
      background: #0f2f3f;
      color: #ffffff;
    }
    table.items th {
      padding: 8px 7px;
      text-align: left;
      font-size: 10.5pt;
      font-weight: 600;
      letter-spacing: 0.4pt;
    }
    table.items td {
      padding: 7px;
      border-bottom: 1px solid #e5e7eb;
      vertical-align: top;
      font-size: 11.5pt;
    }
    table.items tbody tr:nth-child(even) { background: #f8fafc; }
    table.items tr { page-break-inside: avoid; }
    .num { text-align: right; white-space: nowrap; }
    .totals { display: flex; justify-content: flex-end; margin-top: 10px; }
    .totals table { min-width: 260px; border-collapse: collapse; }
    .totals th {
      text-align: left;
      font-weight: 500;
      color: #52606d;
      padding: 4px 10px 4px 0;
      font-size: 11.5pt;
    }
    .totals td { text-align: right; padding: 4px 0; font-weight: 600; }
    .totals .total-row th, .totals .total-row td {
      border-top: 2px solid #0f2f3f;
      padding-top: 8px;
      font-size: 14pt;
      font-weight: 800;
      color: #0f2f3f;
    }
    .notes {
      margin-top: 18px;
      padding: 10px 12px;
      background: #f8fafc;
      border-left: 3px solid #0f2f3f;
      page-break-inside: avoid;
    }
    .prewrap { white-space: pre-wrap; font-size: 11pt; color: #3e4c59; }
    .item-desc { white-space: pre-wrap; }
    .installments { margin-top: 14px; page-break-inside: avoid; }
    .installment-table { border-collapse: collapse; width: 100%; margin-top: 4px; font-size: 11pt; }
    .installment-table thead th {
      background: #f1f5f9; color: #0f2f3f; text-align: left;
      padding: 5px 8px; border-bottom: 1px solid #cbd5e1;
    }
    .installment-table th.num { text-align: right; }
    .installment-table td { padding: 4px 8px; border-bottom: 1px solid #e5e7eb; }
    .installment-table tfoot th {
      padding: 5px 8px; border-top: 2px solid #0f2f3f;
      font-weight: 700; text-align: left;
    }
    .installment-table tfoot th.num { text-align: right; }
    .bank { margin-top: 14px; page-break-inside: avoid; }
    .bank-table { border-collapse: collapse; font-size: 11pt; }
    .bank-table th {
      text-align: left;
      color: #6b7280;
      font-weight: 500;
      padding: 2px 12px 2px 0;
      white-space: nowrap;
    }
    .bank-table td { padding: 2px 0; font-weight: 600; }
    .footer {
      margin-top: 26px;
      padding-top: 8px;
      border-top: 1px solid #e5e7eb;
      color: #9aa5b1;
      font-size: 9.5pt;
      text-align: center;
    }
    .signature {
      margin-top: 26px;
      display: flex;
      justify-content: flex-end;
    }
    .signature-box {
      width: 220px;
      border-top: 1px solid #9aa5b1;
      padding-top: 4px;
      text-align: center;
      color: #6b7280;
      font-size: 10.5pt;
    }
  </style>
</head>
<body>
  ${watermark}
  <div class="content">
    <header class="doc-header">
      <div class="company-block">
        <div class="logo">${escapeHtml(companyInitials(company.code))}</div>
        <div>
          <div class="company-name">${escapeHtml(company.legal_name)}</div>
          <div class="company-meta">${companyContact(company)}</div>
        </div>
      </div>
      <div class="doc-title">
        <div class="doc-kind">${escapeHtml(doc.title)}</div>
        <div class="doc-number">${escapeHtml(doc.number)}</div>
        ${status}
      </div>
    </header>

    <section class="parties">
      <div class="party-block">
        <div class="label">${escapeHtml(doc.partyLabel)}</div>
        <div class="party-name">${escapeHtml(doc.party.name)}</div>
        <div class="party-meta">${partyContact(doc.party)}</div>
      </div>
      <table class="meta-table">
        <tbody>
          ${doc.meta
            .map(
              (row) =>
                `<tr><th>${escapeHtml(row.label)}</th><td>${escapeHtml(row.value)}</td></tr>`,
            )
            .join('')}
        </tbody>
      </table>
    </section>

    <table class="items">
      <thead>
        <tr>
          <th style="width:6%">#</th>
          <th>項目 / Description</th>
          <th style="width:10%" class="num">數量</th>
          <th style="width:16%" class="num">單價 / Unit</th>
          <th style="width:16%" class="num">金額 / Amount</th>
        </tr>
      </thead>
      <tbody>
        ${doc.lines
          .map(
            (line, index) => `
          <tr>
            <td>${index + 1}</td>
            <td class="item-desc">${formatItemDescription(line.description)}</td>
            <td class="num">${escapeHtml(formatQty(line.qty))}${line.unit ? ` ${escapeHtml(line.unit)}` : ''}</td>
            <td class="num">HK$ ${formatMoney(line.unitPriceCents)}</td>
            <td class="num">HK$ ${formatMoney(line.amountCents)}</td>
          </tr>`,
          )
          .join('')}
      </tbody>
    </table>

    ${totalsBlock(doc)}
    ${installmentBlock(doc)}
    ${notes}
    ${terms}
    ${bankBlock(company)}

    <div class="signature">
      <div class="signature-box">授權簽署 / Authorised signature</div>
    </div>

    <footer class="footer">
      ${escapeHtml(doc.footerNote ?? '此文件由政行助手系統產生 / Generated by Lobster Accounting')}
      &nbsp;·&nbsp; ${escapeHtml(doc.number)}
    </footer>
  </div>
</body>
</html>`;
}
