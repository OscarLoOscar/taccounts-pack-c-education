import type { Db } from '../db/connection.ts';
import { withTransaction } from '../db/connection.ts';
import { assertISODate, nowISO } from '../lib/dates.ts';
import { newId } from '../lib/ids.ts';
import { getAccountByCode } from './accounts.ts';
import { auditCompany } from './audit.ts';
import {
  getJournalEntry,
  insertJournalEntry,
  type JournalEntryDetail,
} from './journal.ts';
import { nextDailyNumber } from './numbering.ts';
import { resolveParty, type PartyRow } from './parties.ts';

export type BillItemInput = {
  description: string;
  qty: number;
  unitPriceCents: number;
  accountCode: string;
};

export type BillRow = {
  id: string;
  party_id: string;
  supplier_bill_no: string | null;
  number: string;
  bill_date: string;
  due_date: string | null;
  status: 'draft' | 'received' | 'partial' | 'paid' | 'void';
  currency: string;
  subtotal_cents: number;
  total_cents: number;
  paid_cents: number;
  pdf_path: string | null;
  data_hash: string | null;
  created_at: string;
};

export type BillItemRow = {
  id: string;
  bill_id: string;
  line_no: number;
  description: string;
  qty: number;
  unit_price_cents: number;
  amount_cents: number;
  account_id: string;
  account_code: string;
};

export type BillDetail = {
  bill: BillRow;
  party: PartyRow;
  items: BillItemRow[];
  journal: JournalEntryDetail | null;
};

export function createBill(
  db: Db,
  input: {
    supplierName: string;
    supplierBillNo?: string;
    billDate: string;
    dueDate?: string;
    items: BillItemInput[];
    actorUserId?: string | null;
  },
): BillDetail {
  return withTransaction(db, () => {
    const billDate = assertISODate(input.billDate);
    const dueDate = input.dueDate ? assertISODate(input.dueDate) : null;
    if (!input.items.length) {
      throw new Error('A supplier bill needs at least one line item.');
    }

    const supplier = resolveParty(db, input.supplierName, 'supplier');
    const computed = input.items.map((item, index) => {
      const description = item.description.trim();
      if (!description) {
        throw new Error(`Line ${index + 1}: description is required.`);
      }
      if (!Number.isFinite(item.qty) || item.qty <= 0) {
        throw new Error(`Line ${index + 1}: qty must be greater than zero.`);
      }
      if (
        !Number.isSafeInteger(item.unitPriceCents) ||
        item.unitPriceCents < 0
      ) {
        throw new Error(
          `Line ${index + 1}: unit price must be a non-negative integer number of cents.`,
        );
      }
      const account = getAccountByCode(db, item.accountCode);
      const amountCents = Math.round(item.qty * item.unitPriceCents);
      if (!Number.isSafeInteger(amountCents) || amountCents < 0) {
        throw new Error(`Line ${index + 1}: amount is invalid.`);
      }
      return {
        description,
        qty: item.qty,
        unitPriceCents: item.unitPriceCents,
        amountCents,
        account,
      };
    });

    const total = computed.reduce((sum, item) => sum + item.amountCents, 0);
    if (total <= 0) {
      throw new Error('Supplier bill total must be greater than zero.');
    }

    const number = nextDailyNumber(db, 'BILL', billDate);
    const billId = newId('bill');

    db.prepare(
      `INSERT INTO bills
         (id, party_id, supplier_bill_no, number, bill_date, due_date,
          status, currency, subtotal_cents, total_cents, paid_cents, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 'received', 'HKD', ?, ?, 0, ?)`,
    ).run(
      billId,
      supplier.id,
      input.supplierBillNo ?? null,
      number,
      billDate,
      dueDate,
      total,
      total,
      nowISO(),
    );

    const insertItem = db.prepare(
      `INSERT INTO bill_items
         (id, bill_id, line_no, description, qty, unit_price_cents,
          amount_cents, account_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    computed.forEach((item, index) => {
      insertItem.run(
        newId('bit'),
        billId,
        index + 1,
        item.description,
        item.qty,
        item.unitPriceCents,
        item.amountCents,
        item.account.id,
      );
    });

    const journal = insertJournalEntry(db, {
      entryDate: billDate,
      memo: `Supplier bill ${number} — ${supplier.name}`,
      sourceType: 'bill',
      sourceId: billId,
      actorUserId: input.actorUserId,
      lines: [
        ...computed.map((item) => ({
          accountCode: item.account.code,
          description: `Bill ${number}: ${item.description}`,
          debitCents: item.amountCents,
        })),
        {
          accountCode: '2000',
          partyId: supplier.id,
          description: `Bill ${number}`,
          creditCents: total,
        },
      ],
    });

    auditCompany(db, {
      actorUserId: input.actorUserId,
      action: 'bill.create',
      entityType: 'bill',
      entityId: billId,
      after: {
        number,
        supplier: supplier.name,
        total_cents: total,
        journal_entry: journal.entry_no,
      },
    });

    return getBillByNumber(db, number);
  });
}

export function getBillByNumber(db: Db, number: string): BillDetail {
  const bill = db
    .prepare('SELECT * FROM bills WHERE number = ?')
    .get(number) as BillRow | undefined;
  if (!bill) {
    throw new Error(`Supplier bill not found: ${number}`);
  }

  const party = db
    .prepare('SELECT * FROM parties WHERE id = ?')
    .get(bill.party_id) as PartyRow | undefined;
  if (!party) {
    throw new Error(`Supplier not found for bill ${number}.`);
  }

  const items = db
    .prepare(
      `SELECT bi.*, a.code AS account_code
       FROM bill_items bi
       JOIN accounts a ON a.id = bi.account_id
       WHERE bi.bill_id = ?
       ORDER BY bi.line_no`,
    )
    .all(bill.id) as BillItemRow[];

  const journalRow = db
    .prepare(
      `SELECT id FROM journal_entries
       WHERE source_type = 'bill' AND source_id = ?
       ORDER BY created_at DESC LIMIT 1`,
    )
    .get(bill.id) as { id: string } | undefined;

  return {
    bill,
    party,
    items,
    journal: journalRow ? getJournalEntry(db, journalRow.id) : null,
  };
}

export function listBills(db: Db): Array<
  BillRow & { party_name: string; balance_cents: number }
> {
  const rows = db
    .prepare(
      `SELECT b.*, p.name AS party_name
       FROM bills b
       JOIN parties p ON p.id = b.party_id
       ORDER BY b.bill_date DESC, b.number DESC`,
    )
    .all() as Array<BillRow & { party_name: string }>;
  return rows.map((row) => ({
    ...row,
    balance_cents: row.total_cents - row.paid_cents,
  }));
}

export function refreshBillStatus(db: Db, billId: string): void {
  const bill = db
    .prepare('SELECT * FROM bills WHERE id = ?')
    .get(billId) as BillRow | undefined;
  if (!bill) {
    throw new Error(`Supplier bill not found: ${billId}`);
  }
  if (bill.status === 'void') {
    return;
  }
  const status =
    bill.paid_cents >= bill.total_cents
      ? 'paid'
      : bill.paid_cents > 0
        ? 'partial'
        : 'received';
  db.prepare('UPDATE bills SET status = ? WHERE id = ?').run(
    status,
    billId,
  );
}
