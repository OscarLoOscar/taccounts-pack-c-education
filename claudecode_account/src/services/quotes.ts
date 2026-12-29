import type { Db } from '../db/connection.ts';
import { withTransaction } from '../db/connection.ts';
import { assertISODate, nowISO } from '../lib/dates.ts';
import { newId } from '../lib/ids.ts';
import { getAccountByCode } from './accounts.ts';
import { auditCompany } from './audit.ts';
import { quoteNumber as formatQuoteNumber } from './numbering.ts';
import { getCompanyNo } from './company-profile.ts';
import { resolveParty, type PartyRow } from './parties.ts';

export type QuoteItemInput = {
  description: string;
  qty: number;
  unitPriceCents: number;
  accountCode?: string;
};

export type QuoteCaseRow = {
  id: string;
  party_id: string;
  case_date: string;
  case_seq: number;
  status: 'open' | 'accepted' | 'cancelled';
  accepted_quote_id: string | null;
  accepted_number: string | null;
  created_at: string;
};

export type QuotationRow = {
  id: string;
  case_id: string;
  version: number;
  number: string;
  status: 'draft' | 'sent' | 'accepted' | 'rejected' | 'superseded';
  issue_date: string;
  valid_until: string | null;
  currency: string;
  subtotal_cents: number;
  discount_cents: number;
  total_cents: number;
  notes: string | null;
  pdf_path: string | null;
  html_path: string | null;
  data_hash: string | null;
  accepted_at: string | null;
  created_at: string;
};

export type QuoteItemRow = {
  id: string;
  quotation_id: string;
  line_no: number;
  description: string;
  qty: number;
  unit_price_cents: number;
  amount_cents: number;
  account_id: string | null;
  account_code: string | null;
};

export type QuoteDetail = {
  quotation: QuotationRow;
  quoteCase: QuoteCaseRow;
  party: PartyRow;
  items: QuoteItemRow[];
};

type ComputedItem = QuoteItemInput & {
  amountCents: number;
  accountId: string | null;
};

function validateItems(items: QuoteItemInput[]): ComputedItem[] {
  if (!items.length) {
    throw new Error('A quotation needs at least one line item.');
  }
  return items.map((item, index) => {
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
    const amountCents = Math.round(item.qty * item.unitPriceCents);
    if (!Number.isSafeInteger(amountCents) || amountCents < 0) {
      throw new Error(`Line ${index + 1}: amount is invalid.`);
    }
    return { ...item, description, amountCents, accountId: null };
  });
}

function computeTotals(
  items: ComputedItem[],
  discountCents: number,
): { subtotalCents: number; discountCents: number; totalCents: number } {
  if (!Number.isSafeInteger(discountCents) || discountCents < 0) {
    throw new Error('Discount must be a non-negative integer number of cents.');
  }
  const subtotalCents = items.reduce(
    (total, item) => total + item.amountCents,
    0,
  );
  if (discountCents > subtotalCents) {
    throw new Error('Discount cannot be greater than the subtotal.');
  }
  const totalCents = subtotalCents - discountCents;
  if (totalCents <= 0) {
    throw new Error('Quotation total must be greater than zero.');
  }
  return { subtotalCents, discountCents, totalCents };
}

function insertVersion(
  db: Db,
  input: {
    caseId: string;
    caseDate: string;
    caseSeq: number;
    version: number;
    partyNo: string;
    items: QuoteItemInput[];
    discountCents: number;
    notes?: string | null;
    validUntil?: string | null;
    actorUserId?: string | null;
  },
): QuotationRow {
  const computed = validateItems(input.items).map((item) => {
    const accountId = item.accountCode
      ? getAccountByCode(db, item.accountCode).id
      : null;
    return { ...item, accountId };
  });
  const totals = computeTotals(computed, input.discountCents);
  const number = formatQuoteNumber(
    input.partyNo,
    input.caseDate,
    input.caseSeq,
    input.version,
  );
  const id = newId('quo');

  db.prepare(
    `INSERT INTO quotations
       (id, case_id, version, number, status, issue_date, valid_until,
        currency, subtotal_cents, discount_cents, total_cents, notes,
        created_at)
     VALUES (?, ?, ?, ?, 'draft', ?, ?, 'HKD', ?, ?, ?, ?, ?)`,
  ).run(
    id,
    input.caseId,
    input.version,
    number,
    input.caseDate,
    input.validUntil ?? null,
    totals.subtotalCents,
    totals.discountCents,
    totals.totalCents,
    input.notes ?? null,
    nowISO(),
  );

  const insertItem = db.prepare(
    `INSERT INTO quote_items
       (id, quotation_id, line_no, description, qty, unit_price_cents,
        amount_cents, account_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  computed.forEach((item, index) => {
    insertItem.run(
      newId('qit'),
      id,
      index + 1,
      item.description,
      item.qty,
      item.unitPriceCents,
      item.amountCents,
      item.accountId,
    );
  });

  auditCompany(db, {
    actorUserId: input.actorUserId,
    action: 'quote.create-version',
    entityType: 'quotation',
    entityId: id,
    after: {
      number,
      version: input.version,
      total_cents: totals.totalCents,
    },
  });

  return db
    .prepare('SELECT * FROM quotations WHERE id = ?')
    .get(id) as QuotationRow;
}

export function createQuote(
  db: Db,
  input: {
    partyName: string;
    caseDate: string;
    items: QuoteItemInput[];
    discountCents?: number;
    notes?: string;
    validUntil?: string;
    actorUserId?: string | null;
  },
): QuoteDetail {
  return withTransaction(db, () => {
    const caseDate = assertISODate(input.caseDate);
    if (input.validUntil) {
      assertISODate(input.validUntil);
    }
    const party = resolveParty(db, input.partyName, 'customer');

    const previous = db
      .prepare(
        'SELECT COALESCE(MAX(case_seq), 0) AS max_seq FROM quote_cases WHERE case_date = ?',
      )
      .get(caseDate) as { max_seq: number };
    const caseSeq = previous.max_seq + 1;
    if (caseSeq > 99) {
      throw new Error('Maximum 99 quote cases per company per day.');
    }

    const caseId = newId('qc');
    db.prepare(
      `INSERT INTO quote_cases
         (id, party_id, case_date, case_seq, status, created_at)
       VALUES (?, ?, ?, ?, 'open', ?)`,
    ).run(caseId, party.id, caseDate, caseSeq, nowISO());

    const quotation = insertVersion(db, {
      caseId,
      caseDate,
      caseSeq,
      version: 1,
      partyNo: party.party_no ?? getCompanyNo(db),
      items: input.items,
      discountCents: input.discountCents ?? 0,
      notes: input.notes,
      validUntil: input.validUntil,
      actorUserId: input.actorUserId,
    });

    auditCompany(db, {
      actorUserId: input.actorUserId,
      action: 'quote.create-case',
      entityType: 'quote_case',
      entityId: caseId,
      after: { case_date: caseDate, case_seq: caseSeq, number: quotation.number },
    });

    return getQuoteByNumber(db, quotation.number);
  });
}

export function reviseQuote(
  db: Db,
  input: {
    quoteNumber: string;
    items?: QuoteItemInput[];
    discountCents?: number;
    notes?: string | null;
    validUntil?: string | null;
    actorUserId?: string | null;
  },
): QuoteDetail {
  return withTransaction(db, () => {
    const current = getQuoteByNumber(db, input.quoteNumber);
    if (current.quoteCase.status !== 'open') {
      throw new Error('Only open quote cases can be revised.');
    }

    db.prepare(
      `UPDATE quotations SET status = 'superseded'
       WHERE case_id = ? AND status <> 'superseded'`,
    ).run(current.quoteCase.id);

    const items =
      input.items ??
      current.items.map((item) => ({
        description: item.description,
        qty: item.qty,
        unitPriceCents: item.unit_price_cents,
        accountCode: item.account_code ?? undefined,
      }));

    const version = current.quotation.version + 1;
    if (version > 99) {
      throw new Error('Maximum 99 versions per quote case.');
    }

    const quotation = insertVersion(db, {
      caseId: current.quoteCase.id,
      caseDate: current.quoteCase.case_date,
      caseSeq: current.quoteCase.case_seq,
      version,
      partyNo: current.party.party_no ?? getCompanyNo(db),
      items,
      discountCents:
        input.discountCents ?? current.quotation.discount_cents,
      notes: input.notes ?? current.quotation.notes,
      validUntil: input.validUntil ?? current.quotation.valid_until,
      actorUserId: input.actorUserId,
    });

    auditCompany(db, {
      actorUserId: input.actorUserId,
      action: 'quote.revise',
      entityType: 'quotation',
      entityId: quotation.id,
      before: { number: current.quotation.number },
      after: { number: quotation.number, version },
    });

    return getQuoteByNumber(db, quotation.number);
  });
}

export function sendQuote(
  db: Db,
  input: { quoteNumber: string; actorUserId?: string | null },
): QuoteDetail {
  return withTransaction(db, () => {
    const detail = getQuoteByNumber(db, input.quoteNumber);
    if (detail.quotation.status === 'sent') {
      return detail;
    }
    if (detail.quotation.status !== 'draft') {
      throw new Error(
        `Only draft quotations can be sent (current: ${detail.quotation.status}).`,
      );
    }
    db.prepare('UPDATE quotations SET status = ? WHERE id = ?').run(
      'sent',
      detail.quotation.id,
    );
    auditCompany(db, {
      actorUserId: input.actorUserId,
      action: 'quote.send',
      entityType: 'quotation',
      entityId: detail.quotation.id,
      after: { number: detail.quotation.number },
    });
    return getQuoteByNumber(db, input.quoteNumber);
  });
}

export function acceptQuote(
  db: Db,
  input: { quoteNumber: string; actorUserId?: string | null },
): QuoteDetail {
  return withTransaction(db, () => {
    const detail = getQuoteByNumber(db, input.quoteNumber);
    if (detail.quoteCase.status === 'accepted') {
      if (detail.quoteCase.accepted_quote_id === detail.quotation.id) {
        return detail;
      }
      throw new Error(
        `This quote case is already accepted as ${detail.quoteCase.accepted_number}.`,
      );
    }
    if (detail.quoteCase.status !== 'open') {
      throw new Error('Only open quote cases can be accepted.');
    }
    if (
      detail.quotation.status !== 'draft' &&
      detail.quotation.status !== 'sent'
    ) {
      throw new Error(
        `Only draft or sent quotations can be accepted (current: ${detail.quotation.status}).`,
      );
    }

    db.prepare(
      `UPDATE quotations SET status = 'superseded'
       WHERE case_id = ? AND id <> ?`,
    ).run(detail.quoteCase.id, detail.quotation.id);

    db.prepare(
      `UPDATE quotations SET status = 'accepted', accepted_at = ?
       WHERE id = ?`,
    ).run(nowISO(), detail.quotation.id);

    db.prepare(
      `UPDATE quote_cases
       SET status = 'accepted', accepted_quote_id = ?, accepted_number = ?
       WHERE id = ?`,
    ).run(
      detail.quotation.id,
      detail.quotation.number,
      detail.quoteCase.id,
    );

    auditCompany(db, {
      actorUserId: input.actorUserId,
      action: 'quote.accept',
      entityType: 'quote_case',
      entityId: detail.quoteCase.id,
      after: { accepted_number: detail.quotation.number },
    });

    return getQuoteByNumber(db, input.quoteNumber);
  });
}

export function getQuoteByNumber(db: Db, number: string): QuoteDetail {
  const row = db
    .prepare(
      `SELECT q.*, qc.party_id, qc.case_date, qc.case_seq,
              qc.status AS case_status, qc.accepted_quote_id,
              qc.accepted_number, qc.created_at AS case_created_at
       FROM quotations q
       JOIN quote_cases qc ON qc.id = q.case_id
       WHERE q.number = ?`,
    )
    .get(number) as
    | (QuotationRow & {
        party_id: string;
        case_date: string;
        case_seq: number;
        case_status: QuoteCaseRow['status'];
        accepted_quote_id: string | null;
        accepted_number: string | null;
        case_created_at: string;
      })
    | undefined;

  if (!row) {
    throw new Error(`Quotation not found: ${number}`);
  }

  const party = db
    .prepare('SELECT * FROM parties WHERE id = ?')
    .get(row.party_id) as PartyRow | undefined;
  if (!party) {
    throw new Error(`Party not found for quote ${number}.`);
  }

  const items = db
    .prepare(
      `SELECT qi.*, a.code AS account_code
       FROM quote_items qi
       LEFT JOIN accounts a ON a.id = qi.account_id
       WHERE qi.quotation_id = ?
       ORDER BY qi.line_no`,
    )
    .all(row.id) as QuoteItemRow[];

  const quotation: QuotationRow = {
    id: row.id,
    case_id: row.case_id,
    version: row.version,
    number: row.number,
    status: row.status,
    issue_date: row.issue_date,
    valid_until: row.valid_until,
    currency: row.currency,
    subtotal_cents: row.subtotal_cents,
    discount_cents: row.discount_cents,
    total_cents: row.total_cents,
    notes: row.notes,
    pdf_path: row.pdf_path,
    html_path: row.html_path,
    data_hash: row.data_hash,
    accepted_at: row.accepted_at,
    created_at: row.created_at,
  };

  const quoteCase: QuoteCaseRow = {
    id: row.case_id,
    party_id: row.party_id,
    case_date: row.case_date,
    case_seq: row.case_seq,
    status: row.case_status,
    accepted_quote_id: row.accepted_quote_id,
    accepted_number: row.accepted_number,
    created_at: row.case_created_at,
  };

  return { quotation, quoteCase, party, items };
}

export type QuoteListRow = {
  number: string;
  version: number;
  status: string;
  issue_date: string;
  total_cents: number;
  currency: string;
  case_date: string;
  case_seq: number;
  case_status: string;
  party_name: string;
};

export function listQuotes(db: Db): QuoteListRow[] {
  return db
    .prepare(
      `SELECT q.number, q.version, q.status, q.issue_date, q.total_cents,
              q.currency, qc.case_date, qc.case_seq,
              qc.status AS case_status, p.name AS party_name
       FROM quotations q
       JOIN quote_cases qc ON qc.id = q.case_id
       JOIN parties p ON p.id = qc.party_id
       ORDER BY qc.case_date DESC, qc.case_seq DESC, q.version DESC`,
    )
    .all() as QuoteListRow[];
}
