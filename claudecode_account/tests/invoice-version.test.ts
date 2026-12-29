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
  reviseQuote,
} from '../src/services/quotes.ts';
import {
  getInvoiceByNumber,
  issueInvoice,
} from '../src/services/invoices.ts';
import {
  issueInvoiceVersion,
  planInvoiceVersion,
} from '../src/services/invoice-version.ts';
import { getCreditNote } from '../src/services/credit-notes.ts';
import {
  getPayment,
  recordPayment,
} from '../src/services/payments.ts';
import { trialBalance } from '../src/services/reports.ts';

function setup() {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), 'lobster-invoice-version-'),
  );
  const paths = getProjectPaths(root);
  initializeProject(paths);
  const platformDb = openDatabase(paths.platformDb);
  const company = getCompanyByCode(platformDb, 'TEST01');
  assert.ok(company);
  const db = openDatabase(companyDbPath(root, 'TEST01'));
  return {
    db,
    cleanup: () => {
      db.close();
      platformDb.close();
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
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

test('issues a chosen quote version after a later version and voids the unpaid invoice', () => {
  const context = setup();
  try {
    const first = createQuote(context.db, {
      partyName: 'Version Customer',
      caseDate: '2026-11-24',
      items: [
        {
          description: 'Service',
          qty: 1,
          unitPriceCents: 10_000,
          accountCode: '4100',
        },
      ],
    });
    const numbers = [first.quotation.number];
    let current = first;
    for (let version = 2; version <= 6; version += 1) {
      current = reviseQuote(context.db, {
        quoteNumber: current.quotation.number,
      });
      numbers.push(current.quotation.number);
    }
    const v04 = numbers[3]!;
    const v06 = numbers[5]!;
    acceptQuote(context.db, { quoteNumber: v06 });

    const invoice06 = issueInvoice(context.db, {
      quoteNumber: v06,
      issueDate: '2026-11-25',
      dueDate: '2026-12-25',
    });
    assert.equal(invoice06.invoice.status, 'issued');

    const plan04 = planInvoiceVersion(context.db, v04);
    assert.equal(plan04.action, 'void');
    assert.equal(
      plan04.existingInvoice?.number,
      invoice06.invoice.number,
    );

    const result04 = issueInvoiceVersion(context.db, {
      quoteNumber: v04,
      issueDate: '2026-11-25',
      dueDate: '2026-12-25',
    });
    assert.equal(
      result04.voidedInvoiceNumber,
      invoice06.invoice.number,
    );
    assert.ok(result04.invoice);
    assert.equal(
      getInvoiceByNumber(context.db, invoice06.invoice.number).invoice
        .status,
      'void',
    );
    assert.equal(
      getInvoiceByNumber(
        context.db,
        result04.invoice.invoice.number,
      ).invoice.status,
      'issued',
    );
    assert.equal(balanceFor(context.db, '1100', '2026-11-30'), 10_000);

    const plan06 = planInvoiceVersion(context.db, v06);
    assert.equal(plan06.action, 'void');
    const result06 = issueInvoiceVersion(context.db, {
      quoteNumber: v06,
      issueDate: '2026-11-25',
      dueDate: '2026-12-25',
    });
    assert.equal(
      result06.voidedInvoiceNumber,
      result04.invoice.invoice.number,
    );
    assert.equal(
      getInvoiceByNumber(
        context.db,
        result06.invoice!.invoice.number,
      ).invoice.status,
      'issued',
    );
    assert.equal(balanceFor(context.db, '1100', '2026-11-30'), 10_000);
  } finally {
    context.cleanup();
  }
});

test('replaces a paid invoice with a credit note and offsets the new version', () => {
  const context = setup();
  try {
    const first = createQuote(context.db, {
      partyName: 'Paid Version Customer',
      caseDate: '2026-11-23',
      items: [
        {
          description: 'Service',
          qty: 1,
          unitPriceCents: 10_000,
          accountCode: '4100',
        },
      ],
    });
    const v01 = first.quotation.number;
    const second = reviseQuote(context.db, {
      quoteNumber: v01,
    });
    const v02 = second.quotation.number;
    acceptQuote(context.db, { quoteNumber: v02 });
    const invoice02 = issueInvoice(context.db, {
      quoteNumber: v02,
      issueDate: '2026-11-24',
      dueDate: '2026-12-24',
    });
    recordPayment(context.db, {
      direction: 'in',
      partyName: 'Paid Version Customer',
      paymentDate: '2026-11-25',
      amountCents: 10_000,
      method: 'bank',
      allocations: [
        {
          invoiceNumber: invoice02.invoice.number,
          amountCents: 10_000,
        },
      ],
    });

    const plan = planInvoiceVersion(context.db, v01);
    assert.equal(plan.action, 'credit_note');

    const result = issueInvoiceVersion(context.db, {
      quoteNumber: v01,
      issueDate: '2026-11-25',
      dueDate: '2026-12-25',
    });
    assert.ok(result.creditNoteNumber);
    assert.equal(result.voidedInvoiceNumber, undefined);
    assert.equal(
      getInvoiceByNumber(context.db, invoice02.invoice.number).invoice
        .status,
      'paid',
    );
    const creditNote = getCreditNote(
      context.db,
      result.creditNoteNumber,
    );
    assert.equal(creditNote.creditNote.status, 'issued');
    assert.equal(creditNote.creditNote.applied_cents, 10_000);
    const newInvoice = getInvoiceByNumber(
      context.db,
      result.invoice!.invoice.number,
    );
    assert.equal(newInvoice.invoice.credited_cents, 10_000);
    assert.equal(
      newInvoice.invoice.total_cents -
        newInvoice.invoice.paid_cents -
        newInvoice.invoice.credited_cents,
      0,
    );
    assert.equal(balanceFor(context.db, '1100', '2026-11-30'), 0);
  } finally {
    context.cleanup();
  }
});

test('confirms a pending receipt before replacing the invoice with a credit note', () => {
  const context = setup();
  try {
    const first = createQuote(context.db, {
      partyName: 'Pending Version Customer',
      caseDate: '2026-11-22',
      items: [
        {
          description: 'Service',
          qty: 1,
          unitPriceCents: 10_000,
          accountCode: '4100',
        },
      ],
    });
    const v01 = first.quotation.number;
    const second = reviseQuote(context.db, {
      quoteNumber: v01,
    });
    const v02 = second.quotation.number;
    acceptQuote(context.db, { quoteNumber: v02 });
    const invoice02 = issueInvoice(context.db, {
      quoteNumber: v02,
      issueDate: '2026-11-24',
      dueDate: '2026-12-24',
    });
    const pending = recordPayment(context.db, {
      direction: 'in',
      partyName: 'Pending Version Customer',
      paymentDate: '2026-11-25',
      amountCents: 10_000,
      method: 'bank',
      allocations: [
        {
          invoiceNumber: invoice02.invoice.number,
          amountCents: 10_000,
        },
      ],
      confirm: false,
    });
    assert.equal(pending.payment.status, 'pending');

    const plan = planInvoiceVersion(context.db, v01);
    assert.equal(plan.action, 'confirm_then_credit_note');
    assert.equal(plan.pendingPayments.length, 1);

    const result = issueInvoiceVersion(context.db, {
      quoteNumber: v01,
      issueDate: '2026-11-25',
      dueDate: '2026-12-25',
    });
    assert.deepEqual(result.confirmedPaymentIds, [
      pending.payment.id,
    ]);
    assert.equal(
      getPayment(context.db, pending.payment.id).payment.status,
      'confirmed',
    );
    assert.equal(
      getInvoiceByNumber(context.db, invoice02.invoice.number).invoice
        .status,
      'paid',
    );
    assert.ok(result.creditNoteNumber);
    const newInvoice = getInvoiceByNumber(
      context.db,
      result.invoice!.invoice.number,
    );
    assert.equal(newInvoice.invoice.credited_cents, 10_000);
    assert.equal(balanceFor(context.db, '1100', '2026-11-30'), 0);
  } finally {
    context.cleanup();
  }
});
