import test from 'node:test';
import assert from 'node:assert/strict';
import { mergePageResults } from '../src/ocr/ollama.ts';
import type {
  ReceiptExtraction,
  ReceiptPageOcr,
} from '../src/ocr/types.ts';

function page(
  pageNo: number,
  extraction: Partial<ReceiptExtraction>,
): ReceiptPageOcr {
  return {
    pageNo,
    visionText: '',
    tesseractText: '',
    confidence: extraction.confidence ?? 0.9,
    warnings: extraction.warnings ?? [],
    extraction: {
      document_type: 'bank_transfer_receipt',
      company_name: null,
      quote_number: null,
      invoice_number: null,
      amount_cents: 0,
      currency: 'HKD',
      payment_date: '2026-11-26',
      payer: null,
      payee: null,
      bank_reference: null,
      confidence: 0.9,
      warnings: [],
      ...extraction,
    },
  };
}

test('merges a multi-page single document', () => {
  const merged = mergePageResults(
    [
      page(1, { invoice_number: 'INV-20261126-001-01', amount_cents: 1000 }),
      page(2, { invoice_number: 'INV-20261126-001-01', amount_cents: 2500 }),
    ],
    2,
    2,
  );
  assert.equal(merged.page_count, 2);
  assert.equal(merged.multi_document, false);
  assert.equal(merged.invoice_number, 'INV-20261126-001-01');
  assert.equal(merged.amount_cents, 2500);
  assert.ok(merged.warnings.some((warning) => warning.includes('Multi-page PDF')));
});

test('marks a multi-document PDF and clears conflicting references', () => {
  const merged = mergePageResults(
    [
      page(1, { bank_reference: 'REF-A', amount_cents: 1000 }),
      page(2, { bank_reference: 'REF-B', amount_cents: 2000 }),
    ],
    2,
    2,
  );
  assert.equal(merged.multi_document, true);
  assert.equal(merged.bank_reference, null);
  assert.ok(
    merged.warnings.some((warning) =>
      warning.includes('Multi-document PDF detected'),
    ),
  );
});

test('warns when only some PDF pages were rasterized', () => {
  const merged = mergePageResults(
    [page(1, { amount_cents: 1000 })],
    3,
    1,
  );
  assert.equal(merged.page_count, 3);
  assert.ok(
    merged.warnings.some((warning) =>
      warning.includes('only 1 pages were OCR'),
    ),
  );
});
