import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Db } from '../db/connection.ts';
import { withTransaction } from '../db/connection.ts';
import { nowISO } from '../lib/dates.ts';
import { newId } from '../lib/ids.ts';
import type { CompanyRow } from '../repositories/platform-repo.ts';
import { auditCompany } from '../services/audit.ts';
import { getBillByNumber } from '../services/bills.ts';
import { getCreditNote } from '../services/credit-notes.ts';
import {
  getInvoiceByNumber,
  resolveInvoiceReference,
} from '../services/invoices.ts';
import {
  getInstallmentPlan,
  getInstallmentPlanByQuotationId,
  type InstallmentPlan,
} from '../services/installments.ts';
import { resolveParty } from '../services/parties.ts';
import { getPayment } from '../services/payments.ts';
import { getGoodsReceipt } from '../services/goods-receipts.ts';
import { getQuoteByNumber } from '../services/quotes.ts';
import {
  renderDocumentHtml,
  type PdfDocument,
  type PdfLine,
} from './html.ts';
import { renderHtmlToPdf } from './render.ts';

export type PdfContext = {
  root: string;
  db: Db;
  company: CompanyRow;
};

export type PdfArtifact = {
  documentId: string;
  pdfPath: string;
  htmlPath: string;
  jsonPath: string;
  sha256: string;
  sizeBytes: number;
};

export type ArtifactInput = {
  context: PdfContext;
  docType: string;
  entityType: string;
  entityId: string;
  filenameBase: string;
  subdirectory: string;
  html: string;
  data: unknown;
  outputPath?: string;
};

function storedPath(root: string, absolutePath: string): string {
  const relative = path.relative(root, absolutePath);
  return relative.startsWith('..') ? absolutePath : relative;
}

export async function writeArtifact(input: ArtifactInput): Promise<PdfArtifact> {
  const directory = path.join(
    input.context.root,
    'companies',
    input.context.company.code,
    'exports',
    input.subdirectory,
  );
  const pdfPath =
    input.outputPath ?? path.join(directory, `${input.filenameBase}.pdf`);
  const base = pdfPath.replace(/\.pdf$/i, '');
  const htmlPath = `${base}.html`;
  const jsonPath = `${base}.json`;

  fs.mkdirSync(path.dirname(pdfPath), { recursive: true });
  fs.writeFileSync(htmlPath, input.html, 'utf8');
  fs.writeFileSync(jsonPath, JSON.stringify(input.data, null, 2), 'utf8');

  await renderHtmlToPdf(input.html, pdfPath);

  const bytes = fs.readFileSync(pdfPath);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const sizeBytes = bytes.byteLength;
  const documentId = newId('doc');
  const pdfStoredPath = storedPath(input.context.root, pdfPath);
  const htmlStoredPath = storedPath(input.context.root, htmlPath);

  withTransaction(input.context.db, () => {
    input.context.db
      .prepare(
        `INSERT INTO documents
           (id, doc_type, entity_type, entity_id, original_filename, mime_type,
            size_bytes, sha256, dropbox_path, dropbox_rev, ocr_json_path,
            ocr_model, uploaded_by, created_at)
         VALUES (?, ?, ?, ?, ?, 'application/pdf', ?, ?, NULL, NULL, NULL,
                 NULL, NULL, ?)`,
      )
      .run(
        documentId,
        input.docType,
        input.entityType,
        input.entityId,
        path.basename(pdfPath),
        sizeBytes,
        sha256,
        nowISO(),
      );

    auditCompany(input.context.db, {
      action: 'document.pdf-generated',
      entityType: input.entityType,
      entityId: input.entityId,
      after: {
        doc_type: input.docType,
        pdf_path: pdfStoredPath,
        sha256,
        size_bytes: sizeBytes,
      },
    });

    if (input.entityType === 'quotation') {
      input.context.db
        .prepare(
          `UPDATE quotations
           SET pdf_path = ?, html_path = ?, data_hash = ?
           WHERE id = ?`,
        )
        .run(pdfStoredPath, htmlStoredPath, sha256, input.entityId);
    } else if (input.entityType === 'invoice') {
      input.context.db
        .prepare(
          `UPDATE invoices SET pdf_path = ?, data_hash = ? WHERE id = ?`,
        )
        .run(pdfStoredPath, sha256, input.entityId);
    } else if (input.entityType === 'bill') {
      input.context.db
        .prepare(
          `UPDATE bills SET pdf_path = ?, data_hash = ? WHERE id = ?`,
        )
        .run(pdfStoredPath, sha256, input.entityId);
    } else if (input.entityType === 'payment') {
      input.context.db
        .prepare('UPDATE payments SET pdf_path = ? WHERE id = ?')
        .run(pdfStoredPath, input.entityId);
    } else if (input.entityType === 'credit_note') {
      input.context.db
        .prepare(
          'UPDATE credit_notes SET pdf_path = ?, data_hash = ? WHERE id = ?',
        )
        .run(pdfStoredPath, sha256, input.entityId);
    } else if (input.entityType === 'goods_receipt') {
      input.context.db
        .prepare('UPDATE goods_receipts SET pdf_path = ? WHERE id = ?')
        .run(pdfStoredPath, input.entityId);
    }
  });

  return {
    documentId,
    pdfPath,
    htmlPath,
    jsonPath,
    sha256,
    sizeBytes,
  };
}

function toLines(
  items: Array<{
    description: string;
    qty: number;
    unit_price_cents: number;
    amount_cents: number;
  }>,
): PdfLine[] {
  return items.map((item) => ({
    description: item.description,
    qty: item.qty,
    unitPriceCents: item.unit_price_cents,
    amountCents: item.amount_cents,
  }));
}

function installmentPdfPlan(plan: InstallmentPlan | null): PdfDocument['installments'] {
  if (!plan || plan.items.length === 0) return null;
  return {
    items: plan.items.map((item) => ({
      seq: item.seq,
      dueDate: item.dueDate,
      amountCents: item.amountCents,
    })),
    totalCents: plan.totalCents,
  };
}

function safeFilenamePart(value: string): string {
  return (
    value
      .replace(/[\\/:*?"<>|]+/g, '_')
      .replace(/\s+/g, '_')
      .slice(0, 80) || 'supplier'
  );
}

export async function renderQuotationPdf(
  context: PdfContext,
  quoteNumber: string,
  outputPath?: string,
): Promise<PdfArtifact> {
  const detail = getQuoteByNumber(context.db, quoteNumber);
  const quote = detail.quotation;
  const installmentPlan = getInstallmentPlan(context.db, quote.number);
  const watermark =
    quote.status === 'superseded'
      ? 'SUPERSEDED'
      : quote.status === 'accepted'
        ? 'ACCEPTED'
        : null;
  const document: PdfDocument = {
    title: 'Quotation',
    number: quote.number,
    statusLabel: quote.status,
    watermark,
    partyLabel: '客戶 / Customer',
    party: {
      name: detail.party.name,
      brNumber: detail.party.br_number,
      address: detail.party.address,
      phone: detail.party.phone,
      email: detail.party.email,
    },
    meta: [
      { label: '報價日期 / Date', value: quote.issue_date },
      { label: '版本 / Version', value: `v${String(quote.version).padStart(2, '0')}` },
      { label: '有效期 / Valid until', value: quote.valid_until ?? '-' },
      { label: '貨幣 / Currency', value: quote.currency },
    ],
    lines: toLines(detail.items),
    subtotalCents: quote.subtotal_cents,
    discountCents: quote.discount_cents,
    totalCents: quote.total_cents,
    totalLabel: '報價總額 / Quote total',
    notes: quote.notes,
    terms:
      '此報價單以港幣計算。報價一經確認，將按雙方同意之條款執行。\nThis quotation is in HKD. Terms are subject to mutual agreement.',
    footerNote: '政行助手 · Quotation',
    installments: installmentPdfPlan(installmentPlan),
  };

  const html = renderDocumentHtml(document, context.company);
  return writeArtifact({
    context,
    docType: 'quotation_pdf',
    entityType: 'quotation',
    entityId: quote.id,
    filenameBase: `${context.company.code}-${quote.number}`,
    subdirectory: path.join('quotations', quote.number),
    html,
    data: {
      type: 'quotation',
      company: context.company,
      quotation: quote,
      quoteCase: detail.quoteCase,
      party: detail.party,
      items: detail.items,
      installmentPlan,
    },
    outputPath,
  });
}

export async function renderInvoicePdf(
  context: PdfContext,
  invoiceNumber: string,
  outputPath?: string,
): Promise<PdfArtifact> {
  const detail = getInvoiceByNumber(context.db, invoiceNumber);
  const invoice = detail.invoice;
  const quote = invoice.quote_id
    ? (context.db
        .prepare('SELECT number, notes FROM quotations WHERE id = ?')
        .get(invoice.quote_id) as
        | { number: string; notes: string | null }
        | undefined)
    : undefined;
  const quoteNumber = quote?.number ?? null;
  const installmentPlan = invoice.quote_id
    ? getInstallmentPlanByQuotationId(context.db, invoice.quote_id)
    : null;
  const paymentNote =
    '請於付款時註明發票號碼。\nPlease quote the invoice number with your payment.';
  const watermark =
    invoice.status === 'paid'
      ? 'PAID'
      : invoice.status === 'void'
        ? 'VOID'
        : null;
  const document: PdfDocument = {
    title: 'Invoice',
    number: invoice.number,
    statusLabel: invoice.status,
    watermark,
    partyLabel: '客戶 / Bill to',
    party: {
      name: detail.party.name,
      brNumber: detail.party.br_number,
      address: detail.party.address,
      phone: detail.party.phone,
      email: detail.party.email,
    },
    meta: [
      { label: '發票日期 / Issue date', value: invoice.issue_date },
      { label: '到期日 / Due date', value: invoice.due_date ?? '-' },
      { label: '報價單 / Quote', value: quoteNumber ?? '-' },
      { label: '貨幣 / Currency', value: invoice.currency },
    ],
    lines: toLines(detail.items),
    subtotalCents: invoice.subtotal_cents,
    discountCents: invoice.discount_cents,
    totalCents: invoice.total_cents,
    totalLabel: '應付總額 / Amount due',
    notes: quote?.notes
      ? `${quote.notes}\n\n${paymentNote}`
      : paymentNote,
    terms: null,
    footerNote: '政行助手 · Invoice',
    installments: installmentPdfPlan(installmentPlan),
  };

  const html = renderDocumentHtml(document, context.company);
  return writeArtifact({
    context,
    docType: 'invoice_pdf',
    entityType: 'invoice',
    entityId: invoice.id,
    filenameBase: `${context.company.code}_${invoice.number}`,
    subdirectory: path.join('invoices', invoice.number),
    html,
    data: {
      type: 'invoice',
      company: context.company,
      invoice,
      party: detail.party,
      items: detail.items,
      journal: detail.journal,
      installmentPlan,
    },
    outputPath,
  });
}

export async function renderBillPdf(
  context: PdfContext,
  billNumber: string,
  outputPath?: string,
): Promise<PdfArtifact> {
  const detail = getBillByNumber(context.db, billNumber);
  const bill = detail.bill;
  const watermark =
    bill.status === 'paid'
      ? 'PAID'
      : bill.status === 'void'
        ? 'VOID'
        : null;
  const document: PdfDocument = {
    title: 'Supplier Bill',
    number: bill.number,
    statusLabel: bill.status,
    watermark,
    partyLabel: '供應商 / Supplier',
    party: {
      name: detail.party.name,
      brNumber: detail.party.br_number,
      address: detail.party.address,
      phone: detail.party.phone,
      email: detail.party.email,
    },
    meta: [
      { label: '帳單日期 / Bill date', value: bill.bill_date },
      { label: '到期日 / Due date', value: bill.due_date ?? '-' },
      {
        label: '供應商單號 / Supplier ref',
        value: bill.supplier_bill_no ?? '-',
      },
      { label: '貨幣 / Currency', value: bill.currency },
    ],
    lines: toLines(detail.items),
    subtotalCents: bill.subtotal_cents,
    totalCents: bill.total_cents,
    totalLabel: '應付總額 / Amount due',
    notes: '內部供應商帳單記錄。\nInternal supplier bill record.',
    terms: null,
    footerNote: '政行助手 · Supplier Bill',
  };

  const html = renderDocumentHtml(document, context.company);
  return writeArtifact({
    context,
    docType: 'bill_pdf',
    entityType: 'bill',
    entityId: bill.id,
    filenameBase: `${context.company.code}_${bill.number}_${safeFilenamePart(detail.party.name)}`,
    subdirectory: path.join('bills', bill.number),
    html,
    data: {
      type: 'bill',
      company: context.company,
      bill,
      party: detail.party,
      items: detail.items,
      journal: detail.journal,
    },
    outputPath,
  });
}

export async function renderGoodsReceiptPdf(
  context: PdfContext,
  idOrNumber: string,
  outputPath?: string,
): Promise<PdfArtifact> {
  const detail = getGoodsReceipt(context.db, idOrNumber);
  const receipt = detail.receipt;
  if (!receipt.number) {
    throw new Error(
      'Goods receipt has no document number yet. Confirm it first: acc goods-receipt confirm ...',
    );
  }
  const number = receipt.number;
  const safeNumber = number.replace(/\//g, '-');
  const supplierName =
    detail.supplier?.name ?? receipt.supplier_name_text ?? '-';
  const document: PdfDocument = {
    title: '進貨單',
    number,
    statusLabel: receipt.status === 'posted' ? 'CONFIRMED' : receipt.status,
    watermark: receipt.status === 'void' ? 'VOID' : null,
    partyLabel: '供應商 / Supplier',
    party: {
      name: supplierName,
      brNumber: detail.supplier?.br_number,
      address: detail.supplier?.address,
      phone: detail.supplier?.phone,
      email: detail.supplier?.email,
    },
    meta: [
      {
        label: '文件日期 / Document date',
        value: receipt.invoice_date ?? receipt.received_date,
      },
      { label: '入倉日期 / Received', value: receipt.received_date },
      { label: '經手人 / Handler', value: receipt.handler ?? '-' },
      { label: '操作人 / Operator', value: receipt.operator ?? '-' },
      { label: '貨幣 / Currency', value: 'HKD' },
    ],
    lines: detail.items.map((item) => {
      const head = item.product_name ?? item.ai_text;
      const extras = [
        item.sku,
        item.ai_text && item.ai_text !== item.product_name
          ? item.ai_text
          : null,
      ]
        .filter(Boolean)
        .join(' · ');
      return {
        description: extras ? `${head}\n${extras}` : head,
        qty: item.qty,
        unit: item.unit,
        unitPriceCents: item.unit_cost_cents,
        amountCents: item.amount_cents,
      };
    }),
    subtotalCents: receipt.total_cents,
    totalCents: receipt.total_cents,
    totalLabel: '合計 / Total',
    notes: receipt.remark,
    terms: null,
    footerNote: '政行助手 · 進貨單 Goods Receipt',
  };

  const html = renderDocumentHtml(document, context.company);
  return writeArtifact({
    context,
    docType: 'goods_receipt_pdf',
    entityType: 'goods_receipt',
    entityId: receipt.id,
    filenameBase: `${context.company.code}_${safeNumber}_${safeFilenamePart(supplierName)}`,
    subdirectory: path.join('goods-receipts', safeNumber),
    html,
    data: {
      type: 'goods_receipt',
      company: context.company,
      receipt,
      supplier: detail.supplier,
      items: detail.items,
      bill: detail.bill,
      journal: detail.journal,
    },
    outputPath,
  });
}

export async function renderReceiptPdf(
  context: PdfContext,
  paymentId: string,
  outputPath?: string,
): Promise<PdfArtifact> {
  const detail = getPayment(context.db, paymentId);
  if (detail.payment.direction !== 'in') {
    throw new Error('Only incoming payments have receipts.');
  }
  if (!detail.payment.number) {
    throw new Error('Payment has no receipt number.');
  }

  const lines: PdfLine[] = detail.allocations.map((allocation) => ({
    description: `Invoice ${allocation.invoice_number ?? allocation.invoice_id ?? '-'}`,
    qty: 1,
    unitPriceCents: allocation.amount_cents,
    amountCents: allocation.amount_cents,
  }));

  const document: PdfDocument = {
    title: 'Receipt',
    number: detail.payment.number,
    statusLabel: detail.payment.status,
    watermark: null,
    partyLabel: '客戶 / Received from',
    party: {
      name: detail.party.name,
      brNumber: detail.party.br_number,
      address: detail.party.address,
      phone: detail.party.phone,
      email: detail.party.email,
    },
    meta: [
      { label: '收款日期 / Date', value: detail.payment.payment_date },
      { label: '付款方式 / Method', value: detail.payment.method ?? '-' },
      { label: '銀行參考 / Reference', value: detail.payment.bank_ref ?? '-' },
      { label: '貨幣 / Currency', value: detail.payment.currency },
    ],
    lines,
    totalCents: detail.payment.amount_cents,
    totalLabel: '已收款項 / Amount received',
    notes: '已收到上述款項，特此確認。\nReceived with thanks.',
    terms: null,
    footerNote: '政行助手 · Receipt',
  };

  const html = renderDocumentHtml(document, context.company);
  return writeArtifact({
    context,
    docType: 'receipt_pdf',
    entityType: 'payment',
    entityId: detail.payment.id,
    filenameBase: `${context.company.code}_${detail.payment.number}`,
    subdirectory: path.join('receipts', detail.payment.number),
    html,
    data: {
      type: 'receipt',
      company: context.company,
      payment: detail.payment,
      party: detail.party,
      allocations: detail.allocations,
      journal: detail.journal,
    },
    outputPath,
  });
}

// ── TEST MODE B: standalone receipt PDFs ──────────────────────────────
// These render a receipt without a payment/journal entry. They are used
// while LOBSTER_RECEIPT_MODE=standalone. For production mode A, record and
// confirm a payment first, then use renderReceiptPdf(paymentId).
export async function renderStandaloneReceiptFromInvoice(
  context: PdfContext,
  invoiceNumber: string,
  outputPath?: string,
): Promise<PdfArtifact & { receiptNumber: string }> {
  const detail = resolveInvoiceReference(context.db, invoiceNumber);
  if (!detail) {
    throw new Error(`Invoice not found: ${invoiceNumber}`);
  }
  const receiptNumber = `RCT-${detail.invoice.number.replace(/^INV-/, '')}`;
  const document: PdfDocument = {
    title: 'Receipt',
    number: receiptNumber,
    statusLabel: 'issued',
    watermark: null,
    partyLabel: '客戶 / Received from',
    party: {
      name: detail.party.name,
      brNumber: detail.party.br_number,
      address: detail.party.address,
      phone: detail.party.phone,
      email: detail.party.email,
    },
    meta: [
      {
        label: '收款日期 / Date',
        value: nowISO().slice(0, 10),
      },
      {
        label: '付款方式 / Method',
        value: 'Receipt (standalone)',
      },
      {
        label: '發票 / Invoice',
        value: detail.invoice.number,
      },
      { label: '貨幣 / Currency', value: detail.invoice.currency },
    ],
    lines: toLines(detail.items),
    totalCents: detail.invoice.total_cents,
    totalLabel: '已收款項 / Amount received',
    notes: `參考發票 ${detail.invoice.number}。\nReceived with thanks.`,
    terms: null,
    footerNote: '政行助手 · Receipt',
  };

  const html = renderDocumentHtml(document, context.company);
  const artifact = await writeArtifact({
    context,
    docType: 'receipt_pdf',
    entityType: 'invoice',
    entityId: detail.invoice.id,
    filenameBase: `${context.company.code}_${receiptNumber}`,
    subdirectory: path.join('receipts', receiptNumber),
    html,
    data: {
      type: 'receipt',
      standalone: true,
      company: context.company,
      invoice: detail.invoice,
      party: detail.party,
      items: detail.items,
      receiptNumber,
    },
    outputPath,
  });
  return { ...artifact, receiptNumber };
}

function nextStandaloneReceiptNumber(
  context: PdfContext,
  date: string,
  partyNo: string | null,
): string {
  const compact = date.replace(/-/g, '');
  const no = partyNo ?? '000';
  const directory = path.join(
    context.root,
    'companies',
    context.company.code,
    'exports',
    'receipts',
  );
  let existing: Set<string>;
  try {
    existing = new Set(fs.readdirSync(directory));
  } catch {
    existing = new Set();
  }
  // 90-99 is reserved for standalone receipts so they do not overwrite the
  // invoice-derived RCT-<invoice> (-01) receipt.
  const ranges: Array<[number, number]> = [
    [90, 99],
    [1, 89],
  ];
  for (const [start, end] of ranges) {
    for (let seq = start; seq <= end; seq += 1) {
      const number = `RCT-${compact}-${no}-${String(seq).padStart(
        2,
        '0',
      )}`;
      if (!existing.has(number)) return number;
    }
  }
  return `RCT-${compact}-${no}-99`;
}

// TEST MODE B: standalone receipt from a quotation (no invoice/payment).
// Used by /receipt <quote-number> when the quote has no invoice yet.
export async function renderStandaloneReceiptFromQuote(
  context: PdfContext,
  quoteNumber: string,
  outputPath?: string,
): Promise<PdfArtifact & { receiptNumber: string }> {
  const detail = getQuoteByNumber(context.db, quoteNumber);
  const quote = detail.quotation;
  const party = detail.party;
  const match15 = quote.number.match(
    /^(\d{8})(\d{3})(\d{2})(\d{2})$/,
  );
  const match12 = quote.number.match(
    /^(\d{8})(\d{2})(\d{2})$/,
  );
  const date =
    match15?.[1] ??
    match12?.[1] ??
    nowISO().slice(0, 10);
  const partyNo =
    match15?.[2] ?? party.party_no ?? '000';
  const caseNo =
    match15?.[3] ?? match12?.[2] ?? '01';
  const receiptNumber = `RCT-${date}-${partyNo}-${caseNo}`;
  const lines: PdfLine[] = detail.items.map((item) => ({
    description: item.description,
    qty: item.qty,
    unitPriceCents: item.unit_price_cents,
    amountCents: item.amount_cents,
  }));
  const document: PdfDocument = {
    title: 'Receipt',
    number: receiptNumber,
    statusLabel: 'issued',
    watermark: null,
    partyLabel: '客戶 / Received from',
    party: {
      name: party.name,
      brNumber: party.br_number,
      address: party.address,
      phone: party.phone,
      email: party.email,
    },
    meta: [
      {
        label: '收款日期 / Date',
        value: nowISO().slice(0, 10),
      },
      {
        label: '付款方式 / Method',
        value: 'Receipt (standalone)',
      },
      { label: '報價 / Quote', value: quote.number },
      { label: '貨幣 / Currency', value: quote.currency },
    ],
    lines,
    totalCents: quote.total_cents,
    totalLabel: '已收款項 / Amount received',
    notes: quote.notes
      ? `${quote.notes}\n\n參考報價 ${quote.number}。\nReceived with thanks.`
      : `參考報價 ${quote.number}。\nReceived with thanks.`,
    terms: null,
    footerNote: '政行助手 · Receipt',
  };

  const html = renderDocumentHtml(document, context.company);
  const artifact = await writeArtifact({
    context,
    docType: 'receipt_pdf',
    entityType: 'quotation',
    entityId: quote.id,
    filenameBase: `${context.company.code}_${receiptNumber}`,
    subdirectory: path.join('receipts', receiptNumber),
    html,
    data: {
      type: 'receipt',
      standalone: true,
      company: context.company,
      quotation: quote,
      party,
      items: detail.items,
      receiptNumber,
    },
    outputPath,
  });
  return { ...artifact, receiptNumber };
}

export async function renderStandaloneReceipt(
  context: PdfContext,
  input: {
    partyName: string;
    date: string;
    items: Array<{
      description: string;
      qty: number;
      unitPriceCents: number;
    }>;
    notes?: string;
    number?: string;
  },
  outputPath?: string,
): Promise<PdfArtifact & { receiptNumber: string }> {
  const party = resolveParty(context.db, input.partyName, 'customer');
  const lines: PdfLine[] = input.items.map((item) => ({
    description: item.description,
    qty: item.qty,
    unitPriceCents: item.unitPriceCents,
    amountCents: Math.round(item.qty * item.unitPriceCents),
  }));
  const totalCents = lines.reduce(
    (sum, line) => sum + line.amountCents,
    0,
  );
  const receiptNumber =
    input.number ??
    nextStandaloneReceiptNumber(context, input.date, party.party_no);
  const document: PdfDocument = {
    title: 'Receipt',
    number: receiptNumber,
    statusLabel: 'issued',
    watermark: null,
    partyLabel: '客戶 / Received from',
    party: {
      name: party.name,
      brNumber: party.br_number,
      address: party.address,
      phone: party.phone,
      email: party.email,
    },
    meta: [
      { label: '收款日期 / Date', value: input.date },
      {
        label: '付款方式 / Method',
        value: 'Receipt (standalone)',
      },
      { label: '參考 / Reference', value: '-' },
      { label: '貨幣 / Currency', value: 'HKD' },
    ],
    lines,
    totalCents,
    totalLabel: '已收款項 / Amount received',
    notes:
      input.notes ||
      '已收到上述款項，特此確認。\nReceived with thanks.',
    terms: null,
    footerNote: '政行助手 · Receipt',
  };

  const html = renderDocumentHtml(document, context.company);
  const artifact = await writeArtifact({
    context,
    docType: 'receipt_pdf',
    entityType: 'party',
    entityId: party.id,
    filenameBase: `${context.company.code}_${receiptNumber}`,
    subdirectory: path.join('receipts', receiptNumber),
    html,
    data: {
      type: 'receipt',
      standalone: true,
      company: context.company,
      party,
      items: input.items,
      totalCents,
      notes: input.notes ?? null,
      receiptNumber,
    },
    outputPath,
  });
  return { ...artifact, receiptNumber };
}

export async function renderCreditNotePdf(
  context: PdfContext,
  creditNoteNumber: string,
  outputPath?: string,
): Promise<PdfArtifact> {
  const detail = getCreditNote(context.db, creditNoteNumber);
  const creditNote = detail.creditNote;
  const document: PdfDocument = {
    title: 'Credit Note',
    number: creditNote.number,
    statusLabel: creditNote.status,
    watermark: creditNote.status === 'void' ? 'VOID' : null,
    partyLabel: '客戶 / Customer',
    party: {
      name: detail.party.name,
      brNumber: detail.party.br_number,
      address: detail.party.address,
      phone: detail.party.phone,
      email: detail.party.email,
    },
    meta: [
      { label: '發出日期 / Issue date', value: creditNote.issue_date },
      { label: '發票 / Invoice', value: detail.invoiceNumber },
      { label: '貨幣 / Currency', value: creditNote.currency },
    ],
    lines: detail.items.map((item) => ({
      description: item.description,
      qty: item.qty,
      unitPriceCents: item.unit_price_cents,
      amountCents: item.amount_cents,
    })),
    subtotalCents: creditNote.subtotal_cents,
    totalCents: creditNote.total_cents,
    totalLabel: '貸項總額 / Credit total',
    notes: creditNote.reason,
    terms:
      '此貸項通知書會扣減相關發票嘅應收餘額。\nThis credit note reduces the outstanding balance of the referenced invoice.',
    footerNote: '政行助手 · Credit Note',
  };

  const html = renderDocumentHtml(document, context.company);
  return writeArtifact({
    context,
    docType: 'credit_note_pdf',
    entityType: 'credit_note',
    entityId: creditNote.id,
    filenameBase: `${context.company.code}_${creditNote.number}`,
    subdirectory: path.join('credit-notes', creditNote.number),
    html,
    data: {
      type: 'credit_note',
      company: context.company,
      creditNote,
      party: detail.party,
      invoiceNumber: detail.invoiceNumber,
      items: detail.items,
      journal: detail.journal,
    },
    outputPath,
  });
}
