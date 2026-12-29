import test from 'node:test';
import assert from 'node:assert/strict';
import {
  renderDocumentHtml,
  type PdfDocument,
} from '../src/pdf/html.ts';

const company = {
  id: 'co_test',
  code: 'CLIENT01',
  company_no: '001',
  legal_name: 'CLIENT01',
  display_name: 'CLIENT01',
  br_number: null,
  address: null,
  phone: null,
  email: null,
  fiscal_year_start_month: 1,
  status: 'active',
  bank_name: null,
  bank_account_name: null,
  bank_account_number: null,
  fps_id: null,
  created_at: '2026-01-01T00:00:00.000Z',
};

const base: PdfDocument = {
  title: 'Invoice',
  number: 'INV-TEST',
  statusLabel: 'issued',
  watermark: null,
  partyLabel: 'Customer',
  party: { name: 'Customer' },
  meta: [],
  lines: [
    {
      description: 'hehe\negev\nhduf\norue',
      qty: 1,
      unitPriceCents: 37300,
      amountCents: 37300,
    },
  ],
  totalCents: 37300,
  totalLabel: 'Total',
  notes: null,
  terms: null,
  footerNote: null,
};

test('first description line is bold and continuation lines keep normal font', () => {
  const html = renderDocumentHtml(base, company as any);
  assert.match(
    html,
    /<strong>hehe<\/strong>\negev\nhduf\norue/,
  );
});

test('single-line descriptions are bold', () => {
  const html = renderDocumentHtml(
    {
      ...base,
      lines: [
        {
          description: '82537',
          qty: 99,
          unitPriceCents: 100,
          amountCents: 9900,
        },
      ],
      totalCents: 9900,
    },
    company as any,
  );
  assert.match(html, /<strong>82537<\/strong>/);
});
