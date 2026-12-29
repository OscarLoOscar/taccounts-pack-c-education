import { z } from 'zod';
import {
  assertISODate,
  isValidISODate,
  todayISO,
} from '../lib/dates.ts';
import { parseHKDToCents } from '../lib/money.ts';
import type { ReceiptExtraction } from './types.ts';

const RawSchema = z
  .object({
    document_type: z.string().nullish(),
    company_name: z.string().nullish(),
    quote_number: z.union([z.string(), z.number()]).nullish(),
    invoice_number: z.string().nullish(),
    amount: z.union([z.string(), z.number()]).nullish(),
    currency: z.string().nullish(),
    payment_date: z.string().nullish(),
    payer: z.string().nullish(),
    payee: z.string().nullish(),
    bank_reference: z.string().nullish(),
    expiry_date: z.string().nullish(),
    br_number: z.union([z.string(), z.number()]).nullish(),
    confidence: z.union([z.number(), z.string()]).nullish(),
    warnings: z.array(z.string()).nullish(),
  })
  .passthrough();

export function parseJsonLoose(text: string): unknown {
  const trimmed = text.trim();
  try {
    return JSON.parse(trimmed);
  } catch {
    const start = trimmed.indexOf('{');
    const end = trimmed.lastIndexOf('}');
    if (start >= 0 && end > start) {
      return JSON.parse(trimmed.slice(start, end + 1));
    }
    throw new Error('OCR response did not contain JSON.');
  }
}

export function normalizeDate(
  value: string | null | undefined,
): string | null {
  if (!value) {
    return null;
  }
  const text = value.trim();
  if (isValidISODate(text)) {
    return text;
  }
  const dmy = text.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})$/);
  if (dmy) {
    const day = Number(dmy[1]);
    const month = Number(dmy[2]);
    const year = Number(dmy[3]);
    const iso = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    return isValidISODate(iso) ? iso : null;
  }
  const ymd = text.match(/^(\d{4})[\/\-](\d{1,2})[\/\-](\d{1,2})$/);
  if (ymd) {
    const iso = `${ymd[1]}-${String(Number(ymd[2])).padStart(2, '0')}-${String(Number(ymd[3])).padStart(2, '0')}`;
    return isValidISODate(iso) ? iso : null;
  }
  const parsed = Date.parse(text);
  if (!Number.isNaN(parsed)) {
    return new Date(parsed).toISOString().slice(0, 10);
  }
  return null;
}

function normalizeAmount(value: string | number | null | undefined): number {
  if (value === null || value === undefined || value === '') {
    return 0;
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? Math.round(value * 100) : 0;
  }
  try {
    return Math.abs(parseHKDToCents(value));
  } catch {
    return 0;
  }
}

function normalizeQuoteNumber(
  value: string | number | null | undefined,
  ...texts: string[]
): string | null {
  const pattern = /\b(\d{15}|\d{12})\b/;
  if (value !== null && value !== undefined) {
    const match = String(value).match(pattern);
    if (match?.[1]) {
      return match[1];
    }
  }
  for (const text of texts) {
    const match = text.match(pattern);
    if (match?.[1]) {
      return match[1];
    }
  }
  return null;
}

function normalizeInvoiceNumber(
  value: string | null | undefined,
  ...texts: string[]
): string | null {
  const pattern =
    /INV-\d{8}-\d{3}-\d{2}|INV-\d{8}-\d{2}/i;
  if (value) {
    const match = value.match(pattern);
    if (match) {
      return match[0].toUpperCase();
    }
  }
  for (const text of texts) {
    const match = text.match(pattern);
    if (match) {
      return match[0].toUpperCase();
    }
  }
  return null;
}

function normalizeConfidence(
  value: string | number | null | undefined,
): number {
  const raw =
    typeof value === 'number'
      ? value
      : typeof value === 'string'
        ? Number(value.replace('%', ''))
        : NaN;
  if (!Number.isFinite(raw)) {
    return 0.5;
  }
  const normalized = raw > 1 ? raw / 100 : raw;
  return Math.min(1, Math.max(0, normalized));
}

export function normalizeExtraction(
  raw: unknown,
  context: { visionText: string; tesseractText: string },
  options: { defaultDate?: boolean } = {},
): ReceiptExtraction {
  const parsed = RawSchema.parse(raw ?? {});
  const warnings = new Set(parsed.warnings ?? []);

  const amountCents = normalizeAmount(parsed.amount);
  if (amountCents <= 0) {
    warnings.add('Amount was missing or unreadable.');
  }

  const date =
    normalizeDate(parsed.payment_date) ??
    normalizeDate(context.tesseractText) ??
    normalizeDate(context.visionText) ??
    (options.defaultDate === false ? null : todayISO());
  if (!parsed.payment_date) {
    warnings.add(
      options.defaultDate === false
        ? 'Payment date was not found in the document.'
        : 'Payment date was missing; used today.',
    );
  }

  const quoteNumber = normalizeQuoteNumber(
    parsed.quote_number,
    context.visionText,
    context.tesseractText,
  );
  const invoiceNumber = normalizeInvoiceNumber(
    parsed.invoice_number,
    context.visionText,
    context.tesseractText,
  );
  if (!quoteNumber && !invoiceNumber) {
    warnings.add('No invoice or quote number was detected.');
  }

  const currency = (parsed.currency ?? 'HKD').trim().toUpperCase();
  if (currency !== 'HKD') {
    warnings.add(`Currency is ${currency}; expected HKD.`);
  }

  // Cross-check digits: if both OCR engines have text, prefer a warning when
  // neither contains the parsed amount.
  if (amountCents > 0) {
    const amountDigits = String(Math.round(amountCents / 100));
    const appearsInTesseract = context.tesseractText.includes(amountDigits);
    const appearsInVision = context.visionText.includes(amountDigits);
    if (
      context.tesseractText.trim() &&
      context.visionText.trim() &&
      !appearsInTesseract &&
      !appearsInVision
    ) {
      warnings.add('Amount was not found in either OCR text; please review.');
    }
  }

  const expiryDate = normalizeDate(parsed.expiry_date);
  const brNumber =
    parsed.br_number !== null && parsed.br_number !== undefined
      ? String(parsed.br_number).trim() || null
      : null;

  const result: ReceiptExtraction = {
    document_type: parsed.document_type?.trim() || 'bank_transfer_receipt',
    company_name: parsed.company_name?.trim() || null,
    quote_number: quoteNumber,
    invoice_number: invoiceNumber,
    amount_cents: amountCents,
    currency,
    payment_date: date ? assertISODate(date) : '',
    payer: parsed.payer?.trim() || null,
    payee: parsed.payee?.trim() || null,
    bank_reference: parsed.bank_reference?.trim() || null,
    confidence: normalizeConfidence(parsed.confidence),
    warnings: [...warnings],
  };
  if (expiryDate) result.expiry_date = expiryDate;
  if (brNumber) result.br_number = brNumber;
  return result;
}
