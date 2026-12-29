import fs from 'node:fs';
import { parse } from 'csv-parse/sync';
import type { Db } from '../db/connection.ts';
import { withTransaction } from '../db/connection.ts';
import { assertISODate, nowISO } from '../lib/dates.ts';
import { newId } from '../lib/ids.ts';
import { parseHKDToCents } from '../lib/money.ts';
import { getAccountByCode } from './accounts.ts';
import { auditCompany } from './audit.ts';
import {
  getJournalEntry,
  insertJournalEntry,
  type JournalEntryDetail,
} from './journal.ts';
import { resolveParty } from './parties.ts';

export type OpeningBalanceInput = {
  accountCode: string;
  side: 'debit' | 'credit';
  amountCents: number;
};

export type OpeningItemInput = {
  type: 'ar' | 'ap';
  partyName: string;
  referenceNo?: string;
  docDate: string;
  dueDate?: string;
  amountCents: number;
};

export type OpeningBalanceRow = {
  id: string;
  fiscal_year: number;
  account_id: string;
  account_code: string;
  account_name: string;
  amount_cents: number;
  side: 'debit' | 'credit';
  display_cents: number;
};

export type OpeningItemRow = {
  id: string;
  fiscal_year: number;
  type: 'ar' | 'ap';
  party_id: string;
  party_name: string;
  reference_no: string | null;
  doc_date: string;
  due_date: string | null;
  amount_cents: number;
};

export type OpeningSummary = {
  fiscalYear: number;
  balances: OpeningBalanceRow[];
  items: OpeningItemRow[];
  totalDebitCents: number;
  totalCreditCents: number;
  journal: JournalEntryDetail | null;
};

function assertFiscalYear(year: number): void {
  if (!Number.isInteger(year) || year < 1900 || year > 9999) {
    throw new Error(`Invalid fiscal year: ${year}`);
  }
}

function openingSourceId(year: number): string {
  return `opening:${year}`;
}

function hasPostedOpening(db: Db, year: number): boolean {
  const row = db
    .prepare(
      `SELECT id FROM journal_entries
       WHERE source_type = 'opening' AND source_id = ? AND status = 'posted'
       LIMIT 1`,
    )
    .get(openingSourceId(year)) as { id: string } | undefined;
  return Boolean(row);
}

function readBalances(db: Db, year: number): OpeningBalanceRow[] {
  const rows = db
    .prepare(
      `SELECT ob.*, a.code AS account_code, a.name_en AS account_name
       FROM opening_balances ob
       JOIN accounts a ON a.id = ob.account_id
       WHERE ob.fiscal_year = ?
       ORDER BY a.code`,
    )
    .all(year) as Array<{
    id: string;
    fiscal_year: number;
    account_id: string;
    account_code: string;
    account_name: string;
    amount_cents: number;
  }>;

  return rows.map((row) => ({
    ...row,
    side: row.amount_cents >= 0 ? 'debit' : 'credit',
    display_cents: Math.abs(row.amount_cents),
  }));
}

function readItems(db: Db, year: number): OpeningItemRow[] {
  return db
    .prepare(
      `SELECT oi.*, p.name AS party_name
       FROM opening_items oi
       JOIN parties p ON p.id = oi.party_id
       WHERE oi.fiscal_year = ?
       ORDER BY oi.type, p.name, oi.doc_date`,
    )
    .all(year) as OpeningItemRow[];
}

export function getOpening(db: Db, year: number): OpeningSummary {
  assertFiscalYear(year);
  const balances = readBalances(db, year);
  const items = readItems(db, year);
  const totalDebitCents = balances
    .filter((row) => row.amount_cents > 0)
    .reduce((sum, row) => sum + row.amount_cents, 0);
  const totalCreditCents = balances
    .filter((row) => row.amount_cents < 0)
    .reduce((sum, row) => sum + Math.abs(row.amount_cents), 0);

  const journalRow = db
    .prepare(
      `SELECT id FROM journal_entries
       WHERE source_type = 'opening' AND source_id = ? AND status = 'posted'
       ORDER BY created_at DESC LIMIT 1`,
    )
    .get(openingSourceId(year)) as { id: string } | undefined;

  return {
    fiscalYear: year,
    balances,
    items,
    totalDebitCents,
    totalCreditCents,
    journal: journalRow ? getJournalEntry(db, journalRow.id) : null,
  };
}

export type OpeningImportResult = {
  fiscalYear: number;
  dryRun: boolean;
  balances: OpeningBalanceInput[];
  items: OpeningItemInput[];
  totalDebitCents: number;
  totalCreditCents: number;
  summary?: OpeningSummary;
};

export function parseOpeningCsv(
  db: Db,
  filePath: string,
  fiscalYear: number,
): {
  balances: OpeningBalanceInput[];
  items: OpeningItemInput[];
  totalDebitCents: number;
  totalCreditCents: number;
} {
  assertFiscalYear(fiscalYear);
  if (!fs.existsSync(filePath)) {
    throw new Error(`Opening CSV not found: ${filePath}`);
  }
  const content = fs.readFileSync(filePath, 'utf8');
  const rawRows = parse(content, {
    columns: true,
    skip_empty_lines: true,
    trim: true,
  }) as Array<Record<string, string>>;
  if (!rawRows.length) {
    throw new Error('Opening CSV is empty.');
  }

  const balances: OpeningBalanceInput[] = [];
  const items: OpeningItemInput[] = [];
  const seenAccounts = new Set<string>();

  rawRows.forEach((raw, index) => {
    const row: Record<string, string> = {};
    for (const [key, value] of Object.entries(raw)) {
      row[key.replace(/^﻿/, '').trim().toLowerCase()] = String(
        value ?? '',
      ).trim();
    }
    const rowNo = index + 2;
    try {
      const type = (row.type ?? '').toLowerCase();
      const accountCode = row.account_code ?? '';
      const side = (row.side ?? '').toLowerCase();
      const amountRaw = row.amount ?? '';
      if (!type) throw new Error('Missing type.');
      if (!accountCode) throw new Error('Missing account_code.');
      if (!amountRaw) throw new Error('Missing amount.');
      const amountCents = parseHKDToCents(amountRaw);
      if (!Number.isSafeInteger(amountCents) || amountCents <= 0) {
        throw new Error('Amount must be a positive HKD amount.');
      }

      if (type === 'balance') {
        if (side !== 'debit' && side !== 'credit') {
          throw new Error('Balance side must be debit or credit.');
        }
        const account = getAccountByCode(db, accountCode);
        if (seenAccounts.has(account.code)) {
          throw new Error(
            `Duplicate balance for account ${account.code}.`,
          );
        }
        seenAccounts.add(account.code);
        balances.push({
          accountCode: account.code,
          side,
          amountCents,
        });
        return;
      }

      if (type === 'ar' || type === 'ap') {
        const expectedAccount = type === 'ar' ? '1100' : '2000';
        const expectedSide = type === 'ar' ? 'debit' : 'credit';
        if (accountCode !== expectedAccount) {
          throw new Error(
            `${type.toUpperCase()} rows must use account ${expectedAccount}.`,
          );
        }
        if (side !== expectedSide) {
          throw new Error(
            `${type.toUpperCase()} rows must use side ${expectedSide}.`,
          );
        }
        getAccountByCode(db, expectedAccount);
        const partyName = row.party ?? '';
        if (!partyName) {
          throw new Error('AR/AP rows need a party.');
        }
        const docDate = row.doc_date ?? '';
        if (!docDate) {
          throw new Error('AR/AP rows need doc_date.');
        }
        const dueDate = row.due_date ?? '';
        items.push({
          type,
          partyName,
          referenceNo: row.reference_no || undefined,
          docDate: assertISODate(docDate),
          dueDate: dueDate ? assertISODate(dueDate) : undefined,
          amountCents,
        });
        return;
      }

      throw new Error(`Unknown type: ${type}.`);
    } catch (error) {
      throw new Error(
        `Row ${rowNo}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  });

  const totalDebitCents = balances
    .filter((balance) => balance.side === 'debit')
    .reduce((sum, balance) => sum + balance.amountCents, 0);
  const totalCreditCents = balances
    .filter((balance) => balance.side === 'credit')
    .reduce((sum, balance) => sum + balance.amountCents, 0);
  if (totalDebitCents !== totalCreditCents) {
    throw new Error(
      `Opening CSV is not balanced: debit ${totalDebitCents}, credit ${totalCreditCents}.`,
    );
  }

  const controlBalance = (code: string) =>
    balances
      .filter((balance) => balance.accountCode === code)
      .reduce(
        (sum, balance) =>
          sum +
          (balance.side === 'debit'
            ? balance.amountCents
            : -balance.amountCents),
        0,
      );
  const arBalance = controlBalance('1100');
  const apBalance = controlBalance('2000');
  const arItems = items
    .filter((item) => item.type === 'ar')
    .reduce((sum, item) => sum + item.amountCents, 0);
  const apItems = items
    .filter((item) => item.type === 'ap')
    .reduce((sum, item) => sum + item.amountCents, 0);

  if (arBalance !== arItems) {
    throw new Error(
      `Opening AR items (${arItems}) do not match the AR account balance (${arBalance}).`,
    );
  }
  if (-apBalance !== apItems) {
    throw new Error(
      `Opening AP items (${apItems}) do not match the AP account balance (${-apBalance}).`,
    );
  }

  return { balances, items, totalDebitCents, totalCreditCents };
}

export function importOpeningCsv(
  db: Db,
  input: {
    fiscalYear: number;
    filePath: string;
    dryRun?: boolean;
    actorUserId?: string | null;
  },
): OpeningImportResult {
  const parsed = parseOpeningCsv(db, input.filePath, input.fiscalYear);
  if (input.dryRun) {
    return {
      fiscalYear: input.fiscalYear,
      dryRun: true,
      ...parsed,
    };
  }

  const summary = setOpening(db, {
    fiscalYear: input.fiscalYear,
    balances: parsed.balances,
    items: parsed.items,
    actorUserId: input.actorUserId,
  });

  auditCompany(db, {
    actorUserId: input.actorUserId,
    action: 'opening.import',
    entityType: 'opening',
    entityId: openingSourceId(input.fiscalYear),
    after: {
      file_path: input.filePath,
      balances: parsed.balances.length,
      items: parsed.items.length,
      total_debit: parsed.totalDebitCents,
      total_credit: parsed.totalCreditCents,
    },
  });

  return {
    fiscalYear: input.fiscalYear,
    dryRun: false,
    ...parsed,
    summary,
  };
}

export function setOpening(
  db: Db,
  input: {
    fiscalYear: number;
    balances: OpeningBalanceInput[];
    items?: OpeningItemInput[];
    actorUserId?: string | null;
  },
): OpeningSummary {
  return withTransaction(db, () => {
    const year = input.fiscalYear;
    assertFiscalYear(year);
    if (hasPostedOpening(db, year)) {
      throw new Error(
        `Opening balances for ${year} are already posted. Use an adjustment journal.`,
      );
    }

    db.prepare('DELETE FROM opening_balances WHERE fiscal_year = ?').run(year);
    db.prepare('DELETE FROM opening_items WHERE fiscal_year = ?').run(year);

    const seen = new Set<string>();
    const insertBalance = db.prepare(
      `INSERT INTO opening_balances
         (id, fiscal_year, account_id, amount_cents, created_at)
       VALUES (?, ?, ?, ?, ?)`,
    );
    for (const balance of input.balances) {
      if (!Number.isSafeInteger(balance.amountCents) || balance.amountCents <= 0) {
        throw new Error('Opening balance amounts must be positive integer cents.');
      }
      if (balance.side !== 'debit' && balance.side !== 'credit') {
        throw new Error('Opening balance side must be debit or credit.');
      }
      const account = getAccountByCode(db, balance.accountCode);
      if (seen.has(account.code)) {
        throw new Error(`Duplicate opening balance for account ${account.code}.`);
      }
      seen.add(account.code);
      const signed =
        balance.side === 'debit' ? balance.amountCents : -balance.amountCents;
      insertBalance.run(
        newId('ob'),
        year,
        account.id,
        signed,
        nowISO(),
      );
    }

    const insertItem = db.prepare(
      `INSERT INTO opening_items
         (id, fiscal_year, type, party_id, reference_no, doc_date,
          due_date, amount_cents)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const item of input.items ?? []) {
      if (!Number.isSafeInteger(item.amountCents) || item.amountCents <= 0) {
        throw new Error('Opening item amounts must be positive integer cents.');
      }
      const docDate = assertISODate(item.docDate);
      const dueDate = item.dueDate ? assertISODate(item.dueDate) : null;
      const party = resolveParty(
        db,
        item.partyName,
        item.type === 'ar' ? 'customer' : 'supplier',
      );
      insertItem.run(
        newId('oit'),
        year,
        item.type,
        party.id,
        item.referenceNo ?? null,
        docDate,
        dueDate,
        item.amountCents,
      );
    }

    auditCompany(db, {
      actorUserId: input.actorUserId,
      action: 'opening.set',
      entityType: 'opening',
      entityId: openingSourceId(year),
      after: {
        balances: input.balances.length,
        items: input.items?.length ?? 0,
      },
    });

    return getOpening(db, year);
  });
}

function totalForAccount(
  balances: OpeningBalanceRow[],
  accountCode: string,
): number {
  return balances
    .filter((row) => row.account_code === accountCode)
    .reduce((sum, row) => sum + row.amount_cents, 0);
}

export function confirmOpening(
  db: Db,
  input: { fiscalYear: number; actorUserId?: string | null },
): OpeningSummary {
  return withTransaction(db, () => {
    const year = input.fiscalYear;
    assertFiscalYear(year);
    if (hasPostedOpening(db, year)) {
      throw new Error(`Opening balances for ${year} are already posted.`);
    }

    const balances = readBalances(db, year);
    if (!balances.length) {
      throw new Error(`No opening balances have been set for ${year}.`);
    }

    let debit = balances
      .filter((row) => row.amount_cents > 0)
      .reduce((sum, row) => sum + row.amount_cents, 0);
    let credit = balances
      .filter((row) => row.amount_cents < 0)
      .reduce((sum, row) => sum + Math.abs(row.amount_cents), 0);

    if (debit !== credit) {
      const equity = getAccountByCode(db, '3900');
      const difference = debit - credit;
      const existing = db
        .prepare(
          'SELECT amount_cents FROM opening_balances WHERE fiscal_year = ? AND account_id = ?',
        )
        .get(year, equity.id) as { amount_cents: number } | undefined;
      const current = existing?.amount_cents ?? 0;
      const adjusted = current - difference;
      db.prepare(
        `INSERT INTO opening_balances
           (id, fiscal_year, account_id, amount_cents, created_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(fiscal_year, account_id)
         DO UPDATE SET amount_cents = excluded.amount_cents`,
      ).run(newId('ob'), year, equity.id, adjusted, nowISO());
    }

    const updatedBalances = readBalances(db, year);
    debit = updatedBalances
      .filter((row) => row.amount_cents > 0)
      .reduce((sum, row) => sum + row.amount_cents, 0);
    credit = updatedBalances
      .filter((row) => row.amount_cents < 0)
      .reduce((sum, row) => sum + Math.abs(row.amount_cents), 0);
    if (debit !== credit) {
      throw new Error(
        `Opening balances are not balanced after equity adjustment: debit ${debit}, credit ${credit}.`,
      );
    }

    const items = readItems(db, year);
    const arTotal = items
      .filter((item) => item.type === 'ar')
      .reduce((sum, item) => sum + item.amount_cents, 0);
    const apTotal = items
      .filter((item) => item.type === 'ap')
      .reduce((sum, item) => sum + item.amount_cents, 0);
    const arBalance = totalForAccount(updatedBalances, '1100');
    const apBalance = totalForAccount(updatedBalances, '2000');

    if (arTotal > 0 && arBalance !== arTotal) {
      throw new Error(
        `Opening AR items (${arTotal}) do not match the AR account balance (${arBalance}).`,
      );
    }
    if (arBalance !== 0 && arTotal !== arBalance) {
      throw new Error(
        `Opening AR account balance (${arBalance}) needs matching AR items (${arTotal}).`,
      );
    }
    if (apTotal > 0 && -apBalance !== apTotal) {
      throw new Error(
        `Opening AP items (${apTotal}) do not match the AP account balance (${-apBalance}).`,
      );
    }
    if (apBalance !== 0 && -apBalance !== apTotal) {
      throw new Error(
        `Opening AP account balance (${-apBalance}) needs matching AP items (${apTotal}).`,
      );
    }

    const journal = insertJournalEntry(db, {
      entryDate: `${year}-01-01`,
      memo: `Opening balances FY${year}`,
      sourceType: 'opening',
      sourceId: openingSourceId(year),
      actorUserId: input.actorUserId,
      lines: updatedBalances
        .filter((row) => row.amount_cents !== 0)
        .map((row) => ({
          accountCode: row.account_code,
          description: `Opening balance ${year}`,
          debitCents: row.amount_cents > 0 ? row.amount_cents : 0,
          creditCents: row.amount_cents < 0 ? -row.amount_cents : 0,
        })),
    });

    auditCompany(db, {
      actorUserId: input.actorUserId,
      action: 'opening.confirm',
      entityType: 'opening',
      entityId: openingSourceId(year),
      after: {
        total_debit: debit,
        total_credit: credit,
        journal_entry: journal.entry_no,
      },
    });

    return getOpening(db, year);
  });
}
