import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../src/db/connection.ts';
import { initializeProject } from '../src/db/seed.ts';
import { companyDbPath, getProjectPaths } from '../src/lib/paths.ts';
import {
  acceptQuote,
  createQuote,
} from '../src/services/quotes.ts';
import { issueInvoice } from '../src/services/invoices.ts';
import { recordPayment } from '../src/services/payments.ts';
import { createParty, listParties } from '../src/services/parties.ts';

function setup() {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), 'lobster-party-numbering-'),
  );
  const paths = getProjectPaths(root);
  initializeProject(paths);
  const db = openDatabase(companyDbPath(root, 'TEST01'));
  return {
    db,
    cleanup: () => {
      db.close();
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}

test('uses each customer party number in quote, invoice, and receipt numbers', () => {
  const context = setup();
  try {
    createParty(context.db, { name: 'ABC', type: 'customer' });

    // ABVD is the second party (002) but the first quote case of the day.
    const abvd = createQuote(context.db, {
      partyName: 'ABVD',
      caseDate: '2026-11-28',
      items: [
        {
          description: 'Service',
          qty: 1,
          unitPriceCents: 67_122,
          accountCode: '4100',
        },
      ],
    });
    assert.equal(abvd.quotation.number, '202611280020101');

    const abc = createQuote(context.db, {
      partyName: 'ABC',
      caseDate: '2026-11-28',
      items: [
        {
          description: 'Service',
          qty: 1,
          unitPriceCents: 10_000,
          accountCode: '4100',
        },
      ],
    });
    assert.equal(abc.quotation.number, '202611280010201');

    const parties = listParties(context.db);
    assert.equal(
      parties.find((party) => party.name === 'ABC')?.party_no,
      '001',
    );
    assert.equal(
      parties.find((party) => party.name === 'ABVD')?.party_no,
      '002',
    );

    acceptQuote(context.db, {
      quoteNumber: abvd.quotation.number,
    });
    const invoice = issueInvoice(context.db, {
      quoteNumber: abvd.quotation.number,
      issueDate: '2026-11-28',
      dueDate: '2026-12-28',
    });
    assert.equal(invoice.invoice.number, 'INV-20261128-002-01');

    const payment = recordPayment(context.db, {
      direction: 'in',
      partyName: 'ABVD',
      paymentDate: '2026-11-28',
      amountCents: 67_122,
      method: 'bank',
      allocations: [
        {
          invoiceNumber: invoice.invoice.number,
          amountCents: 67_122,
        },
      ],
    });
    assert.equal(payment.payment.number, 'RCT-20261128-002-01');
  } finally {
    context.cleanup();
  }
});
