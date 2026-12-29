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
import {
  confirmOpening,
  getOpening,
  importOpeningCsv,
  setOpening,
} from '../src/services/opening.ts';
import {
  auditCompany,
  auditLogToCsv,
  listAuditLog,
} from '../src/services/audit.ts';
import {
  compareBalanceSheet,
  compareProfitAndLoss,
} from '../src/services/reports.ts';

function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lobster-phase8-m5-'));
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

function writeCsv(
  root: string,
  name: string,
  lines: string[],
): string {
  const filePath = path.join(root, name);
  fs.writeFileSync(filePath, `${lines.join('\n')}\n`, 'utf8');
  return filePath;
}

function createInvoice(
  db: ReturnType<typeof setup>['db'],
  customerName: string,
  amountCents: number,
  issueDate: string,
) {
  const quote = createQuote(db, {
    partyName: customerName,
    caseDate: issueDate,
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
    issueDate,
    dueDate: issueDate,
  });
}

function createExpense(
  db: ReturnType<typeof setup>['db'],
  supplierName: string,
  amountCents: number,
  billDate: string,
) {
  return createBill(db, {
    supplierName,
    billDate,
    items: [
      {
        description: 'Expense',
        qty: 1,
        unitPriceCents: amountCents,
        accountCode: '6900',
      },
    ],
  });
}

const OPENING_CSV = [
  'type,account_code,side,amount,party,reference_no,doc_date,due_date',
  'balance,1010,debit,500000,,,,',
  'balance,1100,debit,50000,,,,',
  'balance,2000,credit,80000,,,,',
  'balance,3000,credit,440000,,,,',
  'balance,3900,credit,30000,,,,',
  'ar,1100,debit,50000,ABC Ltd,INV-OPEN-1,2027-01-01,2027-02-01',
  'ap,2000,credit,80000,Supplier A,BILL-OPEN-1,2027-01-01,2027-02-01',
];

test('imports opening CSV, validates Dr=Cr and AR/AP tie-out, then confirms', () => {
  const context = setup();
  try {
    const csv = writeCsv(context.root, 'opening.csv', OPENING_CSV);

    const dry = importOpeningCsv(context.db, {
      fiscalYear: 2027,
      filePath: csv,
      dryRun: true,
    });
    assert.equal(dry.dryRun, true);
    assert.equal(dry.balances.length, 5);
    assert.equal(dry.items.length, 2);
    assert.equal(dry.totalDebitCents, 550_000_00);
    assert.equal(dry.totalCreditCents, 550_000_00);
    assert.equal(getOpening(context.db, 2027).balances.length, 0);

    const imported = importOpeningCsv(context.db, {
      fiscalYear: 2027,
      filePath: csv,
    });
    assert.equal(imported.dryRun, false);
    assert.ok(imported.summary);
    assert.equal(imported.summary?.balances.length, 5);
    assert.equal(imported.summary?.items.length, 2);
    assert.equal(imported.summary?.journal, null);

    const confirmed = confirmOpening(context.db, { fiscalYear: 2027 });
    assert.ok(confirmed.journal);
    assert.equal(confirmed.totalDebitCents, 550_000_00);
    assert.equal(confirmed.totalCreditCents, 550_000_00);
    assert.throws(
      () =>
        setOpening(context.db, {
          fiscalYear: 2027,
          balances: [
            {
              accountCode: '1010',
              side: 'debit',
              amountCents: 1_000,
            },
            {
              accountCode: '3000',
              side: 'credit',
              amountCents: 1_000,
            },
          ],
        }),
      /already posted/,
    );

    const unbalanced = writeCsv(context.root, 'unbalanced.csv', [
      'type,account_code,side,amount,party,reference_no,doc_date,due_date',
      'balance,1010,debit,100,,,,',
      'balance,3000,credit,90,,,,',
    ]);
    assert.throws(
      () =>
        importOpeningCsv(context.db, {
          fiscalYear: 2028,
          filePath: unbalanced,
          dryRun: true,
        }),
      /not balanced/,
    );

    const arMismatch = writeCsv(context.root, 'ar-mismatch.csv', [
      'type,account_code,side,amount,party,reference_no,doc_date,due_date',
      'balance,1100,debit,500,,,,',
      'balance,3900,credit,500,,,,',
      'ar,1100,debit,400,Customer,INV-1,2028-01-01,',
    ]);
    assert.throws(
      () =>
        importOpeningCsv(context.db, {
          fiscalYear: 2028,
          filePath: arMismatch,
          dryRun: true,
        }),
      /AR items/,
    );

    const badRow = writeCsv(context.root, 'bad-row.csv', [
      'type,account_code,side,amount,party,reference_no,doc_date,due_date',
      'ar,2000,credit,100,Customer,INV-1,2028-01-01,',
    ]);
    assert.throws(
      () =>
        importOpeningCsv(context.db, {
          fiscalYear: 2028,
          filePath: badRow,
          dryRun: true,
        }),
      /must use account 1100/,
    );
  } finally {
    context.cleanup();
  }
});

test('lists and exports audit log with CSV escaping', () => {
  const context = setup();
  try {
    auditCompany(context.db, {
      action: 'test.alpha',
      entityType: 'invoice',
      entityId: 'INV-1',
      after: { note: 'a,b"c' },
    });
    auditCompany(context.db, {
      action: 'test.beta',
      entityType: 'bill',
      entityId: 'BILL-1',
      after: { note: 'ok' },
    });

    const today = new Date().toISOString().slice(0, 10);
    const all = listAuditLog(context.db, {
      from: today,
      to: today,
      action: 'test.',
    });
    assert.equal(all.length, 2);

    const one = listAuditLog(context.db, {
      action: 'test.alpha',
      entityType: 'invoice',
      entityId: 'INV-1',
    });
    assert.equal(one.length, 1);
    assert.equal(one[0]?.action, 'test.alpha');

    const csv = auditLogToCsv(all);
    assert.ok(csv.startsWith('created_at,action,entity_type,entity_id,actor_user_id,before_json,after_json'));
    assert.ok(csv.includes('test.alpha'));
    assert.ok(csv.includes('test.beta'));
    assert.ok(csv.includes('""'));

    assert.throws(
      () => listAuditLog(context.db, { from: 'not-a-date' }),
      /Invalid audit from date/,
    );
  } finally {
    context.cleanup();
  }
});

test('comparative P&L and balance sheet show current, previous, and variance', () => {
  const context = setup();
  try {
    createInvoice(context.db, 'Compare Customer', 10_000, '2026-01-15');
    createExpense(context.db, 'Compare Supplier', 2_000, '2026-01-20');
    createInvoice(context.db, 'Compare Customer', 15_000, '2026-02-15');
    createExpense(context.db, 'Compare Supplier', 5_000, '2026-02-20');

    const pnl = compareProfitAndLoss(context.db, {
      current: { from: '2026-02-01', to: '2026-02-28' },
      previous: { from: '2026-01-01', to: '2026-01-31' },
    });
    const income = pnl.income.find(
      (row) => row.account_code === '4100',
    );
    assert.equal(income?.current_cents, 15_000);
    assert.equal(income?.previous_cents, 10_000);
    assert.equal(income?.variance_cents, 5_000);
    const expense = pnl.expenses.find(
      (row) => row.account_code === '6900',
    );
    assert.equal(expense?.current_cents, 5_000);
    assert.equal(expense?.previous_cents, 2_000);
    assert.equal(expense?.variance_cents, 3_000);
    assert.equal(pnl.current.netProfitCents, 10_000);
    assert.equal(pnl.previous.netProfitCents, 8_000);

    const balance = compareBalanceSheet(context.db, {
      asOf: '2026-02-28',
      compareAsOf: '2026-01-31',
    });
    const ar = balance.assets.find(
      (row) => row.account_code === '1100',
    );
    assert.equal(ar?.current_cents, 25_000);
    assert.equal(ar?.previous_cents, 10_000);
    assert.equal(ar?.variance_cents, 15_000);
    const ap = balance.liabilities.find(
      (row) => row.account_code === '2000',
    );
    assert.equal(ap?.current_cents, 7_000);
    assert.equal(ap?.previous_cents, 2_000);
    assert.equal(ap?.variance_cents, 5_000);
    const earnings = balance.equity.find(
      (row) => row.account_code === 'CURRENT-EARNINGS',
    );
    assert.equal(earnings?.current_cents, 18_000);
    assert.equal(earnings?.previous_cents, 8_000);
    assert.equal(earnings?.variance_cents, 10_000);
    assert.equal(balance.current.balanced, true);
    assert.equal(balance.previous.balanced, true);
  } finally {
    context.cleanup();
  }
});
