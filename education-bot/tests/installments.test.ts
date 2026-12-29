import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { openDatabase } from '../src/db/connection.ts';
import { initializeProject } from '../src/db/seed.ts';
import { companyDbPath, getProjectPaths } from '../src/lib/paths.ts';
import { listAuditLog } from '../src/services/audit.ts';
import {
  acceptQuote,
  createQuote,
  reviseQuote,
} from '../src/services/quotes.ts';
import { issueInvoice } from '../src/services/invoices.ts';
import {
  addMonths,
  getInstallmentPlan,
  setInstallmentPlan,
  splitInstallments,
} from '../src/services/installments.ts';
import { renderQuotationPdf, renderInvoicePdf } from '../src/pdf/documents.ts';
import { closePdfRenderer } from '../src/pdf/render.ts';
import {
  getCompanyByCode,
} from '../src/repositories/platform-repo.ts';

function isPdf(filePath: string): boolean {
  return fs.readFileSync(filePath).subarray(0, 5).toString('utf8') === '%PDF-';
}

test('splitInstallments and addMonths pure helpers', () => {
  assert.deepEqual(splitInstallments(1_000_000, 3), [333333, 333333, 333334]);
  assert.deepEqual(splitInstallments(1_000, 1), [1000]);
  assert.throws(() => splitInstallments(2, 3), /too small/);
  assert.throws(() => splitInstallments(1000, 0), /between 1 and 120/);
  assert.equal(addMonths('2026-01-31', 1), '2026-02-28');
  assert.equal(addMonths('2026-12-15', 1), '2027-01-15');
  assert.equal(addMonths('2026-11-01', 2), '2027-01-01');
});

test('set/get installment plan on a quote with audit trail', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lobster-installment-'));
  const paths = getProjectPaths(root);
  initializeProject(paths);
  const db = openDatabase(companyDbPath(root, 'TEST01'));
  try {
    const quote = createQuote(db, {
      partyName: 'ABC Ltd',
      caseDate: '2026-12-01',
      items: [
        {
          description: 'Consulting',
          qty: 1,
          unitPriceCents: 1_000_000,
          accountCode: '4100',
        },
      ],
    });
    assert.equal(getInstallmentPlan(db, quote.quotation.number), null);

    const plan = setInstallmentPlan(db, {
      quoteNumber: quote.quotation.number,
      count: 3,
      firstDueDate: '2026-12-15',
    });
    assert.equal(plan.count, 3);
    assert.equal(plan.totalCents, 1_000_000);
    assert.equal(plan.firstDueDate, '2026-12-15');
    assert.equal(plan.intervalMonths, 1);
    assert.deepEqual(
      plan.items.map((item) => item.amountCents),
      [333333, 333333, 333334],
    );
    assert.deepEqual(
      plan.items.map((item) => item.dueDate),
      ['2026-12-15', '2027-01-15', '2027-02-15'],
    );
    assert.equal(plan.items.reduce((s, i) => s + i.amountCents, 0), 1_000_000);

    // Default first due date = quote issue date
    const plan2 = setInstallmentPlan(db, {
      quoteNumber: quote.quotation.number,
      count: 2,
    });
    assert.equal(plan2.items.length, 2);
    assert.equal(plan2.items[0]?.dueDate, '2026-12-01');
    assert.equal(plan2.items[1]?.dueDate, '2027-01-01');

    assert.equal(
      getInstallmentPlan(db, quote.quotation.number)?.count,
      2,
    );

    const audits = listAuditLog(db, {
      action: 'quote.installment-set',
      entityType: 'quotation',
    });
    assert.ok(audits.length >= 2);

    assert.throws(
      () =>
        setInstallmentPlan(db, {
          quoteNumber: quote.quotation.number,
          count: 3,
          amountsCents: [100, 100, 100],
        }),
      /does not match quote total/,
    );
    assert.throws(
      () =>
        setInstallmentPlan(db, {
          quoteNumber: quote.quotation.number,
          count: 3,
          amountsCents: [1, 2],
        }),
      /must match the installment count/,
    );

    // Superseded versions cannot be changed
    const revised = reviseQuote(db, {
      quoteNumber: quote.quotation.number,
    });
    assert.throws(
      () =>
        setInstallmentPlan(db, {
          quoteNumber: quote.quotation.number,
          count: 2,
        }),
      /superseded/,
    );
    assert.ok(getInstallmentPlan(db, revised.quotation.number) === null);
  } finally {
    db.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('installment plan appears on quotation and invoice PDFs', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lobster-installment-pdf-'));
  const paths = getProjectPaths(root);
  initializeProject(paths);
  const platformDb = openDatabase(paths.platformDb);
  const db = openDatabase(companyDbPath(root, 'TEST01'));
  try {
    const company = getCompanyByCode(platformDb, 'TEST01');
    assert.ok(company);

    const quote = createQuote(db, {
      partyName: 'ABC Ltd',
      caseDate: '2026-12-02',
      items: [
        {
          description: 'AI 文件識別系統',
          qty: 1,
          unitPriceCents: 1_200_000,
          accountCode: '4100',
        },
      ],
    });
    setInstallmentPlan(db, {
      quoteNumber: quote.quotation.number,
      count: 3,
      firstDueDate: '2026-12-10',
    });

    const quoteArtifact = await renderQuotationPdf(
      { root, db, company },
      quote.quotation.number,
    );
    assert.ok(isPdf(quoteArtifact.pdfPath));
    const quoteHtml = fs.readFileSync(quoteArtifact.htmlPath, 'utf8');
    assert.match(quoteHtml, /Installment plan（3 期）/);
    assert.match(quoteHtml, /2026-12-10/);
    assert.match(quoteHtml, /2027-01-10/);
    assert.match(quoteHtml, /2027-02-10/);
    assert.match(quoteHtml, /4,000\.00/);

    const accepted = acceptQuote(db, {
      quoteNumber: quote.quotation.number,
    });
    const invoice = issueInvoice(db, {
      quoteNumber: accepted.quotation.number,
      issueDate: '2026-12-05',
      dueDate: '2027-01-05',
    });
    const invoiceArtifact = await renderInvoicePdf(
      { root, db, company },
      invoice.invoice.number,
    );
    assert.ok(isPdf(invoiceArtifact.pdfPath));
    const invoiceHtml = fs.readFileSync(invoiceArtifact.htmlPath, 'utf8');
    assert.match(invoiceHtml, /Installment plan（3 期）/);
    assert.match(invoiceHtml, /2026-12-10/);
    assert.match(invoiceHtml, /4,000\.00/);
  } finally {
    await closePdfRenderer();
    db.close();
    platformDb.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('CLI: installment set/show (English + Chinese alias)', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lobster-installment-cli-'));
  const repoRoot = path.resolve(
    path.dirname(new URL(import.meta.url).pathname),
    '..',
  );
  const paths = getProjectPaths(root);
  initializeProject(paths);
  const db = openDatabase(companyDbPath(root, 'TEST01'));
  const quote = createQuote(db, {
    partyName: 'ABC Ltd',
    caseDate: '2026-12-03',
    items: [
      { description: 'Service', qty: 1, unitPriceCents: 900_000, accountCode: '4100' },
    ],
  });
  db.close();

  const env = { ...process.env, LOBSTER_HOME: root };
  const run = (args: string[]): string =>
    execFileSync(process.execPath, ['src/cli/index.ts', ...args], {
      cwd: repoRoot,
      env,
      encoding: 'utf8',
    });
  try {
    const setOut = run([
      'installment',
      'set',
      '--company',
      'TEST01',
      '--quote',
      quote.quotation.number,
      '--count',
      '3',
      '--first-date',
      '2026-12-20',
      '--json',
    ]);
    const setJson = JSON.parse(setOut);
    assert.equal(setJson.plan.count, 3);
    assert.equal(setJson.plan.items.length, 3);
    assert.equal(setJson.plan.items[0].dueDate, '2026-12-20');
    assert.equal(setJson.plan.items[2].amountCents, 300000);

    const showOut = run([
      '分期',
      '睇',
      '--company',
      'TEST01',
      '--quote',
      quote.quotation.number,
      '--json',
    ]);
    const showJson = JSON.parse(showOut);
    assert.equal(showJson.plan.quoteNumber, quote.quotation.number);
    assert.equal(showJson.plan.count, 3);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
