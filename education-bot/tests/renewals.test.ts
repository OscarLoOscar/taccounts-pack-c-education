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
  createRenewal,
  dueRenewals,
  getRenewal,
  listRenewals,
  markRenewalReminded,
  parseRemindDays,
  setRenewalStatus,
} from '../src/services/renewals.ts';

function setup() {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), 'lobster-renewals-'),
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

test('creates, lists and completes renewals', () => {
  const context = setup();
  try {
    const created = createRenewal(context.db, {
      documentType: 'br',
      referenceNo: '12345678',
      entityName: 'ABC Ltd',
      expiryDate: '2027-03-31',
      remindDays: [30, 14, 7],
      targetGroupJid: '120363000000000000@g.us',
      accountId: 'test01',
    });
    assert.equal(created.created, true);
    assert.equal(created.renewal.expiry_date, '2027-03-31');
    assert.equal(created.renewal.remind_days, '30,14,7');

    const list = listRenewals(context.db);
    assert.equal(list.length, 1);
    assert.equal(list[0]?.entity_name, 'ABC Ltd');

    const done = setRenewalStatus(
      context.db,
      created.renewal.id,
      'done',
    );
    assert.equal(done.status, 'done');
    assert.equal(listRenewals(context.db).length, 0);
    assert.equal(
      listRenewals(context.db, { status: 'done' }).length,
      1,
    );
  } finally {
    context.cleanup();
  }
});

test('is idempotent for the same upload item', () => {
  const context = setup();
  try {
    const first = createRenewal(context.db, {
      uploadItemId: 'upl-fixed',
      expiryDate: '2027-03-31',
    });
    const second = createRenewal(context.db, {
      uploadItemId: 'upl-fixed',
      expiryDate: '2028-03-31',
    });
    assert.equal(first.created, true);
    assert.equal(second.created, false);
    assert.equal(second.renewal.id, first.renewal.id);
    assert.equal(second.renewal.expiry_date, '2027-03-31');
    assert.ok(getRenewal(context.db, first.renewal.id));
  } finally {
    context.cleanup();
  }
});

test('returns due checkpoints, including catch-up', () => {
  const context = setup();
  try {
    const created = createRenewal(context.db, {
      documentType: 'br',
      entityName: 'ABC Ltd',
      expiryDate: '2027-03-31',
      remindDays: [30, 14, 7],
    });

    const at30 = dueRenewals(context.db, {
      asOf: '2027-03-01',
    });
    assert.equal(at30.length, 1);
    assert.equal(at30[0]?.daysUntil, 30);
    assert.equal(at30[0]?.checkpoint, 30);
    assert.deepEqual(at30[0]?.pendingCheckpoints, [30]);

    markRenewalReminded(context.db, created.renewal.id, [30]);
    assert.equal(
      dueRenewals(context.db, { asOf: '2027-03-01' }).length,
      0,
    );

    const at14 = dueRenewals(context.db, {
      asOf: '2027-03-17',
    });
    assert.equal(at14[0]?.checkpoint, 14);
    assert.deepEqual(at14[0]?.pendingCheckpoints, [14]);

    const catchUp = dueRenewals(context.db, {
      asOf: '2027-03-25',
    });
    assert.equal(catchUp[0]?.daysUntil, 6);
    assert.equal(catchUp[0]?.checkpoint, 7);
    assert.deepEqual(catchUp[0]?.pendingCheckpoints, [14, 7]);

    markRenewalReminded(context.db, created.renewal.id, [14, 7]);
    assert.equal(
      dueRenewals(context.db, { asOf: '2027-03-25' }).length,
      0,
    );
  } finally {
    context.cleanup();
  }
});

test('normalises remind-day lists', () => {
  assert.deepEqual(parseRemindDays('30,14,14,7'), [30, 14, 7]);
  assert.deepEqual(parseRemindDays(''), [30, 14, 7]);
  assert.deepEqual(parseRemindDays([0, 3650, 10]), [3650, 10, 0]);
});
