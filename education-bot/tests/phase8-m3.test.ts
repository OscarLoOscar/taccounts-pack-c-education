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
import { closeMonth } from '../src/services/month-end.ts';
import { postJournal } from '../src/services/journal.ts';
import {
  balanceSheet,
  profitAndLoss,
  trialBalance,
} from '../src/services/reports.ts';
import {
  closeFiscalYear,
  fiscalYearMonths,
  fiscalYearRange,
  getFiscalYearClosingDetail,
  listFiscalYearClosings,
} from '../src/services/year-end.ts';

function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lobster-phase8-m3-'));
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
  issueDate = '2026-11-24',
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
  billDate = '2026-06-01',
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

function closeAllMonths(
  db: ReturnType<typeof setup>['db'],
  year: number,
  startMonth = 1,
) {
  for (const month of fiscalYearMonths(year, startMonth)) {
    closeMonth(db, { yearMonth: month });
  }
}

function lineFor(
  detail: ReturnType<typeof getFiscalYearClosingDetail>,
  accountCode: string,
) {
  const line = detail?.journal?.lines.find(
    (item) => item.account_code === accountCode,
  );
  assert.ok(line, `journal line ${accountCode}`);
  return line;
}

test('closes a profitable fiscal year into retained earnings', () => {
  const context = setup();
  try {
    createInvoice(context.db, 'FY Customer', 10_000);
    createExpense(context.db, 'FY Supplier', 4_000);
    closeAllMonths(context.db, 2026, 1);

    const detail = closeFiscalYear(context.db, {
      year: 2026,
      fiscalYearStartMonth: 1,
    });
    assert.equal(detail.closing.fiscal_year, 2026);
    assert.equal(detail.closing.start_date, '2026-01-01');
    assert.equal(detail.closing.end_date, '2026-12-31');
    assert.equal(detail.closing.net_income_cents, 6_000);
    assert.ok(detail.journal);
    assert.equal(detail.journal?.entry_date, '2027-01-01');
    assert.equal(detail.journal?.source_type, 'year_close');

    const incomeLine = lineFor(detail, '4100');
    assert.equal(incomeLine.debit_cents, 10_000);
    assert.equal(incomeLine.credit_cents, 0);
    const expenseLine = lineFor(detail, '6900');
    assert.equal(expenseLine.debit_cents, 0);
    assert.equal(expenseLine.credit_cents, 4_000);
    const retained = lineFor(detail, '3100');
    assert.equal(retained.debit_cents, 0);
    assert.equal(retained.credit_cents, 6_000);

    const pnl2026 = profitAndLoss(context.db, {
      from: '2026-01-01',
      to: '2026-12-31',
    });
    assert.equal(pnl2026.totalIncomeCents, 10_000);
    assert.equal(pnl2026.totalExpenseCents, 4_000);
    assert.equal(pnl2026.netProfitCents, 6_000);

    const pnl2027 = profitAndLoss(context.db, {
      from: '2027-01-01',
      to: '2027-12-31',
    });
    assert.equal(pnl2027.totalIncomeCents, 0);
    assert.equal(pnl2027.totalExpenseCents, 0);
    assert.equal(pnl2027.netProfitCents, 0);

    const tb = trialBalance(context.db, '2027-01-01');
    assert.equal(
      tb.rows.find((row) => row.account_code === '4100'),
      undefined,
    );
    assert.equal(
      tb.rows.find((row) => row.account_code === '6900'),
      undefined,
    );
    const retainedRow = tb.rows.find(
      (row) => row.account_code === '3100',
    );
    assert.equal(retainedRow?.credit_cents, 6_000);

    const balance = balanceSheet(context.db, '2027-01-01');
    assert.equal(balance.balanced, true);
    assert.equal(balance.currentEarningsCents, 0);
    const retainedEquity = balance.equity.rows.find(
      (row) => row.account_code === '3100',
    );
    assert.equal(retainedEquity?.amount_cents, 6_000);

    assert.throws(
      () =>
        postJournal(context.db, {
          entryDate: '2026-06-15',
          memo: 'Late adjustment',
          sourceType: 'manual',
          lines: [
            { accountCode: '1000', debitCents: 100 },
            { accountCode: '3100', creditCents: 100 },
          ],
        }),
      /Fiscal year 2026 is closed/,
    );

    const again = closeFiscalYear(context.db, {
      year: 2026,
      fiscalYearStartMonth: 1,
    });
    assert.equal(
      again.closing.closing_entry_id,
      detail.closing.closing_entry_id,
    );
    assert.equal(listFiscalYearClosings(context.db).length, 1);

    const audit = context.db
      .prepare(
        "SELECT COUNT(*) AS total FROM audit_log WHERE action = 'year.close'",
      )
      .get() as { total: number };
    assert.equal(audit.total, 1);
  } finally {
    context.cleanup();
  }
});

test('closes a loss-making fiscal year with a debit to retained earnings', () => {
  const context = setup();
  try {
    createInvoice(context.db, 'Loss Customer', 3_000);
    createExpense(context.db, 'Loss Supplier', 5_000);
    closeAllMonths(context.db, 2026, 1);

    const detail = closeFiscalYear(context.db, {
      year: 2026,
      fiscalYearStartMonth: 1,
    });
    assert.equal(detail.closing.net_income_cents, -2_000);
    const incomeLine = lineFor(detail, '4100');
    assert.equal(incomeLine.debit_cents, 3_000);
    const expenseLine = lineFor(detail, '6900');
    assert.equal(expenseLine.credit_cents, 5_000);
    const retained = lineFor(detail, '3100');
    assert.equal(retained.debit_cents, 2_000);
    assert.equal(retained.credit_cents, 0);

    const balance = balanceSheet(context.db, '2027-01-01');
    assert.equal(balance.balanced, true);
    assert.equal(balance.currentEarningsCents, 0);
    const retainedEquity = balance.equity.rows.find(
      (row) => row.account_code === '3100',
    );
    assert.equal(retainedEquity?.amount_cents, -2_000);

    const pnl2026 = profitAndLoss(context.db, {
      from: '2026-01-01',
      to: '2026-12-31',
    });
    assert.equal(pnl2026.netProfitCents, -2_000);
  } finally {
    context.cleanup();
  }
});

test('supports a non-January fiscal year start', () => {
  const context = setup();
  try {
    const range = fiscalYearRange(2026, 4);
    assert.equal(range.start, '2026-04-01');
    assert.equal(range.end, '2027-03-31');
    assert.equal(range.endExclusive, '2027-04-01');
    assert.deepEqual(fiscalYearMonths(2026, 4)[0], '2026-04');
    assert.deepEqual(fiscalYearMonths(2026, 4)[11], '2027-03');

    createInvoice(context.db, 'April FY Customer', 1_000, '2026-05-01');
    closeAllMonths(context.db, 2026, 4);

    const detail = closeFiscalYear(context.db, {
      year: 2026,
      fiscalYearStartMonth: 4,
    });
    assert.equal(detail.closing.start_date, '2026-04-01');
    assert.equal(detail.closing.end_date, '2027-03-31');
    assert.equal(detail.closing.net_income_cents, 1_000);
    assert.equal(detail.journal?.entry_date, '2027-04-01');

    assert.throws(
      () =>
        postJournal(context.db, {
          entryDate: '2026-05-15',
          memo: 'Late April FY adjustment',
          sourceType: 'manual',
          lines: [
            { accountCode: '1000', debitCents: 100 },
            { accountCode: '3100', creditCents: 100 },
          ],
        }),
      /Fiscal year 2026 is closed/,
    );

    const pnlAfter = profitAndLoss(context.db, {
      from: '2027-04-01',
      to: '2028-03-31',
    });
    assert.equal(pnlAfter.netProfitCents, 0);
  } finally {
    context.cleanup();
  }
});

test('rejects closing with open months or draft entries; empty year is allowed', () => {
  const context = setup();
  try {
    assert.throws(
      () =>
        closeFiscalYear(context.db, {
          year: 2026,
          fiscalYearStartMonth: 1,
        }),
      /Close these months first/,
    );

    closeAllMonths(context.db, 2026, 1);
    context.db
      .prepare(
        `INSERT INTO journal_entries
           (id, entry_no, entry_date, memo, source_type, source_id, status,
            created_at, posted_at)
         VALUES ('je_test_draft', 'JE-20260601-9999', '2026-06-01',
                 'Draft entry', 'manual', NULL, 'draft', ?, NULL)`,
      )
      .run(new Date().toISOString());
    assert.throws(
      () =>
        closeFiscalYear(context.db, {
          year: 2026,
          fiscalYearStartMonth: 1,
        }),
      /draft journal entries/,
    );
    context.db
      .prepare("DELETE FROM journal_entries WHERE id = 'je_test_draft'")
      .run();

    const detail = closeFiscalYear(context.db, {
      year: 2026,
      fiscalYearStartMonth: 1,
    });
    assert.equal(detail.closing.net_income_cents, 0);
    assert.equal(detail.closing.closing_entry_id, null);
    assert.equal(detail.journal, null);

    const shown = getFiscalYearClosingDetail(context.db, 2026);
    assert.equal(shown?.closing.status, 'closed');
    assert.equal(shown?.journal, null);
  } finally {
    context.cleanup();
  }
});
