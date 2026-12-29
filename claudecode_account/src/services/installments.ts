import type { Db } from '../db/connection.ts';
import { withTransaction } from '../db/connection.ts';
import { assertISODate, nowISO } from '../lib/dates.ts';
import { newId } from '../lib/ids.ts';
import { auditCompany } from './audit.ts';
import { getQuoteByNumber } from './quotes.ts';

export type InstallmentItem = {
  seq: number;
  dueDate: string;
  amountCents: number;
};

export type InstallmentPlan = {
  quotationId: string;
  quoteNumber: string;
  count: number;
  firstDueDate: string | null;
  intervalMonths: number;
  totalCents: number;
  items: InstallmentItem[];
  createdAt: string;
  updatedAt: string;
};

/**
 * Add months in UTC (clamps day-of-month, e.g. Jan 31 + 1 month = Feb 28).
 */
export function addMonths(date: string, months: number): string {
  assertISODate(date);
  if (!Number.isInteger(months)) {
    throw new Error('months must be an integer.');
  }
  const [y = 1970, m = 1, d = 1] = date.split('-').map(Number);
  const target = new Date(Date.UTC(y, m - 1 + months, 1));
  const lastDay = new Date(
    Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0),
  ).getUTCDate();
  const out = new Date(
    Date.UTC(
      target.getUTCFullYear(),
      target.getUTCMonth(),
      Math.min(d, lastDay),
    ),
  );
  return out.toISOString().slice(0, 10);
}

/**
 * Split total cents into `count` installments. Earlier installments get the
 * floored amount; the last absorbs the rounding remainder.
 */
export function splitInstallments(
  totalCents: number,
  count: number,
): number[] {
  if (!Number.isInteger(count) || count < 1 || count > 120) {
    throw new Error('Installment count must be an integer between 1 and 120.');
  }
  if (!Number.isSafeInteger(totalCents) || totalCents <= 0) {
    throw new Error('Quote total must be greater than zero.');
  }
  if (totalCents < count) {
    throw new Error('Quote total is too small for this many installments.');
  }
  const base = Math.floor(totalCents / count);
  return Array.from({ length: count }, (_, i) =>
    i === count - 1 ? totalCents - base * (count - 1) : base,
  );
}

type PlanRow = {
  id: string;
  quotation_id: string;
  count: number;
  first_due_date: string | null;
  interval_months: number;
  created_at: string;
  updated_at: string;
};

type PlanItemRow = {
  seq: number;
  due_date: string;
  amount_cents: number;
};

function readPlan(db: Db, quotationId: string): InstallmentPlan | null {
  const plan = db
    .prepare('SELECT * FROM installment_plans WHERE quotation_id = ?')
    .get(quotationId) as PlanRow | undefined;
  if (!plan) return null;
  const quotation = db
    .prepare(
      'SELECT number, total_cents FROM quotations WHERE id = ?',
    )
    .get(quotationId) as
    | { number: string; total_cents: number }
    | undefined;
  const items = db
    .prepare(
      `SELECT seq, due_date, amount_cents
       FROM installment_items
       WHERE plan_id = ?
       ORDER BY seq`,
    )
    .all(plan.id) as PlanItemRow[];
  return {
    quotationId,
    quoteNumber: quotation?.number ?? '',
    count: plan.count,
    firstDueDate: plan.first_due_date,
    intervalMonths: plan.interval_months,
    totalCents: quotation?.total_cents ?? 0,
    items: items.map((item) => ({
      seq: item.seq,
      dueDate: item.due_date,
      amountCents: item.amount_cents,
    })),
    createdAt: plan.created_at,
    updatedAt: plan.updated_at,
  };
}

export function getInstallmentPlan(
  db: Db,
  quoteNumber: string,
): InstallmentPlan | null {
  const quote = db
    .prepare('SELECT id FROM quotations WHERE number = ?')
    .get(quoteNumber) as { id: string } | undefined;
  if (!quote) return null;
  return readPlan(db, quote.id);
}

export function getInstallmentPlanByQuotationId(
  db: Db,
  quotationId: string,
): InstallmentPlan | null {
  return readPlan(db, quotationId);
}

export function setInstallmentPlan(
  db: Db,
  input: {
    quoteNumber: string;
    count: number;
    firstDueDate?: string | null;
    intervalMonths?: number;
    amountsCents?: number[];
    actorUserId?: string | null;
  },
): InstallmentPlan {
  const count = input.count;
  if (!Number.isInteger(count) || count < 1 || count > 120) {
    throw new Error('Installment count must be an integer between 1 and 120.');
  }
  const intervalMonths = input.intervalMonths ?? 1;
  if (
    !Number.isInteger(intervalMonths) ||
    intervalMonths < 1 ||
    intervalMonths > 12
  ) {
    throw new Error('Interval months must be an integer between 1 and 12.');
  }

  return withTransaction(db, () => {
    const detail = getQuoteByNumber(db, input.quoteNumber);
    const quote = detail.quotation;
    if (
      quote.status === 'superseded' ||
      quote.status === 'rejected'
    ) {
      throw new Error(
        `Quotation ${quote.number} is ${quote.status}; only active quotations can have installment plans.`,
      );
    }
    const firstDueDate = assertISODate(
      input.firstDueDate ?? quote.issue_date,
    );

    let amounts: number[];
    if (input.amountsCents && input.amountsCents.length > 0) {
      if (input.amountsCents.length !== count) {
        throw new Error('Installment amounts must match the installment count.');
      }
      amounts = input.amountsCents.map((amount, index) => {
        if (!Number.isSafeInteger(amount) || amount <= 0) {
          throw new Error(
            `Installment ${index + 1}: amount must be a positive integer number of cents.`,
          );
        }
        return amount;
      });
      const sum = amounts.reduce((s, amount) => s + amount, 0);
      if (sum !== quote.total_cents) {
        throw new Error(
          `Installment amounts total ${sum} does not match quote total ${quote.total_cents}.`,
        );
      }
    } else {
      amounts = splitInstallments(quote.total_cents, count);
    }

    const existing = db
      .prepare('SELECT id FROM installment_plans WHERE quotation_id = ?')
      .get(quote.id) as { id: string } | undefined;
    if (existing) {
      db.prepare('DELETE FROM installment_plans WHERE id = ?').run(
        existing.id,
      );
    }

    const planId = newId('ipl');
    const now = nowISO();
    db.prepare(
      `INSERT INTO installment_plans
         (id, quotation_id, count, first_due_date, interval_months,
          created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(planId, quote.id, count, firstDueDate, intervalMonths, now, now);

    const insertItem = db.prepare(
      `INSERT INTO installment_items
         (id, plan_id, seq, due_date, amount_cents)
       VALUES (?, ?, ?, ?, ?)`,
    );
    amounts.forEach((amountCents, index) => {
      const dueDate = addMonths(firstDueDate, index * intervalMonths);
      insertItem.run(
        newId('ipi'),
        planId,
        index + 1,
        dueDate,
        amountCents,
      );
    });

    auditCompany(db, {
      actorUserId: input.actorUserId,
      action: 'quote.installment-set',
      entityType: 'quotation',
      entityId: quote.id,
      after: {
        quote_number: quote.number,
        count,
        first_due_date: firstDueDate,
        interval_months: intervalMonths,
        amounts_cents: amounts,
      },
    });

    const plan = readPlan(db, quote.id);
    if (!plan) {
      throw new Error('Failed to read installment plan after saving.');
    }
    return plan;
  });
}
