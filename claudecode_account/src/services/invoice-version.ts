import type { Db } from '../db/connection.ts';
import { nowISO } from '../lib/dates.ts';
import { auditCompany } from './audit.ts';
import {
  applyCreditNote,
  issueCreditNote,
} from './credit-notes.ts';
import {
  getInvoiceByNumber,
  issueInvoice,
  type InvoiceDetail,
} from './invoices.ts';
import { confirmPayment } from './payments.ts';
import { getQuoteByNumber } from './quotes.ts';
import { voidInvoice } from './voids.ts';

export type InvoiceVersionAction =
  | 'issue'
  | 'existing'
  | 'void'
  | 'credit_note'
  | 'confirm_then_credit_note'
  | 'block';

export type InvoiceVersionPlan = {
  quote: {
    number: string;
    version: number;
    status: string;
    caseStatus: string;
    partyName: string;
    totalCents: number;
  };
  existingInvoice?: {
    number: string;
    status: string;
    totalCents: number;
    paidCents: number;
    creditedCents: number;
  };
  pendingPayments: Array<{
    id: string;
    number: string | null;
    amountCents: number;
  }>;
  action: InvoiceVersionAction;
  reason?: string;
};

export type InvoiceVersionResult = {
  plan: InvoiceVersionPlan;
  invoice?: InvoiceDetail;
  creditNoteNumber?: string;
  voidedInvoiceNumber?: string;
  confirmedPaymentIds?: string[];
};

function caseInvoices(
  db: Db,
  caseId: string,
): InvoiceDetail[] {
  const rows = db
    .prepare(
      `SELECT i.number
       FROM invoices i
       JOIN quotations q ON q.id = i.quote_id
       WHERE q.case_id = ? AND i.status <> 'void'
       ORDER BY i.created_at`,
    )
    .all(caseId) as Array<{ number: string }>;
  return rows.map((row) => getInvoiceByNumber(db, row.number));
}

function pendingPaymentsForInvoice(
  db: Db,
  invoiceId: string,
): Array<{
  id: string;
  number: string | null;
  allocated_cents: number;
}> {
  return db
    .prepare(
      `SELECT DISTINCT p.id, p.number,
              pa.amount_cents AS allocated_cents
       FROM payments p
       JOIN payment_allocations pa ON pa.payment_id = p.id
       WHERE pa.invoice_id = ?
         AND p.status = 'pending'
         AND p.direction = 'in'
       ORDER BY p.created_at`,
    )
    .all(invoiceId) as Array<{
    id: string;
    number: string | null;
    allocated_cents: number;
  }>;
}

function pendingForInvoice(
  db: Db,
  invoiceId: string,
): InvoiceVersionPlan['pendingPayments'] {
  return pendingPaymentsForInvoice(db, invoiceId).map((row) => ({
    id: row.id,
    number: row.number,
    amountCents: row.allocated_cents,
  }));
}

export function planInvoiceVersion(
  db: Db,
  quoteNumber: string,
): InvoiceVersionPlan {
  const quote = getQuoteByNumber(db, quoteNumber);
  const base: InvoiceVersionPlan = {
    quote: {
      number: quote.quotation.number,
      version: quote.quotation.version,
      status: quote.quotation.status,
      caseStatus: quote.quoteCase.status,
      partyName: quote.party.name,
      totalCents: quote.quotation.total_cents,
    },
    pendingPayments: [],
    action: 'issue',
  };

  if (quote.quoteCase.status !== 'accepted') {
    return {
      ...base,
      action: 'block',
      reason: 'Quote case is not accepted yet.',
    };
  }
  if (
    quote.quotation.status !== 'accepted' &&
    quote.quotation.status !== 'superseded'
  ) {
    return {
      ...base,
      action: 'block',
      reason: `Quote version ${quoteNumber} is ${quote.quotation.status}; only accepted or superseded versions can be invoiced.`,
    };
  }

  const invoices = caseInvoices(db, quote.quoteCase.id);
  const selected = invoices.find(
    (detail) => detail.invoice.quote_id === quote.quotation.id,
  );
  if (selected) {
    return {
      ...base,
      existingInvoice: {
        number: selected.invoice.number,
        status: selected.invoice.status,
        totalCents: selected.invoice.total_cents,
        paidCents: selected.invoice.paid_cents,
        creditedCents: selected.invoice.credited_cents,
      },
      action: 'existing',
    };
  }
  if (invoices.length > 1) {
    return {
      ...base,
      action: 'block',
      reason: `Multiple invoices already exist for this quote case: ${invoices
        .map((detail) => detail.invoice.number)
        .join(', ')}. Resolve them manually first.`,
    };
  }

  if (!invoices.length) {
    return base;
  }

  const old = invoices[0]!;
  const pendingPayments = pendingForInvoice(db, old.invoice.id);
  const planBase: InvoiceVersionPlan = {
    ...base,
    existingInvoice: {
      number: old.invoice.number,
      status: old.invoice.status,
      totalCents: old.invoice.total_cents,
      paidCents: old.invoice.paid_cents,
      creditedCents: old.invoice.credited_cents,
    },
    pendingPayments,
  };

  if (old.invoice.credited_cents > 0) {
    return {
      ...planBase,
      action: 'block',
      reason: `Existing invoice ${old.invoice.number} already has credit notes; resolve it manually.`,
    };
  }

  const pendingTotal = pendingPayments.reduce(
    (sum, payment) => sum + payment.amountCents,
    0,
  );
  if (pendingPayments.length) {
    if (old.invoice.paid_cents + pendingTotal < old.invoice.total_cents) {
      return {
        ...planBase,
        action: 'block',
        reason: `Existing invoice ${old.invoice.number} has partial payment; confirm or void the pending receipts manually.`,
      };
    }
    return {
      ...planBase,
      action: 'confirm_then_credit_note',
    };
  }

  if (old.invoice.paid_cents >= old.invoice.total_cents) {
    return {
      ...planBase,
      action: 'credit_note',
    };
  }
  if (old.invoice.paid_cents > 0) {
    return {
      ...planBase,
      action: 'block',
      reason: `Existing invoice ${old.invoice.number} is partially paid; use a manual adjustment.`,
    };
  }
  return {
    ...planBase,
    action: 'void',
  };
}

export function issueInvoiceVersion(
  db: Db,
  input: {
    quoteNumber: string;
    issueDate?: string;
    dueDate?: string;
    actorUserId?: string | null;
  },
): InvoiceVersionResult {
  const plan = planInvoiceVersion(db, input.quoteNumber);
  if (plan.action === 'block') {
    throw new Error(plan.reason ?? 'Invoice version replacement is blocked.');
  }
  if (plan.action === 'existing' && plan.existingInvoice) {
    return {
      plan,
      invoice: getInvoiceByNumber(db, plan.existingInvoice.number),
    };
  }

  let voidedInvoiceNumber: string | undefined;
  let creditNoteNumber: string | undefined;
  const confirmedPaymentIds: string[] = [];

  if (plan.action === 'void' && plan.existingInvoice) {
    const voided = voidInvoice(db, {
      invoiceNumber: plan.existingInvoice.number,
      reason: `Replaced by quote version ${input.quoteNumber}`,
      actorUserId: input.actorUserId,
    });
    voidedInvoiceNumber = voided.invoice.number;
  } else if (
    (plan.action === 'credit_note' ||
      plan.action === 'confirm_then_credit_note') &&
    plan.existingInvoice
  ) {
    for (const payment of plan.pendingPayments) {
      confirmPayment(db, payment.id, input.actorUserId);
      confirmedPaymentIds.push(payment.id);
      db.prepare(
        `UPDATE receipt_ingests
         SET status = 'confirmed', confirmed_at = ?
         WHERE payment_id = ? AND status = 'pending'`,
      ).run(nowISO(), payment.id);
    }
    const old = getInvoiceByNumber(db, plan.existingInvoice.number);
    if (old.invoice.paid_cents < old.invoice.total_cents) {
      throw new Error(
        `Existing invoice ${old.invoice.number} is not fully paid after confirming pending receipts. Resolve it manually.`,
      );
    }
    if (old.invoice.credited_cents > 0) {
      throw new Error(
        `Existing invoice ${old.invoice.number} already has credit notes. Resolve it manually.`,
      );
    }
    const creditNote = issueCreditNote(db, {
      invoiceNumber: old.invoice.number,
      amountCents: old.invoice.total_cents,
      issueDate: input.issueDate,
      reason: `Replaced by quote version ${input.quoteNumber}`,
      applyImmediately: false,
      actorUserId: input.actorUserId,
    });
    creditNoteNumber = creditNote.creditNote.number;
  }

  const invoice = issueInvoice(db, {
    quoteNumber: input.quoteNumber,
    issueDate: input.issueDate,
    dueDate: input.dueDate,
    allowSuperseded: true,
    actorUserId: input.actorUserId,
  });

  if (creditNoteNumber) {
    applyCreditNote(db, {
      creditNoteNumber,
      invoiceNumber: invoice.invoice.number,
      actorUserId: input.actorUserId,
    });
  }

  auditCompany(db, {
    actorUserId: input.actorUserId,
    action: 'invoice.version-issue',
    entityType: 'invoice',
    entityId: invoice.invoice.id,
    after: {
      quote_number: input.quoteNumber,
      invoice_number: invoice.invoice.number,
      action: plan.action,
      voided_invoice: voidedInvoiceNumber ?? null,
      credit_note: creditNoteNumber ?? null,
      confirmed_payment_ids: confirmedPaymentIds,
    },
  });

  return {
    plan,
    invoice,
    creditNoteNumber,
    voidedInvoiceNumber,
    confirmedPaymentIds,
  };
}
