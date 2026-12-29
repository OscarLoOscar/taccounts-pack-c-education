import type { Db } from '../db/connection.ts';
import { withTransaction } from '../db/connection.ts';
import { assertISODate, nowISO, todayISO } from '../lib/dates.ts';
import { newId } from '../lib/ids.ts';
import { getAccountByCode } from './accounts.ts';
import { auditCompany } from './audit.ts';
import {
  getInvoiceByNumber,
  type InvoiceDetail,
} from './invoices.ts';
import {
  getJournalEntry,
  insertJournalEntry,
  type JournalEntryDetail,
} from './journal.ts';
import { nextDailyNumber } from './numbering.ts';
import type { PartyRow } from './parties.ts';

export type CreditNoteRow = {
  id: string;
  party_id: string;
  invoice_id: string;
  number: string;
  issue_date: string;
  reason: string | null;
  currency: string;
  subtotal_cents: number;
  total_cents: number;
  status: 'issued' | 'void';
  applied_cents: number;
  void_reason: string | null;
  voided_at: string | null;
  voided_by: string | null;
  pdf_path: string | null;
  data_hash: string | null;
  created_at: string;
};

export type CreditNoteApplicationRow = {
  id: string;
  credit_note_id: string;
  invoice_id: string;
  invoice_number: string;
  amount_cents: number;
  applied_at: string;
  created_at: string;
  reversed_at: string | null;
  reversed_by: string | null;
};

export type CreditNoteItemRow = {
  id: string;
  credit_note_id: string;
  line_no: number;
  description: string;
  qty: number;
  unit_price_cents: number;
  amount_cents: number;
  account_id: string;
  account_code: string;
};

export type CreditNoteDetail = {
  creditNote: CreditNoteRow;
  party: PartyRow;
  invoiceNumber: string;
  items: CreditNoteItemRow[];
  applications: CreditNoteApplicationRow[];
  journal: JournalEntryDetail | null;
};

function allocate(
  weights: number[],
  totalCents: number,
): number[] {
  const weightTotal = weights.reduce((sum, value) => sum + value, 0);
  if (weightTotal <= 0) {
    throw new Error('Cannot allocate a credit note with zero invoice items.');
  }
  let allocated = 0;
  return weights.map((weight, index) => {
    const share =
      index === weights.length - 1
        ? totalCents - allocated
        : Math.floor((totalCents * weight) / weightTotal);
    allocated += share;
    return share;
  });
}

export function issueCreditNote(
  db: Db,
  input: {
    invoiceNumber: string;
    amountCents?: number;
    issueDate?: string;
    reason?: string;
    applyImmediately?: boolean;
    actorUserId?: string | null;
  },
): CreditNoteDetail {
  return withTransaction(db, () => {
    const invoice: InvoiceDetail = getInvoiceByNumber(
      db,
      input.invoiceNumber,
    );
    if (invoice.invoice.status === 'void') {
      throw new Error('Cannot credit a void invoice.');
    }

    const issued = db
      .prepare(
        `SELECT COALESCE(SUM(total_cents), 0) AS total
         FROM credit_notes
         WHERE invoice_id = ? AND status = 'issued'`,
      )
      .get(invoice.invoice.id) as { total: number };
    const available = invoice.invoice.total_cents - issued.total;
    if (available <= 0) {
      throw new Error('Invoice is already fully credited.');
    }

    const amountCents = input.amountCents ?? available;
    if (
      !Number.isSafeInteger(amountCents) ||
      amountCents <= 0 ||
      amountCents > available
    ) {
      throw new Error(
        `Credit amount must be between 1 and ${available} cents.`,
      );
    }

    const issueDate = assertISODate(input.issueDate ?? todayISO());
    const number = nextDailyNumber(db, 'CN', issueDate);
    const creditNoteId = newId('cn');
    const appliedCents =
      input.applyImmediately === false ? 0 : amountCents;

    db.prepare(
      `INSERT INTO credit_notes
         (id, party_id, invoice_id, number, issue_date, reason, currency,
          subtotal_cents, total_cents, applied_cents, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 'HKD', ?, ?, ?, 'issued', ?)`,
    ).run(
      creditNoteId,
      invoice.party.id,
      invoice.invoice.id,
      number,
      issueDate,
      input.reason?.trim() || null,
      amountCents,
      amountCents,
      appliedCents,
      new Date().toISOString(),
    );

    const shares = allocate(
      invoice.items.map((item) => item.amount_cents),
      amountCents,
    );

    const insertItem = db.prepare(
      `INSERT INTO credit_note_items
         (id, credit_note_id, line_no, description, qty, unit_price_cents,
          amount_cents, account_id)
       VALUES (?, ?, ?, ?, 1, ?, ?, ?)`,
    );

    const journalLines: Array<{
      accountCode: string;
      description: string;
      debitCents: number;
    }> = [];

    let lineNo = 0;
    invoice.items.forEach((item, index) => {
      const share = shares[index] ?? 0;
      if (share <= 0) {
        return;
      }
      const account = getAccountByCode(
        db,
        item.account_code ?? '4000',
      );
      lineNo += 1;
      insertItem.run(
        newId('cni'),
        creditNoteId,
        lineNo,
        `Credit: ${item.description}`,
        share,
        share,
        account.id,
      );
      journalLines.push({
        accountCode: account.code,
        description: `Credit note ${number}: ${item.description}`,
        debitCents: share,
      });
    });

    const journal = insertJournalEntry(db, {
      entryDate: issueDate,
      memo: `Credit note ${number} — ${invoice.party.name}`,
      sourceType: 'credit_note',
      sourceId: creditNoteId,
      actorUserId: input.actorUserId,
      lines: [
        ...journalLines,
        {
          accountCode: '1100',
          partyId: invoice.party.id,
          description: `Credit note ${number}`,
          creditCents: amountCents,
        },
      ],
    });

    if (appliedCents > 0) {
      db.prepare(
        'UPDATE invoices SET credited_cents = credited_cents + ? WHERE id = ?',
      ).run(appliedCents, invoice.invoice.id);
      db.prepare(
        `INSERT INTO credit_note_applications
           (id, credit_note_id, invoice_id, amount_cents, applied_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      ).run(
        newId('cna'),
        creditNoteId,
        invoice.invoice.id,
        appliedCents,
        nowISO(),
        nowISO(),
      );
    }

    auditCompany(db, {
      actorUserId: input.actorUserId,
      action: 'credit_note.issue',
      entityType: 'credit_note',
      entityId: creditNoteId,
      after: {
        number,
        invoice: invoice.invoice.number,
        amount_cents: amountCents,
        applied_cents: appliedCents,
        unapplied_cents: amountCents - appliedCents,
        journal_entry: journal.entry_no,
      },
    });

    return getCreditNote(db, number);
  });
}

export function getCreditNote(
  db: Db,
  number: string,
): CreditNoteDetail {
  const creditNote = db
    .prepare('SELECT * FROM credit_notes WHERE number = ?')
    .get(number) as CreditNoteRow | undefined;
  if (!creditNote) {
    throw new Error(`Credit note not found: ${number}`);
  }

  const party = db
    .prepare('SELECT * FROM parties WHERE id = ?')
    .get(creditNote.party_id) as PartyRow | undefined;
  if (!party) {
    throw new Error(`Party not found for credit note ${number}.`);
  }

  const invoice = db
    .prepare('SELECT number FROM invoices WHERE id = ?')
    .get(creditNote.invoice_id) as { number: string } | undefined;
  if (!invoice) {
    throw new Error(`Invoice not found for credit note ${number}.`);
  }

  const items = db
    .prepare(
      `SELECT cni.*, a.code AS account_code
       FROM credit_note_items cni
       JOIN accounts a ON a.id = cni.account_id
       WHERE cni.credit_note_id = ?
       ORDER BY cni.line_no`,
    )
    .all(creditNote.id) as CreditNoteItemRow[];

  const journalRow = db
    .prepare(
      `SELECT id FROM journal_entries
       WHERE source_type = 'credit_note' AND source_id = ?
       ORDER BY created_at DESC LIMIT 1`,
    )
    .get(creditNote.id) as { id: string } | undefined;

  const applications = db
    .prepare(
      `SELECT cna.*, i.number AS invoice_number
       FROM credit_note_applications cna
       JOIN invoices i ON i.id = cna.invoice_id
       WHERE cna.credit_note_id = ?
       ORDER BY cna.applied_at, cna.created_at`,
    )
    .all(creditNote.id) as CreditNoteApplicationRow[];

  return {
    creditNote,
    party,
    invoiceNumber: invoice.number,
    items,
    applications,
    journal: journalRow ? getJournalEntry(db, journalRow.id) : null,
  };
}

export function voidCreditNote(
  db: Db,
  input: {
    number: string;
    reason: string;
    voidDate?: string;
    actorUserId?: string | null;
  },
): CreditNoteDetail & { voidJournal: JournalEntryDetail } {
  return withTransaction(db, () => {
    const detail = getCreditNote(db, input.number);
    const creditNote = detail.creditNote;
    if (creditNote.status === 'void') {
      throw new Error(`Credit note ${creditNote.number} is already void.`);
    }
    if (creditNote.applied_cents > 0) {
      throw new Error(
        `Credit note ${creditNote.number} has ${creditNote.applied_cents} cents applied. Unapply it before voiding.`,
      );
    }
    const reason = input.reason?.trim();
    if (!reason) {
      throw new Error('A void reason is required.');
    }
    const voidDate = assertISODate(input.voidDate ?? todayISO());

    const journal = insertJournalEntry(db, {
      entryDate: voidDate,
      memo: `Void credit note ${creditNote.number} — ${detail.party.name}`,
      sourceType: 'credit_note_void',
      sourceId: creditNote.id,
      actorUserId: input.actorUserId,
      lines: [
        ...detail.items.map((item) => ({
          accountCode: item.account_code,
          description: `Void credit note ${creditNote.number}: ${item.description}`,
          creditCents: item.amount_cents,
        })),
        {
          accountCode: '1100',
          partyId: detail.party.id,
          description: `Void credit note ${creditNote.number}`,
          debitCents: creditNote.total_cents,
        },
      ],
    });

    db.prepare(
      `UPDATE credit_notes
       SET status = 'void', void_reason = ?, voided_at = ?, voided_by = ?
       WHERE id = ?`,
    ).run(reason, nowISO(), input.actorUserId ?? null, creditNote.id);

    auditCompany(db, {
      actorUserId: input.actorUserId,
      action: 'credit_note.void',
      entityType: 'credit_note',
      entityId: creditNote.id,
      after: {
        number: creditNote.number,
        reason,
        journal_entry: journal.entry_no,
      },
    });

    return {
      ...getCreditNote(db, creditNote.number),
      voidJournal: journal,
    };
  });
}

export function applyCreditNote(
  db: Db,
  input: {
    creditNoteNumber: string;
    invoiceNumber: string;
    amountCents?: number;
    actorUserId?: string | null;
  },
): CreditNoteDetail {
  return withTransaction(db, () => {
    const detail = getCreditNote(db, input.creditNoteNumber);
    const creditNote = detail.creditNote;
    if (creditNote.status !== 'issued') {
      throw new Error(
        `Credit note ${creditNote.number} is ${creditNote.status}; only issued credit notes can be applied.`,
      );
    }

    const invoice = getInvoiceByNumber(db, input.invoiceNumber);
    if (invoice.invoice.status === 'void') {
      throw new Error(`Invoice ${invoice.invoice.number} is void.`);
    }
    if (invoice.invoice.status === 'paid') {
      throw new Error(`Invoice ${invoice.invoice.number} is already paid.`);
    }
    if (invoice.party.id !== detail.party.id) {
      throw new Error(
        `Credit note ${creditNote.number} and invoice ${invoice.invoice.number} belong to different parties.`,
      );
    }

    const unappliedCents =
      creditNote.total_cents - creditNote.applied_cents;
    if (unappliedCents <= 0) {
      throw new Error(
        `Credit note ${creditNote.number} has no unapplied balance.`,
      );
    }
    const invoiceBalanceCents =
      invoice.invoice.total_cents -
      invoice.invoice.paid_cents -
      invoice.invoice.credited_cents;
    if (invoiceBalanceCents <= 0) {
      throw new Error(
        `Invoice ${invoice.invoice.number} has no open balance.`,
      );
    }

    const amountCents =
      input.amountCents ??
      Math.min(unappliedCents, invoiceBalanceCents);
    if (
      !Number.isSafeInteger(amountCents) ||
      amountCents <= 0 ||
      amountCents > unappliedCents ||
      amountCents > invoiceBalanceCents
    ) {
      throw new Error(
        `Application amount must be between 1 and ${Math.min(unappliedCents, invoiceBalanceCents)} cents.`,
      );
    }

    const applicationId = newId('cna');
    db.prepare(
      `INSERT INTO credit_note_applications
         (id, credit_note_id, invoice_id, amount_cents, applied_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    ).run(
      applicationId,
      creditNote.id,
      invoice.invoice.id,
      amountCents,
      nowISO(),
      nowISO(),
    );
    db.prepare(
      'UPDATE credit_notes SET applied_cents = applied_cents + ? WHERE id = ?',
    ).run(amountCents, creditNote.id);
    db.prepare(
      'UPDATE invoices SET credited_cents = credited_cents + ? WHERE id = ?',
    ).run(amountCents, invoice.invoice.id);

    auditCompany(db, {
      actorUserId: input.actorUserId,
      action: 'credit_note.apply',
      entityType: 'credit_note',
      entityId: creditNote.id,
      after: {
        number: creditNote.number,
        invoice: invoice.invoice.number,
        amount_cents: amountCents,
        application_id: applicationId,
      },
    });

    return getCreditNote(db, creditNote.number);
  });
}

export function unapplyCreditNote(
  db: Db,
  input: {
    creditNoteNumber: string;
    applicationId?: string;
    invoiceNumber?: string;
    actorUserId?: string | null;
  },
): CreditNoteDetail {
  return withTransaction(db, () => {
    const detail = getCreditNote(db, input.creditNoteNumber);
    const creditNote = detail.creditNote;
    if (creditNote.status !== 'issued') {
      throw new Error(
        `Credit note ${creditNote.number} is ${creditNote.status}; only issued credit notes can be unapplied.`,
      );
    }

    const active = detail.applications.filter(
      (application) => !application.reversed_at,
    );
    let selected: CreditNoteApplicationRow[] = [];
    if (input.applicationId) {
      const application = active.find(
        (item) => item.id === input.applicationId,
      );
      if (!application) {
        throw new Error(
          `Active application not found: ${input.applicationId}`,
        );
      }
      selected = [application];
    } else if (input.invoiceNumber) {
      selected = active.filter(
        (application) =>
          application.invoice_number === input.invoiceNumber,
      );
      if (!selected.length) {
        throw new Error(
          `No active application for invoice ${input.invoiceNumber}.`,
        );
      }
    } else {
      throw new Error('Provide an application id or an invoice number.');
    }

    for (const application of selected) {
      const invoice = getInvoiceByNumber(
        db,
        application.invoice_number,
      );
      if (
        invoice.invoice.status === 'paid' ||
        invoice.invoice.status === 'void'
      ) {
        throw new Error(
          `Invoice ${application.invoice_number} is ${invoice.invoice.status}; cannot unapply.`,
        );
      }
      if (invoice.invoice.credited_cents < application.amount_cents) {
        throw new Error(
          `Invoice ${application.invoice_number} credited amount is lower than the application.`,
        );
      }
    }

    const reversedAt = nowISO();
    let totalCents = 0;
    for (const application of selected) {
      db.prepare(
        `UPDATE credit_note_applications
         SET reversed_at = ?, reversed_by = ?
         WHERE id = ? AND reversed_at IS NULL`,
      ).run(reversedAt, input.actorUserId ?? null, application.id);
      db.prepare(
        'UPDATE credit_notes SET applied_cents = applied_cents - ? WHERE id = ?',
      ).run(application.amount_cents, creditNote.id);
      db.prepare(
        'UPDATE invoices SET credited_cents = credited_cents - ? WHERE id = ?',
      ).run(application.amount_cents, application.invoice_id);
      totalCents += application.amount_cents;
    }

    auditCompany(db, {
      actorUserId: input.actorUserId,
      action: 'credit_note.unapply',
      entityType: 'credit_note',
      entityId: creditNote.id,
      after: {
        number: creditNote.number,
        amount_cents: totalCents,
        applications: selected.map((application) => application.id),
      },
    });

    return getCreditNote(db, creditNote.number);
  });
}

export function listCreditNotes(db: Db): Array<
  CreditNoteRow & { party_name: string; invoice_number: string }
> {
  return db
    .prepare(
      `SELECT cn.*, p.name AS party_name, i.number AS invoice_number
       FROM credit_notes cn
       JOIN parties p ON p.id = cn.party_id
       JOIN invoices i ON i.id = cn.invoice_id
       ORDER BY cn.issue_date DESC, cn.number DESC`,
    )
    .all() as Array<
    CreditNoteRow & { party_name: string; invoice_number: string }
  >;
}
