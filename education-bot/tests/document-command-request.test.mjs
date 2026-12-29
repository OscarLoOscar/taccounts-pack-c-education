import test from 'node:test';
import assert from 'node:assert/strict';
import {
  documentLookupPlan,
  isDocumentCommandRequest,
  isDocumentPrefixMismatch,
  parseAtItemMessage,
} from '../src/bridge/router/lib/documents.mjs';

test('bare quote/invoice/receipt do not satisfy the usage', () => {
  for (const verb of ['quote', 'invoice', 'receipt']) {
    assert.equal(isDocumentCommandRequest(verb, verb), false, verb);
    assert.equal(isDocumentCommandRequest(verb, `/${verb}`), false, verb);
  }
});

test('valid invoice and receipt references satisfy the usage', () => {
  for (const body of [
    'invoice INV-20260101-001-01',
    '/invoice INV-20260101-001-01',
    'invoice 202611250020104',
    'invoice 2026112404',
  ]) {
    assert.equal(isDocumentCommandRequest('invoice', body), true, body);
  }
  for (const body of [
    'receipt 202611250020104',
    '/receipt RCT-20260101-001-01',
  ]) {
    assert.equal(isDocumentCommandRequest('receipt', body), true, body);
  }
});

test('quote accepts shorthand, quote numbers and accept form', () => {
  for (const body of [
    'quote ACME service 200 2',
    '/quote ACME service 200 2',
    'quote 202611250020104',
    'quote accept 202611250020104',
    '/quote accept 202611250020104',
  ]) {
    assert.equal(isDocumentCommandRequest('quote', body), true, body);
  }
  assert.equal(
    isDocumentCommandRequest('quote', 'quote accept 123'),
    false,
  );
});

test('group quote uses the bound customer', () => {
  assert.equal(
    isDocumentCommandRequest(
      'quote',
      'quote service 200 2',
      'ACME Ltd',
    ),
    true,
  );
});

test('malformed document text does not satisfy the usage', () => {
  assert.equal(
    isDocumentCommandRequest('invoice', 'invoice please send'),
    false,
  );
  assert.equal(
    isDocumentCommandRequest('receipt', 'receipt hello'),
    false,
  );
  assert.equal(
    isDocumentCommandRequest('quote', 'quote ACME service'),
    false,
  );
});

test('invoice lookup normalises missing INV prefix', () => {
  assert.deepEqual(
    documentLookupPlan({
      verb: 'invoice',
      reference: '20260101-001-01',
      company: 'CLIENT01',
    }),
    {
      number: 'INV-20260101-001-01',
      prefixCompany: '',
      companies: ['CLIENT01'],
    },
  );
});

test('invoice lookup keeps the bound company when the prefix matches', () => {
  const plan = documentLookupPlan({
    verb: 'invoice',
    reference: 'CLIENT01_INV-20260101-001-01',
    company: 'CLIENT01',
  });
  assert.deepEqual(plan, {
    number: 'INV-20260101-001-01',
    prefixCompany: 'CLIENT01',
    companies: ['CLIENT01'],
  });
  assert.equal(isDocumentPrefixMismatch(plan), false);
});

test('invoice lookup rejects another company prefix', () => {
  for (const reference of [
    'LAC_INV-20260101-001-01',
    'OTHER_INV-20260101-001-01',
  ]) {
    const plan = documentLookupPlan({
      verb: 'invoice',
      reference,
      company: 'CLIENT01',
    });
    assert.deepEqual(
      plan,
      {
        number: 'INV-20260101-001-01',
        prefixCompany: reference.split('_')[0],
        companies: ['CLIENT01'],
      },
      reference,
    );
    assert.equal(isDocumentPrefixMismatch(plan), true, reference);
  }
});

test('receipt lookup normalises missing RCT prefix', () => {
  assert.deepEqual(
    documentLookupPlan({
      verb: 'receipt',
      reference: '20260101-001-01',
      company: 'CLIENT01',
    }),
    {
      number: 'RCT-20260101-001-01',
      prefixCompany: '',
      companies: ['CLIENT01'],
    },
  );
});

test('lines without @ continue the previous item description', () => {
  const body = [
    'quote Acompany serverA 1@1000',
    'serverC 2@123',
    'G',
    'H',
    'RR',
  ].join('\n');
  assert.equal(isDocumentCommandRequest('quote', body), true);
  const parsed = parseAtItemMessage(body);
  assert.equal(parsed.customer, 'Acompany');
  assert.equal(parsed.customerExplicit, true);
  assert.deepEqual(parsed.items, [
    'serverA|1|1000',
    'serverC\nG\nH\nRR|2|123',
  ]);
});

test('customer-first qty@price format and <br> line breaks', () => {
  const body = [
    'quote ABC Co.',
    'Server 1@1000',
    'Detail',
    'Server 1@2000',
    'Detail',
  ].join('\n');
  assert.equal(
    isDocumentCommandRequest('quote', body, 'CUSTOMER01'),
    true,
  );
  const parsed = parseAtItemMessage(body, {
    groupCustomer: 'CUSTOMER01',
  });
  assert.equal(parsed.customer, 'ABC Co.');
  assert.equal(parsed.customerExplicit, true);
  assert.deepEqual(parsed.items, [
    'Server\nDetail|1|1000',
    'Server\nDetail|1|2000',
  ]);

  const br = parseAtItemMessage(
    'quote ABC Co.<br>Server 1@1000<br>Detail<br>Server 1@2000<br>Detail',
    { groupCustomer: 'CUSTOMER01' },
  );
  assert.equal(br.customer, 'ABC Co.');
  assert.deepEqual(br.items, [
    'Server\nDetail|1|1000',
    'Server\nDetail|1|2000',
  ]);

  const invoiceBody =
    'invoice ABC Co.\nServer 1@1000\nDetail';
  assert.equal(
    isDocumentCommandRequest(
      'invoice',
      invoiceBody,
      'CUSTOMER01',
    ),
    true,
  );
  const invoice = parseAtItemMessage(invoiceBody, {
    groupCustomer: 'CUSTOMER01',
  });
  assert.equal(invoice.customer, 'ABC Co.');
  assert.deepEqual(invoice.items, ['Server\nDetail|1|1000']);
});

test('bound-group qty@price quotes use the group customer', () => {
  const body = 'quote serverA 1@1000\nserverC 2@123\nG';
  assert.equal(
    isDocumentCommandRequest('quote', body, 'CUSTOMER01'),
    true,
  );
  const parsed = parseAtItemMessage(body, {
    groupCustomer: 'CUSTOMER01',
  });
  assert.equal(parsed.customer, 'CUSTOMER01');
  assert.equal(parsed.customerExplicit, false);
  assert.deepEqual(parsed.items, [
    'serverA|1|1000',
    'serverC\nG|2|123',
  ]);
});

test('explicit customer overrides the group default and can be remembered', () => {
  const qwr = parseAtItemMessage('quote qwr service 1@1', {
    groupCustomer: 'CUSTOMER01',
  });
  assert.equal(qwr.customer, 'qwr');
  assert.equal(qwr.customerExplicit, true);
  assert.deepEqual(qwr.items, ['service|1|1']);

  const qwe = parseAtItemMessage('invoice qwe service 1@1', {
    groupCustomer: 'CUSTOMER01',
  });
  assert.equal(qwe.customer, 'qwe');
  assert.equal(qwe.customerExplicit, true);

  assert.equal(
    isDocumentCommandRequest(
      'quote',
      'quote qwr service 1@1',
      'CUSTOMER01',
    ),
    true,
  );
});

test('quoted multi-word service keeps the group default customer', () => {
  const parsed = parseAtItemMessage(
    'quote "my service" 1@1000',
    { groupCustomer: 'CUSTOMER01' },
  );
  assert.equal(parsed.customer, 'CUSTOMER01');
  assert.equal(parsed.customerExplicit, false);
  assert.deepEqual(parsed.items, ['my service|1|1000']);
});

test('user example keeps each description under its own item', () => {
  const body = [
    'invoice hehe 1@373',
    'egev',
    'hduf',
    'orue',
    '82537 99@1',
    'irru 1@1',
    'she',
    'figo',
  ].join('\n');
  const parsed = parseAtItemMessage(body, {
    groupCustomer: 'CUSTOMER01',
  });
  assert.equal(parsed.customer, 'CUSTOMER01');
  assert.equal(parsed.customerExplicit, false);
  assert.deepEqual(parsed.items, [
    'hehe\negev\nhduf\norue|1|373',
    '82537|99|1',
    'irru\nshe\nfigo|1|1',
  ]);
});

test('invoice and receipt accept the same qty@price item format', () => {
  assert.equal(
    isDocumentCommandRequest(
      'invoice',
      'invoice CUSTOMER01 serverA 1@1000',
    ),
    true,
  );
  assert.equal(
    isDocumentCommandRequest(
      'receipt',
      'receipt serverA 1@1000',
      'CUSTOMER01',
    ),
    true,
  );
});

test('malformed qty@price lines are rejected', () => {
  assert.equal(
    isDocumentCommandRequest('quote', 'quote serverA 1@', 'CUSTOMER01'),
    false,
  );
  assert.equal(
    isDocumentCommandRequest('quote', 'quote serverA @1000', 'CUSTOMER01'),
    false,
  );
});

test('quote accepts an invoice number for reverse conversion', () => {
  assert.equal(
    isDocumentCommandRequest(
      'quote',
      'quote INV-20260101-001-01',
    ),
    true,
  );
  assert.equal(
    isDocumentCommandRequest(
      'quote',
      'quote INV-20260101-001-01 extra',
    ),
    false,
  );
});
