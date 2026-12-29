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
  getQuoteByNumber,
} from '../src/services/quotes.ts';
import {
  previewQuoteRenumber,
  renumberLegacyQuotes,
} from '../src/services/quote-renumber.ts';

function setup() {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), 'lobster-quote-renumber-'),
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

test('renumbers legacy 12-digit quote numbers with the company number', () => {
  const context = setup();
  try {
    const quote = createQuote(context.db, {
      partyName: 'Renumber Customer',
      caseDate: '2026-11-25',
      items: [
        {
          description: 'Service',
          qty: 1,
          unitPriceCents: 10_000,
          accountCode: '4100',
        },
      ],
    });
    const newNumber = quote.quotation.number;
    assert.equal(newNumber, '202611250010101');

    acceptQuote(context.db, {
      quoteNumber: newNumber,
    });
    context.db
      .prepare('UPDATE quotations SET number = ? WHERE id = ?')
      .run('202611250101', quote.quotation.id);
    context.db
      .prepare(
        'UPDATE quote_cases SET accepted_number = ? WHERE id = ?',
      )
      .run('202611250101', quote.quoteCase.id);

    const preview = previewQuoteRenumber(context.db, '000');
    assert.equal(preview.length, 1);
    assert.equal(preview[0]!.oldNumber, '202611250101');
    assert.equal(preview[0]!.newNumber, '202611250000101');
    assert.equal(preview[0]!.collision, false);

    const applied = renumberLegacyQuotes(context.db, {
      companyNo: '000',
    });
    assert.equal(applied.length, 1);
    const renamed = getQuoteByNumber(
      context.db,
      '202611250000101',
    );
    assert.equal(renamed.quotation.id, quote.quotation.id);
    assert.equal(
      renamed.quoteCase.accepted_number,
      '202611250000101',
    );
  } finally {
    context.cleanup();
  }
});
