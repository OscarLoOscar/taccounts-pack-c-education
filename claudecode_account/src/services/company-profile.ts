import type { Db } from '../db/connection.ts';

const COMPANY_NO_RE = /^\d{3}$/;

export function assertCompanyNo(value: string): string {
  const normalized = String(value ?? '').trim();
  if (!COMPANY_NO_RE.test(normalized)) {
    throw new Error('Company number must be exactly 3 digits (001–999).');
  }
  return normalized;
}

export function getCompanyNo(db: Db): string {
  const row = db
    .prepare(
      'SELECT company_no FROM company_profile WHERE id = 1',
    )
    .get() as { company_no: string } | undefined;
  if (!row) {
    throw new Error(
      'Company number is not configured. Run: acc company ensure --code <CODE>',
    );
  }
  return assertCompanyNo(row.company_no);
}

export function setCompanyNo(db: Db, value: string): void {
  const companyNo = assertCompanyNo(value);
  db.prepare(
    `INSERT INTO company_profile (id, company_no, updated_at)
     VALUES (1, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       company_no = excluded.company_no,
       updated_at = excluded.updated_at`,
  ).run(companyNo, new Date().toISOString());
}
