import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_CHART_OF_ACCOUNTS } from '../src/domain/chart-of-accounts.ts';
import { openDatabase } from '../src/db/connection.ts';
import { runMigrations } from '../src/db/migrate.ts';
import { initializeProject } from '../src/db/seed.ts';
import { getProjectPaths, companyDbPath } from '../src/lib/paths.ts';

function temporaryRoot(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'lobster-db-'));
}

test('initialises platform and TEST01 company databases', () => {
  const root = temporaryRoot();
  try {
    const paths = getProjectPaths(root);
    const result = initializeProject(paths);

    assert.equal(result.companyCode, 'TEST01');
    assert.equal(result.companies, 1);
    assert.equal(result.accounts, DEFAULT_CHART_OF_ACCOUNTS.length);
    assert.ok(fs.existsSync(paths.platformDb));
    assert.ok(fs.existsSync(companyDbPath(root, 'TEST01')));

    const platformDb = openDatabase(paths.platformDb);
    try {
      const company = platformDb
        .prepare('SELECT code, legal_name FROM companies WHERE code = ?')
        .get('TEST01') as { code: string; legal_name: string };
      assert.equal(company.code, 'TEST01');
      assert.equal(company.legal_name, 'openclaw_account');
    } finally {
      platformDb.close();
    }

    const companyDb = openDatabase(companyDbPath(root, 'TEST01'));
    try {
      const count = companyDb
        .prepare('SELECT COUNT(*) AS total FROM accounts')
        .get() as { total: number };
      assert.equal(count.total, DEFAULT_CHART_OF_ACCOUNTS.length);

      const ar = companyDb
        .prepare('SELECT type, normal_balance FROM accounts WHERE code = ?')
        .get('1100') as { type: string; normal_balance: string };
      assert.equal(ar.type, 'asset');
      assert.equal(ar.normal_balance, 'debit');
    } finally {
      companyDb.close();
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('initialisation and migrations are idempotent', () => {
  const root = temporaryRoot();
  try {
    const paths = getProjectPaths(root);
    initializeProject(paths);
    const second = initializeProject(paths);

    assert.equal(second.companies, 1);
    assert.equal(second.accounts, DEFAULT_CHART_OF_ACCOUNTS.length);
    assert.deepEqual(second.migrations.platform, []);
    assert.deepEqual(second.migrations.company, []);

    const platformDb = openDatabase(paths.platformDb);
    try {
      assert.deepEqual(runMigrations(platformDb, 'platform'), []);
    } finally {
      platformDb.close();
    }

    const companyDb = openDatabase(companyDbPath(root, 'TEST01'));
    try {
      assert.deepEqual(runMigrations(companyDb, 'company'), []);
    } finally {
      companyDb.close();
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('company database enforces foreign keys and checks', () => {
  const root = temporaryRoot();
  try {
    const paths = getProjectPaths(root);
    initializeProject(paths);
    const companyDb = openDatabase(companyDbPath(root, 'TEST01'));
    try {
      assert.throws(() => {
        companyDb
          .prepare(
            `INSERT INTO quote_cases
               (id, party_id, case_date, case_seq, status, created_at)
             VALUES (?, ?, ?, ?, ?, ?)`,
          )
          .run(
            'case_invalid',
            'party_does_not_exist',
            '2026-11-23',
            1,
            'open',
            new Date().toISOString(),
          );
      });

      assert.throws(() => {
        companyDb
          .prepare(
            `INSERT INTO parties (id, type, name, payment_terms_days, status)
             VALUES (?, ?, ?, ?, ?)`,
          )
          .run('party_invalid', 'not-a-type', 'Bad Party', 0, 'active');
      });
    } finally {
      companyDb.close();
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
