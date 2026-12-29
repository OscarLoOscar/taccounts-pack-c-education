import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../src/db/connection.ts';
import { initializeProject } from '../src/db/seed.ts';
import { companyDbPath, getProjectPaths } from '../src/lib/paths.ts';
import { getCompanyByCode } from '../src/repositories/platform-repo.ts';
import { acceptQuote, createQuote } from '../src/services/quotes.ts';
import { issueInvoice } from '../src/services/invoices.ts';
import {
  confirmUploads,
  editUploadItem,
  getUploadBatchCard,
  intakeUpload,
  latestOpenBatch,
  listUploadHistory,
  matchUploadItem,
  prepareUploads,
} from '../src/services/upload-intake.ts';
import type { DropboxClient } from '../src/dropbox/client.ts';
import { closePdfRenderer } from '../src/pdf/render.ts';
import { serviceDocumentPath } from '../src/dropbox/service-upload.ts';
import type { ReceiptExtraction, ReceiptOcr } from '../src/ocr/types.ts';

function setup() {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), 'lobster-upload-intake-'),
  );
  const paths = getProjectPaths(root);
  initializeProject(paths);
  const platformDb = openDatabase(paths.platformDb);
  const company = getCompanyByCode(platformDb, 'TEST01');
  assert.ok(company);
  const db = openDatabase(companyDbPath(root, 'TEST01'));
  return {
    paths,
    company,
    db,
    cleanup: () => {
      db.close();
      platformDb.close();
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}

function fakeOcr(extraction: Partial<ReceiptExtraction> = {}): ReceiptOcr {
  return async () => ({
    extraction: {
      document_type: 'bank_transfer_receipt',
      company_name: 'TEST BANK',
      quote_number: null,
      invoice_number: null,
      amount_cents: 300_000,
      currency: 'HKD',
      payment_date: '2026-11-25',
      payer: 'B Customer',
      payee: 'B Company',
      bank_reference: 'FPS-TEST-001',
      confidence: 0.95,
      warnings: [],
      ...extraction,
    },
    visionText: 'fake',
    tesseractText: 'fake',
    model: 'fake',
  });
}

test('intakes a batch, detects exact duplicate, and prepares filing', async () => {
  const context = setup();
  try {
    const source = path.resolve('samples/phase3/receipt.pdf');
    const first = await intakeUpload({
      db: context.db,
      paths: context.paths,
      company: context.company,
      groupJid: '120363000000000000@g.us',
      accountId: 'test01',
      uploaderExternalId: '67899888',
      sourceMessageId: 'msg-1',
      imagePath: source,
      ocr: fakeOcr(),
    });
    assert.equal(first.status, 'needs_review');
    assert.equal(first.sequenceNo, 1);

    const second = await intakeUpload({
      db: context.db,
      paths: context.paths,
      company: context.company,
      groupJid: '120363000000000000@g.us',
      accountId: 'test01',
      uploaderExternalId: '67899888',
      sourceMessageId: 'msg-2',
      imagePath: source,
      ocr: fakeOcr(),
    });
    assert.equal(second.status, 'duplicate');
    assert.equal(second.duplicateOf, first.itemId);

    const card = getUploadBatchCard(context.db, first.batchId);
    assert.equal(card.items.length, 2);
    assert.equal(card.items[0]?.sequence_no, 1);
    assert.equal(card.items[1]?.status, 'duplicate');

    const prepared = prepareUploads({
      db: context.db,
      batchId: first.batchId,
      targets: ['1', '2'],
      fileType: 'receipt',
      actor: '98765432',
    });
    assert.equal(prepared.prepared.length, 1);
    assert.equal(prepared.skipped.length, 1);
    assert.equal(prepared.prepared[0]?.status, 'ready_to_confirm');
  } finally {
    context.cleanup();
  }
});

test('confirms a prepared receipt and archives it to Dropbox', async () => {
  const context = setup();
  try {
    const quote = createQuote(context.db, {
      partyName: 'B Customer',
      caseDate: '2026-11-26',
      items: [
        {
          description: 'Service',
          qty: 1,
          unitPriceCents: 300_000,
          accountCode: '4100',
        },
      ],
    });
    const accepted = acceptQuote(context.db, {
      quoteNumber: quote.quotation.number,
    });
    const invoice = issueInvoice(context.db, {
      quoteNumber: accepted.quotation.number,
      issueDate: '2026-11-26',
      dueDate: '2026-12-26',
    });
    const source = path.resolve('samples/phase3/receipt.pdf');
    const first = await intakeUpload({
      db: context.db,
      paths: context.paths,
      company: context.company,
      groupJid: '120363000000000001@g.us',
      accountId: 'test01',
      uploaderExternalId: '67899888',
      sourceMessageId: 'confirm-1',
      imagePath: source,
      ocr: fakeOcr({ invoice_number: invoice.invoice.number }),
    });
    prepareUploads({
      db: context.db,
      batchId: first.batchId,
      targets: ['1'],
      fileType: 'receipt',
      actor: '98765432',
    });
    const uploads: string[] = [];
    const client = {
      uploadFile: async (remote: string) => {
        uploads.push(remote);
        return { path_display: remote, rev: 'rev1' };
      },
    } as unknown as DropboxClient;
    const result = await confirmUploads({
      db: context.db,
      paths: context.paths,
      company: context.company,
      batchId: first.batchId,
      targets: ['1'],
      actor: '98765432',
      dropboxClient: client,
      dropboxRootPath: '/Apps/LobsterAccounting-Test',
    });
    assert.equal(result.confirmed.length, 1);
    assert.ok(result.confirmed[0]?.paymentNumber);
    assert.match(
      result.confirmed[0]?.dropboxPath ?? '',
      /\/companies\/TEST01\/receipts\/2026\/11\//,
    );
    assert.equal(uploads.length, 2);
    assert.match(
      result.confirmed[0]?.receiptDropboxPath ?? '',
      /\/companies\/TEST01\/receipts\/RCT-/,
    );
  } finally {
    await closePdfRenderer();
    context.cleanup();
  }
});

test('builds service Dropbox document paths', () => {
  assert.equal(
    serviceDocumentPath('/', 'A', 'quotation', '202611260010101', 'q.pdf'),
    '/companies/A/quotations/202611260010101/q.pdf',
  );
  assert.equal(
    serviceDocumentPath('/Apps/Test', 'A', 'receipt', 'RCT-20261126-01', 'r.pdf'),
    '/Apps/Test/companies/A/receipts/RCT-20261126-01/r.pdf',
  );
});


test('manually edits OCR data and matches an invoice', async () => {
  const context = setup();
  try {
    const quote = createQuote(context.db, {
      partyName: 'B Customer',
      caseDate: '2026-11-26',
      items: [
        {
          description: 'Service',
          qty: 1,
          unitPriceCents: 3_000,
          accountCode: '4100',
        },
      ],
    });
    const accepted = acceptQuote(context.db, {
      quoteNumber: quote.quotation.number,
    });
    const invoice = issueInvoice(context.db, {
      quoteNumber: accepted.quotation.number,
      issueDate: '2026-11-26',
      dueDate: '2026-12-26',
    });
    const source = path.resolve('samples/phase3/receipt.pdf');
    const intake = await intakeUpload({
      db: context.db,
      paths: context.paths,
      company: context.company,
      groupJid: '120363000000000002@g.us',
      accountId: 'test01',
      uploaderExternalId: '67899888',
      sourceMessageId: 'edit-1',
      imagePath: source,
      ocr: fakeOcr({ invoice_number: null }),
    });
    const edited = editUploadItem({
      db: context.db,
      batchId: intake.batchId,
      sequenceNo: 1,
      actor: '98765432',
      edit: {
        amountCents: 3_000,
        paymentDate: '2026-11-26',
        bankReference: 'HAND-001',
      },
    });
    assert.equal(edited.status, 'needs_review');
    const extraction = JSON.parse(edited.extraction_json ?? '{}');
    assert.equal(extraction.amount_cents, 3_000);
    assert.equal(extraction.bank_reference, 'HAND-001');

    const matched = matchUploadItem({
      db: context.db,
      batchId: intake.batchId,
      sequenceNo: 1,
      actor: '98765432',
      invoiceNumber: invoice.invoice.number,
    });
    const matchedExtraction = JSON.parse(
      matched.extraction_json ?? '{}',
    );
    assert.equal(matchedExtraction.invoice_number, invoice.invoice.number);
  } finally {
    context.cleanup();
  }
});


test('blocks confirm for a multi-document PDF until reviewed', async () => {
  const context = setup();
  try {
    const source = path.resolve('samples/phase3/receipt.pdf');
    const intake = await intakeUpload({
      db: context.db,
      paths: context.paths,
      company: context.company,
      groupJid: '120363000000000003@g.us',
      accountId: 'test01',
      uploaderExternalId: '67899888',
      sourceMessageId: 'multi-1',
      imagePath: source,
      ocr: fakeOcr({
        multi_document: true,
        page_count: 2,
      }),
    });
    prepareUploads({
      db: context.db,
      batchId: intake.batchId,
      targets: ['1'],
      fileType: 'receipt',
      actor: '98765432',
    });
    const client = {
      uploadFile: async (remote: string) => ({
        path_display: remote,
        rev: 'rev1',
      }),
    } as unknown as DropboxClient;
    const result = await confirmUploads({
      db: context.db,
      paths: context.paths,
      company: context.company,
      batchId: intake.batchId,
      targets: ['1'],
      actor: '98765432',
      dropboxClient: client,
      dropboxRootPath: '/',
    });
    assert.equal(result.confirmed.length, 0);
    assert.equal(result.failures.length, 1);
    assert.equal(result.failures[0]?.code, 'multi_document');
  } finally {
    context.cleanup();
  }
});


test('confirms a batch in multiple subsets', async () => {
  const context = setup();
  try {
    const invoiceNumbers: string[] = [];
    for (let index = 0; index < 2; index += 1) {
      const quote = createQuote(context.db, {
        partyName: 'B Customer',
        caseDate: '2026-11-26',
        items: [
          {
            description: 'Service',
            qty: 1,
            unitPriceCents: 300_000,
            accountCode: '4100',
          },
        ],
      });
      const accepted = acceptQuote(context.db, {
        quoteNumber: quote.quotation.number,
      });
      const invoice = issueInvoice(context.db, {
        quoteNumber: accepted.quotation.number,
        issueDate: '2026-11-26',
        dueDate: '2026-12-26',
      });
      invoiceNumbers.push(invoice.invoice.number);
    }

    const first = await intakeUpload({
      db: context.db,
      paths: context.paths,
      company: context.company,
      groupJid: '120363000000000004@g.us',
      accountId: 'test01',
      uploaderExternalId: '67899888',
      sourceMessageId: 'subset-1',
      imagePath: path.resolve('samples/phase3/receipt.pdf'),
      ocr: fakeOcr({ invoice_number: invoiceNumbers[0] }),
    });
    await intakeUpload({
      db: context.db,
      paths: context.paths,
      company: context.company,
      groupJid: '120363000000000004@g.us',
      accountId: 'test01',
      uploaderExternalId: '67899888',
      sourceMessageId: 'subset-2',
      imagePath: path.resolve('samples/phase3/invoice.pdf'),
      ocr: fakeOcr({
        invoice_number: invoiceNumbers[1],
        bank_reference: 'SUBSET-2',
      }),
    });
    prepareUploads({
      db: context.db,
      batchId: first.batchId,
      targets: ['1', '2'],
      fileType: 'receipt',
      actor: '98765432',
    });
    const client = {
      uploadFile: async (remote: string) => ({
        path_display: remote,
        rev: 'rev1',
      }),
    } as unknown as DropboxClient;

    const firstConfirm = await confirmUploads({
      db: context.db,
      paths: context.paths,
      company: context.company,
      batchId: first.batchId,
      targets: ['1'],
      actor: '98765432',
      dropboxClient: client,
      dropboxRootPath: '/',
    });
    assert.equal(firstConfirm.confirmed.length, 1);
    const actionable = latestOpenBatch(context.db, {
      groupJid: '120363000000000004@g.us',
      accountId: 'test01',
      includePartiallyFiled: true,
    });
    assert.ok(actionable);
    assert.equal(actionable.status, 'partially_filed');

    const secondConfirm = await confirmUploads({
      db: context.db,
      paths: context.paths,
      company: context.company,
      batchId: actionable.id,
      targets: ['2'],
      actor: '98765432',
      dropboxClient: client,
      dropboxRootPath: '/',
    });
    assert.equal(secondConfirm.confirmed.length, 1);
  } finally {
    await closePdfRenderer();
    context.cleanup();
  }
});


test('continues confirming other items when one item fails', async () => {
  const context = setup();
  try {
    const quote = createQuote(context.db, {
      partyName: 'B Customer',
      caseDate: '2026-11-26',
      items: [
        {
          description: 'Service',
          qty: 1,
          unitPriceCents: 300_000,
          accountCode: '4100',
        },
      ],
    });
    const accepted = acceptQuote(context.db, {
      quoteNumber: quote.quotation.number,
    });
    const invoice = issueInvoice(context.db, {
      quoteNumber: accepted.quotation.number,
      issueDate: '2026-11-26',
      dueDate: '2026-12-26',
    });
    const first = await intakeUpload({
      db: context.db,
      paths: context.paths,
      company: context.company,
      groupJid: '120363000000000005@g.us',
      accountId: 'test01',
      uploaderExternalId: '67899888',
      sourceMessageId: 'continue-1',
      imagePath: path.resolve('samples/phase3/receipt.pdf'),
      ocr: fakeOcr({ invoice_number: null, bank_reference: 'NO-INV' }),
    });
    await intakeUpload({
      db: context.db,
      paths: context.paths,
      company: context.company,
      groupJid: '120363000000000005@g.us',
      accountId: 'test01',
      uploaderExternalId: '67899888',
      sourceMessageId: 'continue-2',
      imagePath: path.resolve('samples/phase3/invoice.pdf'),
      ocr: fakeOcr({
        invoice_number: invoice.invoice.number,
        bank_reference: 'HAS-INV',
      }),
    });
    prepareUploads({
      db: context.db,
      batchId: first.batchId,
      targets: ['1', '2'],
      fileType: 'receipt',
      actor: '98765432',
    });
    const client = {
      uploadFile: async (remote: string) => ({
        path_display: remote,
        rev: 'rev1',
      }),
    } as unknown as DropboxClient;
    const result = await confirmUploads({
      db: context.db,
      paths: context.paths,
      company: context.company,
      batchId: first.batchId,
      targets: ['1', '2'],
      actor: '98765432',
      dropboxClient: client,
      dropboxRootPath: '/',
    });
    assert.equal(result.confirmed.length, 1);
    assert.equal(result.failures.length, 1);
    assert.equal(result.failures[0]?.sequenceNo, 1);
    assert.equal(result.failures[0]?.code, 'no_invoice');
    assert.equal(result.confirmed[0]?.sequenceNo, 2);
  } finally {
    await closePdfRenderer();
    context.cleanup();
  }
});

test('accepts a .docx as an archive-only upload without OCR', async () => {
  const context = setup();
  try {
    const source = path.join(context.paths.root, 'timetable.docx');
    fs.writeFileSync(source, 'PK\u0003\u0004fake-docx');

    let ocrCalled = false;
    const result = await intakeUpload({
      db: context.db,
      paths: context.paths,
      company: context.company,
      groupJid: '120363000000000000@g.us',
      accountId: 'test01',
      uploaderExternalId: '67899888',
      sourceMessageId: 'docx-1',
      imagePath: source,
      ocr: async () => {
        ocrCalled = true;
        throw new Error('OCR should not run for .docx');
      },
      documentOcr: async () => null,
    });

    assert.equal(ocrCalled, false);
    assert.equal(result.status, 'needs_review');
    assert.equal(result.extraction, null);

    const card = getUploadBatchCard(context.db, result.batchId);
    assert.equal(card.items.length, 1);
    assert.equal(
      card.items[0]?.mime_type,
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    );
    assert.equal(card.items[0]?.extraction, null);

    const prepared = prepareUploads({
      db: context.db,
      batchId: result.batchId,
      targets: ['1'],
      fileType: 'other',
      actor: '98765432',
    });
    assert.equal(prepared.prepared.length, 1);
    assert.equal(prepared.prepared[0]?.status, 'ready_to_confirm');
  } finally {
    context.cleanup();
  }
});

test('intakes a .docx with text extraction when document OCR returns data', async () => {
  const context = setup();
  try {
    const source = path.join(context.paths.root, 'invoice.docx');
    fs.writeFileSync(source, 'PK\u0003\u0004fake-docx');

    const result = await intakeUpload({
      db: context.db,
      paths: context.paths,
      company: context.company,
      groupJid: '120363000000000000@g.us',
      accountId: 'test01',
      uploaderExternalId: '67899888',
      sourceMessageId: 'docx-text-1',
      imagePath: source,
      originalFilename: 'Invoice ABC.docx',
      documentOcr: async () => ({
        extraction: {
          document_type: 'invoice_document',
          company_name: 'ABC Ltd',
          quote_number: null,
          invoice_number: 'INV-20261201-001-01',
          amount_cents: 150_000,
          currency: 'HKD',
          payment_date: '2026-12-01',
          payer: 'ABC Ltd',
          payee: 'LAC',
          bank_reference: null,
          confidence: 0.9,
          warnings: [],
        },
        visionText: 'Invoice INV-20261201-001-01 Amount 1500 ABC Ltd',
        tesseractText: '',
        model: 'fake-text',
      }),
    });

    assert.equal(result.status, 'needs_review');
    assert.equal(
      result.extraction?.invoice_number,
      'INV-20261201-001-01',
    );
    assert.equal(result.extraction?.amount_cents, 150_000);

    const card = getUploadBatchCard(context.db, result.batchId);
    assert.equal(
      card.items[0]?.original_filename,
      'Invoice ABC.docx',
    );
    assert.equal(
      card.items[0]?.extraction?.invoice_number,
      'INV-20261201-001-01',
    );
  } finally {
    context.cleanup();
  }
});

test('creates a renewal when a BR document is confirmed', async () => {
  const context = setup();
  try {
    const source = path.join(context.paths.root, 'br.docx');
    fs.writeFileSync(source, 'PK\u0003\u0004fake-docx');
    const intake = await intakeUpload({
      db: context.db,
      paths: context.paths,
      company: context.company,
      groupJid: '120363000000000000@g.us',
      accountId: 'test01',
      uploaderExternalId: '67899888',
      sourceMessageId: 'br-1',
      imagePath: source,
      documentOcr: async () => ({
        extraction: {
          document_type: 'business_registration',
          company_name: 'ABC Ltd',
          quote_number: null,
          invoice_number: null,
          amount_cents: 0,
          currency: 'HKD',
          payment_date: '',
          payer: null,
          payee: null,
          bank_reference: null,
          expiry_date: '2027-03-31',
          br_number: '12345678',
          confidence: 0.95,
          warnings: [],
        },
        visionText: '商業登記證 ABC Ltd 有效至 2027-03-31',
        tesseractText: '',
        model: 'fake-text',
      }),
    });
    prepareUploads({
      db: context.db,
      batchId: intake.batchId,
      targets: ['1'],
      fileType: 'other',
      actor: '98765432',
    });
    const client = {
      uploadFile: async (remote: string) => ({
        path_display: remote,
        rev: 'rev1',
      }),
    } as unknown as DropboxClient;
    const result = await confirmUploads({
      db: context.db,
      paths: context.paths,
      company: context.company,
      batchId: intake.batchId,
      targets: ['1'],
      actor: '98765432',
      dropboxClient: client,
      dropboxRootPath: '/',
    });
    assert.equal(result.confirmed.length, 1);
    assert.equal(
      result.confirmed[0]?.renewal?.expiryDate,
      '2027-03-31',
    );
    const row = context.db
      .prepare(
        'SELECT * FROM renewals WHERE upload_item_id = ?',
      )
      .get(intake.itemId) as
      | { expiry_date: string; document_type: string }
      | undefined;
    assert.ok(row);
    assert.equal(row.expiry_date, '2027-03-31');
    assert.equal(row.document_type, 'br');
  } finally {
    context.cleanup();
  }
});

test('assigns a short batch number and resolves it', async () => {
  const context = setup();
  try {
    const intake = await intakeUpload({
      db: context.db,
      paths: context.paths,
      company: context.company,
      groupJid: '120363000000000000@g.us',
      accountId: 'test01',
      uploaderExternalId: '67899888',
      sourceMessageId: 'short-batch-1',
      imagePath: path.resolve('samples/phase3/receipt.pdf'),
      ocr: fakeOcr(),
    });
    const card = getUploadBatchCard(context.db, intake.batchId);
    assert.match(card.batch.batch_no ?? '', /^[A-Z]{2}\d{4}$/);

    const byShort = getUploadBatchCard(
      context.db,
      card.batch.batch_no!,
    );
    assert.equal(byShort.batch.id, intake.batchId);

    const history = listUploadHistory(context.db, {
      batchId: card.batch.batch_no!.toLowerCase(),
      includeItems: true,
    });
    assert.equal(history.length, 1);
    assert.equal(history[0]?.id, intake.batchId);
    assert.equal(history[0]?.batchNo, card.batch.batch_no);
  } finally {
    context.cleanup();
  }
});
