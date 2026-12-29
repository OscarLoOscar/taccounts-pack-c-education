import fs from 'node:fs';
import type { Db } from './connection.ts';
import { openDatabase } from './connection.ts';
import { runMigrations } from './migrate.ts';
import { DEFAULT_CHART_OF_ACCOUNTS } from '../domain/chart-of-accounts.ts';
import {
  createCompany,
  type CompanyRow,
} from '../repositories/platform-repo.ts';
import {
  companyDbPath,
  type ProjectPaths,
} from '../lib/paths.ts';
import {
  TEST_COMPANY_CODE,
  TEST_COMPANY_NAME,
} from '../config.ts';
import { setCompanyNo } from '../services/company-profile.ts';

export const DEFAULT_TEST_COMPANY = {
  code: TEST_COMPANY_CODE,
  name: TEST_COMPANY_NAME,
};

export type CompanyWorkspace = {
  company: CompanyRow;
  dbPath: string;
  accountsInserted: number;
  accountsTotal: number;
  migrations: string[];
};

export type InitializeResult = {
  platformDb: string;
  companyDb: string;
  companyCode: string;
  companies: number;
  accounts: number;
  migrations: {
    platform: string[];
    company: string[];
  };
};

export function seedChartOfAccounts(companyDb: Db): number {
  const insert = companyDb.prepare(
    `INSERT OR IGNORE INTO accounts
       (id, code, name_en, name_zh, type, normal_balance, parent_id, is_active)
     VALUES (?, ?, ?, ?, ?, ?, NULL, 1)`,
  );

  let inserted = 0;
  for (const account of DEFAULT_CHART_OF_ACCOUNTS) {
    const result = insert.run(
      `acct_${account.code}`,
      account.code,
      account.nameEn,
      account.nameZh,
      account.type,
      account.normalBalance,
    );
    inserted += Number(result.changes ?? 0);
  }
  return inserted;
}

export function createCompanyWorkspace(
  paths: ProjectPaths,
  platformDb: Db,
  input: {
    code: string;
    name: string;
    fiscalYearStartMonth?: number;
  },
): CompanyWorkspace {
  const company = createCompany(platformDb, input);
  const dbPath = companyDbPath(paths.root, company.code);
  const companyDb = openDatabase(dbPath);

  try {
    const migrations = runMigrations(companyDb, 'company');
    if (!company.company_no) {
      throw new Error(
        `Company ${company.code} has no 3-digit company number.`,
      );
    }
    setCompanyNo(companyDb, company.company_no);
    const accountsInserted = seedChartOfAccounts(companyDb);
    const row = companyDb
      .prepare('SELECT COUNT(*) AS total FROM accounts')
      .get() as { total: number };
    return {
      company,
      dbPath,
      accountsInserted,
      accountsTotal: row.total,
      migrations,
    };
  } finally {
    companyDb.close();
  }
}

export function initializeProject(paths: ProjectPaths): InitializeResult {
  fs.mkdirSync(paths.platformDir, { recursive: true });
  fs.mkdirSync(paths.companiesDir, { recursive: true });
  fs.mkdirSync(paths.dataDir, { recursive: true });
  fs.mkdirSync(paths.inboxDir, { recursive: true });

  const platformDb = openDatabase(paths.platformDb);
  try {
    const platformMigrations = runMigrations(platformDb, 'platform');
    const workspace = createCompanyWorkspace(paths, platformDb, {
      code: DEFAULT_TEST_COMPANY.code,
      name: DEFAULT_TEST_COMPANY.name,
    });
    const companyCount = platformDb
      .prepare('SELECT COUNT(*) AS total FROM companies')
      .get() as { total: number };

    return {
      platformDb: paths.platformDb,
      companyDb: workspace.dbPath,
      companyCode: workspace.company.code,
      companies: companyCount.total,
      accounts: workspace.accountsTotal,
      migrations: {
        platform: platformMigrations,
        company: workspace.migrations,
      },
    };
  } finally {
    platformDb.close();
  }
}
