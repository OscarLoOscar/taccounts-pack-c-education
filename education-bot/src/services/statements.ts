import type { Db } from '../db/connection.ts';
import { addDays, monthRange } from '../lib/dates.ts';
import type { PartyRow } from './parties.ts';
import {
  agingReport,
  type AgingItem,
  type AgingPartyRow,
} from './reports.ts';

export type StatementTransactionType = 'invoice' | 'receipt' | 'credit_note';

export type StatementTransaction = {
  date: string;
  type: StatementTransactionType;
  ref: string;
  description: string;
  debitCents: number;
  creditCents: number;
  balanceCents: number;
};

export type CustomerStatement = {
  party: PartyRow;
  month: string;
  from: string;
  to: string;
  openingBalanceCents: number;
  transactions: StatementTransaction[];
  totalInvoicedCents: number;
  totalReceivedCents: number;
  totalCreditedCents: number;
  closingBalanceCents: number;
  aging: AgingPartyRow;
  outstandingInvoices: AgingItem[];
};

const ZERO_AGING: AgingPartyRow = {
  partyName: '',
  current: 0,
  days1to30: 0,
  days31to60: 0,
  days61to90: 0,
  days90plus: 0,
  total: 0,
};

/**
 * Resolve a customer for a statement by party_no (e.g. "001"), party name,
 * or a quotation number whose case belongs to that party.
 */
export function resolveStatementParty(db: Db, reference: string): PartyRow {
  const text = String(reference ?? '').trim();
  if (!text) {
    throw new Error('Party reference is required.');
  }
  const byNo = db
    .prepare('SELECT * FROM parties WHERE party_no = ?')
    .get(text) as PartyRow | undefined;
  if (byNo) return byNo;
  const byName = db
    .prepare('SELECT * FROM parties WHERE name = ? COLLATE NOCASE LIMIT 1')
    .get(text) as PartyRow | undefined;
  if (byName) return byName;
  const byQuote = db
    .prepare(
      `SELECT p.*
       FROM quotations q
       JOIN quote_cases qc ON qc.id = q.case_id
       JOIN parties p ON p.id = qc.party_id
       WHERE q.number = ?`,
    )
    .get(text) as PartyRow | undefined;
  if (byQuote) return byQuote;
  throw new Error(`Party not found for statement: ${reference}`);
}

function sumScalar(
  db: Db,
  sql: string,
  ...params: Array<string | number>
): number {
  const row = db.prepare(sql).get(...params) as
    | { total: number | null }
    | undefined;
  return row?.total ?? 0;
}

export function buildCustomerStatement(
  db: Db,
  input: { partyRef: string; month: string },
): CustomerStatement {
  const party = resolveStatementParty(db, input.partyRef);
  const range = monthRange(input.month);
  const from = range.start;
  const to = addDays(range.endExclusive, -1);

  // Opening balance = invoices before month − receipts before month − credit notes before month
  const openingInvoices = sumScalar(
    db,
    `SELECT COALESCE(SUM(total_cents), 0) AS total
     FROM invoices
     WHERE party_id = ? AND status <> 'void' AND issue_date < ?`,
    party.id,
    from,
  );
  const openingReceipts = sumScalar(
    db,
    `SELECT COALESCE(SUM(amount_cents), 0) AS total
     FROM payments
     WHERE party_id = ? AND direction = 'in' AND status = 'confirmed'
       AND payment_date < ?`,
    party.id,
    from,
  );
  const openingCredits = sumScalar(
    db,
    `SELECT COALESCE(SUM(total_cents), 0) AS total
     FROM credit_notes
     WHERE party_id = ? AND status <> 'void' AND issue_date < ?`,
    party.id,
    from,
  );
  const openingBalanceCents =
    openingInvoices - openingReceipts - openingCredits;

  const invoiceRows = db
    .prepare(
      `SELECT number, issue_date, total_cents
       FROM invoices
       WHERE party_id = ? AND status <> 'void'
         AND issue_date >= ? AND issue_date < ?
       ORDER BY issue_date, number`,
    )
    .all(party.id, from, range.endExclusive) as Array<{
    number: string;
    issue_date: string;
    total_cents: number;
  }>;

  const receiptRows = db
    .prepare(
      `SELECT number, id, payment_date, amount_cents, method, bank_ref
       FROM payments
       WHERE party_id = ? AND direction = 'in' AND status = 'confirmed'
         AND payment_date >= ? AND payment_date < ?
       ORDER BY payment_date, created_at`,
    )
    .all(party.id, from, range.endExclusive) as Array<{
    number: string | null;
    id: string;
    payment_date: string;
    amount_cents: number;
    method: string | null;
    bank_ref: string | null;
  }>;

  const creditRows = db
    .prepare(
      `SELECT number, issue_date, total_cents, reason
       FROM credit_notes
       WHERE party_id = ? AND status <> 'void'
         AND issue_date >= ? AND issue_date < ?
       ORDER BY issue_date, number`,
    )
    .all(party.id, from, range.endExclusive) as Array<{
    number: string;
    issue_date: string;
    total_cents: number;
    reason: string | null;
  }>;

  type Pending = {
    date: string;
    order: number;
    type: StatementTransactionType;
    ref: string;
    description: string;
    debitCents: number;
    creditCents: number;
  };
  const pending: Pending[] = [];
  for (const row of invoiceRows) {
    pending.push({
      date: row.issue_date,
      order: 0,
      type: 'invoice',
      ref: row.number,
      description: `發票 ${row.number}`,
      debitCents: row.total_cents,
      creditCents: 0,
    });
  }
  for (const row of creditRows) {
    pending.push({
      date: row.issue_date,
      order: 1,
      type: 'credit_note',
      ref: row.number,
      description: row.reason?.trim() || `退款單 ${row.number}`,
      debitCents: 0,
      creditCents: row.total_cents,
    });
  }
  for (const row of receiptRows) {
    pending.push({
      date: row.payment_date,
      order: 2,
      type: 'receipt',
      ref: row.number ?? row.bank_ref ?? row.id,
      description: row.method ? `收款 (${row.method})` : '收款',
      debitCents: 0,
      creditCents: row.amount_cents,
    });
  }
  pending.sort(
    (a, b) =>
      a.date.localeCompare(b.date) ||
      a.order - b.order ||
      a.ref.localeCompare(b.ref),
  );

  let running = openingBalanceCents;
  const transactions: StatementTransaction[] = pending.map((item) => {
    running += item.debitCents - item.creditCents;
    return { ...item, balanceCents: running };
  });

  const totalInvoicedCents = invoiceRows.reduce(
    (sum, row) => sum + row.total_cents,
    0,
  );
  const totalReceivedCents = receiptRows.reduce(
    (sum, row) => sum + row.amount_cents,
    0,
  );
  const totalCreditedCents = creditRows.reduce(
    (sum, row) => sum + row.total_cents,
    0,
  );
  const closingBalanceCents =
    openingBalanceCents +
    totalInvoicedCents -
    totalReceivedCents -
    totalCreditedCents;

  const aging = agingReport(db, { type: 'ar', asOf: to });
  const outstandingInvoices = aging.items.filter(
    (item) => item.partyName === party.name,
  );
  const agingRow =
    aging.parties.find((row) => row.partyName === party.name) ?? {
      ...ZERO_AGING,
      partyName: party.name,
    };

  return {
    party,
    month: input.month,
    from,
    to,
    openingBalanceCents,
    transactions,
    totalInvoicedCents,
    totalReceivedCents,
    totalCreditedCents,
    closingBalanceCents,
    aging: agingRow,
    outstandingInvoices,
  };
}
