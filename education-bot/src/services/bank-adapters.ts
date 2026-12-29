import fs from 'node:fs';
import path from 'node:path';
import { isValidISODate } from '../lib/dates.ts';
import { parseHKDToCents } from '../lib/money.ts';

export type BankCsvMapping = {
  name?: string;
  date: string[];
  description: string[];
  amount?: string[];
  debit?: string[];
  credit?: string[];
  reference?: string[];
};

export type BankAdapter = {
  name: string;
  label: string;
  mapping: BankCsvMapping;
};

export type BankRow = {
  txnDate: string;
  description: string;
  amountCents: number;
  reference: string | null;
};

const STANDARD_MAPPING: BankCsvMapping = {
  name: 'standard',
  date: ['date', 'txn_date', 'transaction_date'],
  description: ['description', 'details', 'narrative', 'memo'],
  amount: ['amount', 'amount_hkd', 'transaction_amount'],
  debit: ['debit', 'withdrawal', 'money_out'],
  credit: ['credit', 'deposit', 'money_in'],
  reference: ['reference', 'ref', 'reference_no'],
};

const HSBC_MAPPING: BankCsvMapping = {
  name: 'hsbc',
  date: [
    'transaction date',
    'date',
    'post date',
    'value date',
    'transaction_date',
  ],
  description: [
    'description',
    'details',
    'transaction details',
    'narrative',
  ],
  amount: ['amount', 'amount (hkd)', 'transaction amount'],
  debit: ['debit', 'withdrawal', 'debit amount'],
  credit: ['credit', 'deposit', 'credit amount'],
  reference: [
    'reference',
    'reference no',
    'ref',
    'cheque no',
    'cheque number',
  ],
};

const HANG_SENG_MAPPING: BankCsvMapping = {
  name: 'hang-seng',
  date: [
    'transaction date',
    'date',
    'value date',
    'post date',
    'transaction_date',
  ],
  description: [
    'description',
    'particulars',
    'details',
    'transaction details',
    'narrative',
  ],
  amount: ['amount', 'amount (hkd)', 'transaction amount'],
  debit: ['debit', 'withdrawal', 'debit amount'],
  credit: ['credit', 'deposit', 'credit amount'],
  reference: [
    'reference',
    'reference no',
    'ref',
    'cheque no',
    'cheque number',
  ],
};

export const BANK_ADAPTERS: BankAdapter[] = [
  { name: 'standard', label: 'Standard CSV', mapping: STANDARD_MAPPING },
  { name: 'hsbc', label: 'HSBC (best-effort)', mapping: HSBC_MAPPING },
  {
    name: 'hang-seng',
    label: 'Hang Seng (best-effort)',
    mapping: HANG_SENG_MAPPING,
  },
];

export function listBankAdapters(): BankAdapter[] {
  return BANK_ADAPTERS;
}

const MONTHS: Record<string, number> = {
  jan: 1,
  feb: 2,
  mar: 3,
  apr: 4,
  may: 5,
  jun: 6,
  jul: 7,
  aug: 8,
  sep: 9,
  oct: 10,
  nov: 11,
  dec: 12,
};

function isoOrThrow(year: number, month: number, day: number): string {
  const iso = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  if (!isValidISODate(iso)) {
    throw new Error(`Invalid bank transaction date: ${year}-${month}-${day}`);
  }
  return iso;
}

export function normalizeBankDate(value: string): string {
  const text = value.trim();
  if (!text) {
    throw new Error('Invalid bank transaction date: empty value');
  }

  const monthName = text.match(
    /^(\d{1,2})[\s\-\/]([A-Za-z]{3,})[\s\-\/](\d{4})$/,
  );
  if (monthName) {
    const day = Number(monthName[1]);
    const month = MONTHS[monthName[2]!.slice(0, 3).toLowerCase()];
    const year = Number(monthName[3]);
    if (!month) {
      throw new Error(`Invalid month name in bank date: ${value}`);
    }
    return isoOrThrow(year, month, day);
  }

  const datePart = text.split(/\s+/)[0] ?? '';
  if (isValidISODate(datePart)) {
    return datePart;
  }

  const dmy = datePart.match(
    /^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{4})$/,
  );
  if (dmy) {
    return isoOrThrow(Number(dmy[3]), Number(dmy[2]), Number(dmy[1]));
  }

  const ymd = datePart.match(
    /^(\d{4})[\/\-.](\d{1,2})[\/\-.](\d{1,2})$/,
  );
  if (ymd) {
    return isoOrThrow(Number(ymd[1]), Number(ymd[2]), Number(ymd[3]));
  }

  const dmyShort = datePart.match(
    /^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{2})$/,
  );
  if (dmyShort) {
    return isoOrThrow(
      2000 + Number(dmyShort[3]),
      Number(dmyShort[2]),
      Number(dmyShort[1]),
    );
  }

  throw new Error(`Invalid bank transaction date: ${value}`);
}

function pick(
  row: Record<string, string>,
  names: string[],
): string | undefined {
  for (const name of names) {
    const value = row[name.toLowerCase()];
    if (value !== undefined && value !== '') {
      return value;
    }
  }
  return undefined;
}

function amountCents(
  row: Record<string, string>,
  mapping: BankCsvMapping,
): number {
  if (mapping.amount?.length) {
    const amount = pick(row, mapping.amount);
    if (amount !== undefined) {
      return parseHKDToCents(amount);
    }
  }

  const debit = mapping.debit?.length
    ? pick(row, mapping.debit)
    : undefined;
  const credit = mapping.credit?.length
    ? pick(row, mapping.credit)
    : undefined;
  if (debit !== undefined) {
    return -Math.abs(parseHKDToCents(debit));
  }
  if (credit !== undefined) {
    return Math.abs(parseHKDToCents(credit));
  }
  throw new Error('Missing amount/debit/credit column.');
}

function stringFields(value: unknown, field: string): string[] {
  const values = Array.isArray(value) ? value : [value];
  const fields = values
    .map((item) => (typeof item === 'string' ? item.trim() : ''))
    .filter(Boolean);
  if (!fields.length) {
    throw new Error(
      `Mapping field "${field}" must be a string or a non-empty array of strings.`,
    );
  }
  return fields;
}

function optionalFields(
  value: unknown,
  field: string,
): string[] | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  return stringFields(value, field);
}

function normalizeMapping(raw: unknown): BankCsvMapping {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Mapping JSON must be an object.');
  }
  const record = raw as Record<string, unknown>;
  const mapping: BankCsvMapping = {
    name:
      typeof record.name === 'string' && record.name.trim()
        ? record.name.trim()
        : 'custom',
    date: stringFields(record.date, 'date'),
    description: stringFields(record.description, 'description'),
    amount: optionalFields(record.amount, 'amount'),
    debit: optionalFields(record.debit, 'debit'),
    credit: optionalFields(record.credit, 'credit'),
    reference: optionalFields(record.reference, 'reference'),
  };
  if (!mapping.amount && !mapping.debit && !mapping.credit) {
    throw new Error(
      'Mapping must include "amount" or "debit"/"credit" fields.',
    );
  }
  return mapping;
}

export function resolveBankAdapter(input: {
  adapter?: string;
  mappingPath?: string;
}): BankAdapter {
  if (input.mappingPath) {
    if (input.adapter) {
      throw new Error('Use either --adapter or --mapping, not both.');
    }
    const mappingPath = path.resolve(input.mappingPath);
    if (!fs.existsSync(mappingPath)) {
      throw new Error(`Bank mapping file not found: ${mappingPath}`);
    }
    let raw: unknown;
    try {
      raw = JSON.parse(fs.readFileSync(mappingPath, 'utf8'));
    } catch (error) {
      throw new Error(
        `Invalid bank mapping JSON: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    const mapping = normalizeMapping(raw);
    return {
      name: mapping.name ?? 'custom',
      label: `Custom mapping (${path.basename(mappingPath)})`,
      mapping,
    };
  }

  const name = (input.adapter ?? 'standard').trim().toLowerCase();
  const adapter = BANK_ADAPTERS.find((item) => item.name === name);
  if (!adapter) {
    throw new Error(
      `Unknown bank adapter: ${name}. Available: ${BANK_ADAPTERS.map((item) => item.name).join(', ')}.`,
    );
  }
  return adapter;
}

export function mapBankRow(
  adapter: BankAdapter,
  row: Record<string, string>,
): BankRow {
  const normalized: Record<string, string> = {};
  for (const [key, value] of Object.entries(row)) {
    normalized[key.replace(/^﻿/, '').trim().toLowerCase()] = String(
      value ?? '',
    ).trim();
  }

  const dateValue = pick(normalized, adapter.mapping.date);
  const description = pick(normalized, adapter.mapping.description);
  if (!dateValue) {
    throw new Error('Missing date column.');
  }
  if (!description) {
    throw new Error('Missing description column.');
  }
  const reference = adapter.mapping.reference?.length
    ? pick(normalized, adapter.mapping.reference) ?? null
    : null;

  return {
    txnDate: normalizeBankDate(dateValue),
    description,
    amountCents: amountCents(normalized, adapter.mapping),
    reference,
  };
}
