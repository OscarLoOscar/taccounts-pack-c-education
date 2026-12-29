import type { Db } from '../db/connection.ts';
import { assertISODate } from '../lib/dates.ts';
import { assertCompanyNo } from './company-profile.ts';

/**
 * Allocate the next daily document number for a company.
 * Must be called inside a transaction.
 *
 * Examples:
 *   nextDailyNumber(db, 'INV', '2026-11-23') -> INV-20261123-01
 *   nextDailyNumber(db, 'JE', '2026-11-23', 4) -> JE-20261123-0001
 */
function nextSequence(
  db: Db,
  key: string,
  label: string,
  width: number,
): number {
  const row = db
    .prepare('SELECT next_value FROM sequences WHERE key = ?')
    .get(key) as { next_value: number } | undefined;
  const next = row?.next_value ?? 1;
  const maximum = 10 ** width - 1;
  if (next > maximum) {
    throw new Error(
      `${label} sequence exceeds ${maximum}; manual intervention required.`,
    );
  }

  db.prepare(
    `INSERT INTO sequences (key, next_value)
     VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET next_value = excluded.next_value`,
  ).run(key, next + 1);
  return next;
}

export function nextDailyNumber(
  db: Db,
  prefix: string,
  date: string,
  width = 2,
): string {
  assertISODate(date);
  const datePart = date.replace(/-/g, '');
  const key = `${prefix}:${datePart}`;
  const next = nextSequence(
    db,
    key,
    `${prefix} for ${date}`,
    width,
  );
  return `${prefix}-${datePart}-${String(next).padStart(width, '0')}`;
}

export function nextInvoiceNumber(
  db: Db,
  companyNo: string,
  date: string,
): string {
  assertISODate(date);
  const normalizedCompanyNo = assertCompanyNo(companyNo);
  const datePart = date.replace(/-/g, '');
  const key = `INV:${normalizedCompanyNo}:${datePart}`;
  const next = nextSequence(
    db,
    key,
    `INV for ${normalizedCompanyNo} ${date}`,
    2,
  );
  return `INV-${datePart}-${normalizedCompanyNo}-${String(next).padStart(2, '0')}`;
}

export function nextReceiptNumber(
  db: Db,
  partyNo: string,
  date: string,
): string {
  assertISODate(date);
  const normalizedPartyNo = assertCompanyNo(partyNo);
  const datePart = date.replace(/-/g, '');
  const key = `RCT:${normalizedPartyNo}:${datePart}`;
  const next = nextSequence(
    db,
    key,
    `RCT for ${normalizedPartyNo} ${date}`,
    2,
  );
  return `RCT-${datePart}-${normalizedPartyNo}-${String(next).padStart(2, '0')}`;
}

/**
 * Goods-receipt (進貨單) number in the HKCN0008/26 format:
 * HKCN + 4-digit yearly sequence + "/" + 2-digit year.
 * Must be called inside a transaction.
 */
export function nextGoodsReceiptNumber(db: Db, date: string): string {
  assertISODate(date);
  const year = date.slice(2, 4);
  const key = `HKCN:${year}`;
  const next = nextSequence(db, key, `HKCN for 20${year}`, 4);
  return `HKCN${String(next).padStart(4, '0')}/${year}`;
}

export function quoteNumber(
  companyNo: string,
  caseDate: string,
  caseSeq: number,
  version: number,
): string {
  assertISODate(caseDate);
  const normalizedCompanyNo = assertCompanyNo(companyNo);
  if (!Number.isInteger(caseSeq) || caseSeq < 1 || caseSeq > 99) {
    throw new Error('Quote case sequence must be between 01 and 99.');
  }
  if (!Number.isInteger(version) || version < 1 || version > 99) {
    throw new Error('Quote version must be between 01 and 99.');
  }
  return `${caseDate.replace(/-/g, '')}${normalizedCompanyNo}${String(caseSeq).padStart(2, '0')}${String(version).padStart(2, '0')}`;
}
