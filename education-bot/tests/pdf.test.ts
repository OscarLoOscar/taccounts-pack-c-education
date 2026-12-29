import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../src/db/connection.ts';
import { initializeProject } from '../src/db/seed.ts';
import { companyDbPath, getProjectPaths } from '../src/lib/paths.ts';
import {
  getCompanyByCode,
  setCompanyBank,
} from '../src/repositories/platform-repo.ts';
import { createQuote, reviseQuote, acceptQuote } from '../src/services/quotes.ts';
import {
  issueInvoice,
  resolveInvoiceReference,
} from '../src/services/invoices.ts';
import {
  getPaymentByNumber,
  recordPayment,
  resolveReceiptReference,
} from '../src/services/payments.ts';
import {
  renderInvoicePdf,
  renderQuotationPdf,
  renderReceiptPdf,
} from '../src/pdf/documents.ts';
import { closePdfRenderer } from '../src/pdf/render.ts';

function isPdf(filePath: string): boolean {
  const header = fs.readFileSync(filePath).subarray(0, 5).toString('utf8');
  return header === '%PDF-';
}

test('renders quotation, invoice, and receipt PDFs with audit records', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lobster-pdf-'));
  const paths = getProjectPaths(root);
  initializeProject(paths);

  const platformDb = openDatabase(paths.platformDb);
  const companyDb = openDatabase(companyDbPath(root, 'TEST01'));

  try {
    setCompanyBank(platformDb, {
      code: 'TEST01',
      bankName: 'HSBC',
      bankAccountName: 'openclaw_account',
      bankAccountNumber: '123-456-789',
      fpsId: 'FPS-1234567',
    });
    const company = getCompanyByCode(platformDb, 'TEST01');
    assert.ok(company);

    const quote1 = createQuote(companyDb, {
      partyName: 'ABC Ltd',
      caseDate: '2026-11-23',
      items: [
        {
          description: 'Consulting service 顧問服務',
          qty: 1,
          unitPriceCents: 1_000_000,
          accountCode: '4100',
        },
        {
          description: 'Software licence 軟件授權',
          qty: 2,
          unitPriceCents: 250_000,
          accountCode: '4000',
        },
      ],
    });
    const quote2 = reviseQuote(companyDb, {
      quoteNumber: quote1.quotation.number,
    });
    const accepted = acceptQuote(companyDb, {
      quoteNumber: quote2.quotation.number,
    });
    const invoice = issueInvoice(companyDb, {
      quoteNumber: accepted.quotation.number,
      issueDate: '2026-11-24',
      dueDate: '2026-12-24',
    });
    const payment = recordPayment(companyDb, {
      direction: 'in',
      partyName: 'ABC Ltd',
      paymentDate: '2026-11-25',
      amountCents: 1_500_000,
      method: 'bank',
      bankRef: 'FPS-998877',
      allocations: [
        {
          invoiceNumber: invoice.invoice.number,
          amountCents: 1_500_000,
        },
      ],
    });
    assert.ok(payment.payment.number);
    const paymentByNumber = getPaymentByNumber(
      companyDb,
      payment.payment.number!,
    );
    assert.equal(paymentByNumber.payment.id, payment.payment.id);

    assert.equal(
      resolveInvoiceReference(
        companyDb,
        invoice.invoice.number,
      )?.invoice.id,
      invoice.invoice.id,
    );
    assert.equal(
      resolveInvoiceReference(
        companyDb,
        invoice.invoice.number.toLowerCase(),
      )?.invoice.id,
      invoice.invoice.id,
    );
    assert.equal(
      resolveInvoiceReference(
        companyDb,
        accepted.quotation.number,
      )?.invoice.id,
      invoice.invoice.id,
    );
    const compactInvoice = invoice.invoice.number
      .replace('INV-', '')
      .replace('-', '');
    assert.equal(
      resolveInvoiceReference(companyDb, compactInvoice)?.invoice.id,
      invoice.invoice.id,
    );

    assert.equal(
      resolveReceiptReference(
        companyDb,
        payment.payment.number!,
      )?.payment.id,
      payment.payment.id,
    );
    assert.equal(
      resolveReceiptReference(
        companyDb,
        payment.payment.number!.toLowerCase(),
      )?.payment.id,
      payment.payment.id,
    );
    assert.equal(
      resolveReceiptReference(
        companyDb,
        invoice.invoice.number,
      )?.payment.id,
      payment.payment.id,
    );
    assert.equal(
      resolveReceiptReference(
        companyDb,
        compactInvoice,
      )?.payment.id,
      payment.payment.id,
    );
    assert.equal(
      resolveReceiptReference(
        companyDb,
        accepted.quotation.number,
      )?.payment.id,
      payment.payment.id,
    );

    const context = { root, db: companyDb, company };
    const quote1Pdf = await renderQuotationPdf(
      context,
      quote1.quotation.number,
    );
    const quote2Pdf = await renderQuotationPdf(
      context,
      accepted.quotation.number,
    );
    const invoicePdf = await renderInvoicePdf(
      context,
      invoice.invoice.number,
    );
    const receiptPdf = await renderReceiptPdf(
      context,
      payment.payment.id,
    );

    for (const artifact of [
      quote1Pdf,
      quote2Pdf,
      invoicePdf,
      receiptPdf,
    ]) {
      assert.ok(fs.existsSync(artifact.pdfPath));
      assert.ok(isPdf(artifact.pdfPath), `${artifact.pdfPath} is a PDF`);
      assert.ok(artifact.sizeBytes > 5_000);
      assert.equal(artifact.sha256.length, 64);
    }

    const quoteHtml = fs.readFileSync(quote2Pdf.htmlPath, 'utf8');
    assert.ok(quoteHtml.includes('openclaw_account'));
    assert.ok(quoteHtml.includes(accepted.quotation.number));
    assert.ok(quoteHtml.includes('lang="zh-Hant"'));
    assert.ok(quoteHtml.includes('SUPERSEDED') === false);
    assert.ok(quoteHtml.includes('ACCEPTED'));

    const supersededHtml = fs.readFileSync(quote1Pdf.htmlPath, 'utf8');
    assert.ok(supersededHtml.includes('SUPERSEDED'));

    const receiptHtml = fs.readFileSync(receiptPdf.htmlPath, 'utf8');
    assert.ok(receiptHtml.includes(payment.payment.number ?? 'RCT-'));
    assert.ok(receiptHtml.includes('已收到'));

    const documents = companyDb
      .prepare('SELECT doc_type, entity_type, sha256 FROM documents ORDER BY created_at')
      .all() as Array<{
      doc_type: string;
      entity_type: string;
      sha256: string;
    }>;
    assert.equal(documents.length, 4);
    assert.deepEqual(
      documents.map((row) => row.doc_type).sort(),
      ['invoice_pdf', 'quotation_pdf', 'quotation_pdf', 'receipt_pdf'],
    );

    const storedQuote = companyDb
      .prepare('SELECT pdf_path, data_hash FROM quotations WHERE id = ?')
      .get(accepted.quotation.id) as {
      pdf_path: string | null;
      data_hash: string | null;
    };
    assert.ok(storedQuote.pdf_path);
    assert.ok(storedQuote.data_hash);

    const storedInvoice = companyDb
      .prepare('SELECT pdf_path, data_hash FROM invoices WHERE id = ?')
      .get(invoice.invoice.id) as {
      pdf_path: string | null;
      data_hash: string | null;
    };
    assert.ok(storedInvoice.pdf_path);
    assert.ok(storedInvoice.data_hash);

    const storedPayment = companyDb
      .prepare('SELECT pdf_path FROM payments WHERE id = ?')
      .get(payment.payment.id) as { pdf_path: string | null };
    assert.ok(storedPayment.pdf_path);
  } finally {
    await closePdfRenderer();
    companyDb.close();
    platformDb.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
