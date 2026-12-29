import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { openDatabase } from '../src/db/connection.ts';
import { initializeProject } from '../src/db/seed.ts';
import { companyDbPath, getProjectPaths } from '../src/lib/paths.ts';
import { getCompanyByCode } from '../src/repositories/platform-repo.ts';
import { createParty } from '../src/services/parties.ts';
import {
  acceptQuote,
  createQuote,
} from '../src/services/quotes.ts';
import { issueInvoice } from '../src/services/invoices.ts';
import { recordPayment } from '../src/services/payments.ts';
import {
  buildCustomerStatement,
  resolveStatementParty,
} from '../src/services/statements.ts';
import { renderStatementPdf } from '../src/pdf/statements.ts';
import { closePdfRenderer } from '../src/pdf/render.ts';

function isPdf(filePath: string): boolean {
  return fs.readFileSync(filePath).subarray(0, 5).toString('utf8') === '%PDF-';
}

function setupCompany(root: string) {
  const paths = getProjectPaths(root);
  initializeProject(paths);
  const platformDb = openDatabase(paths.platformDb);
  const db = openDatabase(companyDbPath(root, 'TEST01'));
  const company = getCompanyByCode(platformDb, 'TEST01');
  assert.ok(company);
  return { paths, platformDb, db, company };
}

test('customer statement data: opening, invoices, receipts, aging', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lobster-statement-'));
  const { db, platformDb } = setupCompany(root);
  try {
    const party = createParty(db, {
      name: 'ABC Ltd',
      type: 'customer',
      brNumber: '12345678',
      address: 'Hong Kong',
    });
    const quote = createQuote(db, {
      partyName: 'ABC Ltd',
      caseDate: '2026-11-01',
      items: [
        { description: 'Consulting', qty: 1, unitPriceCents: 1_500_000, accountCode: '4100' },
      ],
    });
    const accepted = acceptQuote(db, { quoteNumber: quote.quotation.number });
    const invoice = issueInvoice(db, {
      quoteNumber: accepted.quotation.number,
      issueDate: '2026-11-10',
      dueDate: '2026-12-10',
    });
    recordPayment(db, {
      direction: 'in',
      partyName: 'ABC Ltd',
      paymentDate: '2026-11-20',
      amountCents: 1_000_000,
      method: 'bank',
      bankRef: 'FPS-123',
      allocations: [
        { invoiceNumber: invoice.invoice.number, amountCents: 1_000_000 },
      ],
    });

    // Resolve party by party_no, name, and quote number
    assert.equal(party.party_no, '001');
    assert.equal(resolveStatementParty(db, '001').id, party.id);
    assert.equal(resolveStatementParty(db, 'abc ltd').id, party.id);
    assert.equal(
      resolveStatementParty(db, quote.quotation.number).id,
      party.id,
    );

    const statement = buildCustomerStatement(db, {
      partyRef: '001',
      month: '2026-11',
    });
    assert.equal(statement.from, '2026-11-01');
    assert.equal(statement.to, '2026-11-30');
    assert.equal(statement.openingBalanceCents, 0);
    assert.equal(statement.totalInvoicedCents, 1_500_000);
    assert.equal(statement.totalReceivedCents, 1_000_000);
    assert.equal(statement.closingBalanceCents, 500_000);
    assert.equal(statement.transactions.length, 2);
    assert.equal(statement.transactions[0]!.type, 'invoice');
    assert.equal(statement.transactions[0]!.debitCents, 1_500_000);
    assert.equal(statement.transactions[0]!.balanceCents, 1_500_000);
    assert.equal(statement.transactions[1]!.type, 'receipt');
    assert.equal(statement.transactions[1]!.creditCents, 1_000_000);
    assert.equal(statement.transactions[1]!.balanceCents, 500_000);
    assert.equal(statement.aging.total, 500_000);
    assert.equal(statement.aging.current, 500_000);
    assert.equal(statement.outstandingInvoices.length, 1);
    assert.equal(statement.outstandingInvoices[0]!.number, invoice.invoice.number);

    // Next month carries opening balance forward
    const dec = buildCustomerStatement(db, {
      partyRef: 'ABC Ltd',
      month: '2026-12',
    });
    assert.equal(dec.openingBalanceCents, 500_000);
    assert.equal(dec.closingBalanceCents, 500_000);
    assert.equal(dec.transactions.length, 0);
  } finally {
    db.close();
    platformDb.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('statement PDF renders to companies/<CODE>/exports/statements and audits', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lobster-statement-pdf-'));
  const { paths, db, platformDb, company } = setupCompany(root);
  try {
    createParty(db, { name: 'ABC Ltd', type: 'customer' });
    const quote = createQuote(db, {
      partyName: 'ABC Ltd',
      caseDate: '2026-11-01',
      items: [
        { description: 'Consulting', qty: 1, unitPriceCents: 1_500_000, accountCode: '4100' },
      ],
    });
    const accepted = acceptQuote(db, { quoteNumber: quote.quotation.number });
    const invoice = issueInvoice(db, {
      quoteNumber: accepted.quotation.number,
      issueDate: '2026-11-10',
      dueDate: '2026-12-10',
    });
    recordPayment(db, {
      direction: 'in',
      partyName: 'ABC Ltd',
      paymentDate: '2026-11-20',
      amountCents: 1_000_000,
      method: 'bank',
      allocations: [
        { invoiceNumber: invoice.invoice.number, amountCents: 1_000_000 },
      ],
    });

    const artifact = await renderStatementPdf(
      { root, db, company },
      { partyRef: '001', month: '2026-11' },
    );
    assert.ok(isPdf(artifact.pdfPath));
    assert.ok(
      artifact.pdfPath.startsWith(
        path.join(root, 'companies', 'TEST01', 'exports', 'statements'),
      ),
    );
    assert.match(artifact.sha256, /^[0-9a-f]{64}$/);
    assert.equal(
      artifact.sha256,
      (await import('node:crypto'))
        .createHash('sha256')
        .update(fs.readFileSync(artifact.pdfPath))
        .digest('hex'),
    );
    const html = fs.readFileSync(artifact.htmlPath, 'utf8');
    assert.match(html, /月結對帳單/);
    assert.match(html, /ABC Ltd/);
    assert.match(html, /5,000\.00/);
    assert.match(html, /15,000\.00/);

    const docRow = db
      .prepare("SELECT doc_type, sha256 FROM documents WHERE doc_type = 'statement_pdf'")
      .get() as { doc_type: string; sha256: string } | undefined;
    assert.ok(docRow);
    assert.equal(docRow.sha256, artifact.sha256);
    const audit = db
      .prepare("SELECT COUNT(*) AS total FROM audit_log WHERE action = 'document.pdf-generated'")
      .get() as { total: number };
    assert.ok(audit.total >= 1);
    assert.ok(paths.root === root);
  } finally {
    await closePdfRenderer();
    db.close();
    platformDb.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('CLI: statement pdf produces JSON artifact', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lobster-statement-cli-'));
  const repoRoot = path.resolve(
    path.dirname(new URL(import.meta.url).pathname),
    '..',
  );
  const { db, platformDb } = setupCompany(root);
  createParty(db, { name: 'ABC Ltd', type: 'customer' });
  const quote = createQuote(db, {
    partyName: 'ABC Ltd',
    caseDate: '2026-11-01',
    items: [
      { description: 'Consulting', qty: 1, unitPriceCents: 250_000, accountCode: '4100' },
    ],
  });
  const accepted = acceptQuote(db, { quoteNumber: quote.quotation.number });
  issueInvoice(db, {
    quoteNumber: accepted.quotation.number,
    issueDate: '2026-11-10',
    dueDate: '2026-12-10',
  });
  db.close();
  platformDb.close();

  const env = { ...process.env, LOBSTER_HOME: root };
  try {
    const out = execFileSync(
      process.execPath,
      [
        'src/cli/index.ts',
        'statement',
        'pdf',
        '--company',
        'TEST01',
        '--party',
        '001',
        '--month',
        '2026-11',
        '--json',
      ],
      { cwd: repoRoot, env, encoding: 'utf8' },
    );
    const json = JSON.parse(out);
    assert.ok(json.pdfPath);
    assert.ok(isPdf(json.pdfPath));
    assert.equal(json.statement.party.name, 'ABC Ltd');
    assert.equal(json.statement.closingBalanceCents, 250_000);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
