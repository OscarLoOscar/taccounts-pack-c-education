import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../src/db/connection.ts';
import { initializeProject } from '../src/db/seed.ts';
import { companyDbPath, getProjectPaths } from '../src/lib/paths.ts';
import {
  companyToJson,
  ensureCompany,
  getCurrentCompany,
  readActiveCompanyCode,
  useCompany,
  writeActiveCompanyCode,
} from '../src/services/company-management.ts';

function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lobster-company-'));
  const paths = getProjectPaths(root);
  initializeProject(paths);
  const platformDb = openDatabase(paths.platformDb);
  return {
    root,
    paths,
    platformDb,
    cleanup: () => {
      platformDb.close();
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}

test('ensureCompany creates a workspace once and is idempotent', () => {
  const context = setup();
  try {
    const first = ensureCompany(context.paths, context.platformDb, {
      code: 'acme',
      name: 'ACME Ltd',
      fiscalYearStartMonth: 4,
    });
    assert.equal(first.created, true);
    assert.equal(first.company.code, 'ACME');
    assert.equal(first.company.company_no, '001');
    assert.equal(first.company.legal_name, 'ACME Ltd');
    assert.equal(first.company.fiscal_year_start_month, 4);
    assert.ok(fs.existsSync(companyDbPath(context.root, 'ACME')));

    const second = ensureCompany(context.paths, context.platformDb, {
      code: 'ACME',
      name: 'Ignored New Name',
    });
    assert.equal(second.created, false);
    assert.equal(second.company.legal_name, 'ACME Ltd');
    assert.equal(second.company.fiscal_year_start_month, 4);

    const count = context.platformDb
      .prepare('SELECT COUNT(*) AS total FROM companies WHERE code = ?')
      .get('ACME') as { total: number };
    assert.equal(count.total, 1);
  } finally {
    context.cleanup();
  }
});

test('useCompany stores the active company and currentCompany resolves it', () => {
  const context = setup();
  try {
    ensureCompany(context.paths, context.platformDb, {
      code: 'BETA',
      name: 'Beta Trading Ltd',
    });
    useCompany(context.paths, context.platformDb, 'BETA');

    assert.equal(readActiveCompanyCode(context.paths), 'BETA');
    const current = getCurrentCompany(context.paths, context.platformDb);
    assert.equal(current.activeCode, 'BETA');
    assert.equal(current.company.legal_name, 'Beta Trading Ltd');

    writeActiveCompanyCode(context.paths, 'TEST01');
    assert.equal(readActiveCompanyCode(context.paths), 'TEST01');
  } finally {
    context.cleanup();
  }
});

test('companyToJson exposes bank details without leaking internal ids', () => {
  const context = setup();
  try {
    const result = ensureCompany(context.paths, context.platformDb, {
      code: 'GAMMA',
      name: 'Gamma Ltd',
    });
    context.platformDb
      .prepare(
        `UPDATE companies
         SET bank_name = ?, bank_account_name = ?, bank_account_number = ?,
             fps_id = ?
         WHERE id = ?`,
      )
      .run('HSBC', 'Gamma Ltd', '123-456-789', 'FPS-123', result.company.id);

    const fresh = getCurrentCompany(context.paths, context.platformDb);
    const json = companyToJson(fresh.company, true);
    assert.equal(json.code, 'TEST01');
    assert.equal(json.active, true);
    assert.equal(json.bank.bankName, null);

    const gamma = context.platformDb
      .prepare('SELECT * FROM companies WHERE code = ?')
      .get('GAMMA') as Parameters<typeof companyToJson>[0];
    const gammaJson = companyToJson(gamma);
    assert.equal(gammaJson.bank.bankName, 'HSBC');
    assert.equal(gammaJson.bank.accountNumber, '123-456-789');
    assert.equal(gammaJson.bank.fpsId, 'FPS-123');
    assert.equal('id' in gammaJson, false);
  } finally {
    context.cleanup();
  }
});

test('company code validation rejects invalid codes', () => {
  const context = setup();
  try {
    assert.throws(() =>
      ensureCompany(context.paths, context.platformDb, {
        code: 'lower-case-too-long',
      }),
    );
  } finally {
    context.cleanup();
  }
});
