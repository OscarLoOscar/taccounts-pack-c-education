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
  applyCreditNote,
  getCreditNote,
  issueCreditNote,
  unapplyCreditNote,
  voidCreditNote,
} from '../src/services/credit-notes.ts';
import { agingReport, trialBalance } from '../src/services/reports.ts';

function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lobster-phase8-m2-'));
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

function createInvoice(
  db: ReturnType<typeof setup>['db'],
  customerName: string,
  amountCents: number,
) {
  const quote = createQuote(db, {
    partyName: customerName,
    caseDate: '2026-11-23',
    items: [
      {
        description: 'Service',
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

function balanceFor(
  db: ReturnType<typeof setup>['db'],
  accountCode: string,
  asOf: string,
): number {
  const tb = trialBalance(db, asOf);
  const row = tb.rows.find((item) => item.account_code === accountCode);
  return (row?.debit_cents ?? 0) - (row?.credit_cents ?? 0);
}

function credited(
  db: ReturnType<typeof setup>['db'],
  invoiceId: string,
): number {
  return (
    db
      .prepare('SELECT credited_cents FROM invoices WHERE id = ?')
      .get(invoiceId) as { credited_cents: number }
  ).credited_cents;
}

test('applies and unapplies a credit note against future invoices; AR aging ties to GL', () => {
  const context = setup();
  try {
    const invoiceA = createInvoice(context.db, 'M2 Customer', 10_000);
    const invoiceB = createInvoice(context.db, 'M2 Customer', 5_000);
    const creditNote = issueCreditNote(context.db, {
      invoiceNumber: invoiceA.invoice.number,
      amountCents: 6_000,
      issueDate: '2026-11-25',
      reason: 'Credit on account',
      applyImmediately: false,
    });

    const before = agingReport(context.db, {
      type: 'ar',
      asOf: '2026-11-30',
    });
    assert.equal(before.totals.total, 15_000);
    assert.equal(before.creditTotalCents, 6_000);
    assert.equal(before.netTotalCents, 9_000);
    assert.equal(before.credits.length, 1);
    assert.equal(balanceFor(context.db, '1100', '2026-11-30'), 9_000);

    const appliedToB = applyCreditNote(context.db, {
      creditNoteNumber: creditNote.creditNote.number,
      invoiceNumber: invoiceB.invoice.number,
      amountCents: 3_000,
    });
    assert.equal(appliedToB.creditNote.applied_cents, 3_000);
    assert.equal(credited(context.db, invoiceB.invoice.id), 3_000);
    assert.equal(
      appliedToB.applications.filter((item) => !item.reversed_at).length,
      1,
    );

    const afterB = agingReport(context.db, {
      type: 'ar',
      asOf: '2026-11-30',
    });
    assert.equal(afterB.totals.total, 12_000);
    assert.equal(afterB.creditTotalCents, 3_000);
    assert.equal(afterB.netTotalCents, 9_000);
    assert.equal(balanceFor(context.db, '1100', '2026-11-30'), 9_000);

    const appliedToA = applyCreditNote(context.db, {
      creditNoteNumber: creditNote.creditNote.number,
      invoiceNumber: invoiceA.invoice.number,
      amountCents: 3_000,
    });
    assert.equal(appliedToA.creditNote.applied_cents, 6_000);
    assert.equal(credited(context.db, invoiceA.invoice.id), 3_000);

    const afterA = agingReport(context.db, {
      type: 'ar',
      asOf: '2026-11-30',
    });
    assert.equal(afterA.totals.total, 9_000);
    assert.equal(afterA.creditTotalCents, 0);
    assert.equal(afterA.netTotalCents, 9_000);
    assert.equal(balanceFor(context.db, '1100', '2026-11-30'), 9_000);

    const applicationA = appliedToA.applications.find(
      (application) =>
        application.invoice_number === invoiceA.invoice.number &&
        !application.reversed_at,
    );
    assert.ok(applicationA);

    const unappliedA = unapplyCreditNote(context.db, {
      creditNoteNumber: creditNote.creditNote.number,
      applicationId: applicationA.id,
    });
    assert.equal(unappliedA.creditNote.applied_cents, 3_000);
    assert.equal(credited(context.db, invoiceA.invoice.id), 0);
    const reversedA = unappliedA.applications.find(
      (application) => application.id === applicationA.id,
    );
    assert.ok(reversedA?.reversed_at);

    const afterUnapplyA = agingReport(context.db, {
      type: 'ar',
      asOf: '2026-11-30',
    });
    assert.equal(afterUnapplyA.totals.total, 12_000);
    assert.equal(afterUnapplyA.creditTotalCents, 3_000);
    assert.equal(afterUnapplyA.netTotalCents, 9_000);
    assert.equal(balanceFor(context.db, '1100', '2026-11-30'), 9_000);

    const unappliedB = unapplyCreditNote(context.db, {
      creditNoteNumber: creditNote.creditNote.number,
      invoiceNumber: invoiceB.invoice.number,
    });
    assert.equal(unappliedB.creditNote.applied_cents, 0);
    assert.equal(credited(context.db, invoiceB.invoice.id), 0);

    const afterUnapplyB = agingReport(context.db, {
      type: 'ar',
      asOf: '2026-11-30',
    });
    assert.equal(afterUnapplyB.totals.total, 15_000);
    assert.equal(afterUnapplyB.creditTotalCents, 6_000);
    assert.equal(afterUnapplyB.netTotalCents, 9_000);
    assert.equal(balanceFor(context.db, '1100', '2026-11-30'), 9_000);

    const voided = voidCreditNote(context.db, {
      number: creditNote.creditNote.number,
      reason: 'No longer needed',
      voidDate: '2026-11-25',
    });
    assert.equal(voided.creditNote.status, 'void');
    assert.equal(balanceFor(context.db, '1100', '2026-11-30'), 15_000);

    const afterVoid = agingReport(context.db, {
      type: 'ar',
      asOf: '2026-11-30',
    });
    assert.equal(afterVoid.creditTotalCents, 0);
    assert.equal(afterVoid.netTotalCents, 15_000);
  } finally {
    context.cleanup();
  }
});

test('credit note application guards wrong party, over-apply, and void', () => {
  const context = setup();
  try {
    const invoiceA = createInvoice(context.db, 'Guard Customer', 10_000);
    const invoiceOther = createInvoice(
      context.db,
      'Other Guard Customer',
      5_000,
    );
    const creditNote = issueCreditNote(context.db, {
      invoiceNumber: invoiceA.invoice.number,
      amountCents: 3_000,
      issueDate: '2026-11-25',
      applyImmediately: false,
    });

    assert.throws(
      () =>
        applyCreditNote(context.db, {
          creditNoteNumber: creditNote.creditNote.number,
          invoiceNumber: invoiceOther.invoice.number,
        }),
      /different parties/,
    );

    assert.throws(
      () =>
        applyCreditNote(context.db, {
          creditNoteNumber: creditNote.creditNote.number,
          invoiceNumber: invoiceA.invoice.number,
          amountCents: 4_000,
        }),
      /Application amount/,
    );

    assert.throws(
      () =>
        unapplyCreditNote(context.db, {
          creditNoteNumber: creditNote.creditNote.number,
        }),
      /Provide an application id or an invoice number/,
    );

    const applied = applyCreditNote(context.db, {
      creditNoteNumber: creditNote.creditNote.number,
      invoiceNumber: invoiceA.invoice.number,
    });
    assert.equal(applied.creditNote.applied_cents, 3_000);

    assert.throws(
      () =>
        voidCreditNote(context.db, {
          number: creditNote.creditNote.number,
          reason: 'Should fail',
          voidDate: '2026-11-25',
        }),
      /Unapply it before voiding/,
    );

    const application = applied.applications.find(
      (item) => !item.reversed_at,
    );
    assert.ok(application);

    context.db
      .prepare("UPDATE invoices SET status = 'paid' WHERE id = ?")
      .run(invoiceA.invoice.id);
    assert.throws(
      () =>
        unapplyCreditNote(context.db, {
          creditNoteNumber: creditNote.creditNote.number,
          applicationId: application.id,
        }),
      /cannot unapply/,
    );
    context.db
      .prepare("UPDATE invoices SET status = 'issued' WHERE id = ?")
      .run(invoiceA.invoice.id);

    const unapplied = unapplyCreditNote(context.db, {
      creditNoteNumber: creditNote.creditNote.number,
      applicationId: application.id,
    });
    assert.equal(unapplied.creditNote.applied_cents, 0);
    assert.throws(
      () =>
        unapplyCreditNote(context.db, {
          creditNoteNumber: creditNote.creditNote.number,
          applicationId: application.id,
        }),
      /Active application not found/,
    );

    const after = getCreditNote(
      context.db,
      creditNote.creditNote.number,
    );
    assert.equal(after.applications.length, 1);
    assert.ok(after.applications[0]?.reversed_at);

    const columns = context.db
      .prepare('PRAGMA table_info(credit_note_applications)')
      .all() as Array<{ name: string }>;
    const names = new Set(columns.map((column) => column.name));
    assert.ok(names.has('reversed_at'));
    assert.ok(names.has('reversed_by'));

    const voided = voidCreditNote(context.db, {
      number: creditNote.creditNote.number,
      reason: 'All unapplied',
      voidDate: '2026-11-25',
    });
    assert.equal(voided.creditNote.status, 'void');
  } finally {
    context.cleanup();
  }
});
