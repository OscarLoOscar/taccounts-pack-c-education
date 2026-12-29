import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../src/db/connection.ts';
import { initializeProject } from '../src/db/seed.ts';
import { companyDbPath, getProjectPaths } from '../src/lib/paths.ts';
import { getCompanyByCode } from '../src/repositories/platform-repo.ts';
import {
  acceptQuote,
  createQuote,
} from '../src/services/quotes.ts';
import { issueInvoice } from '../src/services/invoices.ts';
import {
  confirmReceiptIngest,
  getReceiptIngest,
  ingestReceipt,
} from '../src/services/receipt-ingest.ts';
import { normalizeExtraction } from '../src/ocr/extract.ts';
import type {
  ReceiptExtraction,
  ReceiptOcr,
} from '../src/ocr/types.ts';

function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lobster-receipt-'));
  const paths = getProjectPaths(root);
  initializeProject(paths);
  const platformDb = openDatabase(paths.platformDb);
  const company = getCompanyByCode(platformDb, 'TEST01');
  assert.ok(company);
  const db = openDatabase(companyDbPath(root, 'TEST01'));
  return {
    root,
    paths,
    platformDb,
    company,
    db,
    cleanup: () => {
      db.close();
      platformDb.close();
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}

function fakeOcr(extraction: ReceiptExtraction): ReceiptOcr {
  return async () => ({
    extraction,
    visionText: 'fake vision OCR',
    tesseractText: 'fake tesseract OCR',
    model: 'fake',
  });
}

function writeFakeImage(root: string, name: string): string {
  const filePath = path.join(root, name);
  fs.writeFileSync(filePath, Buffer.from('fake-image-bytes'));
  return filePath;
}

test('normalises receipt OCR fields', () => {
  const extraction = normalizeExtraction(
    {
      amount: 'HK$1,234.50',
      payment_date: '25/11/2026',
      invoice_number: 'inv-20261124-01',
      quote_number: '202611230103',
      confidence: '93%',
      payer: 'ABC Ltd',
      bank_reference: 'FPS-123',
      warnings: [],
    },
    {
      visionText: '1,234.50 25/11/2026',
      tesseractText: '1,234.50 25/11/2026',
    },
  );
  assert.equal(extraction.amount_cents, 123450);
  assert.equal(extraction.payment_date, '2026-11-25');
  assert.equal(extraction.invoice_number, 'INV-20261124-01');
  assert.equal(extraction.quote_number, '202611230103');
  assert.equal(extraction.confidence, 0.93);
});

test('normalises BR expiry dates and registration numbers', () => {
  const extraction = normalizeExtraction(
    {
      document_type: 'business_registration',
      expiry_date: '31/3/2027',
      br_number: 12345678,
      warnings: [],
    },
    { visionText: '', tesseractText: '' },
    { defaultDate: false },
  );
  assert.equal(extraction.document_type, 'business_registration');
  assert.equal(extraction.expiry_date, '2027-03-31');
  assert.equal(extraction.br_number, '12345678');
  assert.equal(extraction.payment_date, '');
});

test('ingests an invoice receipt, stages pending payment, and confirms once', async () => {
  const context = setup();
  try {
    const quote = createQuote(context.db, {
      partyName: 'Phase 6 Test Customer',
      caseDate: '2026-11-23',
      items: [
        {
          description: 'Consulting',
          qty: 1,
          unitPriceCents: 50_000,
          accountCode: '4100',
        },
      ],
    });
    const accepted = acceptQuote(context.db, {
      quoteNumber: quote.quotation.number,
    });
    const invoice = issueInvoice(context.db, {
      quoteNumber: accepted.quotation.number,
      issueDate: '2026-11-24',
      dueDate: '2026-12-24',
    });

    const imagePath = writeFakeImage(context.root, 'receipt.png');
    const extraction: ReceiptExtraction = {
      document_type: 'bank_transfer_receipt',
      company_name: 'openclaw_account',
      quote_number: null,
      invoice_number: invoice.invoice.number,
      amount_cents: 50_000,
      currency: 'HKD',
      payment_date: '2026-11-25',
      payer: 'Phase 6 Test Customer',
      payee: 'openclaw_account',
      bank_reference: 'FPS-PHASE6-001',
      confidence: 0.96,
      warnings: [],
    };

    const ingested = await ingestReceipt({
      company: context.company,
      db: context.db,
      paths: context.paths,
      imagePath,
      ocr: fakeOcr(extraction),
    });

    assert.equal(ingested.status, 'pending');
    assert.ok(ingested.paymentId);
    assert.match(ingested.paymentNumber ?? '', /^RCT-\d{8}-\d{3}-\d{2}$/);
    assert.equal(ingested.needsConfirmation, true);
    assert.equal(ingested.match.method, 'invoice_number');

    const pending = context.db
      .prepare('SELECT status FROM payments WHERE id = ?')
      .get(ingested.paymentId) as { status: string };
    assert.equal(pending.status, 'pending');

    const confirmed = await confirmReceiptIngest({
      company: context.company,
      db: context.db,
      paths: context.paths,
      ingestId: ingested.ingestId,
      skipPdf: true,
    });
    assert.equal(confirmed.status, 'confirmed');
    assert.equal(confirmed.invoiceNumber, invoice.invoice.number);

    const paid = context.db
      .prepare('SELECT status, paid_cents FROM invoices WHERE id = ?')
      .get(invoice.invoice.id) as {
      status: string;
      paid_cents: number;
    };
    assert.equal(paid.status, 'paid');
    assert.equal(paid.paid_cents, 50_000);

    const payment = context.db
      .prepare('SELECT status FROM payments WHERE id = ?')
      .get(confirmed.paymentId) as { status: string };
    assert.equal(payment.status, 'confirmed');

    const ingestRow = getReceiptIngest(context.db, ingested.ingestId);
    assert.equal(ingestRow.status, 'confirmed');

    // Duplicate image must not create another payment.
    const duplicate = await ingestReceipt({
      company: context.company,
      db: context.db,
      paths: context.paths,
      imagePath,
      ocr: fakeOcr(extraction),
    });
    assert.equal(duplicate.status, 'duplicate');
    const documentCount = context.db
      .prepare('SELECT COUNT(*) AS total FROM documents')
      .get() as { total: number };
    assert.equal(documentCount.total, 1);
  } finally {
    context.cleanup();
  }
});

test('quote-only receipt issues an invoice on confirmation', async () => {
  const context = setup();
  try {
    const quote = createQuote(context.db, {
      partyName: 'Quote Only Customer',
      caseDate: '2026-11-23',
      items: [
        {
          description: 'Setup service',
          qty: 1,
          unitPriceCents: 30_000,
          accountCode: '4100',
        },
      ],
    });
    acceptQuote(context.db, { quoteNumber: quote.quotation.number });

    const imagePath = writeFakeImage(context.root, 'quote-receipt.png');
    const extraction: ReceiptExtraction = {
      document_type: 'bank_transfer_receipt',
      company_name: 'openclaw_account',
      quote_number: quote.quotation.number,
      invoice_number: null,
      amount_cents: 30_000,
      currency: 'HKD',
      payment_date: '2026-11-26',
      payer: 'Quote Only Customer',
      payee: 'openclaw_account',
      bank_reference: 'FPS-QUOTE-001',
      confidence: 0.93,
      warnings: [],
    };

    const ingested = await ingestReceipt({
      company: context.company,
      db: context.db,
      paths: context.paths,
      imagePath,
      ocr: fakeOcr(extraction),
    });
    assert.equal(ingested.status, 'pending');
    assert.equal(ingested.needsInvoice, true);
    assert.equal(ingested.paymentId, undefined);

    const confirmed = await confirmReceiptIngest({
      company: context.company,
      db: context.db,
      paths: context.paths,
      ingestId: ingested.ingestId,
      skipPdf: true,
    });
    assert.equal(confirmed.status, 'confirmed');
    assert.ok(confirmed.invoiceNumber);
    assert.equal(confirmed.quoteNumber, quote.quotation.number);

    const invoice = context.db
      .prepare('SELECT status, paid_cents, total_cents FROM invoices WHERE number = ?')
      .get(confirmed.invoiceNumber) as {
      status: string;
      paid_cents: number;
      total_cents: number;
    };
    assert.equal(invoice.total_cents, 30_000);
    assert.equal(invoice.paid_cents, 30_000);
    assert.equal(invoice.status, 'paid');
  } finally {
    context.cleanup();
  }
});
