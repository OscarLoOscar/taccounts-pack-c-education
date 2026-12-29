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
import { createBill } from '../src/services/bills.ts';
import { recordPayment } from '../src/services/payments.ts';
import {
  issueCreditNote,
  listCreditNotes,
} from '../src/services/credit-notes.ts';
import { voidBill, voidInvoice } from '../src/services/voids.ts';
import { closeMonth } from '../src/services/month-end.ts';
import {
  balanceSheet,
  profitAndLoss,
  trialBalance,
  agingReport,
} from '../src/services/reports.ts';
import { postJournal } from '../src/services/journal.ts';
import {
  autoMatchBankTransactions,
  importBankStatement,
  listBankTransactions,
  reconcileBank,
} from '../src/services/bank.ts';

function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lobster-phase7-'));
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
  amountCents = 10_000,
) {
  const quote = createQuote(db, {
    partyName: 'Phase 7 Customer',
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

test('credit notes reduce invoice balance and AR aging', () => {
  const context = setup();
  try {
    const invoice = createInvoice(context.db, 10_000);

    const partial = issueCreditNote(context.db, {
      invoiceNumber: invoice.invoice.number,
      amountCents: 3_000,
      issueDate: '2026-11-25',
      reason: 'Partial return',
    });
    assert.equal(partial.creditNote.number, 'CN-20261125-01');
    assert.equal(partial.creditNote.total_cents, 3_000);
    assert.ok(partial.journal);

    const afterPartial = context.db
      .prepare('SELECT credited_cents FROM invoices WHERE id = ?')
      .get(invoice.invoice.id) as { credited_cents: number };
    assert.equal(afterPartial.credited_cents, 3_000);

    const aging = agingReport(context.db, {
      type: 'ar',
      asOf: '2026-11-30',
    });
    assert.equal(aging.totals.total, 7_000);

    const full = issueCreditNote(context.db, {
      invoiceNumber: invoice.invoice.number,
      issueDate: '2026-11-25',
      reason: 'Remaining balance',
    });
    assert.equal(full.creditNote.number, 'CN-20261125-02');
    assert.equal(full.creditNote.total_cents, 7_000);

    const afterFull = context.db
      .prepare('SELECT credited_cents FROM invoices WHERE id = ?')
      .get(invoice.invoice.id) as { credited_cents: number };
    assert.equal(afterFull.credited_cents, 10_000);
    assert.equal(listCreditNotes(context.db).length, 2);

    const agingAfter = agingReport(context.db, {
      type: 'ar',
      asOf: '2026-11-30',
    });
    assert.equal(agingAfter.totals.total, 0);

    assert.throws(() =>
      issueCreditNote(context.db, {
        invoiceNumber: invoice.invoice.number,
        issueDate: '2026-11-25',
      }),
    );
  } finally {
    context.cleanup();
  }
});

test('voiding an unpaid invoice reverses its journal; paid invoices are rejected', () => {
  const context = setup();
  try {
    const invoice = createInvoice(context.db, 10_000);
    const voided = voidInvoice(context.db, {
      invoiceNumber: invoice.invoice.number,
      reason: 'Duplicate invoice',
    });
    assert.equal(voided.invoice.status, 'void');

    const tb = trialBalance(context.db, '2026-11-30');
    assert.equal(tb.totalDebitCents, 0);
    assert.equal(tb.totalCreditCents, 0);

    const paidInvoice = createInvoice(context.db, 5_000);
    recordPayment(context.db, {
      direction: 'in',
      partyName: 'Phase 7 Customer',
      paymentDate: '2026-11-25',
      amountCents: 5_000,
      allocations: [
        {
          invoiceNumber: paidInvoice.invoice.number,
          amountCents: 5_000,
        },
      ],
    });
    assert.throws(() =>
      voidInvoice(context.db, {
        invoiceNumber: paidInvoice.invoice.number,
        reason: 'Trying to void paid',
      }),
    );
  } finally {
    context.cleanup();
  }
});

test('voiding an unpaid supplier bill reverses its journal', () => {
  const context = setup();
  try {
    const bill = createBill(context.db, {
      supplierName: 'Phase 7 Supplier',
      billDate: '2026-11-23',
      items: [
        {
          description: 'Rent',
          qty: 1,
          unitPriceCents: 4_000,
          accountCode: '6000',
        },
      ],
    });
    const voided = voidBill(context.db, {
      billNumber: bill.bill.number,
      reason: 'Wrong supplier',
    });
    assert.equal(voided.bill.status, 'void');
    const tb = trialBalance(context.db, '2026-11-30');
    assert.equal(tb.totalDebitCents, 0);
    assert.equal(tb.totalCreditCents, 0);
  } finally {
    context.cleanup();
  }
});

test('month-end close locks the month and blocks later postings', () => {
  const context = setup();
  try {
    postJournal(context.db, {
      entryDate: '2026-11-30',
      memo: 'November adjustment',
      sourceType: 'manual',
      lines: [
        { accountCode: '6500', debitCents: 1_000 },
        { accountCode: '1010', creditCents: 1_000 },
      ],
    });
    const closing = closeMonth(context.db, { yearMonth: '2026-11' });
    assert.equal(closing.status, 'closed');

    assert.throws(() =>
      postJournal(context.db, {
        entryDate: '2026-11-30',
        memo: 'Late November entry',
        sourceType: 'manual',
        lines: [
          { accountCode: '6500', debitCents: 500 },
          { accountCode: '1010', creditCents: 500 },
        ],
      }),
    );

    const december = postJournal(context.db, {
      entryDate: '2026-12-01',
      memo: 'December entry',
      sourceType: 'manual',
      lines: [
        { accountCode: '6500', debitCents: 500 },
        { accountCode: '1010', creditCents: 500 },
      ],
    });
    assert.equal(december.status, 'posted');
  } finally {
    context.cleanup();
  }
});

test('P&L and balance sheet reflect invoice, bill and payments', () => {
  const context = setup();
  try {
    const invoice = createInvoice(context.db, 10_000);
    const bill = createBill(context.db, {
      supplierName: 'Phase 7 Supplier',
      billDate: '2026-11-23',
      items: [
        {
          description: 'Rent',
          qty: 1,
          unitPriceCents: 4_000,
          accountCode: '6000',
        },
      ],
    });
    recordPayment(context.db, {
      direction: 'in',
      partyName: 'Phase 7 Customer',
      paymentDate: '2026-11-25',
      amountCents: 10_000,
      allocations: [
        {
          invoiceNumber: invoice.invoice.number,
          amountCents: 10_000,
        },
      ],
    });
    recordPayment(context.db, {
      direction: 'out',
      partyName: 'Phase 7 Supplier',
      paymentDate: '2026-11-26',
      amountCents: 4_000,
      allocations: [
        {
          billNumber: bill.bill.number,
          amountCents: 4_000,
        },
      ],
    });

    const pnl = profitAndLoss(context.db, {
      from: '2026-11-01',
      to: '2026-11-30',
    });
    assert.equal(pnl.totalIncomeCents, 10_000);
    assert.equal(pnl.totalExpenseCents, 4_000);
    assert.equal(pnl.netProfitCents, 6_000);

    const bs = balanceSheet(context.db, '2026-11-30');
    assert.equal(bs.assets.totalCents, 6_000);
    assert.equal(bs.liabilities.totalCents, 0);
    assert.equal(bs.equity.totalCents, 6_000);
    assert.equal(bs.balanced, true);
  } finally {
    context.cleanup();
  }
});

test('bank statement import dedupes, auto-matches and reconciles', () => {
  const context = setup();
  try {
    const invoice = createInvoice(context.db, 10_000);
    const bill = createBill(context.db, {
      supplierName: 'Phase 7 Supplier',
      billDate: '2026-11-23',
      items: [
        {
          description: 'Rent',
          qty: 1,
          unitPriceCents: 4_000,
          accountCode: '6000',
        },
      ],
    });
    recordPayment(context.db, {
      direction: 'in',
      partyName: 'Phase 7 Customer',
      paymentDate: '2026-11-25',
      amountCents: 10_000,
      allocations: [
        {
          invoiceNumber: invoice.invoice.number,
          amountCents: 10_000,
        },
      ],
    });
    recordPayment(context.db, {
      direction: 'out',
      partyName: 'Phase 7 Supplier',
      paymentDate: '2026-11-26',
      amountCents: 4_000,
      allocations: [
        {
          billNumber: bill.bill.number,
          amountCents: 4_000,
        },
      ],
    });

    const csvPath = path.join(context.root, 'statement.csv');
    fs.writeFileSync(
      csvPath,
      [
        'date,description,amount,reference',
        '2026-11-25,Receipt ABC,100.00,RCT-1',
        '2026-11-26,Rent payment,-40.00,PAY-1',
        '2026-11-27,Bank fee,-10.00,FEE-1',
      ].join('\n'),
    );

    const imported = importBankStatement(context.db, { filePath: csvPath });
    assert.equal(imported.imported, 3);
    assert.equal(imported.errors.length, 0);

    const again = importBankStatement(context.db, { filePath: csvPath });
    assert.equal(again.imported, 0);
    assert.equal(again.skipped, 3);

    const unmatchedBefore = listBankTransactions(context.db, {
      accountCode: '1010',
      month: '2026-11',
      status: 'unmatched',
    });
    assert.equal(unmatchedBefore.length, 3);

    const matched = autoMatchBankTransactions(context.db, {
      accountCode: '1010',
      month: '2026-11',
    });
    assert.equal(matched.matched, 2);
    assert.equal(matched.unmatched, 1);

    const unmatchedAfter = listBankTransactions(context.db, {
      accountCode: '1010',
      month: '2026-11',
      status: 'unmatched',
    });
    assert.equal(unmatchedAfter.length, 1);

    const reconciliation = reconcileBank(context.db, {
      accountCode: '1010',
      month: '2026-11',
    });
    assert.equal(reconciliation.ledgerMovementCents, 6_000);
    assert.equal(reconciliation.statementMovementCents, 5_000);
    assert.equal(reconciliation.differenceCents, 1_000);
    assert.equal(reconciliation.unmatchedCount, 1);
  } finally {
    context.cleanup();
  }
});
