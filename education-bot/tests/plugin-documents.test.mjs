import test from 'node:test';
import assert from 'node:assert/strict';
import {
  groupIdFromSessionKey,
  normalizeDateInput,
  parseDocumentCommandNumber,
  parseDocumentReference,
  parseGroupQuoteMessage,
  parsePdfPath,
  parseQuoteMessage,
  parseQuoteNumber,
  quoteUsage,
  stripLeadingMentions,
} from '../src/bridge/router/lib/documents.mjs';

test('parses a quotation request from WhatsApp text', () => {
  const request = parseQuoteMessage(`/quote
客戶: ABC Ltd
日期: 24/11/2026
項目: Consulting service | 1 | 10000
項目: Software | 2 | 2500
有效期: 24/12/2026
備註: 30 日有效
折扣: 500`);

  assert.equal(request.customer, 'ABC Ltd');
  assert.equal(request.date, '2026-11-24');
  assert.deepEqual(request.items, [
    'Consulting service|1|10000',
    'Software|2|2500',
  ]);
  assert.equal(request.validUntil, '2026-12-24');
  assert.equal(request.notes, '30 日有效');
  assert.equal(request.discount, '500');
});

test('accepts English keys and a quote number for retrieval', () => {
  const request = parseQuoteMessage(`/quote
Customer: ABC Ltd
Date: 2026-11-24
Item: Service | 1 | 100`);
  assert.equal(request.customer, 'ABC Ltd');
  assert.equal(request.date, '2026-11-24');
  assert.deepEqual(request.items, ['Service|1|100']);

  assert.deepEqual(parseQuoteMessage('/quote 202611240101'), {
    quoteNumber: '202611240101',
  });
  assert.deepEqual(parseQuoteMessage('/quote 202611250020104'), {
    quoteNumber: '202611250020104',
  });
});

test('parses the one-line shorthand quote format', () => {
  const request = parseQuoteMessage(
    'quote testtest service 2 200 SSERVER 1 500 POPO 5 1000',
  );
  assert.equal(request.customer, 'testtest');
  assert.deepEqual(request.items, [
    'service|200|2',
    'SSERVER|500|1',
    'POPO|1000|5',
  ]);
  assert.match(request.date, /^\d{4}-\d{2}-\d{2}$/);
});

test('parses /quotations with customer, price, and quantity only', () => {
  const request = parseQuoteMessage('/quotations ABC 1000 3');
  assert.equal(request.customer, 'ABC');
  assert.deepEqual(request.items, ['service|3|1000']);
  assert.match(request.date, /^\d{4}-\d{2}-\d{2}$/);
});

test('supports quoted names in the shorthand quote format', () => {
  const request = parseQuoteMessage(
    'quote "Test Company" "Consulting service" 2 200',
  );
  assert.equal(request.customer, 'Test Company');
  assert.deepEqual(request.items, ['Consulting service|200|2']);
});

test('normalizes invoice and receipt command numbers case-insensitively', () => {
  assert.equal(
    parseDocumentCommandNumber(
      'receipt',
      'receipt rct-20261125-04',
    ),
    'RCT-20261125-04',
  );
  assert.equal(
    parseDocumentCommandNumber(
      'receipt',
      '/receipt RCT-20261125-04',
    ),
    'RCT-20261125-04',
  );
  assert.equal(
    parseDocumentCommandNumber(
      'invoice',
      'invoice inv-20261124-04',
    ),
    'INV-20261124-04',
  );
  assert.equal(
    parseDocumentCommandNumber('receipt', 'receipt nope'),
    '',
  );

  assert.equal(
    parseDocumentReference('receipt', 'receipt 2026112404'),
    '2026112404',
  );
  assert.equal(
    parseDocumentReference('invoice', 'invoice 202611240401'),
    '202611240401',
  );
  assert.equal(
    parseDocumentReference('invoice', 'invoice inv-20261124-04'),
    'INV-20261124-04',
  );
  assert.equal(
    parseDocumentReference('receipt', 'receipt rct-20261125-04'),
    'RCT-20261125-04',
  );
  assert.equal(
    parseDocumentReference('invoice', 'invoice for ABC'),
    '',
  );
});

test('extracts the group id from the session key', () => {
  assert.equal(
    groupIdFromSessionKey(
      'agent:test01:whatsapp:group:120363000000000001@g.us:thread:whatsapp-account-test01',
    ),
    '120363000000000001@g.us',
  );
  assert.equal(groupIdFromSessionKey('agent:test01:main'), '');
  assert.equal(groupIdFromSessionKey(''), '');
});

test('strips WhatsApp group mentions before commands', () => {
  assert.equal(
    stripLeadingMentions(
      '@openclaw_account quote testtest service 2 200',
    ),
    'quote testtest service 2 200',
  );
  assert.equal(
    stripLeadingMentions('@openclaw_account /myid'),
    '/myid',
  );
  assert.equal(
    stripLeadingMentions(
      '@Lobster Accounting /invoice 2026112404',
    ),
    '/invoice 2026112404',
  );
  assert.equal(
    stripLeadingMentions('報價 testtest service 2 200'),
    '報價 testtest service 2 200',
  );
});

test('supports Chinese document command aliases', () => {
  const request = parseQuoteMessage('報價 testtest service 2 200');
  assert.equal(request.customer, 'testtest');
  assert.deepEqual(request.items, ['service|200|2']);

  assert.equal(
    parseDocumentReference('invoice', '發票 2026112404'),
    '2026112404',
  );
  assert.equal(
    parseDocumentReference(
      'receipt',
      '收據 rct-20261125-04',
    ),
    'RCT-20261125-04',
  );
});

test('returns clear errors for missing or invalid quotation fields', () => {
  assert.match(parseQuoteMessage('/quote').error, /用法/);

  const missingItems = parseQuoteMessage(`/quote
客戶: ABC Ltd
日期: 2026-11-24`);
  assert.match(missingItems.error, /最少要有一個/);

  const badQty = parseQuoteMessage(`/quote
客戶: ABC Ltd
日期: 2026-11-24
項目: Service | 0 | 100`);
  assert.match(badQty.error, /數量無效/);

  const unknownField = parseQuoteMessage(`/quote
客戶: ABC Ltd
日期: 2026-11-24
未知: x`);
  assert.match(unknownField.error, /唔識/);

  assert.equal(normalizeDateInput('31/02/2026'), '');
});

test('parses PDF paths and quote numbers from CLI output', () => {
  assert.equal(
    parsePdfPath('Quote PDF: /tmp/q.pdf\nHTML: x', 'quote'),
    '/tmp/q.pdf',
  );
  assert.equal(
    parsePdfPath('Invoice PDF: /tmp/i.pdf', 'invoice'),
    '/tmp/i.pdf',
  );
  assert.equal(
    parsePdfPath('Receipt PDF: /tmp/r.pdf', 'receipt'),
    '/tmp/r.pdf',
  );
  assert.equal(parsePdfPath('nope', 'quote'), '');
  assert.equal(
    parseQuoteNumber('Quote 202611240101 v01 [draft]'),
    '202611240101',
  );
  assert.equal(
    parseQuoteNumber('Quote 202611250020104 v04 [draft]'),
    '202611250020104',
  );
  assert.equal(parseQuoteNumber('nope'), '');
  assert.ok(quoteUsage().includes('/報價'));
});

test('group quote uses the bound customer and service/price/qty triples', () => {
  const request = parseGroupQuoteMessage(
    '/quote service 2 200 SSERVER 1 500 POPO 5 1000',
    'CLIENT01',
  );
  assert.equal(request.error, undefined);
  assert.equal(request.customer, 'CLIENT01');
  assert.deepEqual(request.items, [
    'service|200|2',
    'SSERVER|500|1',
    'POPO|1000|5',
  ]);

  const lookup = parseGroupQuoteMessage(
    '/quote 202611300010101',
    'CLIENT01',
  );
  assert.equal(lookup.quoteNumber, '202611300010101');
});

test('group quote accepts multiple service/price/qty triples', () => {
  const request = parseGroupQuoteMessage(
    'quote abd 1000 3  hduf 4 500',
    'CLIENT01',
  );
  assert.equal(request.error, undefined);
  assert.equal(request.customer, 'CLIENT01');
  assert.deepEqual(request.items, ['abd|3|1000', 'hduf|500|4']);
});
