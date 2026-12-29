import type { Db } from '../db/connection.ts';
import { withTransaction } from '../db/connection.ts';
import { auditCompany } from './audit.ts';
import { getBillByNumber, type BillDetail } from './bills.ts';
import {
  getInvoiceByNumber,
  type InvoiceDetail,
} from './invoices.ts';
import { insertReversalEntry } from './journal.ts';
import { restoreStockForInvoiceVoid } from './inventory-sales.ts';

export function voidInvoice(
  db: Db,
  input: {
    invoiceNumber: string;
    reason: string;
    actorUserId?: string | null;
  },
): InvoiceDetail {
  return withTransaction(db, () => {
    const invoice = getInvoiceByNumber(db, input.invoiceNumber);
    if (invoice.invoice.status === 'void') {
      return invoice;
    }
    if (!input.reason.trim()) {
      throw new Error('A void reason is required.');
    }
    if (invoice.invoice.paid_cents > 0) {
      throw new Error(
        'Cannot void an invoice with payments. Issue a credit note instead.',
      );
    }
    if (invoice.invoice.credited_cents > 0) {
      throw new Error(
        'Cannot void an invoice with credit notes. Void the credit note first.',
      );
    }

    if (invoice.journal && invoice.journal.status === 'posted') {
      insertReversalEntry(
        db,
        invoice.journal.id,
        `Invoice ${invoice.invoice.number} voided: ${input.reason.trim()}`,
      );
    }

    db.prepare('UPDATE invoices SET status = ? WHERE id = ?').run(
      'void',
      invoice.invoice.id,
    );

    const stockRestore = restoreStockForInvoiceVoid(db, {
      invoiceId: invoice.invoice.id,
      invoiceNumber: invoice.invoice.number,
      reason: input.reason.trim(),
    });

    auditCompany(db, {
      actorUserId: input.actorUserId,
      action: 'invoice.void',
      entityType: 'invoice',
      entityId: invoice.invoice.id,
      before: { status: invoice.invoice.status },
      after: {
        status: 'void',
        reason: input.reason.trim(),
        stock_restored: stockRestore.restored,
        cogs_reversed_journal: stockRestore.reversedJournalId,
      },
    });

    return getInvoiceByNumber(db, invoice.invoice.number);
  });
}

export function voidBill(
  db: Db,
  input: {
    billNumber: string;
    reason: string;
    actorUserId?: string | null;
  },
): BillDetail {
  return withTransaction(db, () => {
    const bill = getBillByNumber(db, input.billNumber);
    if (bill.bill.status === 'void') {
      return bill;
    }
    if (!input.reason.trim()) {
      throw new Error('A void reason is required.');
    }
    if (bill.bill.paid_cents > 0) {
      throw new Error(
        'Cannot void a supplier bill with payments. Issue a debit note/adjustment instead.',
      );
    }

    if (bill.journal && bill.journal.status === 'posted') {
      insertReversalEntry(
        db,
        bill.journal.id,
        `Supplier bill ${bill.bill.number} voided: ${input.reason.trim()}`,
      );
    }

    db.prepare('UPDATE bills SET status = ? WHERE id = ?').run(
      'void',
      bill.bill.id,
    );

    auditCompany(db, {
      actorUserId: input.actorUserId,
      action: 'bill.void',
      entityType: 'bill',
      entityId: bill.bill.id,
      before: { status: bill.bill.status },
      after: { status: 'void', reason: input.reason.trim() },
    });

    return getBillByNumber(db, bill.bill.number);
  });
}
