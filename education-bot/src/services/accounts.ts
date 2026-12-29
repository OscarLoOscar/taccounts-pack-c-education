import type { Db } from '../db/connection.ts';

export type AccountRow = {
  id: string;
  code: string;
  name_en: string;
  name_zh: string | null;
  type: 'asset' | 'liability' | 'equity' | 'income' | 'expense';
  normal_balance: 'debit' | 'credit';
  parent_id: string | null;
  is_active: number;
};

export function getAccountByCode(db: Db, code: string): AccountRow {
  const row = db
    .prepare('SELECT * FROM accounts WHERE code = ?')
    .get(code) as AccountRow | undefined;
  if (!row) {
    throw new Error(`Account not found: ${code}`);
  }
  if (!row.is_active) {
    throw new Error(`Account is inactive: ${code}`);
  }
  return row;
}

export function listAccounts(db: Db): AccountRow[] {
  return db
    .prepare('SELECT * FROM accounts ORDER BY code')
    .all() as AccountRow[];
}

export function accountCodeById(db: Db, id: string): string {
  const row = db
    .prepare('SELECT code FROM accounts WHERE id = ?')
    .get(id) as { code: string } | undefined;
  if (!row) {
    throw new Error(`Account ID not found: ${id}`);
  }
  return row.code;
}
