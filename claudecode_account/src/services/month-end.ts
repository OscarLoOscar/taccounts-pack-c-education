import type { Db } from '../db/connection.ts';
import { withTransaction } from '../db/connection.ts';
import {
  addDays,
  monthRange,
  nowISO,
} from '../lib/dates.ts';
import { auditCompany } from './audit.ts';
import { reconcileBank } from './bank.ts';
import { trialBalance } from './reports.ts';

export type MonthClosingRow = {
  year_month: string;
  status: 'open' | 'closed';
  closed_at: string | null;
  closed_by: string | null;
};

export function listMonthClosings(db: Db): MonthClosingRow[] {
  return db
    .prepare(
      `SELECT * FROM month_closings ORDER BY year_month DESC`,
    )
    .all() as MonthClosingRow[];
}

export function getMonthClosing(
  db: Db,
  yearMonth: string,
): MonthClosingRow | undefined {
  return db
    .prepare('SELECT * FROM month_closings WHERE year_month = ?')
    .get(yearMonth) as MonthClosingRow | undefined;
}

export type MonthCheckBank = {
  accountCode: string;
  ledgerMovementCents: number;
  statementMovementCents: number;
  differenceCents: number;
  unmatchedCount: number;
  ready: boolean;
};

export type MonthCheck = {
  yearMonth: string;
  ledgerBalanced: boolean;
  ledgerError: string | null;
  draftEntries: number;
  banks: MonthCheckBank[];
  ready: boolean;
};

export function checkMonth(
  db: Db,
  input: { yearMonth: string; bankAccounts?: string[] },
): MonthCheck {
  const range = monthRange(input.yearMonth);
  const endDate = addDays(range.endExclusive, -1);

  let ledgerBalanced = true;
  let ledgerError: string | null = null;
  try {
    trialBalance(db, endDate);
  } catch (error) {
    ledgerBalanced = false;
    ledgerError =
      error instanceof Error ? error.message : String(error);
  }

  const draft = db
    .prepare(
      `SELECT COUNT(*) AS total FROM journal_entries
       WHERE status = 'draft'
         AND entry_date >= ? AND entry_date < ?`,
    )
    .get(range.start, range.endExclusive) as { total: number };

  const bankAccounts =
    input.bankAccounts?.length ? input.bankAccounts : ['1010'];
  const banks = bankAccounts.map((accountCode) => {
    const reconciliation = reconcileBank(db, {
      accountCode,
      month: input.yearMonth,
    });
    return {
      accountCode: reconciliation.accountCode,
      ledgerMovementCents: reconciliation.ledgerMovementCents,
      statementMovementCents: reconciliation.statementMovementCents,
      differenceCents: reconciliation.differenceCents,
      unmatchedCount: reconciliation.unmatchedCount,
      ready:
        reconciliation.differenceCents === 0 &&
        reconciliation.unmatchedCount === 0,
    };
  });

  return {
    yearMonth: input.yearMonth,
    ledgerBalanced,
    ledgerError,
    draftEntries: draft.total,
    banks,
    ready:
      ledgerBalanced &&
      draft.total === 0 &&
      banks.every((bank) => bank.ready),
  };
}

export function closeMonth(
  db: Db,
  input: {
    yearMonth: string;
    actorUserId?: string | null;
    requireBankRecon?: boolean;
    bankAccounts?: string[];
    allowUnreconciled?: boolean;
  },
): MonthClosingRow {
  return withTransaction(db, () => {
    const range = monthRange(input.yearMonth);
    const existing = getMonthClosing(db, input.yearMonth);
    if (existing?.status === 'closed') {
      return existing;
    }

    const endDate = addDays(range.endExclusive, -1);
    // Throws if the ledger is out of balance.
    trialBalance(db, endDate);

    const draft = db
      .prepare(
        `SELECT id FROM journal_entries
         WHERE status = 'draft'
           AND entry_date >= ? AND entry_date < ?
         LIMIT 1`,
      )
      .get(range.start, range.endExclusive) as
      | { id: string }
      | undefined;
    if (draft) {
      throw new Error(
        'There are draft journal entries in this month; post or remove them before closing.',
      );
    }

    let check: MonthCheck | null = null;
    if (input.requireBankRecon) {
      check = checkMonth(db, {
        yearMonth: input.yearMonth,
        bankAccounts: input.bankAccounts,
      });
      if (!check.ready && !input.allowUnreconciled) {
        const reasons: string[] = [];
        if (!check.ledgerBalanced) {
          reasons.push(
            `ledger not balanced (${check.ledgerError ?? 'unknown'})`,
          );
        }
        if (check.draftEntries > 0) {
          reasons.push(`${check.draftEntries} draft entries`);
        }
        for (const bank of check.banks) {
          if (!bank.ready) {
            reasons.push(
              `${bank.accountCode}: difference ${bank.differenceCents} cents, ${bank.unmatchedCount} unmatched`,
            );
          }
        }
        throw new Error(
          `Month ${input.yearMonth} is not ready to close: ${reasons.join('; ')}.`,
        );
      }
    }

    db.prepare(
      `INSERT INTO month_closings
         (year_month, status, closed_at, closed_by)
       VALUES (?, 'closed', ?, ?)
       ON CONFLICT(year_month) DO UPDATE SET
         status = 'closed',
         closed_at = excluded.closed_at,
         closed_by = excluded.closed_by`,
    ).run(
      input.yearMonth,
      nowISO(),
      input.actorUserId ?? null,
    );

    const unreconciledOverride = Boolean(
      check && !check.ready && input.allowUnreconciled,
    );
    if (unreconciledOverride && check) {
      auditCompany(db, {
        actorUserId: input.actorUserId,
        action: 'month.close.override',
        entityType: 'month_closing',
        entityId: input.yearMonth,
        after: check,
      });
    }

    auditCompany(db, {
      actorUserId: input.actorUserId,
      action: 'month.close',
      entityType: 'month_closing',
      entityId: input.yearMonth,
      after: {
        year_month: input.yearMonth,
        status: 'closed',
        require_bank_recon: input.requireBankRecon === true,
        bank_accounts: check
          ? check.banks.map((bank) => bank.accountCode)
          : input.bankAccounts ?? [],
        unreconciled_override: unreconciledOverride,
      },
    });

    return getMonthClosing(db, input.yearMonth) as MonthClosingRow;
  });
}
