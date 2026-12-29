import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Db } from '../src/db/connection.ts';
import { openDatabase } from '../src/db/connection.ts';
import { initializeProject } from '../src/db/seed.ts';
import { companyDbPath, getProjectPaths } from '../src/lib/paths.ts';
import {
  acceptQuote,
  createQuote,
  getQuoteByNumber,
  listQuotes,
  reviseQuote,
  sendQuote,
} from '../src/services/quotes.ts';
import { issueInvoice } from '../src/services/invoices.ts';
import { createBill } from '../src/services/bills.ts';
import {
  confirmPayment,
  recordPayment,
} from '../src/services/payments.ts';
import {
  getJournalEntry,
  postJournal,
  reverseJournal,
} from '../src/services/journal.ts';
import {
  confirmOpening,
  getOpening,
  setOpening,
} from '../src/services/opening.ts';
import {
  agingReport,
  cashBook,
  generalJournal,
  trialBalance,
} from '../src/services/reports.ts';

function setup(): {
  root: string;
  db: Db;
  cleanup: () => void;
} {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lobster-phase2-'));
  const paths = getProjectPaths(root);
  initializeProject(paths);
  const db = openDatabase(companyDbPath(root, 'TEST01'));
  return {
    root,
    db,
    cleanup: () => {
      db.close();
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}

test('quotation versions, invoice, AR/AP payments, and reports', () => {
  const { db, cleanup } = setup();
  try {
    const quote1 = createQuote(db, {
      partyName: 'ABC Ltd',
      caseDate: '2026-11-23',
      items: [
        {
          description: 'Consulting',
          qty: 1,
          unitPriceCents: 1_000_000,
          accountCode: '4100',
        },
        {
          description: 'Software',
          qty: 2,
          unitPriceCents: 250_000,
          accountCode: '4000',
        },
      ],
    });
    assert.equal(quote1.quotation.number, '202611230010101');
    assert.equal(quote1.quotation.version, 1);
    assert.equal(quote1.quotation.status, 'draft');
    assert.equal(quote1.quotation.total_cents, 1_500_000);

    const quote2 = reviseQuote(db, {
      quoteNumber: quote1.quotation.number,
    });
    assert.equal(quote2.quotation.number, '202611230010102');
    assert.equal(
      getQuoteByNumber(db, quote1.quotation.number).quotation.status,
      'superseded',
    );

    const quote3 = reviseQuote(db, {
      quoteNumber: quote2.quotation.number,
    });
    assert.equal(quote3.quotation.number, '202611230010103');

    const accepted = acceptQuote(db, {
      quoteNumber: quote3.quotation.number,
    });
    assert.equal(accepted.quotation.status, 'accepted');
    assert.equal(accepted.quoteCase.status, 'accepted');
    assert.equal(accepted.quoteCase.accepted_number, '202611230010103');
    assert.equal(
      getQuoteByNumber(db, quote1.quotation.number).quotation.status,
      'superseded',
    );
    assert.equal(
      getQuoteByNumber(db, quote2.quotation.number).quotation.status,
      'superseded',
    );
    assert.throws(() =>
      reviseQuote(db, { quoteNumber: quote3.quotation.number }),
    );

    const secondCase = createQuote(db, {
      partyName: 'XYZ Ltd',
      caseDate: '2026-11-23',
      items: [
        {
          description: 'Setup fee',
          qty: 1,
          unitPriceCents: 100_000,
          accountCode: '4100',
        },
      ],
    });
    assert.equal(secondCase.quotation.number, '202611230020201');
    assert.equal(listQuotes(db).length, 4);

    const invoice = issueInvoice(db, {
      quoteNumber: accepted.quotation.number,
      issueDate: '2026-11-24',
      dueDate: '2026-12-24',
    });
    assert.equal(invoice.invoice.number, 'INV-20261124-001-01');
    assert.equal(invoice.invoice.status, 'issued');
    assert.equal(invoice.invoice.total_cents, 1_500_000);
    assert.ok(invoice.journal);
    assert.equal(
      invoice.journal.lines.reduce((sum, line) => sum + line.debit_cents, 0),
      1_500_000,
    );
    assert.equal(
      invoice.journal.lines.reduce((sum, line) => sum + line.credit_cents, 0),
      1_500_000,
    );
    assert.throws(() =>
      issueInvoice(db, { quoteNumber: accepted.quotation.number }),
    );

    const bill = createBill(db, {
      supplierName: 'Supplier A',
      supplierBillNo: 'SUP-001',
      billDate: '2026-11-23',
      dueDate: '2026-12-23',
      items: [
        {
          description: 'Rent',
          qty: 1,
          unitPriceCents: 500_000,
          accountCode: '6000',
        },
        {
          description: 'Utilities',
          qty: 1,
          unitPriceCents: 100_000,
          accountCode: '6200',
        },
      ],
    });
    assert.equal(bill.bill.number, 'BILL-20261123-01');
    assert.equal(bill.bill.total_cents, 600_000);
    assert.ok(bill.journal);

    const apBefore = agingReport(db, {
      type: 'ap',
      asOf: '2026-11-30',
    });
    assert.equal(apBefore.totals.total, 600_000);

    const partialBillPayment = recordPayment(db, {
      direction: 'out',
      partyName: 'Supplier A',
      paymentDate: '2026-11-25',
      amountCents: 300_000,
      method: 'bank',
      bankRef: 'PAY-001',
      allocations: [
        { billNumber: bill.bill.number, amountCents: 300_000 },
      ],
    });
    assert.equal(partialBillPayment.payment.status, 'confirmed');
    assert.ok(partialBillPayment.journal);

    const apAfterPartial = agingReport(db, {
      type: 'ap',
      asOf: '2026-11-30',
    });
    assert.equal(apAfterPartial.totals.total, 300_000);

    recordPayment(db, {
      direction: 'out',
      partyName: 'Supplier A',
      paymentDate: '2026-11-26',
      amountCents: 300_000,
      method: 'bank',
      allocations: [
        { billNumber: bill.bill.number, amountCents: 300_000 },
      ],
    });

    const partialInvoicePayment = recordPayment(db, {
      direction: 'in',
      partyName: 'ABC Ltd',
      paymentDate: '2026-11-25',
      amountCents: 500_000,
      method: 'bank',
      bankRef: 'RCT-001',
      allocations: [
        { invoiceNumber: invoice.invoice.number, amountCents: 500_000 },
      ],
    });
    assert.equal(partialInvoicePayment.payment.status, 'confirmed');
    assert.ok(partialInvoicePayment.journal);

    const afterPartial = db
      .prepare('SELECT paid_cents, status FROM invoices WHERE id = ?')
      .get(invoice.invoice.id) as { paid_cents: number; status: string };
    assert.equal(afterPartial.paid_cents, 500_000);
    assert.equal(afterPartial.status, 'partial');

    recordPayment(db, {
      direction: 'in',
      partyName: 'ABC Ltd',
      paymentDate: '2026-11-26',
      amountCents: 1_000_000,
      method: 'bank',
      allocations: [
        { invoiceNumber: invoice.invoice.number, amountCents: 1_000_000 },
      ],
    });
    const afterFull = db
      .prepare('SELECT paid_cents, status FROM invoices WHERE id = ?')
      .get(invoice.invoice.id) as { paid_cents: number; status: string };
    assert.equal(afterFull.paid_cents, 1_500_000);
    assert.equal(afterFull.status, 'paid');

    const arAfter = agingReport(db, {
      type: 'ar',
      asOf: '2026-11-30',
    });
    assert.equal(arAfter.totals.total, 0);

    const apAfter = agingReport(db, {
      type: 'ap',
      asOf: '2026-11-30',
    });
    assert.equal(apAfter.totals.total, 0);

    const cash = cashBook(db, { month: '2026-11' });
    assert.equal(cash.openingBalanceCents, 0);
    assert.equal(cash.totalInCents, 1_500_000);
    assert.equal(cash.totalOutCents, 600_000);
    assert.equal(cash.closingBalanceCents, 900_000);

    const tb = trialBalance(db, '2026-11-30');
    assert.equal(tb.totalDebitCents, 1_500_000);
    assert.equal(tb.totalCreditCents, 1_500_000);

    const journal = generalJournal(db, { month: '2026-11' });
    assert.ok(journal.entries.length >= 5);

    assert.throws(() =>
      postJournal(db, {
        entryDate: '2026-11-30',
        memo: 'Unbalanced entry',
        sourceType: 'manual',
        lines: [
          { accountCode: '1010', debitCents: 100 },
          { accountCode: '4100', creditCents: 90 },
        ],
      }),
    );

    const manual = postJournal(db, {
      entryDate: '2026-11-30',
      memo: 'Manual adjustment',
      sourceType: 'manual',
      lines: [
        { accountCode: '6500', debitCents: 12_500 },
        { accountCode: '1010', creditCents: 12_500 },
      ],
    });
    assert.equal(manual.status, 'posted');
  } finally {
    cleanup();
  }
});

test('opening balances balance, tie to AR/AP, and lock after posting', () => {
  const { db, cleanup } = setup();
  try {
    setOpening(db, {
      fiscalYear: 2026,
      balances: [
        { accountCode: '1010', side: 'debit', amountCents: 50_000_000 },
        { accountCode: '1100', side: 'debit', amountCents: 12_000_000 },
        { accountCode: '1500', side: 'debit', amountCents: 20_000_000 },
        { accountCode: '1510', side: 'credit', amountCents: 4_000_000 },
        { accountCode: '2000', side: 'credit', amountCents: 8_000_000 },
        { accountCode: '3000', side: 'credit', amountCents: 50_000_000 },
        { accountCode: '3100', side: 'credit', amountCents: 20_000_000 },
      ],
      items: [
        {
          type: 'ar',
          partyName: 'ABC Ltd',
          referenceNo: 'INV-OPEN-1',
          docDate: '2026-01-01',
          amountCents: 5_000_000,
        },
        {
          type: 'ar',
          partyName: 'XYZ Ltd',
          referenceNo: 'INV-OPEN-2',
          docDate: '2026-01-01',
          amountCents: 7_000_000,
        },
        {
          type: 'ap',
          partyName: 'Supplier A',
          referenceNo: 'BILL-OPEN-1',
          docDate: '2026-01-01',
          amountCents: 8_000_000,
        },
      ],
    });

    const confirmed = confirmOpening(db, { fiscalYear: 2026 });
    assert.ok(confirmed.journal);
    assert.equal(confirmed.totalDebitCents, 82_000_000);
    assert.equal(confirmed.totalCreditCents, 82_000_000);
    assert.equal(getOpening(db, 2026).journal?.entry_no, confirmed.journal?.entry_no);

    const tb = trialBalance(db, '2026-01-01');
    assert.equal(tb.totalDebitCents, 82_000_000);
    assert.equal(tb.totalCreditCents, 82_000_000);

    assert.throws(() =>
      setOpening(db, {
        fiscalYear: 2026,
        balances: [
          { accountCode: '1010', side: 'debit', amountCents: 1 },
        ],
      }),
    );
  } finally {
    cleanup();
  }
});

test('sent quote revision, discount, and pending payment confirmation', () => {
  const { db, cleanup } = setup();
  try {
    const quote = createQuote(db, {
      partyName: 'Discount Customer',
      caseDate: '2026-12-01',
      items: [
        {
          description: 'Service A',
          qty: 1,
          unitPriceCents: 1_000_000,
          accountCode: '4100',
        },
        {
          description: 'Service B',
          qty: 1,
          unitPriceCents: 500_000,
          accountCode: '4000',
        },
      ],
      discountCents: 100_000,
    });
    assert.equal(quote.quotation.number, '202612010010101');
    assert.equal(quote.quotation.total_cents, 1_400_000);

    const sent = sendQuote(db, { quoteNumber: quote.quotation.number });
    assert.equal(sent.quotation.status, 'sent');

    const revised = reviseQuote(db, {
      quoteNumber: sent.quotation.number,
    });
    assert.equal(revised.quotation.number, '202612010010102');
    assert.equal(
      getQuoteByNumber(db, sent.quotation.number).quotation.status,
      'superseded',
    );

    const accepted = acceptQuote(db, {
      quoteNumber: revised.quotation.number,
    });
    const invoice = issueInvoice(db, {
      quoteNumber: accepted.quotation.number,
      issueDate: '2026-12-02',
      dueDate: '2027-01-01',
    });
    assert.equal(invoice.invoice.total_cents, 1_400_000);
    assert.ok(invoice.journal);
    assert.equal(
      invoice.journal.lines.reduce((sum, line) => sum + line.credit_cents, 0),
      1_400_000,
    );

    const pending = recordPayment(db, {
      direction: 'in',
      partyName: 'Discount Customer',
      paymentDate: '2026-12-03',
      amountCents: 1_400_000,
      allocations: [
        { invoiceNumber: invoice.invoice.number, amountCents: 1_400_000 },
      ],
      confirm: false,
    });
    assert.equal(pending.payment.status, 'pending');
    assert.equal(pending.journal, null);

    const before = db
      .prepare('SELECT paid_cents, status FROM invoices WHERE id = ?')
      .get(invoice.invoice.id) as { paid_cents: number; status: string };
    assert.equal(before.paid_cents, 0);
    assert.equal(before.status, 'issued');

    const confirmed = confirmPayment(db, pending.payment.id);
    assert.equal(confirmed.payment.status, 'confirmed');
    assert.ok(confirmed.journal);

    const after = db
      .prepare('SELECT paid_cents, status FROM invoices WHERE id = ?')
      .get(invoice.invoice.id) as { paid_cents: number; status: string };
    assert.equal(after.paid_cents, 1_400_000);
    assert.equal(after.status, 'paid');

    const again = confirmPayment(db, pending.payment.id);
    assert.equal(again.payment.status, 'confirmed');
    const journalCount = db
      .prepare(
        `SELECT COUNT(*) AS total FROM journal_entries
         WHERE source_type = 'payment' AND source_id = ?`,
      )
      .get(pending.payment.id) as { total: number };
    assert.equal(journalCount.total, 1);
  } finally {
    cleanup();
  }
});

test('journal reversal nets to zero and keeps the original posted', () => {
  const { db, cleanup } = setup();
  try {
    const original = postJournal(db, {
      entryDate: '2026-12-31',
      memo: 'Posted in error',
      sourceType: 'manual',
      lines: [
        { accountCode: '6500', debitCents: 1_000 },
        { accountCode: '1010', creditCents: 1_000 },
      ],
    });
    const reversal = reverseJournal(
      db,
      original.id,
      'Posted in error — reversed',
    );
    assert.equal(reversal.source_type, 'reversal');
    assert.equal(reversal.source_id, original.id);
    assert.equal(getJournalEntry(db, original.id).status, 'posted');

    const tb = trialBalance(db, '2026-12-31');
    assert.equal(tb.totalDebitCents, 0);
    assert.equal(tb.totalCreditCents, 0);
  } finally {
    cleanup();
  }
});

test('opening balances auto-post the difference to opening balance equity', () => {
  const { db, cleanup } = setup();
  try {
    setOpening(db, {
      fiscalYear: 2026,
      balances: [
        { accountCode: '1010', side: 'debit', amountCents: 10_000 },
        { accountCode: '3000', side: 'credit', amountCents: 6_000 },
      ],
    });
    const confirmed = confirmOpening(db, { fiscalYear: 2026 });
    const equity = confirmed.balances.find(
      (row) => row.account_code === '3900',
    );
    assert.ok(equity);
    assert.equal(equity.side, 'credit');
    assert.equal(equity.display_cents, 4_000);
    assert.equal(confirmed.totalDebitCents, confirmed.totalCreditCents);
  } finally {
    cleanup();
  }
});
