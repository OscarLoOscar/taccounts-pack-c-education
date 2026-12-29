import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../src/db/connection.ts';
import { initializeProject } from '../src/db/seed.ts';
import { companyDbPath, getProjectPaths } from '../src/lib/paths.ts';
import { getCompanyByCode } from '../src/repositories/platform-repo.ts';
import { postJournal } from '../src/services/journal.ts';
import {
  autoMatchBankTransactions,
  importBankStatement,
  listBankTransactions,
} from '../src/services/bank.ts';
import { listBankAdapters } from '../src/services/bank-adapters.ts';
import { checkMonth, closeMonth } from '../src/services/month-end.ts';

function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lobster-phase8-m4-'));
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

function writeFile(
  root: string,
  name: string,
  content: string,
): string {
  const filePath = path.join(root, name);
  fs.writeFileSync(filePath, content, 'utf8');
  return filePath;
}

function bankEntry(
  db: ReturnType<typeof setup>['db'],
  entryDate: string,
  amountCents: number,
  memo: string,
) {
  return postJournal(db, {
    entryDate,
    memo,
    sourceType: 'manual',
    lines: [
      {
        accountCode: '1010',
        debitCents: amountCents,
        description: memo,
      },
      {
        accountCode: '4000',
        creditCents: amountCents,
        description: memo,
      },
    ],
  });
}

test('imports a custom mapping JSON and dedupes rows', () => {
  const context = setup();
  try {
    const csv = writeFile(
      context.root,
      'custom.csv',
      [
        'Transaction Date,Details,Withdrawal,Deposit,Reference',
        '01/02/2026,Payment to Supplier,100.00,,CHK-1',
        '02/02/2026,Customer payment,,250.00,RCT-20260202-01',
      ].join('\n'),
    );
    const mapping = writeFile(
      context.root,
      'mapping.json',
      JSON.stringify({
        name: 'test-bank',
        date: ['Transaction Date'],
        description: ['Details'],
        debit: ['Withdrawal'],
        credit: ['Deposit'],
        reference: ['Reference'],
      }),
    );

    const result = importBankStatement(context.db, {
      filePath: csv,
      mappingPath: mapping,
    });
    assert.equal(result.adapter, 'test-bank');
    assert.equal(result.imported, 2);
    assert.equal(result.skipped, 0);
    assert.equal(result.errors.length, 0);

    const rows = context.db
      .prepare(
        'SELECT txn_date, amount_cents, reference FROM bank_transactions ORDER BY txn_date',
      )
      .all() as Array<{
      txn_date: string;
      amount_cents: number;
      reference: string | null;
    }>;
    assert.deepEqual(
      rows.map((row) => ({ ...row })),
      [
        {
          txn_date: '2026-02-01',
          amount_cents: -10_000,
          reference: 'CHK-1',
        },
        {
          txn_date: '2026-02-02',
          amount_cents: 25_000,
          reference: 'RCT-20260202-01',
        },
      ],
    );

    const again = importBankStatement(context.db, {
      filePath: csv,
      mappingPath: mapping,
    });
    assert.equal(again.imported, 0);
    assert.equal(again.skipped, 2);

    assert.throws(
      () =>
        importBankStatement(context.db, {
          filePath: csv,
          adapter: 'nope',
        }),
      /Unknown bank adapter/,
    );

    const badMapping = writeFile(
      context.root,
      'bad-mapping.json',
      JSON.stringify({
        description: ['Details'],
        amount: ['Amount'],
      }),
    );
    assert.throws(
      () =>
        importBankStatement(context.db, {
          filePath: csv,
          mappingPath: badMapping,
        }),
      /Mapping field "date"/,
    );
  } finally {
    context.cleanup();
  }
});

test('imports best-effort HSBC and Hang Seng CSVs', () => {
  const context = setup();
  try {
    const hsbcCsv = writeFile(
      context.root,
      'hsbc.csv',
      [
        'Transaction Date,Description,Amount,Reference',
        '03/02/2026 09:30,Bank fee,-75.50,FEE-1',
      ].join('\n'),
    );
    const hsbc = importBankStatement(context.db, {
      filePath: hsbcCsv,
      adapter: 'hsbc',
    });
    assert.equal(hsbc.adapter, 'hsbc');
    assert.equal(hsbc.imported, 1);

    const hangSengCsv = writeFile(
      context.root,
      'hang-seng.csv',
      [
        'Date,Particulars,Debit,Credit,Reference',
        '04/02/2026,Rent payment,500.00,,CHK-2',
      ].join('\n'),
    );
    const hangSeng = importBankStatement(context.db, {
      filePath: hangSengCsv,
      adapter: 'hang-seng',
    });
    assert.equal(hangSeng.adapter, 'hang-seng');
    assert.equal(hangSeng.imported, 1);

    const rows = context.db
      .prepare(
        'SELECT txn_date, description, amount_cents FROM bank_transactions ORDER BY txn_date',
      )
      .all() as Array<{
      txn_date: string;
      description: string;
      amount_cents: number;
    }>;
    assert.deepEqual(
      rows.map((row) => ({ ...row })),
      [
        {
          txn_date: '2026-02-03',
          description: 'Bank fee',
          amount_cents: -7_550,
        },
        {
          txn_date: '2026-02-04',
          description: 'Rent payment',
          amount_cents: -50_000,
        },
      ],
    );

    const names = listBankAdapters().map((adapter) => adapter.name);
    assert.deepEqual(names.sort(), ['hang-seng', 'hsbc', 'standard']);
  } finally {
    context.cleanup();
  }
});

test('fuzzy auto-match supports date tolerance, reference matching, and dry-run', () => {
  const context = setup();
  try {
    const entryA = bankEntry(
      context.db,
      '2026-02-10',
      10_000,
      'Payment INV-20260101-01',
    );
    const entryB = bankEntry(
      context.db,
      '2026-02-11',
      20_000,
      'Other payment',
    );

    const csv = writeFile(
      context.root,
      'match.csv',
      [
        'date,description,amount,reference',
        '2026-02-12,Payment INV-20260101-01,100.00,INV-20260101-01',
        '2026-02-11,Other payment,200.00,',
        '2026-02-15,No match,300.00,',
      ].join('\n'),
    );
    importBankStatement(context.db, { filePath: csv });

    const exact = autoMatchBankTransactions(context.db, {
      toleranceDays: 0,
      dryRun: true,
    });
    assert.equal(exact.matched, 1);
    assert.equal(exact.unmatched, 2);
    assert.ok(exact.matches[0]?.entryNo === entryB.entry_no);

    const dry = autoMatchBankTransactions(context.db, {
      toleranceDays: 2,
      dryRun: true,
    });
    assert.equal(dry.matched, 2);
    assert.equal(dry.unmatched, 1);
    const referenceMatch = dry.matches.find(
      (match) => match.entryNo === entryA.entry_no,
    );
    assert.equal(referenceMatch?.matchedBy, 'reference');
    for (const transaction of listBankTransactions(context.db)) {
      assert.equal(transaction.status, 'unmatched');
    }

    const real = autoMatchBankTransactions(context.db, {
      toleranceDays: 2,
    });
    assert.equal(real.matched, 2);
    const statuses = context.db
      .prepare(
        'SELECT status, matched_entry_id FROM bank_transactions ORDER BY txn_date',
      )
      .all() as Array<{
      status: string;
      matched_entry_id: string | null;
    }>;
    assert.equal(statuses[0]?.status, 'matched');
    assert.equal(statuses[1]?.status, 'matched');
    assert.equal(statuses[2]?.status, 'unmatched');
  } finally {
    context.cleanup();
  }
});

test('reference matching picks one of two same-date same-amount entries', () => {
  const context = setup();
  try {
    bankEntry(
      context.db,
      '2026-03-01',
      15_000,
      'Payment INV-20260301-01',
    );
    const entryD = bankEntry(
      context.db,
      '2026-03-01',
      15_000,
      'Payment INV-20260301-02',
    );

    const csv = writeFile(
      context.root,
      'reference.csv',
      [
        'date,description,amount,reference',
        '2026-03-01,PAYMENT INV-20260301-02,150.00,INV-20260301-02',
      ].join('\n'),
    );
    importBankStatement(context.db, { filePath: csv });

    const withoutReference = autoMatchBankTransactions(context.db, {
      matchByReference: false,
      dryRun: true,
    });
    assert.equal(withoutReference.matched, 0);

    const withReference = autoMatchBankTransactions(context.db, {
      matchByReference: true,
      dryRun: true,
    });
    assert.equal(withReference.matched, 1);
    assert.equal(withReference.matches[0]?.entryNo, entryD.entry_no);
    assert.equal(withReference.matches[0]?.matchedBy, 'reference');
  } finally {
    context.cleanup();
  }
});

test('month check and close gate use bank reconciliation', () => {
  const context = setup();
  try {
    bankEntry(
      context.db,
      '2026-04-15',
      10_000,
      'April receipt',
    );
    const aprilCsv = writeFile(
      context.root,
      'april.csv',
      [
        'date,description,amount,reference',
        '2026-04-15,April receipt,100.00,',
      ].join('\n'),
    );
    importBankStatement(context.db, { filePath: aprilCsv });
    const matched = autoMatchBankTransactions(context.db, {
      month: '2026-04',
    });
    assert.equal(matched.matched, 1);

    const april = checkMonth(context.db, { yearMonth: '2026-04' });
    assert.equal(april.ledgerBalanced, true);
    assert.equal(april.draftEntries, 0);
    assert.equal(april.banks[0]?.differenceCents, 0);
    assert.equal(april.banks[0]?.unmatchedCount, 0);
    assert.equal(april.ready, true);
    closeMonth(context.db, {
      yearMonth: '2026-04',
      requireBankRecon: true,
    });

    const mayCsv = writeFile(
      context.root,
      'may.csv',
      [
        'date,description,amount,reference',
        '2026-05-10,Unmatched receipt,100.00,',
      ].join('\n'),
    );
    importBankStatement(context.db, { filePath: mayCsv });
    const may = checkMonth(context.db, { yearMonth: '2026-05' });
    assert.equal(may.ledgerBalanced, true);
    assert.equal(may.banks[0]?.differenceCents, -10_000);
    assert.equal(may.banks[0]?.unmatchedCount, 1);
    assert.equal(may.ready, false);

    assert.throws(
      () =>
        closeMonth(context.db, {
          yearMonth: '2026-05',
          requireBankRecon: true,
        }),
      /not ready to close/,
    );
    closeMonth(context.db, {
      yearMonth: '2026-05',
      requireBankRecon: true,
      allowUnreconciled: true,
    });
    const audit = context.db
      .prepare(
        "SELECT COUNT(*) AS total FROM audit_log WHERE action = 'month.close.override'",
      )
      .get() as { total: number };
    assert.equal(audit.total, 1);
  } finally {
    context.cleanup();
  }
});
