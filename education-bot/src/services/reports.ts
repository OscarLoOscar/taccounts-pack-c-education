import type { Db } from '../db/connection.ts';
import {
  assertISODate,
  daysBetween,
  monthRange,
} from '../lib/dates.ts';
import { getAccountByCode } from './accounts.ts';
import {
  getJournalEntry,
  listJournalEntries,
  type JournalEntryDetail,
} from './journal.ts';

export type TrialBalanceRow = {
  account_code: string;
  account_name: string;
  account_type: string;
  debit_cents: number;
  credit_cents: number;
};

export type TrialBalance = {
  asOf: string;
  rows: TrialBalanceRow[];
  totalDebitCents: number;
  totalCreditCents: number;
};

export function trialBalance(db: Db, asOf: string): TrialBalance {
  assertISODate(asOf);
  const raw = db
    .prepare(
      `SELECT a.code AS account_code, a.name_en AS account_name,
              a.type AS account_type,
              COALESCE(SUM(CASE WHEN je.id IS NOT NULL THEN jl.debit_cents ELSE 0 END), 0) AS debit_cents,
              COALESCE(SUM(CASE WHEN je.id IS NOT NULL THEN jl.credit_cents ELSE 0 END), 0) AS credit_cents
       FROM accounts a
       LEFT JOIN journal_lines jl ON jl.account_id = a.id
       LEFT JOIN journal_entries je
         ON je.id = jl.entry_id
        AND je.status = 'posted'
        AND je.entry_date <= ?
       GROUP BY a.id
       ORDER BY a.code`,
    )
    .all(asOf) as Array<{
    account_code: string;
    account_name: string;
    account_type: string;
    debit_cents: number;
    credit_cents: number;
  }>;

  const rows: TrialBalanceRow[] = [];
  for (const row of raw) {
    const net = row.debit_cents - row.credit_cents;
    if (net === 0) {
      continue;
    }
    rows.push({
      account_code: row.account_code,
      account_name: row.account_name,
      account_type: row.account_type,
      debit_cents: net > 0 ? net : 0,
      credit_cents: net < 0 ? -net : 0,
    });
  }

  const totalDebitCents = rows.reduce(
    (sum, row) => sum + row.debit_cents,
    0,
  );
  const totalCreditCents = rows.reduce(
    (sum, row) => sum + row.credit_cents,
    0,
  );
  if (totalDebitCents !== totalCreditCents) {
    throw new Error(
      `Trial balance is out of balance: debit ${totalDebitCents}, credit ${totalCreditCents}.`,
    );
  }

  return { asOf, rows, totalDebitCents, totalCreditCents };
}

export type CashBookRow = {
  entry_date: string;
  entry_no: string;
  memo: string | null;
  description: string | null;
  source_type: string;
  debit_cents: number;
  credit_cents: number;
  balance_cents: number;
};

export type CashBook = {
  accountCode: string;
  accountName: string;
  month: string;
  openingBalanceCents: number;
  rows: CashBookRow[];
  totalInCents: number;
  totalOutCents: number;
  closingBalanceCents: number;
};

export function cashBook(
  db: Db,
  input: { month: string; accountCode?: string },
): CashBook {
  const accountCode = input.accountCode ?? '1010';
  const account = getAccountByCode(db, accountCode);
  const range = monthRange(input.month);

  const opening = db
    .prepare(
      `SELECT COALESCE(SUM(jl.debit_cents - jl.credit_cents), 0) AS balance
       FROM journal_lines jl
       JOIN journal_entries je ON je.id = jl.entry_id
       WHERE jl.account_id = ?
         AND je.status = 'posted'
         AND je.entry_date < ?`,
    )
    .get(account.id, range.start) as { balance: number };

  const raw = db
    .prepare(
      `SELECT je.entry_date, je.entry_no, je.memo, jl.description,
              je.source_type, jl.debit_cents, jl.credit_cents
       FROM journal_lines jl
       JOIN journal_entries je ON je.id = jl.entry_id
       WHERE jl.account_id = ?
         AND je.status = 'posted'
         AND je.entry_date >= ?
         AND je.entry_date < ?
       ORDER BY je.entry_date, je.entry_no, jl.rowid`,
    )
    .all(account.id, range.start, range.endExclusive) as Array<{
    entry_date: string;
    entry_no: string;
    memo: string | null;
    description: string | null;
    source_type: string;
    debit_cents: number;
    credit_cents: number;
  }>;

  let balance = opening.balance;
  const rows: CashBookRow[] = raw.map((row) => {
    balance += row.debit_cents - row.credit_cents;
    return { ...row, balance_cents: balance };
  });

  const totalInCents = raw.reduce(
    (sum, row) => sum + row.debit_cents,
    0,
  );
  const totalOutCents = raw.reduce(
    (sum, row) => sum + row.credit_cents,
    0,
  );

  return {
    accountCode: account.code,
    accountName: account.name_en,
    month: input.month,
    openingBalanceCents: opening.balance,
    rows,
    totalInCents,
    totalOutCents,
    closingBalanceCents: opening.balance + totalInCents - totalOutCents,
  };
}

export type GeneralJournal = {
  month: string;
  entries: JournalEntryDetail[];
};

export function generalJournal(
  db: Db,
  input: { month: string },
): GeneralJournal {
  const entries = listJournalEntries(db, { month: input.month }).map(
    (entry) => getJournalEntry(db, entry.id),
  );
  return { month: input.month, entries };
}

export type ProfitAndLossRow = {
  account_code: string;
  account_name: string;
  type: 'income' | 'expense';
  amount_cents: number;
};

export type ProfitAndLoss = {
  from: string;
  to: string;
  income: ProfitAndLossRow[];
  expenses: ProfitAndLossRow[];
  totalIncomeCents: number;
  totalExpenseCents: number;
  netProfitCents: number;
};

export function profitAndLoss(
  db: Db,
  input: { from: string; to: string },
): ProfitAndLoss {
  assertISODate(input.from);
  assertISODate(input.to);
  if (input.from > input.to) {
    throw new Error('P&L start date must be before the end date.');
  }

  const raw = db
    .prepare(
      `SELECT a.code AS account_code, a.name_en AS account_name,
              a.type AS account_type,
              COALESCE(SUM(jl.debit_cents), 0) AS debit_cents,
              COALESCE(SUM(jl.credit_cents), 0) AS credit_cents
       FROM journal_lines jl
       JOIN journal_entries je ON je.id = jl.entry_id
       JOIN accounts a ON a.id = jl.account_id
       WHERE je.status = 'posted'
         AND je.entry_date >= ?
         AND je.entry_date <= ?
         AND je.source_type <> 'year_close'
         AND a.type IN ('income', 'expense')
       GROUP BY a.id
       ORDER BY a.code`,
    )
    .all(input.from, input.to) as Array<{
    account_code: string;
    account_name: string;
    account_type: 'income' | 'expense';
    debit_cents: number;
    credit_cents: number;
  }>;

  const income: ProfitAndLossRow[] = [];
  const expenses: ProfitAndLossRow[] = [];
  for (const row of raw) {
    const amount =
      row.account_type === 'income'
        ? row.credit_cents - row.debit_cents
        : row.debit_cents - row.credit_cents;
    if (amount === 0) {
      continue;
    }
    const entry = {
      account_code: row.account_code,
      account_name: row.account_name,
      type: row.account_type,
      amount_cents: amount,
    };
    if (row.account_type === 'income') {
      income.push(entry);
    } else {
      expenses.push(entry);
    }
  }

  const totalIncomeCents = income.reduce(
    (sum, row) => sum + row.amount_cents,
    0,
  );
  const totalExpenseCents = expenses.reduce(
    (sum, row) => sum + row.amount_cents,
    0,
  );

  return {
    from: input.from,
    to: input.to,
    income,
    expenses,
    totalIncomeCents,
    totalExpenseCents,
    netProfitCents: totalIncomeCents - totalExpenseCents,
  };
}

export type BalanceSheetRow = {
  account_code: string;
  account_name: string;
  amount_cents: number;
};

export type BalanceSheetSection = {
  rows: BalanceSheetRow[];
  totalCents: number;
};

export type BalanceSheet = {
  asOf: string;
  assets: BalanceSheetSection;
  liabilities: BalanceSheetSection;
  equity: BalanceSheetSection;
  currentEarningsCents: number;
  balanced: boolean;
};

export function balanceSheet(
  db: Db,
  asOf: string,
): BalanceSheet {
  assertISODate(asOf);
  const raw = db
    .prepare(
      `SELECT a.code AS account_code, a.name_en AS account_name,
              a.type AS account_type,
              COALESCE(SUM(jl.debit_cents), 0) AS debit_cents,
              COALESCE(SUM(jl.credit_cents), 0) AS credit_cents
       FROM journal_lines jl
       JOIN journal_entries je ON je.id = jl.entry_id
       JOIN accounts a ON a.id = jl.account_id
       WHERE je.status = 'posted'
         AND je.entry_date <= ?
         AND a.type IN ('asset', 'liability', 'equity', 'income', 'expense')
       GROUP BY a.id
       ORDER BY a.code`,
    )
    .all(asOf) as Array<{
    account_code: string;
    account_name: string;
    account_type: 'asset' | 'liability' | 'equity' | 'income' | 'expense';
    debit_cents: number;
    credit_cents: number;
  }>;

  const assets: BalanceSheetRow[] = [];
  const liabilities: BalanceSheetRow[] = [];
  const equity: BalanceSheetRow[] = [];
  let totalIncome = 0;
  let totalExpense = 0;

  for (const row of raw) {
    if (row.account_type === 'asset') {
      const amount = row.debit_cents - row.credit_cents;
      if (amount !== 0) {
        assets.push({
          account_code: row.account_code,
          account_name: row.account_name,
          amount_cents: amount,
        });
      }
    } else if (row.account_type === 'liability') {
      const amount = row.credit_cents - row.debit_cents;
      if (amount !== 0) {
        liabilities.push({
          account_code: row.account_code,
          account_name: row.account_name,
          amount_cents: amount,
        });
      }
    } else if (row.account_type === 'equity') {
      const amount = row.credit_cents - row.debit_cents;
      if (amount !== 0) {
        equity.push({
          account_code: row.account_code,
          account_name: row.account_name,
          amount_cents: amount,
        });
      }
    } else if (row.account_type === 'income') {
      totalIncome += row.credit_cents - row.debit_cents;
    } else {
      totalExpense += row.debit_cents - row.credit_cents;
    }
  }

  const currentEarningsCents = totalIncome - totalExpense;
  if (currentEarningsCents !== 0) {
    equity.push({
      account_code: 'CURRENT-EARNINGS',
      account_name: 'Current Earnings',
      amount_cents: currentEarningsCents,
    });
  }

  const totalAssetsCents = assets.reduce(
    (sum, row) => sum + row.amount_cents,
    0,
  );
  const totalLiabilitiesCents = liabilities.reduce(
    (sum, row) => sum + row.amount_cents,
    0,
  );
  const totalEquityCents = equity.reduce(
    (sum, row) => sum + row.amount_cents,
    0,
  );

  return {
    asOf,
    assets: { rows: assets, totalCents: totalAssetsCents },
    liabilities: {
      rows: liabilities,
      totalCents: totalLiabilitiesCents,
    },
    equity: { rows: equity, totalCents: totalEquityCents },
    currentEarningsCents,
    balanced:
      totalAssetsCents ===
      totalLiabilitiesCents + totalEquityCents,
  };
}

export type ComparativeRow = {
  account_code: string;
  account_name: string;
  current_cents: number;
  previous_cents: number;
  variance_cents: number;
};

export type ProfitAndLossComparison = {
  current: ProfitAndLoss;
  previous: ProfitAndLoss;
  income: ComparativeRow[];
  expenses: ComparativeRow[];
};

function mergeComparativeRows(
  currentRows: ProfitAndLossRow[],
  previousRows: ProfitAndLossRow[],
): ComparativeRow[] {
  const rows = new Map<string, ComparativeRow>();
  for (const row of currentRows) {
    rows.set(row.account_code, {
      account_code: row.account_code,
      account_name: row.account_name,
      current_cents: row.amount_cents,
      previous_cents: 0,
      variance_cents: row.amount_cents,
    });
  }
  for (const row of previousRows) {
    const existing = rows.get(row.account_code);
    if (existing) {
      existing.previous_cents = row.amount_cents;
      existing.variance_cents =
        existing.current_cents - row.amount_cents;
    } else {
      rows.set(row.account_code, {
        account_code: row.account_code,
        account_name: row.account_name,
        current_cents: 0,
        previous_cents: row.amount_cents,
        variance_cents: -row.amount_cents,
      });
    }
  }
  return [...rows.values()].sort((a, b) =>
    a.account_code.localeCompare(b.account_code),
  );
}

export function compareProfitAndLoss(
  db: Db,
  input: {
    current: { from: string; to: string };
    previous: { from: string; to: string };
  },
): ProfitAndLossComparison {
  const current = profitAndLoss(db, input.current);
  const previous = profitAndLoss(db, input.previous);
  return {
    current,
    previous,
    income: mergeComparativeRows(current.income, previous.income),
    expenses: mergeComparativeRows(
      current.expenses,
      previous.expenses,
    ),
  };
}

export type BalanceSheetComparativeRow = {
  account_code: string;
  account_name: string;
  current_cents: number;
  previous_cents: number;
  variance_cents: number;
};

export type BalanceSheetComparison = {
  current: BalanceSheet;
  previous: BalanceSheet;
  assets: BalanceSheetComparativeRow[];
  liabilities: BalanceSheetComparativeRow[];
  equity: BalanceSheetComparativeRow[];
};

function mergeBalanceRows(
  currentRows: BalanceSheetRow[],
  previousRows: BalanceSheetRow[],
): BalanceSheetComparativeRow[] {
  const rows = new Map<string, BalanceSheetComparativeRow>();
  for (const row of currentRows) {
    rows.set(row.account_code, {
      account_code: row.account_code,
      account_name: row.account_name,
      current_cents: row.amount_cents,
      previous_cents: 0,
      variance_cents: row.amount_cents,
    });
  }
  for (const row of previousRows) {
    const existing = rows.get(row.account_code);
    if (existing) {
      existing.previous_cents = row.amount_cents;
      existing.variance_cents =
        existing.current_cents - row.amount_cents;
    } else {
      rows.set(row.account_code, {
        account_code: row.account_code,
        account_name: row.account_name,
        current_cents: 0,
        previous_cents: row.amount_cents,
        variance_cents: -row.amount_cents,
      });
    }
  }
  return [...rows.values()].sort((a, b) =>
    a.account_code.localeCompare(b.account_code),
  );
}

export function compareBalanceSheet(
  db: Db,
  input: { asOf: string; compareAsOf: string },
): BalanceSheetComparison {
  const current = balanceSheet(db, input.asOf);
  const previous = balanceSheet(db, input.compareAsOf);
  return {
    current,
    previous,
    assets: mergeBalanceRows(
      current.assets.rows,
      previous.assets.rows,
    ),
    liabilities: mergeBalanceRows(
      current.liabilities.rows,
      previous.liabilities.rows,
    ),
    equity: mergeBalanceRows(
      current.equity.rows,
      previous.equity.rows,
    ),
  };
}

export type AgingBucket =
  | 'current'
  | '1-30'
  | '31-60'
  | '61-90'
  | '90+';

export type AgingItem = {
  number: string;
  partyName: string;
  documentDate: string;
  dueDate: string;
  daysOverdue: number;
  bucket: AgingBucket;
  balanceCents: number;
};

export type AgingPartyRow = {
  partyName: string;
  current: number;
  days1to30: number;
  days31to60: number;
  days61to90: number;
  days90plus: number;
  total: number;
};

export type AgingCreditItem = {
  creditNoteNumber: string;
  partyName: string;
  issueDate: string;
  unappliedCents: number;
};

export type AgingCreditPartyRow = {
  partyName: string;
  amountCents: number;
};

export type AgingReport = {
  type: 'ar' | 'ap';
  asOf: string;
  items: AgingItem[];
  parties: AgingPartyRow[];
  totals: AgingPartyRow;
  credits: AgingCreditItem[];
  creditParties: AgingCreditPartyRow[];
  creditTotalCents: number;
  netTotalCents: number;
};

function bucketForDays(daysOverdue: number): AgingBucket {
  if (daysOverdue <= 0) return 'current';
  if (daysOverdue <= 30) return '1-30';
  if (daysOverdue <= 60) return '31-60';
  if (daysOverdue <= 90) return '61-90';
  return '90+';
}

export function agingReport(
  db: Db,
  input: { type: 'ar' | 'ap'; asOf: string },
): AgingReport {
  assertISODate(input.asOf);

  const rows =
    input.type === 'ar'
      ? (db
          .prepare(
            `SELECT i.number, i.issue_date AS document_date, i.due_date,
                    i.total_cents, i.paid_cents, i.credited_cents,
                    p.name AS party_name
             FROM invoices i
             JOIN parties p ON p.id = i.party_id
             WHERE i.status IN ('issued', 'partial')
               AND i.total_cents > i.paid_cents + i.credited_cents
               AND i.issue_date <= ?
             ORDER BY i.issue_date, i.number`,
          )
          .all(input.asOf) as Array<{
          number: string;
          document_date: string;
          due_date: string | null;
          total_cents: number;
          paid_cents: number;
          credited_cents: number;
          party_name: string;
        }>)
      : (db
          .prepare(
            `SELECT b.number, b.bill_date AS document_date, b.due_date,
                    b.total_cents, b.paid_cents, 0 AS credited_cents,
                    p.name AS party_name
             FROM bills b
             JOIN parties p ON p.id = b.party_id
             WHERE b.status IN ('received', 'partial')
               AND b.total_cents > b.paid_cents
               AND b.bill_date <= ?
             ORDER BY b.bill_date, b.number`,
          )
          .all(input.asOf) as Array<{
          number: string;
          document_date: string;
          due_date: string | null;
          total_cents: number;
          paid_cents: number;
          credited_cents: number;
          party_name: string;
        }>);

  const items: AgingItem[] = rows.map((row) => {
    const dueDate = row.due_date ?? row.document_date;
    const daysOverdue = daysBetween(dueDate, input.asOf);
    return {
      number: row.number,
      partyName: row.party_name,
      documentDate: row.document_date,
      dueDate,
      daysOverdue,
      bucket: bucketForDays(daysOverdue),
      balanceCents:
        row.total_cents - row.paid_cents - row.credited_cents,
    };
  });

  const partyMap = new Map<string, AgingPartyRow>();
  for (const item of items) {
    const row =
      partyMap.get(item.partyName) ??
      {
        partyName: item.partyName,
        current: 0,
        days1to30: 0,
        days31to60: 0,
        days61to90: 0,
        days90plus: 0,
        total: 0,
      };
    if (item.bucket === 'current') row.current += item.balanceCents;
    if (item.bucket === '1-30') row.days1to30 += item.balanceCents;
    if (item.bucket === '31-60') row.days31to60 += item.balanceCents;
    if (item.bucket === '61-90') row.days61to90 += item.balanceCents;
    if (item.bucket === '90+') row.days90plus += item.balanceCents;
    row.total += item.balanceCents;
    partyMap.set(item.partyName, row);
  }

  const parties = [...partyMap.values()].sort((a, b) =>
    a.partyName.localeCompare(b.partyName),
  );
  const totals: AgingPartyRow = {
    partyName: 'TOTAL',
    current: parties.reduce((sum, row) => sum + row.current, 0),
    days1to30: parties.reduce((sum, row) => sum + row.days1to30, 0),
    days31to60: parties.reduce((sum, row) => sum + row.days31to60, 0),
    days61to90: parties.reduce((sum, row) => sum + row.days61to90, 0),
    days90plus: parties.reduce((sum, row) => sum + row.days90plus, 0),
    total: parties.reduce((sum, row) => sum + row.total, 0),
  };

  const credits =
    input.type === 'ar'
      ? (
          db
            .prepare(
              `SELECT cn.number AS credit_note_number,
                      p.name AS party_name,
                      cn.issue_date,
                      cn.total_cents - cn.applied_cents AS unapplied_cents
               FROM credit_notes cn
               JOIN parties p ON p.id = cn.party_id
               WHERE cn.status = 'issued'
                 AND cn.total_cents > cn.applied_cents
                 AND cn.issue_date <= ?
               ORDER BY cn.issue_date, cn.number`,
            )
            .all(input.asOf) as Array<{
            credit_note_number: string;
            party_name: string;
            issue_date: string;
            unapplied_cents: number;
          }>
        ).map((row) => ({
          creditNoteNumber: row.credit_note_number,
          partyName: row.party_name,
          issueDate: row.issue_date,
          unappliedCents: row.unapplied_cents,
        }))
      : [];

  const creditMap = new Map<string, number>();
  for (const credit of credits) {
    creditMap.set(
      credit.partyName,
      (creditMap.get(credit.partyName) ?? 0) + credit.unappliedCents,
    );
  }
  const creditParties = [...creditMap.entries()]
    .map(([partyName, amountCents]) => ({ partyName, amountCents }))
    .sort((a, b) => a.partyName.localeCompare(b.partyName));
  const creditTotalCents = creditParties.reduce(
    (sum, row) => sum + row.amountCents,
    0,
  );

  return {
    type: input.type,
    asOf: input.asOf,
    items,
    parties,
    totals,
    credits,
    creditParties,
    creditTotalCents,
    netTotalCents: totals.total - creditTotalCents,
  };
}
