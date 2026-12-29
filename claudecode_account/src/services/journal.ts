import type { Db } from '../db/connection.ts';
import { withTransaction } from '../db/connection.ts';
import {
  addDays,
  assertISODate,
  monthRange,
  nowISO,
} from '../lib/dates.ts';
import { newId } from '../lib/ids.ts';
import { getAccountByCode } from './accounts.ts';
import { auditCompany } from './audit.ts';
import { nextDailyNumber } from './numbering.ts';
import { enqueueJournalSync } from './flowauto-sync.ts';

export type JournalLineInput = {
  accountCode: string;
  partyId?: string | null;
  description?: string | null;
  debitCents?: number;
  creditCents?: number;
};

export type JournalEntryInput = {
  entryDate: string;
  memo: string;
  sourceType: string;
  sourceId?: string | null;
  actorUserId?: string | null;
  /** System-generated closing entries only (e.g. year-end close). */
  allowClosedPeriod?: boolean;
  lines: JournalLineInput[];
};

export type JournalEntryRow = {
  id: string;
  entry_no: string;
  entry_date: string;
  memo: string | null;
  source_type: string;
  source_id: string | null;
  status: 'draft' | 'posted' | 'void';
  created_at: string;
  posted_at: string | null;
};

export type JournalLineRow = {
  id: string;
  entry_id: string;
  account_id: string;
  account_code: string;
  account_name: string;
  party_id: string | null;
  party_name: string | null;
  description: string | null;
  debit_cents: number;
  credit_cents: number;
};

export type JournalEntryDetail = JournalEntryRow & {
  lines: JournalLineRow[];
};

/**
 * Insert a balanced journal entry. The caller must already be inside a
 * transaction (use postJournal for a standalone call).
 */
export function insertJournalEntry(
  db: Db,
  input: JournalEntryInput,
): JournalEntryDetail {
  assertISODate(input.entryDate);
  if (!input.allowClosedPeriod) {
    const closedFiscalYear = db
      .prepare(
        `SELECT fiscal_year FROM fiscal_year_closings
         WHERE start_date <= ? AND end_date >= ?
         LIMIT 1`,
      )
      .get(input.entryDate, input.entryDate) as
      | { fiscal_year: number }
      | undefined;
    if (closedFiscalYear) {
      throw new Error(
        `Fiscal year ${closedFiscalYear.fiscal_year} is closed. Post the adjustment in an open period.`,
      );
    }
  }
  const month = input.entryDate.slice(0, 7);
  const monthClosing = db
    .prepare(
      'SELECT status FROM month_closings WHERE year_month = ?',
    )
    .get(month) as { status: string } | undefined;
  if (monthClosing?.status === 'closed' && !input.allowClosedPeriod) {
    throw new Error(
      `Month ${month} is closed. Post the adjustment in an open period.`,
    );
  }
  if (!input.memo.trim()) {
    throw new Error('Journal memo is required.');
  }
  if (input.lines.length < 2) {
    throw new Error('A journal entry needs at least two lines.');
  }

  let totalDebit = 0;
  let totalCredit = 0;
  const prepared = input.lines.map((line) => {
    const account = getAccountByCode(db, line.accountCode);
    const debit = line.debitCents ?? 0;
    const credit = line.creditCents ?? 0;

    if (!Number.isSafeInteger(debit) || !Number.isSafeInteger(credit)) {
      throw new Error('Journal amounts must be integer cents.');
    }
    if (debit < 0 || credit < 0) {
      throw new Error('Journal amounts cannot be negative.');
    }
    if (debit > 0 && credit > 0) {
      throw new Error('A journal line cannot have both debit and credit.');
    }
    if (debit === 0 && credit === 0) {
      throw new Error('A journal line needs a debit or credit amount.');
    }

    totalDebit += debit;
    totalCredit += credit;
    return { line, account, debit, credit };
  });

  if (totalDebit !== totalCredit) {
    throw new Error(
      `Journal is not balanced: debit ${totalDebit} != credit ${totalCredit}.`,
    );
  }
  if (totalDebit === 0) {
    throw new Error('Journal total must be greater than zero.');
  }

  const entryNo = nextDailyNumber(db, 'JE', input.entryDate, 4);
  const entryId = newId('je');

  db.prepare(
    `INSERT INTO journal_entries
       (id, entry_no, entry_date, memo, source_type, source_id, status,
        created_at, posted_at)
     VALUES (?, ?, ?, ?, ?, ?, 'posted', ?, ?)`,
  ).run(
    entryId,
    entryNo,
    input.entryDate,
    input.memo.trim(),
    input.sourceType,
    input.sourceId ?? null,
    nowISO(),
    nowISO(),
  );

  const insertLine = db.prepare(
    `INSERT INTO journal_lines
       (id, entry_id, account_id, party_id, description,
        debit_cents, credit_cents)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );

  for (const { line, account, debit, credit } of prepared) {
    insertLine.run(
      newId('jl'),
      entryId,
      account.id,
      line.partyId ?? null,
      line.description ?? null,
      debit,
      credit,
    );
  }

  auditCompany(db, {
    actorUserId: input.actorUserId,
    action: 'journal.post',
    entityType: 'journal_entry',
    entityId: entryId,
    after: {
      entry_no: entryNo,
      source_type: input.sourceType,
      total_debit: totalDebit,
      total_credit: totalCredit,
    },
  });

  const detail = getJournalEntry(db, entryId);
  enqueueJournalSync(db, detail);
  return detail;
}

export function postJournal(
  db: Db,
  input: JournalEntryInput,
): JournalEntryDetail {
  return withTransaction(db, () => insertJournalEntry(db, input));
}

/**
 * Post the exact opposite entry. The original entry remains posted; the pair
 * nets to zero in reports. This preserves the audit trail.
 */
/**
 * Insert the reverse of a posted entry. Assumes the caller is already inside
 * a transaction.
 */
export function insertReversalEntry(
  db: Db,
  entryId: string,
  reason: string,
): JournalEntryDetail {
  const original = getJournalEntry(db, entryId);
  if (original.status !== 'posted') {
    throw new Error('Only posted entries can be reversed.');
  }
  if (!reason.trim()) {
    throw new Error('A reversal reason is required.');
  }

  const reversal = insertJournalEntry(db, {
    entryDate: original.entry_date,
    memo: `Reversal of ${original.entry_no}: ${reason.trim()}`,
    sourceType: 'reversal',
    sourceId: original.id,
    lines: original.lines.map((line) => ({
      accountCode: line.account_code,
      partyId: line.party_id,
      description: `Reversal of ${original.entry_no}`,
      debitCents: line.credit_cents,
      creditCents: line.debit_cents,
    })),
  });

  auditCompany(db, {
    action: 'journal.reverse',
    entityType: 'journal_entry',
    entityId: original.id,
    after: { reversal_entry_id: reversal.id, reason: reason.trim() },
  });

  return reversal;
}

export function reverseJournal(
  db: Db,
  entryId: string,
  reason: string,
): JournalEntryDetail {
  return withTransaction(db, () =>
    insertReversalEntry(db, entryId, reason),
  );
}

export function getJournalEntry(db: Db, entryId: string): JournalEntryDetail {
  const entry = db
    .prepare('SELECT * FROM journal_entries WHERE id = ?')
    .get(entryId) as JournalEntryRow | undefined;
  if (!entry) {
    throw new Error(`Journal entry not found: ${entryId}`);
  }

  const lines = db
    .prepare(
      `SELECT jl.*, a.code AS account_code, a.name_en AS account_name,
              p.name AS party_name
       FROM journal_lines jl
       JOIN accounts a ON a.id = jl.account_id
       LEFT JOIN parties p ON p.id = jl.party_id
       WHERE jl.entry_id = ?
       ORDER BY jl.rowid`,
    )
    .all(entryId) as JournalLineRow[];

  return { ...entry, lines };
}

export function listJournalEntries(
  db: Db,
  input: { month?: string; from?: string; to?: string } = {},
): JournalEntryRow[] {
  let start: string | undefined;
  let endExclusive: string | undefined;

  if (input.month) {
    const range = monthRange(input.month);
    start = range.start;
    endExclusive = range.endExclusive;
  }
  if (input.from) {
    start = assertISODate(input.from);
  }
  if (input.to) {
    endExclusive = addDays(assertISODate(input.to), 1);
  }

  const clauses: string[] = [];
  const params: Array<string> = [];
  if (start) {
    clauses.push('entry_date >= ?');
    params.push(start);
  }
  if (endExclusive) {
    clauses.push('entry_date < ?');
    params.push(endExclusive);
  }

  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  return db
    .prepare(
      `SELECT * FROM journal_entries ${where}
       ORDER BY entry_date, entry_no`,
    )
    .all(...params) as JournalEntryRow[];
}
