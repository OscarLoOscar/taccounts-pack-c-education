import type { Db } from '../db/connection.ts';
import { withTransaction } from '../db/connection.ts';
import { assertISODate, nowISO } from '../lib/dates.ts';
import { newId } from '../lib/ids.ts';
import { getAccountByCode } from './accounts.ts';
import { auditCompany } from './audit.ts';
import { refreshBillStatus } from './bills.ts';
import {
  getJournalEntry,
  insertJournalEntry,
  type JournalEntryDetail,
} from './journal.ts';
import {
  getInvoiceByQuoteNumber,
  refreshInvoiceStatus,
} from './invoices.ts';
import { nextDailyNumber, nextReceiptNumber } from './numbering.ts';
import { getCompanyNo } from './company-profile.ts';
import { resolveParty, type PartyRow } from './parties.ts';

export type PaymentAllocationInput = {
  invoiceNumber?: string;
  billNumber?: string;
  amountCents: number;
};

export type PaymentInput = {
  direction: 'in' | 'out';
  partyName: string;
  paymentDate: string;
  amountCents: number;
  method?: string;
  bankRef?: string;
  bankAccountCode?: string;
  allocations: PaymentAllocationInput[];
  actorUserId?: string | null;
};

export type PaymentRow = {
  id: string;
  number: string | null;
  direction: 'in' | 'out';
  party_id: string | null;
  payment_date: string;
  amount_cents: number;
  currency: string;
  method: string | null;
  bank_ref: string | null;
  bank_account_code: string;
  status: 'pending' | 'confirmed' | 'void';
  dropbox_path: string | null;
  pdf_path: string | null;
  ocr_json_path: string | null;
  created_at: string;
};

export type PaymentAllocationRow = {
  id: string;
  payment_id: string;
  invoice_id: string | null;
  bill_id: string | null;
  invoice_number: string | null;
  bill_number: string | null;
  amount_cents: number;
};

export type PaymentDetail = {
  payment: PaymentRow;
  party: PartyRow;
  allocations: PaymentAllocationRow[];
  journal: JournalEntryDetail | null;
};

type ResolvedAllocation = {
  invoiceId: string | null;
  billId: string | null;
  invoiceNumber: string | null;
  billNumber: string | null;
  amountCents: number;
};

type TargetRow = {
  id: string;
  number: string;
  party_id: string;
  status: string;
  total_cents: number;
  paid_cents: number;
  credited_cents: number;
};

function validateAmount(amountCents: number): void {
  if (!Number.isSafeInteger(amountCents) || amountCents <= 0) {
    throw new Error('Payment amount must be a positive integer number of cents.');
  }
}

function validateAllocations(
  db: Db,
  direction: 'in' | 'out',
  partyId: string,
  allocations: PaymentAllocationInput[],
  amountCents: number,
): ResolvedAllocation[] {
  if (!allocations.length) {
    throw new Error('A payment must be allocated to at least one document.');
  }
  const allocationTotal = allocations.reduce(
    (sum, allocation) => sum + allocation.amountCents,
    0,
  );
  if (allocationTotal !== amountCents) {
    throw new Error(
      `Payment allocations (${allocationTotal}) must equal the payment amount (${amountCents}).`,
    );
  }

  const perTarget = new Map<string, number>();
  return allocations.map((allocation, index) => {
    if (!Number.isSafeInteger(allocation.amountCents) || allocation.amountCents <= 0) {
      throw new Error(`Allocation ${index + 1}: amount must be positive cents.`);
    }
    const hasInvoice = Boolean(allocation.invoiceNumber);
    const hasBill = Boolean(allocation.billNumber);
    if (hasInvoice === hasBill) {
      throw new Error(
        `Allocation ${index + 1}: specify exactly one invoice or bill.`,
      );
    }
    if (direction === 'in' && !hasInvoice) {
      throw new Error('Incoming payments must be allocated to invoices.');
    }
    if (direction === 'out' && !hasBill) {
      throw new Error('Outgoing payments must be allocated to supplier bills.');
    }

    if (allocation.invoiceNumber) {
      const invoice = db
        .prepare('SELECT * FROM invoices WHERE number = ?')
        .get(allocation.invoiceNumber) as TargetRow | undefined;
      if (!invoice) {
        throw new Error(`Invoice not found: ${allocation.invoiceNumber}`);
      }
      if (invoice.party_id !== partyId) {
        throw new Error(
          `Invoice ${invoice.number} belongs to a different customer.`,
        );
      }
      if (invoice.status !== 'issued' && invoice.status !== 'partial') {
        throw new Error(
          `Invoice ${invoice.number} is not open for payment (status: ${invoice.status}).`,
        );
      }
      const balance =
        invoice.total_cents -
        invoice.paid_cents -
        invoice.credited_cents;
      const key = `invoice:${invoice.id}`;
      const newTotal = (perTarget.get(key) ?? 0) + allocation.amountCents;
      if (newTotal > balance) {
        throw new Error(
          `Allocation to invoice ${invoice.number} exceeds its balance.`,
        );
      }
      perTarget.set(key, newTotal);
      return {
        invoiceId: invoice.id,
        billId: null,
        invoiceNumber: invoice.number,
        billNumber: null,
        amountCents: allocation.amountCents,
      };
    }

    const billNumber = allocation.billNumber;
    if (!billNumber) {
      throw new Error(`Allocation ${index + 1}: bill number is required.`);
    }
    const bill = db
      .prepare('SELECT * FROM bills WHERE number = ?')
      .get(billNumber) as TargetRow | undefined;
    if (!bill) {
      throw new Error(`Supplier bill not found: ${billNumber}`);
    }
    if (bill.party_id !== partyId) {
      throw new Error(`Bill ${bill.number} belongs to a different supplier.`);
    }
    if (bill.status !== 'received' && bill.status !== 'partial') {
      throw new Error(
        `Bill ${bill.number} is not open for payment (status: ${bill.status}).`,
      );
    }
    const balance = bill.total_cents - bill.paid_cents;
    const key = `bill:${bill.id}`;
    const newTotal = (perTarget.get(key) ?? 0) + allocation.amountCents;
    if (newTotal > balance) {
      throw new Error(
        `Allocation to bill ${bill.number} exceeds its balance.`,
      );
    }
    perTarget.set(key, newTotal);
    return {
      invoiceId: null,
      billId: bill.id,
      invoiceNumber: null,
      billNumber: bill.number,
      amountCents: allocation.amountCents,
    };
  });
}

function insertPayment(
  db: Db,
  input: PaymentInput,
): PaymentDetail {
  const paymentDate = assertISODate(input.paymentDate);
  validateAmount(input.amountCents);
  const party = resolveParty(
    db,
    input.partyName,
    input.direction === 'in' ? 'customer' : 'supplier',
  );
  const allocations = validateAllocations(
    db,
    input.direction,
    party.id,
    input.allocations,
    input.amountCents,
  );

  const bankAccountCode = input.bankAccountCode ?? '1010';
  getAccountByCode(db, bankAccountCode);

  const paymentNumber =
    input.direction === 'in'
      ? nextReceiptNumber(
          db,
          party.party_no ?? getCompanyNo(db),
          paymentDate,
        )
      : nextDailyNumber(db, 'PAY', paymentDate);
  const paymentId = newId('pay');
  db.prepare(
    `INSERT INTO payments
       (id, number, direction, party_id, payment_date, amount_cents, currency,
        method, bank_ref, bank_account_code, status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, 'HKD', ?, ?, ?, 'pending', ?)`,
  ).run(
    paymentId,
    paymentNumber,
    input.direction,
    party.id,
    paymentDate,
    input.amountCents,
    input.method ?? null,
    input.bankRef ?? null,
    bankAccountCode,
    nowISO(),
  );

  const insertAllocation = db.prepare(
    `INSERT INTO payment_allocations
       (id, payment_id, invoice_id, bill_id, amount_cents)
     VALUES (?, ?, ?, ?, ?)`,
  );
  for (const allocation of allocations) {
    insertAllocation.run(
      newId('pal'),
      paymentId,
      allocation.invoiceId,
      allocation.billId,
      allocation.amountCents,
    );
  }

  auditCompany(db, {
    actorUserId: input.actorUserId,
    action: 'payment.create',
    entityType: 'payment',
    entityId: paymentId,
    after: {
      direction: input.direction,
      amount_cents: input.amountCents,
      party: party.name,
    },
  });

  return getPayment(db, paymentId);
}

function confirmPaymentInternal(
  db: Db,
  paymentId: string,
  actorUserId?: string | null,
): PaymentDetail {
  const payment = db
    .prepare('SELECT * FROM payments WHERE id = ?')
    .get(paymentId) as PaymentRow | undefined;
  if (!payment) {
    throw new Error(`Payment not found: ${paymentId}`);
  }
  if (payment.status === 'confirmed') {
    return getPayment(db, paymentId);
  }
  if (payment.status !== 'pending') {
    throw new Error(`Payment cannot be confirmed (status: ${payment.status}).`);
  }
  if (!payment.party_id) {
    throw new Error('Payment has no party.');
  }

  const stored = db
    .prepare('SELECT * FROM payment_allocations WHERE payment_id = ?')
    .all(paymentId) as Array<{
    id: string;
    invoice_id: string | null;
    bill_id: string | null;
    amount_cents: number;
  }>;
  if (!stored.length) {
    throw new Error('Payment has no allocations.');
  }

  const party = db
    .prepare('SELECT * FROM parties WHERE id = ?')
    .get(payment.party_id) as PartyRow | undefined;
  if (!party) {
    throw new Error('Payment party not found.');
  }

  const allocationInputs = stored.map((allocation) => {
    if (allocation.invoice_id) {
      const invoice = db
        .prepare('SELECT * FROM invoices WHERE id = ?')
        .get(allocation.invoice_id) as TargetRow | undefined;
      if (!invoice) {
        throw new Error('Invoice for payment allocation not found.');
      }
      return {
        invoiceNumber: invoice.number,
        amountCents: allocation.amount_cents,
      };
    }
    if (allocation.bill_id) {
      const bill = db
        .prepare('SELECT * FROM bills WHERE id = ?')
        .get(allocation.bill_id) as TargetRow | undefined;
      if (!bill) {
        throw new Error('Supplier bill for payment allocation not found.');
      }
      return {
        billNumber: bill.number,
        amountCents: allocation.amount_cents,
      };
    }
    throw new Error('Payment allocation has no target.');
  });

  // Revalidate balances immediately before posting.
  validateAllocations(
    db,
    payment.direction,
    payment.party_id,
    allocationInputs,
    payment.amount_cents,
  );

  const lines = [];
  if (payment.direction === 'in') {
    lines.push({
      accountCode: payment.bank_account_code,
      description: `Receipt ${payment.id}`,
      debitCents: payment.amount_cents,
    });
    for (const allocation of allocationInputs) {
      lines.push({
        accountCode: '1100',
        partyId: payment.party_id,
        description: `Receipt for ${allocation.invoiceNumber}`,
        creditCents: allocation.amountCents,
      });
    }
  } else {
    for (const allocation of allocationInputs) {
      lines.push({
        accountCode: '2000',
        partyId: payment.party_id,
        description: `Payment for ${allocation.billNumber}`,
        debitCents: allocation.amountCents,
      });
    }
    lines.push({
      accountCode: payment.bank_account_code,
      description: `Payment ${payment.id}`,
      creditCents: payment.amount_cents,
    });
  }

  const journal = insertJournalEntry(db, {
    entryDate: payment.payment_date,
    memo: `${payment.direction === 'in' ? 'Receipt' : 'Payment'} — ${party.name}`,
    sourceType: 'payment',
    sourceId: payment.id,
    actorUserId,
    lines,
  });

  for (const allocation of stored) {
    if (allocation.invoice_id) {
      db.prepare(
        'UPDATE invoices SET paid_cents = paid_cents + ? WHERE id = ?',
      ).run(allocation.amount_cents, allocation.invoice_id);
      refreshInvoiceStatus(db, allocation.invoice_id);
    }
    if (allocation.bill_id) {
      db.prepare(
        'UPDATE bills SET paid_cents = paid_cents + ? WHERE id = ?',
      ).run(allocation.amount_cents, allocation.bill_id);
      refreshBillStatus(db, allocation.bill_id);
    }
  }

  db.prepare('UPDATE payments SET status = ? WHERE id = ?').run(
    'confirmed',
    payment.id,
  );

  auditCompany(db, {
    actorUserId,
    action: 'payment.confirm',
    entityType: 'payment',
    entityId: payment.id,
    after: {
      amount_cents: payment.amount_cents,
      direction: payment.direction,
      journal_entry: journal.entry_no,
    },
  });

  return getPayment(db, paymentId);
}

export function createPayment(
  db: Db,
  input: PaymentInput,
): PaymentDetail {
  return withTransaction(db, () => insertPayment(db, input));
}

export function confirmPayment(
  db: Db,
  paymentId: string,
  actorUserId?: string | null,
): PaymentDetail {
  return withTransaction(db, () =>
    confirmPaymentInternal(db, paymentId, actorUserId),
  );
}

export function recordPayment(
  db: Db,
  input: PaymentInput & { confirm?: boolean },
): PaymentDetail {
  return withTransaction(db, () => {
    const payment = insertPayment(db, input);
    if (input.confirm === false) {
      return payment;
    }
    return confirmPaymentInternal(db, payment.payment.id, input.actorUserId);
  });
}

export function getPayment(db: Db, paymentId: string): PaymentDetail {
  const payment = db
    .prepare('SELECT * FROM payments WHERE id = ?')
    .get(paymentId) as PaymentRow | undefined;
  if (!payment) {
    throw new Error(`Payment not found: ${paymentId}`);
  }
  const party = db
    .prepare('SELECT * FROM parties WHERE id = ?')
    .get(payment.party_id) as PartyRow | undefined;
  if (!party) {
    throw new Error('Payment party not found.');
  }

  const allocations = db
    .prepare(
      `SELECT pa.*, i.number AS invoice_number, b.number AS bill_number
       FROM payment_allocations pa
       LEFT JOIN invoices i ON i.id = pa.invoice_id
       LEFT JOIN bills b ON b.id = pa.bill_id
       WHERE pa.payment_id = ?
       ORDER BY pa.rowid`,
    )
    .all(paymentId) as PaymentAllocationRow[];

  const journalRow = db
    .prepare(
      `SELECT id FROM journal_entries
       WHERE source_type = 'payment' AND source_id = ?
       ORDER BY created_at DESC LIMIT 1`,
    )
    .get(payment.id) as { id: string } | undefined;

  return {
    payment,
    party,
    allocations,
    journal: journalRow ? getJournalEntry(db, journalRow.id) : null,
  };
}

export function getPaymentByNumber(
  db: Db,
  number: string,
): PaymentDetail {
  const row = db
    .prepare('SELECT id FROM payments WHERE number = ?')
    .get(number) as { id: string } | undefined;
  if (!row) {
    throw new Error(`Payment not found: ${number}`);
  }
  return getPayment(db, row.id);
}

export function getLatestIncomingPaymentForInvoice(
  db: Db,
  invoiceNumber: string,
): PaymentDetail | undefined {
  const invoice = db
    .prepare('SELECT id FROM invoices WHERE number = ?')
    .get(invoiceNumber) as { id: string } | undefined;
  if (!invoice) return undefined;

  const payment = db
    .prepare(
      `SELECT p.id FROM payments p
       JOIN payment_allocations pa ON pa.payment_id = p.id
       WHERE p.direction = 'in'
         AND p.status = 'confirmed'
         AND pa.invoice_id = ?
       ORDER BY p.payment_date DESC, p.created_at DESC
       LIMIT 1`,
    )
    .get(invoice.id) as { id: string } | undefined;
  return payment ? getPayment(db, payment.id) : undefined;
}

export function resolveReceiptReference(
  db: Db,
  reference: string,
): PaymentDetail | undefined {
  const text = String(reference ?? '').trim().toUpperCase();
  if (!text) return undefined;

  const exact = db
    .prepare(
      `SELECT id FROM payments
       WHERE number = ? AND direction = 'in'`,
    )
    .get(text) as { id: string } | undefined;
  if (exact) return getPayment(db, exact.id);

  const compact =
    text.match(/^(?:RCT|INV)[-\s]?(\d{8})[-\s]?(\d{2})$/) ??
    text.match(/^(\d{8})[-\s]?(\d{2})$/);
  if (compact) {
    const date = compact[1]!;
    const sequence = compact[2]!;
    const receiptNumber = `RCT-${date}-${sequence}`;
    const receipt = db
      .prepare(
        `SELECT id FROM payments
         WHERE number = ? AND direction = 'in'`,
      )
      .get(receiptNumber) as { id: string } | undefined;
    if (receipt) return getPayment(db, receipt.id);

    const invoiceNumber = `INV-${date}-${sequence}`;
    const forInvoice = getLatestIncomingPaymentForInvoice(
      db,
      invoiceNumber,
    );
    if (forInvoice) return forInvoice;
  }

  const companyCompact = text.match(
    /^(?:INV[-\s]?)?(\d{8})[-\s]?(\d{3})[-\s]?(\d{2})$/i,
  );
  if (companyCompact) {
    const invoiceNumber = `INV-${companyCompact[1]}-${companyCompact[2]}-${companyCompact[3]}`;
    const forInvoice = getLatestIncomingPaymentForInvoice(
      db,
      invoiceNumber,
    );
    if (forInvoice) return forInvoice;
    if (!/^INV/i.test(text)) {
      const bareReceiptNumber = `RCT-${companyCompact[1]}-${companyCompact[2]}-${companyCompact[3]}`;
      const bareReceipt = db
        .prepare(
          `SELECT id FROM payments
           WHERE number = ? AND direction = 'in'`,
        )
        .get(bareReceiptNumber) as { id: string } | undefined;
      if (bareReceipt) return getPayment(db, bareReceipt.id);
    }
  }

  const receiptCompact = text.match(
    /^RCT[-\s]?(\d{8})[-\s]?(\d{3})[-\s]?(\d{2})$/i,
  );
  if (receiptCompact) {
    const receiptNumber = `RCT-${receiptCompact[1]}-${receiptCompact[2]}-${receiptCompact[3]}`;
    const receipt = db
      .prepare(
        `SELECT id FROM payments
         WHERE number = ? AND direction = 'in'`,
      )
      .get(receiptNumber) as { id: string } | undefined;
    if (receipt) return getPayment(db, receipt.id);
  }

  if (/^\d{12}$/.test(text) || /^\d{15}$/.test(text)) {
    const invoice = getInvoiceByQuoteNumber(db, text);
    if (invoice) {
      return getLatestIncomingPaymentForInvoice(
        db,
        invoice.invoice.number,
      );
    }
  }

  return getLatestIncomingPaymentForInvoice(db, text);
}

export function listPayments(db: Db): Array<
  PaymentRow & { party_name: string | null }
> {
  return db
    .prepare(
      `SELECT p.*, party.name AS party_name
       FROM payments p
       LEFT JOIN parties party ON party.id = p.party_id
       ORDER BY p.payment_date DESC, p.created_at DESC`,
    )
    .all() as Array<PaymentRow & { party_name: string | null }>;
}
