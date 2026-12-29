import type { BillItemInput } from '../services/bills.ts';
import type { JournalLineInput } from '../services/journal.ts';
import type {
  OpeningBalanceInput,
  OpeningItemInput,
} from '../services/opening.ts';
import type { PaymentAllocationInput } from '../services/payments.ts';
import type { QuoteItemInput } from '../services/quotes.ts';
import { parseHKDToCents } from './money.ts';

function parts(spec: string, expected: number[]): string[] {
  const values = spec.split('|').map((value) => value.trim());
  if (!expected.includes(values.length)) {
    throw new Error(
      `Invalid spec "${spec}" (expected ${expected.join(' or ')} pipe-separated parts).`,
    );
  }
  return values;
}

function positiveCents(value: string, label: string): number {
  const cents = parseHKDToCents(value);
  if (cents <= 0) {
    throw new Error(`${label} must be greater than zero.`);
  }
  return cents;
}

export function parseQuoteItemSpec(spec: string): QuoteItemInput {
  const values = parts(spec, [3, 4]);
  const [description = '', qtyRaw = '', priceRaw = '', accountCode] = values;
  if (!description) {
    throw new Error('Item description is required.');
  }
  const qty = Number(qtyRaw);
  if (!Number.isFinite(qty) || qty <= 0) {
    throw new Error(`Item qty must be greater than zero: ${qtyRaw}`);
  }
  return {
    description,
    qty,
    unitPriceCents: positiveCents(priceRaw, 'Unit price'),
    accountCode: accountCode || undefined,
  };
}

export function parseBillItemSpec(spec: string): BillItemInput {
  const values = parts(spec, [4]);
  const [description = '', qtyRaw = '', priceRaw = '', accountCode = ''] = values;
  if (!description) {
    throw new Error('Item description is required.');
  }
  if (!accountCode) {
    throw new Error('Supplier bill items require an account code.');
  }
  const qty = Number(qtyRaw);
  if (!Number.isFinite(qty) || qty <= 0) {
    throw new Error(`Item qty must be greater than zero: ${qtyRaw}`);
  }
  return {
    description,
    qty,
    unitPriceCents: positiveCents(priceRaw, 'Unit price'),
    accountCode,
  };
}

export function parseBalanceSpec(spec: string): OpeningBalanceInput {
  const [accountCode = '', sideRaw = '', amountRaw = ''] = parts(spec, [3]);
  const side = sideRaw.toLowerCase();
  if (side !== 'debit' && side !== 'credit') {
    throw new Error('Balance side must be debit or credit.');
  }
  return {
    accountCode,
    side,
    amountCents: positiveCents(amountRaw, 'Opening balance'),
  };
}

export function parseOpeningItemSpec(
  spec: string,
): OpeningItemInput {
  const values = parts(spec, [4, 5]);
  const [partyName = '', referenceNo = '', docDate = ''] = values;
  const hasDueDate = values.length === 5;
  const dueDate = hasDueDate ? values[3] : undefined;
  const amountRaw = hasDueDate ? values[4] : values[3];
  if (!partyName) {
    throw new Error('Opening item party is required.');
  }
  return {
    type: 'ar',
    partyName,
    referenceNo: referenceNo || undefined,
    docDate,
    dueDate,
    amountCents: positiveCents(amountRaw ?? '', 'Opening item'),
  };
}

export function parseAllocationSpec(spec: string): {
  number: string;
  amountCents: number;
} {
  const index = spec.lastIndexOf(':');
  if (index <= 0 || index === spec.length - 1) {
    throw new Error(
      `Invalid allocation "${spec}" (expected DOCUMENT:AMOUNT).`,
    );
  }
  const number = spec.slice(0, index).trim();
  const amountRaw = spec.slice(index + 1).trim();
  if (!number) {
    throw new Error('Allocation document number is required.');
  }
  return {
    number,
    amountCents: positiveCents(amountRaw, 'Allocation amount'),
  };
}

export function toPaymentAllocations(
  direction: 'in' | 'out',
  invoiceSpecs: string[],
  billSpecs: string[],
): PaymentAllocationInput[] {
  if (direction === 'in') {
    if (billSpecs.length) {
      throw new Error('Incoming payments cannot be allocated to supplier bills.');
    }
    return invoiceSpecs.map((spec) => {
      const parsed = parseAllocationSpec(spec);
      return {
        invoiceNumber: parsed.number,
        amountCents: parsed.amountCents,
      };
    });
  }
  if (invoiceSpecs.length) {
    throw new Error('Outgoing payments cannot be allocated to invoices.');
  }
  return billSpecs.map((spec) => {
    const parsed = parseAllocationSpec(spec);
    return {
      billNumber: parsed.number,
      amountCents: parsed.amountCents,
    };
  });
}

export function parseJournalLineSpec(spec: string): JournalLineInput {
  const [accountCode = '', sideRaw = '', amountRaw = ''] = parts(spec, [3]);
  const side = sideRaw.toLowerCase();
  const amountCents = positiveCents(amountRaw, 'Journal amount');
  if (side === 'debit' || side === 'dr') {
    return { accountCode, debitCents: amountCents };
  }
  if (side === 'credit' || side === 'cr') {
    return { accountCode, creditCents: amountCents };
  }
  throw new Error('Journal line side must be debit or credit.');
}
