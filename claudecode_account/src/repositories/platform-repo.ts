import type { Db } from '../db/connection.ts';
import { nowISO } from '../lib/dates.ts';
import { newId } from '../lib/ids.ts';
import { assertCompanyCode } from '../lib/paths.ts';
import { normalizePhoneE164 } from '../lib/phone.ts';
import { TEST_COMPANY_CODE } from '../config.ts';

export type CompanyRow = {
  id: string;
  code: string;
  company_no: string | null;
  legal_name: string;
  display_name: string | null;
  br_number: string | null;
  address: string | null;
  phone: string | null;
  email: string | null;
  fiscal_year_start_month: number;
  status: string;
  bank_name: string | null;
  bank_account_name: string | null;
  bank_account_number: string | null;
  fps_id: string | null;
  created_at: string;
};

export type UserRow = {
  id: string;
  name: string;
  phone_e164: string | null;
  email: string | null;
  status: string;
  created_at: string;
};

export function listCompanies(platformDb: Db): CompanyRow[] {
  return platformDb
    .prepare('SELECT * FROM companies ORDER BY created_at, code')
    .all() as CompanyRow[];
}

export function getCompanyByCode(
  platformDb: Db,
  code: string,
): CompanyRow | undefined {
  const normalized = assertCompanyCode(code);
  return platformDb
    .prepare('SELECT * FROM companies WHERE code = ?')
    .get(normalized) as CompanyRow | undefined;
}

export function createCompany(
  platformDb: Db,
  input: {
    code: string;
    name: string;
    fiscalYearStartMonth?: number;
    brNumber?: string;
    address?: string;
    phone?: string;
    email?: string;
    bankName?: string;
    bankAccountName?: string;
    bankAccountNumber?: string;
    fpsId?: string;
  },
): CompanyRow {
  const code = assertCompanyCode(input.code);
  const existing = getCompanyByCode(platformDb, code);
  if (existing) {
    return existing;
  }

  const month = input.fiscalYearStartMonth ?? 1;
  if (!Number.isInteger(month) || month < 1 || month > 12) {
    throw new Error('fiscalYearStartMonth must be between 1 and 12.');
  }

  const id = newId('co');
  const countRow = platformDb
    .prepare('SELECT COUNT(*) AS total FROM companies')
    .get() as { total: number };
  const maxRow = platformDb
    .prepare(
      `SELECT company_no FROM companies
       WHERE company_no IS NOT NULL
       ORDER BY company_no DESC LIMIT 1`,
    )
    .get() as { company_no: string } | undefined;
  const isInternalTestCompany =
    countRow.total === 0 && code === TEST_COMPANY_CODE;
  const nextCompanyNo = isInternalTestCompany
    ? 0
    : maxRow
      ? Number(maxRow.company_no) + 1
      : 1;
  if (nextCompanyNo > 999) {
    throw new Error('Company number limit reached (000–999).');
  }
  const companyNo = String(nextCompanyNo).padStart(3, '0');
  platformDb
    .prepare(
      `INSERT INTO companies (
         id, code, company_no, legal_name, display_name, br_number,
         address, phone, email, fiscal_year_start_month, status,
         bank_name, bank_account_name, bank_account_number, fps_id,
         created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?)`,
    )
    .run(
      id,
      code,
      companyNo,
      input.name,
      input.name,
      input.brNumber ?? null,
      input.address ?? null,
      input.phone ?? null,
      input.email ?? null,
      month,
      input.bankName ?? null,
      input.bankAccountName ?? null,
      input.bankAccountNumber ?? null,
      input.fpsId ?? null,
      nowISO(),
    );

  const created = getCompanyByCode(platformDb, code);
  if (!created) {
    throw new Error(`Failed to create company ${code}.`);
  }
  return created;
}

export function renameCompany(
  platformDb: Db,
  input: { code: string; name: string },
): CompanyRow {
  const company = getCompanyByCode(platformDb, input.code);
  if (!company) {
    throw new Error(`Company not found: ${input.code}`);
  }
  const name = input.name.trim();
  if (!name) {
    throw new Error('Company name is required.');
  }
  platformDb
    .prepare(
      'UPDATE companies SET legal_name = ?, display_name = ? WHERE id = ?',
    )
    .run(name, name, company.id);

  platformDb
    .prepare(
      `INSERT INTO platform_audit
         (id, actor_user_id, action, company_id, payload_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .run(
      newId('paud'),
      null,
      'company.rename',
      company.id,
      JSON.stringify({
        before: { legal_name: company.legal_name },
        after: { legal_name: name },
      }),
      nowISO(),
    );

  return getCompanyByCode(platformDb, company.code) as CompanyRow;
}

export function setCompanyBank(
  platformDb: Db,
  input: {
    code: string;
    bankName?: string;
    bankAccountName?: string;
    bankAccountNumber?: string;
    fpsId?: string;
  },
): CompanyRow {
  const company = getCompanyByCode(platformDb, input.code);
  if (!company) {
    throw new Error(`Company not found: ${input.code}`);
  }
  platformDb
    .prepare(
      `UPDATE companies
       SET bank_name = COALESCE(?, bank_name),
           bank_account_name = COALESCE(?, bank_account_name),
           bank_account_number = COALESCE(?, bank_account_number),
           fps_id = COALESCE(?, fps_id)
       WHERE id = ?`,
    )
    .run(
      input.bankName ?? null,
      input.bankAccountName ?? null,
      input.bankAccountNumber ?? null,
      input.fpsId ?? null,
      company.id,
    );

  platformDb
    .prepare(
      `INSERT INTO platform_audit
         (id, actor_user_id, action, company_id, payload_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .run(
      newId('paud'),
      null,
      'company.bank-set',
      company.id,
      JSON.stringify({
        bank_name: input.bankName ?? company.bank_name,
        bank_account_name:
          input.bankAccountName ?? company.bank_account_name,
        bank_account_number:
          input.bankAccountNumber ?? company.bank_account_number,
        fps_id: input.fpsId ?? company.fps_id,
      }),
      nowISO(),
    );

  return getCompanyByCode(platformDb, company.code) as CompanyRow;
}

export type CompanyChannelRow = {
  company_id: string;
  channel: string;
  account_id: string;
  phone_e164: string | null;
  status: string;
  created_at: string;
};

export function setCompanyChannel(
  platformDb: Db,
  input: {
    companyId: string;
    channel: string;
    accountId: string;
    phoneE164?: string;
  },
): CompanyChannelRow {
  const phoneE164 = input.phoneE164
    ? normalizePhoneE164(input.phoneE164)
    : null;

  platformDb
    .prepare(
      `INSERT INTO company_channels
         (company_id, channel, account_id, phone_e164, status, created_at)
       VALUES (?, ?, ?, ?, 'active', ?)
       ON CONFLICT(channel, account_id) DO UPDATE SET
         company_id = excluded.company_id,
         phone_e164 = excluded.phone_e164,
         status = 'active'`,
    )
    .run(
      input.companyId,
      input.channel,
      input.accountId,
      phoneE164,
      nowISO(),
    );

  const row = platformDb
    .prepare(
      `SELECT * FROM company_channels
       WHERE channel = ? AND account_id = ?`,
    )
    .get(input.channel, input.accountId) as
    | CompanyChannelRow
    | undefined;
  if (!row) {
    throw new Error('Failed to save company channel.');
  }
  return row;
}

export function listCompanyChannels(
  platformDb: Db,
  companyId: string,
): CompanyChannelRow[] {
  return platformDb
    .prepare(
      `SELECT * FROM company_channels
       WHERE company_id = ?
       ORDER BY channel, account_id`,
    )
    .all(companyId) as CompanyChannelRow[];
}

export function createUser(
  platformDb: Db,
  input: { name: string; phoneE164?: string; email?: string },
): UserRow {
  const id = newId('usr');
  platformDb
    .prepare(
      `INSERT INTO users (id, name, phone_e164, email, status, created_at)
       VALUES (?, ?, ?, ?, 'active', ?)`,
    )
    .run(
      id,
      input.name,
      input.phoneE164 ?? null,
      input.email ?? null,
      nowISO(),
    );
  return platformDb
    .prepare('SELECT * FROM users WHERE id = ?')
    .get(id) as UserRow;
}

export function addCompanyUser(
  platformDb: Db,
  input: {
    companyId: string;
    userId: string;
    role: 'platform_admin' | 'company_admin' | 'accountant' | 'viewer';
  },
): void {
  platformDb
    .prepare(
      `INSERT OR REPLACE INTO company_users
         (company_id, user_id, role, status, created_at)
       VALUES (?, ?, ?, 'active', ?)`,
    )
    .run(input.companyId, input.userId, input.role, nowISO());
}

export function listCompanyUsers(
  platformDb: Db,
  companyId: string,
): Array<{ user_id: string; name: string; role: string; status: string }> {
  return platformDb
    .prepare(
      `SELECT cu.user_id, u.name, cu.role, cu.status
       FROM company_users cu
       JOIN users u ON u.id = cu.user_id
       WHERE cu.company_id = ?
       ORDER BY u.name`,
    )
    .all(companyId) as Array<{
    user_id: string;
    name: string;
    role: string;
    status: string;
  }>;
}
