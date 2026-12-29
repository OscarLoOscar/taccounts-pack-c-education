import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { openDatabase } from '../src/db/connection.ts';
import { initializeProject } from '../src/db/seed.ts';
import { companyDbPath, getProjectPaths } from '../src/lib/paths.ts';
import { getCompanyByCode } from '../src/repositories/platform-repo.ts';
import { postJournal } from '../src/services/journal.ts';
import {
  acceptQuote,
  createQuote,
} from '../src/services/quotes.ts';
import { issueInvoice } from '../src/services/invoices.ts';
import { recordPayment } from '../src/services/payments.ts';
import {
  REPORT_PDF_TYPES,
  buildReportPdfView,
  renderReportPdf,
  renderReportPdfHtml,
  type ReportPdfType,
} from '../src/pdf/reports.ts';
import { closePdfRenderer } from '../src/pdf/render.ts';

function isPdf(filePath: string): boolean {
  return fs.readFileSync(filePath).subarray(0, 5).toString('utf8') === '%PDF-';
}

function setupWithData(root: string) {
  const paths = getProjectPaths(root);
  initializeProject(paths);
  const platformDb = openDatabase(paths.platformDb);
  const db = openDatabase(companyDbPath(root, 'TEST01'));
  const company = getCompanyByCode(platformDb, 'TEST01');
  assert.ok(company);

  postJournal(db, {
    entryDate: '2026-10-01',
    memo: 'Opening capital',
    sourceType: 'manual',
    lines: [
      { accountCode: '1010', debitCents: 1_000_000 },
      { accountCode: '3000', creditCents: 1_000_000 },
    ],
  });
  postJournal(db, {
    entryDate: '2026-10-05',
    memo: 'Buy fixed assets',
    sourceType: 'manual',
    lines: [
      { accountCode: '1500', debitCents: 200_000 },
      { accountCode: '1010', creditCents: 200_000 },
    ],
  });
  postJournal(db, {
    entryDate: '2026-10-10',
    memo: 'Oct FB ad',
    sourceType: 'manual',
    lines: [
      { accountCode: '6300', debitCents: 4_000 },
      { accountCode: '1010', creditCents: 4_000 },
    ],
  });
  postJournal(db, {
    entryDate: '2026-10-11',
    memo: 'Oct rent',
    sourceType: 'manual',
    lines: [
      { accountCode: '6000', debitCents: 5_000 },
      { accountCode: '1010', creditCents: 5_000 },
    ],
  });
  postJournal(db, {
    entryDate: '2026-11-05',
    memo: 'Nov sales (bank)',
    sourceType: 'manual',
    lines: [
      { accountCode: '1010', debitCents: 500_000 },
      { accountCode: '4000', creditCents: 500_000 },
    ],
  });
  postJournal(db, {
    entryDate: '2026-11-06',
    memo: 'Nov IG ad',
    sourceType: 'manual',
    lines: [
      { accountCode: '6300', debitCents: 10_000 },
      { accountCode: '1010', creditCents: 10_000 },
    ],
  });
  postJournal(db, {
    entryDate: '2026-11-07',
    memo: 'Nov rent',
    sourceType: 'manual',
    lines: [
      { accountCode: '6000', debitCents: 5_000 },
      { accountCode: '1010', creditCents: 5_000 },
    ],
  });
  postJournal(db, {
    entryDate: '2026-11-08',
    memo: 'Nov cost of sales',
    sourceType: 'manual',
    lines: [
      { accountCode: '5000', debitCents: 120_000 },
      { accountCode: '1300', creditCents: 120_000 },
    ],
  });

  const quote = createQuote(db, {
    partyName: 'ABC Ltd',
    caseDate: '2026-11-02',
    items: [
      { description: 'Consulting', qty: 1, unitPriceCents: 300_000, accountCode: '4000' },
    ],
  });
  const accepted = acceptQuote(db, { quoteNumber: quote.quotation.number });
  const invoice = issueInvoice(db, {
    quoteNumber: accepted.quotation.number,
    issueDate: '2026-11-12',
    dueDate: '2026-12-12',
  });
  recordPayment(db, {
    direction: 'in',
    partyName: 'ABC Ltd',
    paymentDate: '2026-11-15',
    amountCents: 300_000,
    method: 'bank',
    allocations: [
      { invoiceNumber: invoice.invoice.number, amountCents: 300_000 },
    ],
  });
  return { paths, platformDb, db, company };
}

test('buildReportPdfView produces content for all 7 T0 report types', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lobster-report-data-'));
  const { db, platformDb, company } = setupWithData(root);
  try {
    const period = '2026-11';
    const views = Object.fromEntries(
      REPORT_PDF_TYPES.map((type) => [
        type,
        buildReportPdfView(db, company, type, period),
      ]),
    ) as Record<ReportPdfType, ReturnType<typeof buildReportPdfView>>;

    for (const type of REPORT_PDF_TYPES) {
      assert.equal(views[type].type, type);
      assert.equal(views[type].period, period);
      assert.ok(views[type].sections.length > 0);
      const html = renderReportPdfHtml(views[type], company);
      assert.match(html, /<!doctype html>/);
      assert.ok(html.includes(views[type].title));
      assert.ok(html.length > 1000);
    }

    // journal-logic: trial balance balanced and entry sections present
    const jl = views['journal-logic'];
    assert.ok(jl.sections.length > 1);
    assert.ok(
      jl.sections[0]!.kpis?.some(
        (kpi) => kpi.label === '借貸平衡' && kpi.value === '是',
      ),
    );

    // asset-classification: fixed asset 1500 classified as tangible
    const ac = views['asset-classification'];
    const tangibleSection = ac.sections.find((s) =>
      s.heading.startsWith('有形資產'),
    );
    assert.ok(tangibleSection?.rows?.some((row) => row.code === '1500'));

    // ad-spend: 2026-11 marketing 100.00, previous 40.00
    const ad = views['ad-spend'];
    assert.ok(
      ad.sections[0]!.kpis?.some(
        (kpi) =>
          kpi.label.startsWith('廣告費支出') && kpi.value === 'HK$ 100.00',
      ),
    );
    const adRows = ad.sections[1]!.rows ?? [];
    assert.ok(adRows.some((row) => row.description === 'Nov IG ad'));

    // cost-reduction: includes 6300 current 100.00 previous 40.00
    const cr = views['cost-reduction'];
    const expenseRows = cr.sections[1]!.rows ?? [];
    const marketingRow = expenseRows.find((row) => row.code === '6300');
    assert.ok(marketingRow);
    assert.equal(marketingRow.current, '100.00');
    assert.equal(marketingRow.previous, '40.00');
    assert.equal(marketingRow.change, '+60.00');

    // profitability: revenue 8000.00, cogs 1200.00
    const pf = views.profitability;
    assert.ok(
      pf.sections[0]!.kpis?.some(
        (kpi) => kpi.label === '營業收入' && kpi.value === 'HK$ 8,000.00',
      ),
    );
    assert.ok(
      pf.sections[0]!.kpis?.some(
        (kpi) => kpi.label === '銷貨成本' && kpi.value === 'HK$ 1,200.00',
      ),
    );

    // automation-efficiency: at least 6 posted entries, 1 invoice
    const ae = views['automation-efficiency'];
    const stats = new Map(
      (ae.sections[0]!.rows ?? []).map((row) => [row.metric, Number(row.value)]),
    );
    assert.ok((stats.get('已過帳分錄') ?? 0) >= 6);
    assert.ok((stats.get('發票') ?? 0) >= 1);
    assert.ok(stats.has('本期審計事件'));
    assert.ok((stats.get('已作廢分錄') ?? -1) >= 0);

    // company-workflow: company data + audit summary
    const cw = views['company-workflow'];
    assert.ok(
      cw.sections.some((s) => s.heading === '公司資料'),
    );
    assert.ok(
      cw.sections.some((s) => s.heading === '本期審計摘要（按動作）'),
    );
  } finally {
    db.close();
    platformDb.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('renderReportPdf writes PDFs for all 7 types under exports/reports', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lobster-report-pdf-'));
  const { db, platformDb, company } = setupWithData(root);
  try {
    for (const type of REPORT_PDF_TYPES) {
      const artifact = await renderReportPdf(
        { root, db, company },
        { type, period: '2026-11' },
      );
      assert.ok(isPdf(artifact.pdfPath), `${type} should be a PDF`);
      assert.ok(
        artifact.pdfPath.includes(
          path.join('companies', 'TEST01', 'exports', 'reports', '2026-11'),
        ),
      );
      assert.ok(artifact.pdfPath.includes(`TEST01-report-${type}-2026-11.pdf`));
      assert.match(artifact.sha256, /^[0-9a-f]{64}$/);
      const actualSha = createHash('sha256')
        .update(fs.readFileSync(artifact.pdfPath))
        .digest('hex');
      assert.equal(artifact.sha256, actualSha);
      const html = fs.readFileSync(artifact.htmlPath, 'utf8');
      assert.match(html, /TAccount|政行助手|營商智庫|會計入帳邏輯|有形資產|廣告費|成本控制|盈利能力|Automation|服務流程/i);
      assert.equal(artifact.type, type);
      assert.equal(artifact.period, '2026-11');
    }

    const docs = db
      .prepare(
        "SELECT COUNT(*) AS total FROM documents WHERE doc_type = 'report_pdf'",
      )
      .get() as { total: number };
    assert.equal(docs.total, REPORT_PDF_TYPES.length);

    const audits = db
      .prepare(
        "SELECT COUNT(*) AS total FROM audit_log WHERE action = 'document.pdf-generated'",
      )
      .get() as { total: number };
    assert.ok(audits.total >= REPORT_PDF_TYPES.length);
  } finally {
    await closePdfRenderer();
    db.close();
    platformDb.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('CLI: report pdf --type ad-spend --period 2026-11', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lobster-report-cli-'));
  const repoRoot = path.resolve(
    path.dirname(new URL(import.meta.url).pathname),
    '..',
  );
  const { db, platformDb } = setupWithData(root);
  db.close();
  platformDb.close();

  const env = { ...process.env, LOBSTER_HOME: root };
  try {
    const out = execFileSync(
      process.execPath,
      [
        'src/cli/index.ts',
        'report',
        'pdf',
        '--company',
        'TEST01',
        '--type',
        'ad-spend',
        '--period',
        '2026-11',
        '--json',
      ],
      { cwd: repoRoot, env, encoding: 'utf8' },
    );
    const json = JSON.parse(out);
    assert.equal(json.type, 'ad-spend');
    assert.equal(json.period, '2026-11');
    assert.ok(isPdf(json.pdfPath));
    assert.match(json.sha256, /^[0-9a-f]{64}$/);

    // Chinese alias for report pdf
    const zhOut = execFileSync(
      process.execPath,
      [
        'src/cli/index.ts',
        '報表',
        'PDF',
        '--company',
        'TEST01',
        '--type',
        'profitability',
        '--period',
        '2026-11',
        '--json',
      ],
      { cwd: repoRoot, env, encoding: 'utf8' },
    );
    const zhJson = JSON.parse(zhOut);
    assert.equal(zhJson.type, 'profitability');
    assert.ok(isPdf(zhJson.pdfPath));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
