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
import { createBill } from '../src/services/bills.ts';
import { recordPayment } from '../src/services/payments.ts';
import { voidBill } from '../src/services/voids.ts';
import {
  getCreditNote,
  issueCreditNote,
  voidCreditNote,
} from '../src/services/credit-notes.ts';
import { trialBalance } from '../src/services/reports.ts';
import { renderBillPdf } from '../src/pdf/documents.ts';
import { closePdfRenderer } from '../src/pdf/render.ts';

function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lobster-phase8-m1-'));
  const paths = getProjectPaths(root);
  initializeProject(paths);
  const platformDb = openDatabase(paths.platformDb);
  const company = getCompanyByCode(platformDb, 'TEST01');
  assert.ok(company);
  const db = openDatabase(companyDbPath(root, 'TEST01'));
  return {
    root,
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

function isPdf(filePath: string): boolean {
  const header = fs.readFileSync(filePath).subarray(0, 5).toString('utf8');
  return header === '%PDF-';
}

function balanceFor(
  db: ReturnType<typeof setup>['db'],
  accountCode: string,
  asOf: string,
): number {
  const tb = trialBalance(db, asOf);
  const row = tb.rows.find((item) => item.account_code === accountCode);
  return (row?.debit_cents ?? 0) - (row?.credit_cents ?? 0);
}

function createInvoice(
  db: ReturnType<typeof setup>['db'],
  amountCents = 10_000,
) {
  const quote = createQuote(db, {
    partyName: 'M1 Customer',
    caseDate: '2026-11-23',
    items: [
      {
        description: 'Service 服務',
        qty: 1,
        unitPriceCents: amountCents,
        accountCode: '4100',
      },
    ],
  });
  const accepted = acceptQuote(db, {
    quoteNumber: quote.quotation.number,
  });
  return issueInvoice(db, {
    quoteNumber: accepted.quotation.number,
    issueDate: '2026-11-24',
    dueDate: '2026-12-24',
  });
}

test('renders supplier bill PDF with paid/void watermarks and audit rows', async () => {
  const context = setup();
  try {
    const bill = createBill(context.db, {
      supplierName: '屈臣氏蒸餾水',
      supplierBillNo: '12345678',
      billDate: '2026-07-17',
      dueDate: '2026-07-31',
      items: [
        {
          description: '蒸餾水 3 箱',
          qty: 3,
          unitPriceCents: 2_000,
          accountCode: '6900',
        },
      ],
    });

    const artifact = await renderBillPdf(
      { root: context.root, db: context.db, company: context.company },
      bill.bill.number,
    );

    assert.ok(fs.existsSync(artifact.pdfPath));
    assert.ok(isPdf(artifact.pdfPath));
    assert.ok(artifact.sizeBytes > 5_000);
    assert.equal(artifact.sha256.length, 64);

    const html = fs.readFileSync(artifact.htmlPath, 'utf8');
    assert.ok(html.includes('屈臣氏蒸餾水'));
    assert.ok(html.includes(bill.bill.number));
    assert.ok(html.includes('12345678'));
    assert.ok(html.includes('供應商 / Supplier'));
    assert.ok(html.includes('應付總額'));

    const stored = context.db
      .prepare('SELECT pdf_path, data_hash FROM bills WHERE id = ?')
      .get(bill.bill.id) as {
      pdf_path: string | null;
      data_hash: string | null;
    };
    assert.ok(stored.pdf_path);
    assert.ok(stored.data_hash);

    const document = context.db
      .prepare(
        'SELECT doc_type, entity_type FROM documents WHERE entity_id = ?',
      )
      .get(bill.bill.id) as {
      doc_type: string;
      entity_type: string;
    };
    assert.equal(document.doc_type, 'bill_pdf');
    assert.equal(document.entity_type, 'bill');

    const paidBill = createBill(context.db, {
      supplierName: 'Paid Supplier',
      billDate: '2026-07-18',
      items: [
        {
          description: 'Paid item',
          qty: 1,
          unitPriceCents: 4_000,
          accountCode: '6900',
        },
      ],
    });
    recordPayment(context.db, {
      direction: 'out',
      partyName: 'Paid Supplier',
      paymentDate: '2026-07-20',
      amountCents: 4_000,
      method: 'bank',
      allocations: [
        {
          billNumber: paidBill.bill.number,
          amountCents: 4_000,
        },
      ],
    });
    const paidPdf = await renderBillPdf(
      { root: context.root, db: context.db, company: context.company },
      paidBill.bill.number,
    );
    assert.ok(fs.readFileSync(paidPdf.htmlPath, 'utf8').includes('PAID'));

    const voidedBill = createBill(context.db, {
      supplierName: 'Void Supplier',
      billDate: '2026-07-19',
      items: [
        {
          description: 'Void item',
          qty: 1,
          unitPriceCents: 1_000,
          accountCode: '6900',
        },
      ],
    });
    voidBill(context.db, {
      billNumber: voidedBill.bill.number,
      reason: 'Duplicate',
    });
    const voidPdf = await renderBillPdf(
      { root: context.root, db: context.db, company: context.company },
      voidedBill.bill.number,
    );
    assert.ok(fs.readFileSync(voidPdf.htmlPath, 'utf8').includes('VOID'));

    const audit = context.db
      .prepare(
        "SELECT COUNT(*) AS total FROM audit_log WHERE action = 'document.pdf-generated' AND entity_type = 'bill'",
      )
      .get() as { total: number };
    assert.equal(audit.total, 3);
  } finally {
    await closePdfRenderer();
    context.cleanup();
  }
});

test('credit note can be unapplied, voided, and restores AR', () => {
  const context = setup();
  try {
    const invoice = createInvoice(context.db, 10_000);

    const creditNote = issueCreditNote(context.db, {
      invoiceNumber: invoice.invoice.number,
      amountCents: 3_000,
      issueDate: '2026-11-25',
      reason: 'Return',
      applyImmediately: false,
    });
    assert.equal(creditNote.creditNote.applied_cents, 0);
    assert.equal(creditNote.applications.length, 0);

    const invoiceAfterIssue = context.db
      .prepare('SELECT credited_cents FROM invoices WHERE id = ?')
      .get(invoice.invoice.id) as { credited_cents: number };
    assert.equal(invoiceAfterIssue.credited_cents, 0);
    assert.equal(balanceFor(context.db, '1100', '2026-11-30'), 7_000);
    assert.equal(balanceFor(context.db, '4100', '2026-11-30'), -7_000);

    const voided = voidCreditNote(context.db, {
      number: creditNote.creditNote.number,
      reason: 'Issued by mistake',
      voidDate: '2026-11-25',
    });
    assert.equal(voided.creditNote.status, 'void');
    assert.equal(voided.creditNote.void_reason, 'Issued by mistake');
    assert.ok(voided.voidJournal.entry_no);

    assert.equal(balanceFor(context.db, '1100', '2026-11-30'), 10_000);
    assert.equal(balanceFor(context.db, '4100', '2026-11-30'), -10_000);

    const stored = getCreditNote(
      context.db,
      creditNote.creditNote.number,
    );
    assert.equal(stored.creditNote.status, 'void');
    assert.equal(stored.applications.length, 0);

    const audit = context.db
      .prepare(
        "SELECT COUNT(*) AS total FROM audit_log WHERE action = 'credit_note.void'",
      )
      .get() as { total: number };
    assert.equal(audit.total, 1);

    assert.throws(() =>
      voidCreditNote(context.db, {
        number: creditNote.creditNote.number,
        reason: 'Again',
        voidDate: '2026-11-25',
      }),
    );
  } finally {
    context.cleanup();
  }
});

test('an applied credit note cannot be voided until it is unapplied', () => {
  const context = setup();
  try {
    const invoice = createInvoice(context.db, 10_000);
    const applied = issueCreditNote(context.db, {
      invoiceNumber: invoice.invoice.number,
      amountCents: 3_000,
      issueDate: '2026-11-25',
      reason: 'Applied',
    });

    assert.equal(applied.creditNote.applied_cents, 3_000);
    assert.equal(applied.applications.length, 1);
    assert.equal(applied.applications[0]?.invoice_number, invoice.invoice.number);

    const invoiceAfter = context.db
      .prepare('SELECT credited_cents FROM invoices WHERE id = ?')
      .get(invoice.invoice.id) as { credited_cents: number };
    assert.equal(invoiceAfter.credited_cents, 3_000);

    assert.throws(
      () =>
        voidCreditNote(context.db, {
          number: applied.creditNote.number,
          reason: 'Should fail',
          voidDate: '2026-11-25',
        }),
      /Unapply it before voiding/,
    );

    const columns = context.db
      .prepare('PRAGMA table_info(credit_notes)')
      .all() as Array<{ name: string }>;
    const names = new Set(columns.map((column) => column.name));
    for (const name of [
      'applied_cents',
      'void_reason',
      'voided_at',
      'voided_by',
    ]) {
      assert.ok(names.has(name), `credit_notes.${name} exists`);
    }

    const applicationTable = context.db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'credit_note_applications'",
      )
      .get() as { name: string } | undefined;
    assert.equal(applicationTable?.name, 'credit_note_applications');
  } finally {
    context.cleanup();
  }
});
