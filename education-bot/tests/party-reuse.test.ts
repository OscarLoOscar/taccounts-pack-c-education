import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../src/db/connection.ts';
import { initializeProject } from '../src/db/seed.ts';
import { companyDbPath, getProjectPaths } from '../src/lib/paths.ts';
import { getCompanyByCode } from '../src/repositories/platform-repo.ts';
import { createQuote } from '../src/services/quotes.ts';
import { listParties } from '../src/services/parties.ts';

function setup() {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), 'lobster-party-reuse-'),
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

test('creates a customer on first quote and reuses it on later quotes', () => {
  const context = setup();
  try {
    const first = createQuote(context.db, {
      partyName: '公司A',
      caseDate: '2026-11-25',
      items: [
        {
          description: '明明',
          qty: 2,
          unitPriceCents: 10_000,
          accountCode: '4100',
        },
      ],
    });
    const second = createQuote(context.db, {
      partyName: '公司B',
      caseDate: '2026-11-25',
      items: [
        {
          description: '服務',
          qty: 1,
          unitPriceCents: 5_000,
          accountCode: '4100',
        },
      ],
    });
    const firstAgain = createQuote(context.db, {
      partyName: '公司A',
      caseDate: '2026-11-25',
      items: [
        {
          description: '明明',
          qty: 2,
          unitPriceCents: 10_000,
          accountCode: '4100',
        },
      ],
    });

    const customers = listParties(context.db).filter(
      (party) =>
        party.type === 'customer' || party.type === 'both',
    );
    assert.equal(customers.length, 2);
    assert.deepEqual(
      customers.map((party) => party.name).sort(),
      ['公司A', '公司B'],
    );
    assert.equal(
      first.quoteCase.party_id,
      firstAgain.quoteCase.party_id,
    );
    assert.notEqual(
      first.quoteCase.party_id,
      second.quoteCase.party_id,
    );
    assert.equal(firstAgain.quotation.number, '202611250010301');
  } finally {
    context.cleanup();
  }
});
