import type { Db } from '../db/connection.ts';
import { withTransaction } from '../db/connection.ts';
import { addDays, fiscalYearStart, nowISO } from '../lib/dates.ts';
import { auditCompany } from './audit.ts';
import {
  getJournalEntry,
  insertJournalEntry,
  type JournalEntryDetail,
  type JournalLineInput,
} from './journal.ts';
import { getMonthClosing } from './month-end.ts';
import { profitAndLoss, trialBalance } from './reports.ts';

export type FiscalYearClosingRow = {
  fiscal_year: number;
  start_date: string;
  end_date: string;
  status: 'closed';
  net_income_cents: number;
  closing_entry_id: string | null;
  closed_at: string;
  closed_by: string | null;
};

export type FiscalYearClosingDetail = {
  closing: FiscalYearClosingRow;
  journal: JournalEntryDetail | null;
};

export type FiscalYearRange = {
  start: string;
  endExclusive: string;
  end: string;
};

function assertYear(year: number): void {
  if (!Number.isInteger(year) || year < 1900 || year > 9999) {
    throw new Error(`Invalid fiscal year: ${year}`);
  }
}

function assertStartMonth(month: number): void {
  if (!Number.isInteger(month) || month < 1 || month > 12) {
    throw new Error(`Invalid fiscal year start month: ${month}`);
  }
}

export function fiscalYearMonths(
  year: number,
  startMonth = 1,
): string[] {
  assertYear(year);
  assertStartMonth(startMonth);
  const months: string[] = [];
  for (let index = 0; index < 12; index += 1) {
    const totalMonths = startMonth - 1 + index;
    const monthYear = year + Math.floor(totalMonths / 12);
    const month = (totalMonths % 12) + 1;
    months.push(`${monthYear}-${String(month).padStart(2, '0')}`);
  }
  return months;
}

export function fiscalYearRange(
  year: number,
  startMonth = 1,
): FiscalYearRange {
  assertYear(year);
  assertStartMonth(startMonth);
  const start = fiscalYearStart(year, startMonth);
  const endExclusive = fiscalYearStart(year + 1, startMonth);
  return {
    start,
    endExclusive,
    end: addDays(endExclusive, -1),
  };
}

export function listFiscalYearClosings(
  db: Db,
): FiscalYearClosingRow[] {
  return db
    .prepare(
      `SELECT * FROM fiscal_year_closings ORDER BY fiscal_year DESC`,
    )
    .all() as FiscalYearClosingRow[];
}

export function getFiscalYearClosing(
  db: Db,
  year: number,
): FiscalYearClosingRow | undefined {
  assertYear(year);
  return db
    .prepare(
      'SELECT * FROM fiscal_year_closings WHERE fiscal_year = ?',
    )
    .get(year) as FiscalYearClosingRow | undefined;
}

export function getFiscalYearClosingDetail(
  db: Db,
  year: number,
): FiscalYearClosingDetail | undefined {
  const closing = getFiscalYearClosing(db, year);
  if (!closing) return undefined;
  return {
    closing,
    journal: closing.closing_entry_id
      ? getJournalEntry(db, closing.closing_entry_id)
      : null,
  };
}

export function closeFiscalYear(
  db: Db,
  input: {
    year: number;
    fiscalYearStartMonth: number;
    actorUserId?: string | null;
  },
): FiscalYearClosingDetail {
  return withTransaction(db, () => {
    assertYear(input.year);
    assertStartMonth(input.fiscalYearStartMonth);

    const existing = getFiscalYearClosingDetail(db, input.year);
    if (existing) {
      return existing;
    }

    const openMonths = fiscalYearMonths(
      input.year,
      input.fiscalYearStartMonth,
    ).filter((month) => getMonthClosing(db, month)?.status !== 'closed');
    if (openMonths.length) {
      throw new Error(
        `Close these months first: ${openMonths.join(', ')}.`,
      );
    }

    if (getFiscalYearClosing(db, input.year + 1)) {
      throw new Error(
        `Fiscal year ${input.year + 1} is already closed; cannot close ${input.year} out of order.`,
      );
    }

    const range = fiscalYearRange(
      input.year,
      input.fiscalYearStartMonth,
    );
    trialBalance(db, range.end);

    const draft = db
      .prepare(
        `SELECT id FROM journal_entries
         WHERE status = 'draft'
           AND entry_date >= ? AND entry_date <= ?
         LIMIT 1`,
      )
      .get(range.start, range.end) as { id: string } | undefined;
    if (draft) {
      throw new Error(
        'There are draft journal entries in this fiscal year; post or remove them before closing.',
      );
    }

    const pnl = profitAndLoss(db, {
      from: range.start,
      to: range.end,
    });
    const lines: JournalLineInput[] = [
      ...pnl.income.map((row) => ({
        accountCode: row.account_code,
        description: `Close income ${row.account_code} — FY${input.year}`,
        debitCents: row.amount_cents,
      })),
      ...pnl.expenses.map((row) => ({
        accountCode: row.account_code,
        description: `Close expense ${row.account_code} — FY${input.year}`,
        creditCents: row.amount_cents,
      })),
    ];
    if (pnl.netProfitCents > 0) {
      lines.push({
        accountCode: '3100',
        description: `Retained earnings FY${input.year}`,
        creditCents: pnl.netProfitCents,
      });
    } else if (pnl.netProfitCents < 0) {
      lines.push({
        accountCode: '3100',
        description: `Retained loss FY${input.year}`,
        debitCents: -pnl.netProfitCents,
      });
    }

    let journal: JournalEntryDetail | null = null;
    if (lines.length >= 2) {
      journal = insertJournalEntry(db, {
        entryDate: range.endExclusive,
        memo: `Year-end closing FY${input.year} — retained earnings`,
        sourceType: 'year_close',
        sourceId: String(input.year),
        actorUserId: input.actorUserId,
        allowClosedPeriod: true,
        lines,
      });
    }

    db.prepare(
      `INSERT INTO fiscal_year_closings
         (fiscal_year, start_date, end_date, status, net_income_cents,
          closing_entry_id, closed_at, closed_by)
       VALUES (?, ?, ?, 'closed', ?, ?, ?, ?)`,
    ).run(
      input.year,
      range.start,
      range.end,
      pnl.netProfitCents,
      journal?.id ?? null,
      nowISO(),
      input.actorUserId ?? null,
    );

    auditCompany(db, {
      actorUserId: input.actorUserId,
      action: 'year.close',
      entityType: 'fiscal_year',
      entityId: String(input.year),
      after: {
        start_date: range.start,
        end_date: range.end,
        net_income_cents: pnl.netProfitCents,
        closing_entry: journal?.entry_no ?? null,
      },
    });

    return getFiscalYearClosingDetail(db, input.year) as FiscalYearClosingDetail;
  });
}
