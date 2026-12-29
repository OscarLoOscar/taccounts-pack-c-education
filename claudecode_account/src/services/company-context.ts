import type { Db } from '../db/connection.ts';
import { openDatabase } from '../db/connection.ts';
import { runMigrations } from '../db/migrate.ts';
import {
  getCompanyByCode,
  type CompanyRow,
} from '../repositories/platform-repo.ts';
import { companyDbPath, type ProjectPaths } from '../lib/paths.ts';
import { setCompanyNo } from './company-profile.ts';

export type CompanyContext = {
  company: CompanyRow;
  db: Db;
  dbPath: string;
};

/**
 * Open the platform database, resolve a company, and open that company's
 * accounting database with migrations applied.
 */
export function withCompany<T>(
  paths: ProjectPaths,
  code: string,
  fn: (context: CompanyContext) => T,
): T {
  const platformDb = openDatabase(paths.platformDb);
  try {
    runMigrations(platformDb, 'platform');
    const company = getCompanyByCode(platformDb, code);
    if (!company) {
      throw new Error(`Company not found: ${code}`);
    }

    const dbPath = companyDbPath(paths.root, company.code);
    const db = openDatabase(dbPath);
    try {
      runMigrations(db, 'company');
      if (!company.company_no) {
        throw new Error(
          `Company ${company.code} has no 3-digit company number.`,
        );
      }
      setCompanyNo(db, company.company_no);
      return fn({ company, db, dbPath });
    } finally {
      db.close();
    }
  } finally {
    platformDb.close();
  }
}

export async function withCompanyAsync<T>(
  paths: ProjectPaths,
  code: string,
  fn: (context: CompanyContext) => Promise<T>,
): Promise<T> {
  const platformDb = openDatabase(paths.platformDb);
  try {
    runMigrations(platformDb, 'platform');
    const company = getCompanyByCode(platformDb, code);
    if (!company) {
      throw new Error(`Company not found: ${code}`);
    }

    const dbPath = companyDbPath(paths.root, company.code);
    const db = openDatabase(dbPath);
    try {
      runMigrations(db, 'company');
      if (!company.company_no) {
        throw new Error(
          `Company ${company.code} has no 3-digit company number.`,
        );
      }
      setCompanyNo(db, company.company_no);
      return await fn({ company, db, dbPath });
    } finally {
      db.close();
    }
  } finally {
    platformDb.close();
  }
}

export async function withCompanyPlatformAsync<T>(
  paths: ProjectPaths,
  code: string,
  fn: (
    context: CompanyContext & { platformDb: Db },
  ) => Promise<T>,
): Promise<T> {
  const platformDb = openDatabase(paths.platformDb);
  try {
    runMigrations(platformDb, 'platform');
    const company = getCompanyByCode(platformDb, code);
    if (!company) {
      throw new Error(`Company not found: ${code}`);
    }

    const dbPath = companyDbPath(paths.root, company.code);
    const db = openDatabase(dbPath);
    try {
      runMigrations(db, 'company');
      if (!company.company_no) {
        throw new Error(
          `Company ${company.code} has no 3-digit company number.`,
        );
      }
      setCompanyNo(db, company.company_no);
      return await fn({ company, db, dbPath, platformDb });
    } finally {
      db.close();
    }
  } finally {
    platformDb.close();
  }
}
