import fs from 'node:fs';
import { parse } from 'csv-parse/sync';
import type { Db } from '../db/connection.ts';
import { withTransaction } from '../db/connection.ts';
import { sha256Hex } from '../lib/crypto.ts';
import { addDays, monthRange, nowISO } from '../lib/dates.ts';
import { newId } from '../lib/ids.ts';
import { getAccountByCode } from './accounts.ts';
import { auditCompany } from './audit.ts';
import {
  mapBankRow,
  resolveBankAdapter,
  type BankAdapter,
} from './bank-adapters.ts';

export type BankTransactionRow = {
  id: string;
  account_id: string;
  account_code: string;
  txn_date: string;
  description: string;
  amount_cents: number;
  reference: string | null;
  status: 'unmatched' | 'matched' | 'ignored';
  matched_entry_id: string | null;
  source_hash: string;
  imported_at: string;
};

export type BankImportResult = {
  accountCode: string;
  adapter: string;
  imported: number;
  skipped: number;
  errors: string[];
};

export function importBankStatement(
  db: Db,
  input: {
    accountCode?: string;
    filePath: string;
    adapter?: string;
    mappingPath?: string;
    actorUserId?: string | null;
  },
): BankImportResult {
  const accountCode = input.accountCode ?? '1010';
  const account = getAccountByCode(db, accountCode);
  if (!fs.existsSync(input.filePath)) {
    throw new Error(`Bank statement not found: ${input.filePath}`);
  }

  const adapter: BankAdapter = resolveBankAdapter({
    adapter: input.adapter,
    mappingPath: input.mappingPath,
  });

  const content = fs.readFileSync(input.filePath, 'utf8');
  const rawRows = parse(content, {
    columns: true,
    skip_empty_lines: true,
    trim: true,
  }) as Array<Record<string, string>>;

  if (!rawRows.length) {
    throw new Error('Bank statement CSV is empty.');
  }

  const result: BankImportResult = {
    accountCode,
    adapter: adapter.name,
    imported: 0,
    skipped: 0,
    errors: [],
  };

  return withTransaction(db, () => {
    const insert = db.prepare(
      `INSERT INTO bank_transactions
         (id, account_id, txn_date, description, amount_cents, reference,
          status, matched_entry_id, source_hash, imported_at)
       VALUES (?, ?, ?, ?, ?, ?, 'unmatched', NULL, ?, ?)
       ON CONFLICT(account_id, source_hash) DO NOTHING`,
    );

    rawRows.forEach((raw, index) => {
      try {
        const mapped = mapBankRow(adapter, raw);
        const hash = sha256Hex(
          [
            account.code,
            mapped.txnDate,
            String(mapped.amountCents),
            mapped.reference ?? '',
            mapped.description,
          ].join('|'),
        );

        const insertResult = insert.run(
          newId('btx'),
          account.id,
          mapped.txnDate,
          mapped.description,
          mapped.amountCents,
          mapped.reference,
          hash,
          nowISO(),
        );
        if (Number(insertResult.changes ?? 0) > 0) {
          result.imported += 1;
        } else {
          result.skipped += 1;
        }
      } catch (error) {
        result.errors.push(
          `Row ${index + 2}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    });

    auditCompany(db, {
      actorUserId: input.actorUserId,
      action: 'bank.import',
      entityType: 'bank_statement',
      entityId: input.filePath,
      after: {
        account: account.code,
        adapter: adapter.name,
        imported: result.imported,
        skipped: result.skipped,
        errors: result.errors.length,
      },
    });

    return result;
  });
}

export function listBankTransactions(
  db: Db,
  input: {
    accountCode?: string;
    month?: string;
    status?: 'unmatched' | 'matched' | 'ignored';
  } = {},
): BankTransactionRow[] {
  const clauses: string[] = [];
  const params: string[] = [];

  if (input.accountCode) {
    clauses.push('a.code = ?');
    params.push(input.accountCode);
  }
  if (input.month) {
    const range = monthRange(input.month);
    clauses.push('bt.txn_date >= ?');
    params.push(range.start);
    clauses.push('bt.txn_date < ?');
    params.push(range.endExclusive);
  }
  if (input.status) {
    clauses.push('bt.status = ?');
    params.push(input.status);
  }

  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  return db
    .prepare(
      `SELECT bt.*, a.code AS account_code
       FROM bank_transactions bt
       JOIN accounts a ON a.id = bt.account_id
       ${where}
       ORDER BY bt.txn_date, bt.imported_at`,
    )
    .all(...params) as BankTransactionRow[];
}

export type BankAutoMatchInput = {
  accountCode?: string;
  month?: string;
  toleranceDays?: number;
  amountToleranceCents?: number;
  matchByReference?: boolean;
  dryRun?: boolean;
};

export type BankAutoMatch = {
  transactionId: string;
  txnDate: string;
  description: string;
  amountCents: number;
  entryId: string;
  entryNo: string;
  entryDate: string;
  matchedBy: 'reference' | 'unique';
};

export type BankAutoMatchResult = {
  matched: number;
  unmatched: number;
  dryRun: boolean;
  matches: BankAutoMatch[];
};

function referenceKeysFor(transaction: BankTransactionRow): string[] {
  const keys = new Set<string>();
  if (transaction.reference?.trim()) {
    keys.add(transaction.reference.trim().toUpperCase());
  }
  const text = `${transaction.reference ?? ''} ${transaction.description}`;
  const docPattern = /\b(?:RCT|PAY|INV|BILL|CN)-\d{8}-\d{2}\b/gi;
  for (const match of text.matchAll(docPattern)) {
    keys.add(match[0].toUpperCase());
  }
  return [...keys].filter((key) => key.length >= 3);
}

export function autoMatchBankTransactions(
  db: Db,
  input: BankAutoMatchInput = {},
): BankAutoMatchResult {
  const toleranceDays = input.toleranceDays ?? 0;
  const amountToleranceCents = input.amountToleranceCents ?? 0;
  const matchByReference = input.matchByReference !== false;
  const dryRun = input.dryRun === true;
  if (!Number.isInteger(toleranceDays) || toleranceDays < 0) {
    throw new Error('toleranceDays must be a non-negative integer.');
  }
  if (
    !Number.isInteger(amountToleranceCents) ||
    amountToleranceCents < 0
  ) {
    throw new Error(
      'amountToleranceCents must be a non-negative integer.',
    );
  }

  return withTransaction(db, () => {
    const transactions = listBankTransactions(db, {
      accountCode: input.accountCode,
      month: input.month,
      status: 'unmatched',
    });
    const matches: BankAutoMatch[] = [];

    const findCandidates = db.prepare(
      `SELECT je.id, je.entry_no, je.entry_date,
              COALESCE(je.memo, '') AS memo,
              COALESCE(GROUP_CONCAT(COALESCE(jl.description, ''), ' '), '') AS line_text,
              SUM(jl.debit_cents - jl.credit_cents) AS net_cents
       FROM journal_lines jl
       JOIN journal_entries je ON je.id = jl.entry_id
       WHERE jl.account_id = ?
         AND je.status = 'posted'
         AND je.entry_date >= ? AND je.entry_date <= ?
         AND NOT EXISTS (
           SELECT 1 FROM bank_transactions bt
           WHERE bt.matched_entry_id = je.id
             AND bt.status = 'matched'
         )
       GROUP BY je.id
       HAVING net_cents >= ? AND net_cents <= ?`,
    );

    for (const transaction of transactions) {
      const fromDate = addDays(
        transaction.txn_date,
        -toleranceDays,
      );
      const toDate = addDays(transaction.txn_date, toleranceDays);
      const candidates = findCandidates.all(
        transaction.account_id,
        fromDate,
        toDate,
        transaction.amount_cents - amountToleranceCents,
        transaction.amount_cents + amountToleranceCents,
      ) as Array<{
        id: string;
        entry_no: string;
        entry_date: string;
        memo: string;
        line_text: string;
        net_cents: number;
      }>;
      if (!candidates.length) {
        continue;
      }

      let selected:
        | (typeof candidates)[number]
        | undefined;
      let matchedBy: 'reference' | 'unique' = 'unique';

      if (matchByReference) {
        const keys = referenceKeysFor(transaction);
        if (keys.length) {
          const referenced = candidates.filter((candidate) => {
            const haystack =
              `${candidate.entry_no} ${candidate.memo} ${candidate.line_text}`.toUpperCase();
            return keys.some((key) => haystack.includes(key));
          });
          if (referenced.length === 1) {
            selected = referenced[0];
            matchedBy = 'reference';
          } else if (referenced.length > 1) {
            continue;
          }
        }
      }

      if (!selected && candidates.length === 1) {
        selected = candidates[0];
      }
      if (!selected) {
        continue;
      }

      matches.push({
        transactionId: transaction.id,
        txnDate: transaction.txn_date,
        description: transaction.description,
        amountCents: transaction.amount_cents,
        entryId: selected.id,
        entryNo: selected.entry_no,
        entryDate: selected.entry_date,
        matchedBy,
      });

      if (!dryRun) {
        db.prepare(
          `UPDATE bank_transactions
           SET status = 'matched', matched_entry_id = ?
           WHERE id = ?`,
        ).run(selected.id, transaction.id);
      }
    }

    return {
      matched: matches.length,
      unmatched: transactions.length - matches.length,
      dryRun,
      matches,
    };
  });
}

export function matchBankTransaction(
  db: Db,
  input: { transactionId: string; entryId: string },
): void {
  withTransaction(db, () => {
    const transaction = db
      .prepare('SELECT * FROM bank_transactions WHERE id = ?')
      .get(input.transactionId) as BankTransactionRow | undefined;
    if (!transaction) {
      throw new Error(`Bank transaction not found: ${input.transactionId}`);
    }
    const entry = db
      .prepare(
        `SELECT je.id, je.status,
                SUM(jl.debit_cents - jl.credit_cents) AS net_cents
         FROM journal_entries je
         JOIN journal_lines jl ON jl.entry_id = je.id
         WHERE je.id = ? AND jl.account_id = ?
         GROUP BY je.id`,
      )
      .get(input.entryId, transaction.account_id) as
      | { id: string; status: string; net_cents: number }
      | undefined;
    if (!entry) {
      throw new Error('Journal entry does not touch this bank account.');
    }
    if (entry.status !== 'posted') {
      throw new Error('Only posted journal entries can be matched.');
    }
    if (entry.net_cents !== transaction.amount_cents) {
      throw new Error(
        `Amount mismatch: bank ${transaction.amount_cents}, journal ${entry.net_cents}.`,
      );
    }

    db.prepare(
      `UPDATE bank_transactions
       SET status = 'matched', matched_entry_id = ?
       WHERE id = ?`,
    ).run(entry.id, transaction.id);
  });
}

export type BankReconciliation = {
  accountCode: string;
  month: string;
  ledgerMovementCents: number;
  statementMovementCents: number;
  differenceCents: number;
  unmatchedCount: number;
};

export function reconcileBank(
  db: Db,
  input: { accountCode?: string; month: string },
): BankReconciliation {
  const accountCode = input.accountCode ?? '1010';
  const account = getAccountByCode(db, accountCode);
  const range = monthRange(input.month);

  const ledger = db
    .prepare(
      `SELECT COALESCE(SUM(jl.debit_cents - jl.credit_cents), 0) AS net
       FROM journal_lines jl
       JOIN journal_entries je ON je.id = jl.entry_id
       WHERE jl.account_id = ?
         AND je.status = 'posted'
         AND je.entry_date >= ? AND je.entry_date < ?`,
    )
    .get(account.id, range.start, range.endExclusive) as {
    net: number;
  };

  const statement = db
    .prepare(
      `SELECT COALESCE(SUM(amount_cents), 0) AS net
       FROM bank_transactions
       WHERE account_id = ?
         AND txn_date >= ? AND txn_date < ?`,
    )
    .get(account.id, range.start, range.endExclusive) as { net: number };

  const unmatched = db
    .prepare(
      `SELECT COUNT(*) AS total
       FROM bank_transactions
       WHERE account_id = ?
         AND txn_date >= ? AND txn_date < ?
         AND status = 'unmatched'`,
    )
    .get(account.id, range.start, range.endExclusive) as {
    total: number;
  };

  return {
    accountCode: account.code,
    month: input.month,
    ledgerMovementCents: ledger.net,
    statementMovementCents: statement.net,
    differenceCents: ledger.net - statement.net,
    unmatchedCount: unmatched.total,
  };
}
