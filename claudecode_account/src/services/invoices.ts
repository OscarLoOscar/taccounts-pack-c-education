import type { Db } from '../db/connection.ts';
import { withTransaction } from '../db/connection.ts';
import { assertISODate, nowISO, todayISO } from '../lib/dates.ts';
import { newId } from '../lib/ids.ts';
import { getAccountByCode } from './accounts.ts';
import { auditCompany } from './audit.ts';
import {
  getJournalEntry,
  insertJournalEntry,
  type JournalEntryDetail,
} from './journal.ts';
import { nextInvoiceNumber } from './numbering.ts';
import { getCompanyNo } from './company-profile.ts';
import { getQuoteByNumber } from './quotes.ts';
import { deductStockForInvoice } from './inventory-sales.ts';
import type { PartyRow } from './parties.ts';

export type InvoiceRow = {
  id: string;
  party_id: string;
  quote_id: string | null;
  number: string;
  issue_date: string;
  due_date: string | null;
  status: 'draft' | 'issued' | 'partial' | 'paid' | 'void';
  currency: string;
  subtotal_cents: number;
  discount_cents: number;
  total_cents: number;
  paid_cents: number;
  credited_cents: number;
  pdf_path: string | null;
  data_hash: string | null;
  created_at: string;
};

export type InvoiceItemRow = {
  id: string;
  invoice_id: string;
  line_no: number;
  description: string;
  qty: number;
  unit_price_cents: number;
  amount_cents: number;
  account_id: string;
  account_code: string;
};

export type InvoiceDetail = {
  invoice: InvoiceRow;
  party: PartyRow;
  items: InvoiceItemRow[];
  journal: JournalEntryDetail | null;
};

type RevenueItem = {
  accountCode: string;
  amountCents: number;
};

function groupRevenue(items: RevenueItem[]): Map<string, number> {
  const grouped = new Map<string, number>();
  for (const item of items) {
    grouped.set(
      item.accountCode,
      (grouped.get(item.accountCode) ?? 0) + item.amountCents,
    );
  }
  return grouped;
}

/**
 * Allocate the invoice total (after discount) across revenue accounts.
 * With no discount this is exact. With a discount, the total is allocated
 * proportionally; the last line absorbs rounding.
 */
function allocateRevenue(
  items: RevenueItem[],
  totalCents: number,
): RevenueItem[] {
  const subtotal = items.reduce((sum, item) => sum + item.amountCents, 0);
  const grouped = groupRevenue(items);
  if (subtotal === totalCents) {
    return [...grouped.entries()].map(([accountCode, amountCents]) => ({
      accountCode,
      amountCents,
    }));
  }
  if (subtotal <= 0) {
    throw new Error('Cannot allocate revenue from a zero subtotal.');
  }

  const entries = [...grouped.entries()].filter(([, amount]) => amount > 0);
  let allocated = 0;
  const result: RevenueItem[] = [];
  entries.forEach(([accountCode, amount], index) => {
    const share =
      index === entries.length - 1
        ? totalCents - allocated
        : Math.floor((totalCents * amount) / subtotal);
    allocated += share;
    if (share != 0) {
      result.push({ accountCode, amountCents: share });
    }
  });

  const check = result.reduce((sum, item) => sum + item.amountCents, 0);
  if (check !== totalCents) {
    throw new Error('Revenue allocation does not match the invoice total.');
  }
  return result;
}

export function issueInvoice(
  db: Db,
  input: {
    quoteNumber: string;
    issueDate?: string;
    dueDate?: string;
    allowSuperseded?: boolean;
    actorUserId?: string | null;
  },
): InvoiceDetail {
  return withTransaction(db, () => {
    const quote = getQuoteByNumber(db, input.quoteNumber);
    const allowedStatuses = input.allowSuperseded
      ? ['accepted', 'superseded']
      : ['accepted'];
    if (
      quote.quoteCase.status !== 'accepted' ||
      !allowedStatuses.includes(quote.quotation.status)
    ) {
      throw new Error(
        'Only an accepted quote case and an accepted (or explicitly allowed superseded) quotation can be invoiced. Accept the quote first.',
      );
    }

    const existing = db
      .prepare(
        `SELECT number, status FROM invoices
         WHERE quote_id = ? AND status <> 'void'
         LIMIT 1`,
      )
      .get(quote.quotation.id) as
      | { number: string; status: string }
      | undefined;
    if (existing) {
      throw new Error(
        `An invoice already exists for this quote: ${existing.number}.`,
      );
    }

    const issueDate = assertISODate(input.issueDate ?? todayISO());
    const dueDate = input.dueDate ? assertISODate(input.dueDate) : null;

    const revenueItems: RevenueItem[] = quote.items.map((item) => ({
      accountCode: item.account_code ?? '4000',
      amountCents: item.amount_cents,
    }));
    const subtotal = revenueItems.reduce(
      (sum, item) => sum + item.amountCents,
      0,
    );
    const discount = quote.quotation.discount_cents;
    const total = subtotal - discount;
    if (total <= 0) {
      throw new Error('Invoice total must be greater than zero.');
    }

    const number = nextInvoiceNumber(
      db,
      quote.party.party_no ?? getCompanyNo(db),
      issueDate,
    );
    const invoiceId = newId('inv');

    db.prepare(
      `INSERT INTO invoices
         (id, party_id, quote_id, number, issue_date, due_date, status,
          currency, subtotal_cents, discount_cents, total_cents, paid_cents,
          created_at)
       VALUES (?, ?, ?, ?, ?, ?, 'issued', 'HKD', ?, ?, ?, 0, ?)`,
    ).run(
      invoiceId,
      quote.party.id,
      quote.quotation.id,
      number,
      issueDate,
      dueDate,
      subtotal,
      discount,
      total,
      nowISO(),
    );

    const insertItem = db.prepare(
      `INSERT INTO invoice_items
         (id, invoice_id, line_no, description, qty, unit_price_cents,
          amount_cents, account_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    quote.items.forEach((item, index) => {
      const account = getAccountByCode(db, item.account_code ?? '4000');
      insertItem.run(
        newId('iit'),
        invoiceId,
        index + 1,
        item.description,
        item.qty,
        item.unit_price_cents,
        item.amount_cents,
        account.id,
      );
    });

    const revenueAllocation = allocateRevenue(revenueItems, total);
    const journal = insertJournalEntry(db, {
      entryDate: issueDate,
      memo: `Invoice ${number} — ${quote.party.name}`,
      sourceType: 'invoice',
      sourceId: invoiceId,
      actorUserId: input.actorUserId,
      lines: [
        {
          accountCode: '1100',
          partyId: quote.party.id,
          description: `Invoice ${number}`,
          debitCents: total,
        },
        ...revenueAllocation.map((item) => ({
          accountCode: item.accountCode,
          description: `Invoice ${number}`,
          creditCents: item.amountCents,
        })),
      ],
    });

    // 銷售／開單自動扣庫存（配對到產品先扣）＋ Dr 5000 COGS / Cr 1300 Inventory.
    const stockOut = deductStockForInvoice(db, {
      invoiceId,
      invoiceNumber: number,
      issueDate,
      lines: quote.items.map((item) => ({
        description: item.description,
        qty: item.qty,
      })),
      actorUserId: input.actorUserId ?? null,
    });

    auditCompany(db, {
      actorUserId: input.actorUserId,
      action: 'invoice.issue',
      entityType: 'invoice',
      entityId: invoiceId,
      after: {
        number,
        quote: quote.quotation.number,
        total_cents: total,
        journal_entry: journal.entry_no,
        stock_movements: stockOut.movements,
        cogs_cents: stockOut.cogsCents,
        cogs_journal_entry: stockOut.journalEntryId,
      },
    });

    return getInvoiceByNumber(db, number);
  });
}

export function getInvoiceByNumber(
  db: Db,
  number: string,
): InvoiceDetail {
  const invoice = db
    .prepare('SELECT * FROM invoices WHERE number = ?')
    .get(number) as InvoiceRow | undefined;
  if (!invoice) {
    throw new Error(`Invoice not found: ${number}`);
  }

  const party = db
    .prepare('SELECT * FROM parties WHERE id = ?')
    .get(invoice.party_id) as PartyRow | undefined;
  if (!party) {
    throw new Error(`Party not found for invoice ${number}.`);
  }

  const items = db
    .prepare(
      `SELECT ii.*, a.code AS account_code
       FROM invoice_items ii
       JOIN accounts a ON a.id = ii.account_id
       WHERE ii.invoice_id = ?
       ORDER BY ii.line_no`,
    )
    .all(invoice.id) as InvoiceItemRow[];

  const journalRow = db
    .prepare(
      `SELECT id FROM journal_entries
       WHERE source_type = 'invoice' AND source_id = ?
       ORDER BY created_at DESC LIMIT 1`,
    )
    .get(invoice.id) as { id: string } | undefined;

  return {
    invoice,
    party,
    items,
    journal: journalRow ? getJournalEntry(db, journalRow.id) : null,
  };
}

export function getInvoiceByQuoteNumber(
  db: Db,
  quoteNumber: string,
): InvoiceDetail | undefined {
  const quote = db
    .prepare('SELECT id FROM quotations WHERE number = ?')
    .get(quoteNumber) as { id: string } | undefined;
  if (!quote) return undefined;
  const invoice = db
    .prepare(
      `SELECT number FROM invoices
       WHERE quote_id = ?
       ORDER BY created_at DESC
       LIMIT 1`,
    )
    .get(quote.id) as { number: string } | undefined;
  if (!invoice) return undefined;
  return getInvoiceByNumber(db, invoice.number);
}

export function resolveInvoiceReference(
  db: Db,
  reference: string,
): InvoiceDetail | undefined {
  const text = String(reference ?? '').trim().toUpperCase();
  if (!text) return undefined;

  const exact = db
    .prepare('SELECT number FROM invoices WHERE number = ?')
    .get(text) as { number: string } | undefined;
  if (exact) return getInvoiceByNumber(db, exact.number);

  const compact = text.match(
    /^(?:INV[-\s]?)?(\d{8})[-\s]?(\d{2})$/,
  );
  if (compact) {
    const number = `INV-${compact[1]}-${compact[2]}`;
    const row = db
      .prepare('SELECT number FROM invoices WHERE number = ?')
      .get(number) as { number: string } | undefined;
    if (row) return getInvoiceByNumber(db, row.number);
  }

  const companyCompact = text.match(
    /^(?:INV[-\s]?)?(\d{8})[-\s]?(\d{3})[-\s]?(\d{2})$/,
  );
  if (companyCompact) {
    const number = `INV-${companyCompact[1]}-${companyCompact[2]}-${companyCompact[3]}`;
    const row = db
      .prepare('SELECT number FROM invoices WHERE number = ?')
      .get(number) as { number: string } | undefined;
    if (row) return getInvoiceByNumber(db, row.number);
  }

  if (/^\d{12}$/.test(text) || /^\d{15}$/.test(text)) {
    return getInvoiceByQuoteNumber(db, text);
  }
  return undefined;
}

export function listInvoices(db: Db): Array<
  InvoiceRow & { party_name: string; balance_cents: number }
> {
  const rows = db
    .prepare(
      `SELECT i.*, p.name AS party_name
       FROM invoices i
       JOIN parties p ON p.id = i.party_id
       ORDER BY i.issue_date DESC, i.number DESC`,
    )
    .all() as Array<InvoiceRow & { party_name: string }>;
  return rows.map((row) => ({
    ...row,
    balance_cents:
      row.total_cents - row.paid_cents - row.credited_cents,
  }));
}

export function refreshInvoiceStatus(db: Db, invoiceId: string): void {
  const invoice = db
    .prepare('SELECT * FROM invoices WHERE id = ?')
    .get(invoiceId) as InvoiceRow | undefined;
  if (!invoice) {
    throw new Error(`Invoice not found: ${invoiceId}`);
  }
  if (invoice.status === 'void') {
    return;
  }
  const status =
    invoice.paid_cents >= invoice.total_cents
      ? 'paid'
      : invoice.paid_cents > 0
        ? 'partial'
        : 'issued';
  db.prepare('UPDATE invoices SET status = ? WHERE id = ?').run(
    status,
    invoiceId,
  );
}
