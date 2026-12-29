import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { TEST_COMPANY_CODE } from '../config.ts';
import { openDatabase } from '../db/connection.ts';
import { runMigrations } from '../db/migrate.ts';
import { createCompanyWorkspace, type CompanyWorkspace } from '../db/seed.ts';
import {
  assertCompanyCode,
  companyDbPath,
  type ProjectPaths,
} from '../lib/paths.ts';
import {
  getCompanyByCode,
  type CompanyRow,
} from '../repositories/platform-repo.ts';
import {
  assertCompanyNo,
  setCompanyNo,
} from './company-profile.ts';

export type CompanyJson = {
  code: string;
  companyNo: string | null;
  legalName: string;
  displayName: string | null;
  fiscalYearStartMonth: number;
  status: string;
  bank: {
    bankName: string | null;
    accountName: string | null;
    accountNumber: string | null;
    fpsId: string | null;
  };
  active?: boolean;
};

export type ActiveCompanyState = {
  code: string;
  updatedAt: string;
};

export function companyToJson(
  company: CompanyRow,
  active?: boolean,
): CompanyJson {
  return {
    code: company.code,
    companyNo: company.company_no,
    legalName: company.legal_name,
    displayName: company.display_name,
    fiscalYearStartMonth: company.fiscal_year_start_month,
    status: company.status,
    bank: {
      bankName: company.bank_name,
      accountName: company.bank_account_name,
      accountNumber: company.bank_account_number,
      fpsId: company.fps_id,
    },
    ...(active === undefined ? {} : { active }),
  };
}

function activeCompanyPath(paths: ProjectPaths): string {
  return path.join(paths.dataDir, 'active-company.json');
}

export function readActiveCompanyCode(paths: ProjectPaths): string {
  try {
    const raw = fs.readFileSync(activeCompanyPath(paths), 'utf8');
    const parsed = JSON.parse(raw) as { code?: unknown };
    if (typeof parsed.code === 'string') {
      return assertCompanyCode(parsed.code);
    }
  } catch {
    // Missing/corrupt state falls back to the test company.
  }
  return assertCompanyCode(TEST_COMPANY_CODE);
}

export function writeActiveCompanyCode(
  paths: ProjectPaths,
  code: string,
): string {
  const normalized = assertCompanyCode(code);
  fs.mkdirSync(paths.dataDir, { recursive: true });
  const file = activeCompanyPath(paths);
  const state: ActiveCompanyState = {
    code: normalized,
    updatedAt: new Date().toISOString(),
  };
  fs.writeFileSync(file, JSON.stringify(state, null, 2), { mode: 0o600 });
  try {
    fs.chmodSync(file, 0o600);
  } catch {
    // Best-effort permissions.
  }
  return normalized;
}

export type EnsureCompanyResult = {
  created: boolean;
  company: CompanyRow;
  workspace: CompanyWorkspace;
};

/**
 * Create a company workspace if it does not exist yet. Existing companies are
 * left untouched, but their database is opened and migrations are applied.
 */
export function ensureCompany(
  paths: ProjectPaths,
  platformDb: DatabaseSync,
  input: {
    code: string;
    name?: string;
    fiscalYearStartMonth?: number;
  },
): EnsureCompanyResult {
  const code = assertCompanyCode(input.code);
  const existing = getCompanyByCode(platformDb, code);
  const name =
    input.name?.trim() ||
    existing?.legal_name ||
    code;
  const workspace = createCompanyWorkspace(paths, platformDb, {
    code,
    name,
    fiscalYearStartMonth:
      input.fiscalYearStartMonth ?? existing?.fiscal_year_start_month,
  });
  const company = getCompanyByCode(platformDb, code);
  if (!company) {
    throw new Error(`Failed to create company ${code}.`);
  }
  return { created: !existing, company, workspace };
}

export function setCompanyNumber(
  paths: ProjectPaths,
  platformDb: DatabaseSync,
  input: { code: string; number: string },
): CompanyRow {
  const code = assertCompanyCode(input.code);
  const companyNo = assertCompanyNo(input.number);
  const existing = getCompanyByCode(platformDb, code);
  if (!existing) {
    throw new Error(`Company not found: ${code}`);
  }
  const conflict = platformDb
    .prepare(
      'SELECT code FROM companies WHERE company_no = ? AND code <> ?',
    )
    .get(companyNo, code) as { code: string } | undefined;
  if (conflict) {
    throw new Error(
      `Company number ${companyNo} is already used by ${conflict.code}.`,
    );
  }
  platformDb
    .prepare(
      'UPDATE companies SET company_no = ? WHERE code = ?',
    )
    .run(companyNo, code);

  const dbPath = companyDbPath(paths.root, code);
  const companyDb = openDatabase(dbPath);
  try {
    runMigrations(companyDb, 'company');
    setCompanyNo(companyDb, companyNo);
  } finally {
    companyDb.close();
  }

  const updated = getCompanyByCode(platformDb, code);
  if (!updated) {
    throw new Error(`Company not found after update: ${code}`);
  }
  return updated;
}

export function useCompany(
  paths: ProjectPaths,
  platformDb: DatabaseSync,
  code: string,
): CompanyRow {
  const company = getCompanyByCode(platformDb, code);
  if (!company) {
    throw new Error(
      `Company not found: ${code}. Run: acc company ensure --code ${code}`,
    );
  }
  writeActiveCompanyCode(paths, company.code);
  return company;
}

export function getCurrentCompany(
  paths: ProjectPaths,
  platformDb: DatabaseSync,
): { activeCode: string; company: CompanyRow } {
  const requested = readActiveCompanyCode(paths);
  let company = getCompanyByCode(platformDb, requested);
  let activeCode = company?.code ?? requested;

  if (!company) {
    company = getCompanyByCode(platformDb, TEST_COMPANY_CODE);
    activeCode = company?.code ?? requested;
  }

  if (!company) {
    throw new Error(
      `No active company. Run: acc company ensure --code ${TEST_COMPANY_CODE}`,
    );
  }

  if (activeCode !== requested) {
    writeActiveCompanyCode(paths, activeCode);
  }
  return { activeCode, company };
}
