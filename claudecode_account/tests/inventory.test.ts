import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import type { Db } from '../src/db/connection.ts';
import { openDatabase } from '../src/db/connection.ts';
import { initializeProject } from '../src/db/seed.ts';
import { companyDbPath, getProjectPaths } from '../src/lib/paths.ts';
import {
  createProduct,
  getProductDetail,
  learnProductAlias,
  matchProduct,
  updateProduct,
} from '../src/services/products.ts';
import {
  convertQtyToBase,
  factorToBase,
  normalizeProductText,
  parseQtyUnit,
  UnitConversionError,
} from '../src/services/inventory-units.ts';
import {
  adjustStock,
  getStockBalance,
  listStock,
  listStockMovements,
} from '../src/services/inventory-stock.ts';
import {
  addGoodsReceiptItem,
  applyGoodsReceiptCorrection,
  confirmGoodsReceipt,
  getGoodsReceipt,
  goodsReceiptSummaryText,
  parseCorrectionTemplate,
  removeGoodsReceiptItem,
  updateGoodsReceiptHeader,
  updateGoodsReceiptItem,
} from '../src/services/goods-receipts.ts';
import { intakeGoodsReceipt } from '../src/services/goods-receipt-intake.ts';
import { nextGoodsReceiptNumber } from '../src/services/numbering.ts';
import {
  OcrUnavailableError,
  normalizeGoodsReceiptExtraction,
  OLLAMA_SETUP_REMINDER,
  type GoodsReceiptOcr,
} from '../src/ocr/goods-receipt.ts';
import { getJournalEntry } from '../src/services/journal.ts';
import { getCompanyByCode } from '../src/repositories/platform-repo.ts';
import { renderGoodsReceiptPdf } from '../src/pdf/documents.ts';
import { closePdfRenderer } from '../src/pdf/render.ts';

function setup(): {
  root: string;
  db: Db;
  cleanup: () => void;
} {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lobster-inventory-'));
  const paths = getProjectPaths(root);
  initializeProject(paths);
  const db = openDatabase(companyDbPath(root, 'TEST01'));
  return {
    root,
    db,
    cleanup: () => {
      db.close();
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}

function seedProducts(db: Db): void {
  createProduct(db, {
    sku: 'A0013',
    name: '牛腩肉',
    baseUnit: '盒',
    costCents: 2_300,
    aliases: ['牛腱肉', '腩肉'],
    units: [{ unit: '箱', factorToBase: 12 }],
  });
  createProduct(db, {
    sku: 'A0012',
    name: '牛舌膏',
    baseUnit: '盒',
    costCents: 0,
    aliases: ['牛高膏'],
    units: [{ unit: '箱', factorToBase: 10 }],
  });
  createProduct(db, {
    sku: 'A0011',
    name: '雙喜',
    baseUnit: 'kg',
    costCents: 1_500,
    aliases: ['爽肉', '双喜'],
  });
  createProduct(db, {
    sku: 'A0016',
    name: '肥牛仔片',
    baseUnit: 'kg',
    costCents: 1_250,
    aliases: [
      '肥牛片腩肉',
      '美國肥牛片',
      '澳洲肥牛片',
      '巴西肥牛片',
    ],
  });
}

const DEMO_EXTRACTION = {
  supplier_text: null,
  date_text: '2026-10-31',
  lines: [
    { raw_text: '牛腱肉', qty_text: '8盒' },
    { raw_text: '牛高膏', qty_text: '6盒' },
    { raw_text: '爽肉', qty_text: '4kg' },
    { raw_text: '美國肥牛片', qty_text: '4kg' },
  ],
  confidence: 0.92,
  warnings: [],
};

test('product master: aliases, standard and custom unit conversion', () => {
  const { db, cleanup } = setup();
  try {
    seedProducts(db);
    assert.equal(getProductDetail(db, 'A0013').product.name, '牛腩肉');
    assert.equal(getProductDetail(db, 'A0013').aliases.length, 2);
    assert.equal(
      normalizeProductText(' 美國 肥牛片（凍） '),
      normalizeProductText('美国肥牛片冻'),
    );

    // Standard weight conversions: 1 斤 = 0.6048 kg, 1 磅 = 0.4536 kg.
    const kgProduct = getProductDetail(db, 'A0016').product;
    assert.equal(factorToBase(db, kgProduct, '斤'), 0.6048);
    assert.equal(factorToBase(db, kgProduct, '磅'), 0.4536);
    assert.equal(factorToBase(db, kgProduct, 'lb'), 0.4536);
    assert.equal(factorToBase(db, kgProduct, 'kg'), 1);
    const converted = convertQtyToBase(db, kgProduct, 2, '斤');
    assert.equal(converted.baseQty, 1.2096);
    assert.equal(converted.baseUnit, 'kg');

    // Product-specific conversion: 1 箱 = 12 盒.
    const boxProduct = getProductDetail(db, 'A0013').product;
    assert.equal(factorToBase(db, boxProduct, '箱'), 12);
    assert.equal(convertQtyToBase(db, boxProduct, 2, '箱').baseQty, 24);
    assert.throws(
      () => factorToBase(db, boxProduct, '斤'),
      UnitConversionError,
    );

    // A unit without a configured conversion fails loudly.
    assert.throws(() => factorToBase(db, kgProduct, '袋'), UnitConversionError);

    const parsed = parseQtyUnit('牛腱肉 8 斤');
    assert.equal(parsed.qty, 8);
    assert.equal(parsed.unit, '斤');
    assert.equal(parsed.rest, '牛腱肉');
    const parsedBox = parseQtyUnit('4盒');
    assert.equal(parsedBox.qty, 4);
    assert.equal(parsedBox.unit, '盒');
    assert.equal(parsedBox.rest, '');
  } finally {
    cleanup();
  }
});

test('product matching: exact SKU, name, alias, unique partial, ambiguous', () => {
  const { db, cleanup } = setup();
  try {
    seedProducts(db);
    assert.equal(matchProduct(db, 'a0013').method, 'sku');
    assert.equal(matchProduct(db, 'A0013').product?.sku, 'A0013');
    assert.equal(matchProduct(db, '牛腩肉').method, 'name');
    assert.equal(matchProduct(db, '美國肥牛片').product?.sku, 'A0016');
    assert.equal(matchProduct(db, '美國肥牛片').method, 'alias');
    assert.equal(matchProduct(db, '肥牛仔片').product?.sku, 'A0016');

    // Unique partial (alias inside longer text).
    const partial = matchProduct(db, '靚美國肥牛片');
    assert.equal(partial.product?.sku, 'A0016');
    assert.equal(partial.method, 'contains');

    // Ambiguous: 肉 matches several different products.
    const ambiguous = matchProduct(db, '肉');
    assert.equal(ambiguous.product, null);
    assert.ok(ambiguous.candidates.length >= 2);

    // Unknown text stays unmatched with no candidates.
    const unknown = matchProduct(db, '和牛西冷');
    assert.equal(unknown.product, null);
    assert.equal(unknown.candidates.length, 0);

    // Learning an alias sticks for the next delivery note.
    learnProductAlias(db, getProductDetail(db, 'A0016').product.id, '和牛西冷');
    assert.equal(matchProduct(db, '和牛西冷').product?.sku, 'A0016');
    assert.equal(matchProduct(db, '和牛西冷').method, 'alias');
  } finally {
    cleanup();
  }
});

test('goods receipt: AI intake draft, YES summary, confirm posts stock + bill + journal', async () => {
  const { db, cleanup } = setup();
  try {
    seedProducts(db);
    const intake = await intakeGoodsReceipt(db, {
      extraction: DEMO_EXTRACTION as never,
    });
    assert.equal(intake.status, 'awaiting_confirm');
    if (intake.status !== 'awaiting_confirm') return;
    const draft = intake.receipt;
    assert.equal(draft.receipt.status, 'draft');
    assert.equal(draft.receipt.received_date, '2026-10-31');
    assert.equal(draft.items.length, 4);
    assert.deepEqual(
      draft.items.map((item) => item.match_status),
      ['auto', 'auto', 'auto', 'auto'],
    );
    assert.deepEqual(
      draft.items.map((item) => [item.qty, item.unit, item.base_qty]),
      [
        [8, '盒', 8],
        [6, '盒', 6],
        [4, 'kg', 4],
        [4, 'kg', 4],
      ],
    );
    // Costs default from the product master; first receipt uses default cost.
    assert.deepEqual(
      draft.items.map((item) => item.unit_cost_cents),
      [2_300, 0, 1_500, 1_250],
    );
    assert.deepEqual(
      draft.items.map((item) => item.amount_cents),
      [18_400, 0, 6_000, 5_000],
    );
    assert.equal(draft.receipt.total_qty, 22);
    assert.equal(draft.receipt.total_cents, 29_400);

    const summary = goodsReceiptSummaryText(draft);
    assert.match(summary, /^供應商: /m);
    assert.match(summary, /^入倉日期: 2026-10-31$/m);
    assert.match(summary, /產品信息:/);
    assert.match(summary, /牛腱肉 8盒/);
    assert.match(summary, /美國肥牛片 4kg/);
    assert.match(summary, /正確回覆 yes/);

    // Confirm requires a supplier.
    assert.throws(
      () => confirmGoodsReceipt(db, draft.receipt.id, {}),
      /Supplier name is required/,
    );

    const posted = confirmGoodsReceipt(db, draft.receipt.id, {
      supplierName: 'Ec trading',
    });
    assert.equal(posted.receipt.status, 'posted');
    assert.equal(posted.receipt.number, 'HKCN0001/26');
    assert.equal(posted.supplier?.name, 'Ec trading');
    assert.equal(posted.receipt.total_cents, 29_400);
    assert.deepEqual(
      posted.items.map((item) => item.stock_before),
      [0, 0, 0, 0],
    );

    // Stock balances updated (latest cost per base unit).
    assert.equal(getStockBalance(db, getProductDetail(db, 'A0013').product.id).qty_on_hand, 8);
    assert.equal(getStockBalance(db, getProductDetail(db, 'A0013').product.id).last_cost_cents, 2_300);
    assert.equal(getStockBalance(db, getProductDetail(db, 'A0011').product.id).qty_on_hand, 4);
    assert.equal(getStockBalance(db, getProductDetail(db, 'A0016').product.id).qty_on_hand, 4);
    assert.equal(getProductDetail(db, 'A0016').product.last_cost_cents, 1_250);
    assert.equal(getProductDetail(db, 'A0016').stock.qty_on_hand, 4);

    const movements = listStockMovements(db);
    assert.equal(movements.length, 4);
    assert.ok(movements.every((m) => m.direction === 'in' && m.ref_type === 'goods_receipt'));
    assert.ok(movements.every((m) => m.ref_no === 'HKCN0001/26'));

    // Auto supplier bill: Dr 1300 Inventory / Cr 2000 Accounts Payable.
    assert.ok(posted.bill);
    assert.equal(posted.bill?.total_cents, 29_400);
    const billItems = db
      .prepare(
        `SELECT bi.amount_cents, a.code AS account_code
         FROM bill_items bi JOIN bills b ON b.id = bi.bill_id
         JOIN accounts a ON a.id = bi.account_id
         WHERE b.id = ? ORDER BY bi.line_no`,
      )
      .all(posted.bill!.id) as Array<{ amount_cents: number; account_code: string }>;
    assert.equal(billItems.length, 4);
    assert.ok(billItems.every((item) => item.account_code === '1300'));

    assert.ok(posted.journal);
    const journal = getJournalEntry(db, posted.journal!.id);
    assert.equal(journal.source_type, 'goods_receipt');
    const debit = journal.lines.find((line) => line.debit_cents > 0);
    const credit = journal.lines.find((line) => line.credit_cents > 0);
    assert.equal(debit?.account_code, '1300');
    assert.equal(debit?.debit_cents, 29_400);
    assert.equal(credit?.account_code, '2000');
    assert.equal(credit?.credit_cents, 29_400);
    assert.equal(credit?.party_id, posted.supplier?.id);

    // Double confirm is rejected.
    assert.throws(() => confirmGoodsReceipt(db, draft.receipt.id), /already posted/);

    // Posted receipts are read-only.
    assert.throws(
      () => addGoodsReceiptItem(db, draft.receipt.id, { aiText: 'x', qty: 1 }),
      /only draft/,
    );
  } finally {
    cleanup();
  }
});

test('latest-cost rule (最近來貨價) and product-specific box conversion', async () => {
  const { db, cleanup } = setup();
  try {
    seedProducts(db);
    const first = await intakeGoodsReceipt(db, {
      extraction: DEMO_EXTRACTION as never,
    });
    assert.equal(first.status, 'awaiting_confirm');
    if (first.status !== 'awaiting_confirm') return;
    confirmGoodsReceipt(db, first.receipt.receipt.id, { supplierName: 'Ec trading' });

    // Second delivery note: 牛腩肉 in 箱 (1 箱 = 12 盒).
    const second = await intakeGoodsReceipt(db, {
      extraction: {
        supplier_text: 'Ec trading',
        date_text: '2026-11-05',
        lines: [
          { raw_text: '牛腱肉', qty_text: '2箱' },
          { raw_text: '爽肉', qty_text: '2斤' },
        ],
        confidence: 0.9,
        warnings: [],
      } as never,
      receivedDate: '2026-11-05',
    });
    assert.equal(second.status, 'awaiting_confirm');
    if (second.status !== 'awaiting_confirm') return;
    const draft = second.receipt;
    assert.equal(draft.items[0]?.qty, 2);
    assert.equal(draft.items[0]?.unit, '箱');
    assert.equal(draft.items[0]?.base_qty, 24);
    // Auto cost per 箱 = last cost per 盒 (HK$23) × 12 = HK$276.
    assert.equal(draft.items[0]?.unit_cost_cents, 27_600);
    assert.equal(draft.items[0]?.amount_cents, 55_200);
    // 2 斤 of 爽肉: 1 斤 = 0.6048 kg → 1.2096 kg; cost per 斤 = 1500 × 0.6048 ≈ 907.
    assert.equal(draft.items[1]?.base_qty, 1.2096);
    assert.equal(draft.items[1]?.unit_cost_cents, 907);

    // Staff edits the box cost to HK$300 → HK$25 per 盒; latest cost updates.
    updateGoodsReceiptItem(db, draft.receipt.id, 1, { unitCostCents: 30_000 });
    const posted = confirmGoodsReceipt(db, draft.receipt.id, {
      supplierName: 'Ec trading',
    });
    assert.equal(posted.receipt.number, 'HKCN0002/26');
    const a0013 = getProductDetail(db, 'A0013');
    assert.equal(a0013.stock.qty_on_hand, 8 + 24);
    assert.equal(a0013.product.last_cost_cents, 2_500); // 30000 / 12 盒
    assert.equal(getStockBalance(db, a0013.product.id).last_cost_cents, 2_500);

    // Next draft auto-uses the newest cost (HK$25 / 盒).
    const third = await intakeGoodsReceipt(db, {
      extraction: {
        supplier_text: 'Ec trading',
        date_text: '2026-11-09',
        lines: [{ raw_text: '牛腩肉', qty_text: '1盒' }],
        confidence: 0.9,
        warnings: [],
      } as never,
    });
    assert.equal(third.status, 'awaiting_confirm');
    if (third.status !== 'awaiting_confirm') return;
    assert.equal(third.receipt.items[0]?.unit_cost_cents, 2_500);
    assert.equal(third.receipt.items[0]?.amount_cents, 2_500);

    // Same supplier reused; stock value uses latest cost.
    const stockA0013 = listStock(db).find((row) => row.sku === 'A0013');
    assert.equal(stockA0013?.qty_on_hand, 32);
    assert.equal(stockA0013?.stock_value_cents, 32 * 2_500);
  } finally {
    cleanup();
  }
});

test('unmatched/needs_review update semantics and correction template replacement', async () => {
  const { db, cleanup } = setup();
  try {
    seedProducts(db);
    const intake = await intakeGoodsReceipt(db, {
      extraction: {
        supplier_text: 'Ec trading',
        date_text: '2026-10-31',
        lines: [
          { raw_text: '澳洲和牛片', qty_text: '2kg' },
          { raw_text: '牛腩肉', qty_text: '3袋' },
        ],
        confidence: 0.8,
        warnings: [],
      } as never,
    });
    assert.equal(intake.status, 'awaiting_confirm');
    if (intake.status !== 'awaiting_confirm') return;
    const draft = intake.receipt;
    assert.equal(draft.items[0]?.match_status, 'unmatched');
    assert.equal(draft.items[1]?.match_status, 'needs_review');
    assert.equal(draft.items[1]?.product_id, getProductDetail(db, 'A0013').product.id);

    // Unmatched + needs_review both block confirmation.
    assert.throws(
      () => confirmGoodsReceipt(db, draft.receipt.id),
      /unresolved product match or unit conversion/,
    );

    // Manual product mapping learns the alias.
    const mapped = updateGoodsReceiptItem(db, draft.receipt.id, 1, {
      product: 'A0016',
    });
    assert.equal(mapped.items[0]?.match_status, 'manual');
    assert.equal(matchProduct(db, '澳洲和牛片').product?.sku, 'A0016');

    // Adding a configured unit fixes line 2.
    updateProduct(db, 'A0013', {
      units: [{ unit: '袋', factorToBase: 4 }],
    });
    const fixed = updateGoodsReceiptItem(db, draft.receipt.id, 2, {
      unit: '袋',
    });
    assert.equal(fixed.items[1]?.base_qty, 12);
    assert.notEqual(fixed.items[1]?.match_status, 'needs_review');
    assert.equal(fixed.items[1]?.amount_cents, 3 * 2_300);

    // Correction template replaces lines and header date/supplier.
    const template = parseCorrectionTemplate(
      '修改\n牛腱肉 2箱\n肥牛仔片 2斤\n日期 2026-11-02\n供應商 Ec trading',
    );
    assert.equal(template.lines.length, 2);
    assert.equal(template.receivedDate, '2026-11-02');
    assert.equal(template.supplierName, 'Ec trading');

    const corrected = applyGoodsReceiptCorrection(
      db,
      draft.receipt.id,
      '修改\n牛腱肉 2箱\n肥牛仔片 2斤\n日期 2026-11-02\n供應商 Ec trading',
    );
    assert.equal(corrected.items.length, 2);
    assert.equal(corrected.items[0]?.unit, '箱');
    assert.equal(corrected.items[0]?.base_qty, 24);
    assert.equal(corrected.items[1]?.base_qty, 1.2096);
    assert.equal(corrected.receipt.received_date, '2026-11-02');
    assert.equal(corrected.receipt.supplier_name_text, 'Ec trading');

    // Remove a line renumbers the rest.
    const removed = removeGoodsReceiptItem(db, draft.receipt.id, 1);
    assert.equal(removed.items.length, 1);
    assert.equal(removed.items[0]?.line_no, 1);

    // Header update on draft.
    const header = updateGoodsReceiptHeader(db, draft.receipt.id, {
      handler: '阿明',
      remark: '凍肉',
    });
    assert.equal(header.receipt.handler, '阿明');
    assert.equal(header.receipt.remark, '凍肉');

    const posted = confirmGoodsReceipt(db, draft.receipt.id);
    assert.equal(posted.receipt.number, 'HKCN0001/26');
    assert.equal(posted.receipt.supplier_id, posted.supplier?.id);
  } finally {
    cleanup();
  }
});

test('OCR: extraction normalisation, Ollama-unavailable reminder, injected OCR', async () => {
  const { db, cleanup } = setup();
  try {
    seedProducts(db);
    const normalized = normalizeGoodsReceiptExtraction({
      supplier_text: '  Ec trading ',
      date_text: '31/10/2026',
      lines: [
        { raw_text: '牛腱肉', qty_text: '8盒' },
        { name: '美國肥牛片', qty: 4, unit: 'kg' },
        '爽肉 4kg',
        { raw_text: '', qty_text: '1盒' },
      ],
      confidence: '85%',
      warnings: ['手寫較潦草'],
    });
    assert.equal(normalized.supplier_text, 'Ec trading');
    assert.equal(normalized.date_text, '2026-10-31');
    assert.equal(normalized.lines.length, 3);
    assert.deepEqual(normalized.lines[1], {
      raw_text: '美國肥牛片',
      qty_text: '4kg',
    });
    assert.equal(normalized.confidence, 0.85);
    assert.deepEqual(normalized.warnings, ['手寫較潦草']);

    // No Ollama daemon on this machine → graceful reminder, no crash.
    const unavailable = await intakeGoodsReceipt(db, {
      imagePath: path.join(os.tmpdir(), 'does-not-matter.jpg'),
      ocr: async () => {
        throw new OcrUnavailableError(OLLAMA_SETUP_REMINDER);
      },
    });
    assert.equal(unavailable.status, 'ocr_unavailable');
    if (unavailable.status === 'ocr_unavailable') {
      assert.match(unavailable.message, /Ollama/);
      assert.match(unavailable.message, /qwen3-vl:8b-instruct/);
    }

    // Other OCR failures → ocr_failed.
    const failed = await intakeGoodsReceipt(db, {
      imagePath: '/tmp/x.jpg',
      ocr: async () => {
        throw new Error('model crashed');
      },
    });
    assert.equal(failed.status, 'ocr_failed');

    // Empty extraction → ocr_failed with a retake hint.
    const empty = await intakeGoodsReceipt(db, {
      imagePath: '/tmp/x.jpg',
      ocr: async () => ({
        extraction: normalizeGoodsReceiptExtraction({ lines: [] }),
        rawText: '{}',
        model: 'qwen3-vl:8b-instruct',
      }),
    });
    assert.equal(empty.status, 'ocr_failed');

    // Injected OCR with lines (what Ollama will do once installed) → draft.
    const fakeOcr: GoodsReceiptOcr = async () => ({
      extraction: normalizeGoodsReceiptExtraction(DEMO_EXTRACTION),
      rawText: JSON.stringify(DEMO_EXTRACTION),
      model: 'qwen3-vl:8b-instruct',
    });
    const ok = await intakeGoodsReceipt(db, {
      imagePath: '/tmp/delivery-note.jpg',
      ocr: fakeOcr,
      sourceMessageId: 'msg-1',
    });
    assert.equal(ok.status, 'awaiting_confirm');
    if (ok.status === 'awaiting_confirm') {
      assert.equal(ok.receipt.receipt.ai_model, 'qwen3-vl:8b-instruct');
      assert.equal(ok.receipt.receipt.source_kind, 'whatsapp');
      assert.equal(ok.receipt.items.length, 4);
      assert.equal(ok.receipt.receipt.total_cents, 29_400);
    }
  } finally {
    cleanup();
  }
});

test('stock adjustments and HKCN yearly numbering', () => {
  const { db, cleanup } = setup();
  try {
    seedProducts(db);
    const added = adjustStock(db, {
      sku: 'A0011',
      qtyBase: 10,
      note: '期初',
      occurredAt: '2026-10-01',
    });
    assert.equal(added.balance.qty_on_hand, 10);
    const reduced = adjustStock(db, { sku: 'A0011', qtyBase: -2.5, note: '盤點' });
    assert.equal(reduced.balance.qty_on_hand, 7.5);
    assert.equal(
      listStockMovements(db, { sku: 'A0011' }).filter((m) => m.direction === 'adjustment')
        .length,
      2,
    );

    assert.equal(nextGoodsReceiptNumber(db, '2026-10-31'), 'HKCN0001/26');
    assert.equal(nextGoodsReceiptNumber(db, '2026-12-01'), 'HKCN0002/26');
    assert.equal(nextGoodsReceiptNumber(db, '2027-01-02'), 'HKCN0001/27');
    assert.equal(nextGoodsReceiptNumber(db, '2026-12-31'), 'HKCN0003/26');
  } finally {
    cleanup();
  }
});

test('CLI: Chinese aliases and JSON output for 入貨 flow', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lobster-inventory-cli-'));
  const repoRoot = path.resolve(
    path.dirname(new URL(import.meta.url).pathname),
    '..',
  );
  const run = (args: string[]): string =>
    execFileSync(process.execPath, ['src/cli/index.ts', ...args], {
      cwd: repoRoot,
      env: { ...process.env, LOBSTER_HOME: root },
      encoding: 'utf8',
    });
  try {
    const env = { ...process.env, LOBSTER_HOME: root };
    const initOut = execFileSync(process.execPath, ['src/cli/index.ts', 'init'], {
      cwd: repoRoot,
      env,
      encoding: 'utf8',
    });
    assert.match(initOut, /Company:\s+TEST01/);

    const addOut = run([
      '產品', '新增',
      '--company', 'TEST01',
      '--sku', 'A0016',
      '--name', '肥牛仔片',
      '--unit', 'kg',
      '--cost', '12.50',
      '--alias', '美國肥牛片',
      '--json',
    ]);
    const product = JSON.parse(addOut);
    assert.equal(product.product.sku, 'A0016');
    assert.equal(product.product.default_cost_cents, 1250);

    const extractPath = path.join(root, 'extract.json');
    fs.writeFileSync(
      extractPath,
      JSON.stringify({
        supplier_text: 'Ec trading',
        date_text: '2026-10-31',
        lines: [{ raw_text: '美國肥牛片', qty_text: '4kg' }],
        confidence: 0.9,
        warnings: [],
      }),
    );
    const intakeOut = run([
      '入貨', '接收',
      '--company', 'TEST01',
      '--extract', extractPath,
      '--json',
    ]);
    const intake = JSON.parse(intakeOut);
    assert.equal(intake.status, 'awaiting_confirm');
    const receiptId = intake.receipt.receipt.id as string;

    const confirmOut = run([
      '入貨', '確認',
      '--company', 'TEST01',
      '--id', receiptId,
      '--supplier', 'Ec trading',
      '--json',
    ]);
    const confirmed = JSON.parse(confirmOut);
    assert.equal(confirmed.receipt.number, 'HKCN0001/26');
    assert.equal(confirmed.receipt.total_cents, 5000);
    assert.equal(confirmed.bill.number, 'BILL-20261031-01');

    const stockOut = run(['庫存', '清單', '--company', 'TEST01', '--json']);
    const stock = JSON.parse(stockOut);
    assert.equal(stock.length, 1);
    assert.equal(stock[0].qty_on_hand, 4);
    assert.equal(stock[0].last_cost_cents, 1250);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('goods receipt PDF renders 進貨單 with HKCN number and totals', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lobster-grn-pdf-'));
  const paths = getProjectPaths(root);
  initializeProject(paths);
  const platformDb = openDatabase(paths.platformDb);
  const db = openDatabase(companyDbPath(root, 'TEST01'));
  try {
    const company = getCompanyByCode(platformDb, 'TEST01');
    assert.ok(company);
    seedProducts(db);
    const intake = await intakeGoodsReceipt(db, {
      extraction: DEMO_EXTRACTION as never,
    });
    assert.equal(intake.status, 'awaiting_confirm');
    if (intake.status !== 'awaiting_confirm') return;
    const posted = confirmGoodsReceipt(db, intake.receipt.receipt.id, {
      supplierName: 'Ec trading',
    });
    assert.equal(posted.receipt.number, 'HKCN0001/26');

    const artifact = await renderGoodsReceiptPdf(
      { root, db, company },
      'HKCN0001/26',
    );
    assert.ok(fs.existsSync(artifact.pdfPath));
    const header = fs.readFileSync(artifact.pdfPath).subarray(0, 5).toString('utf8');
    assert.equal(header, '%PDF-');
    const html = fs.readFileSync(artifact.htmlPath, 'utf8');
    assert.match(html, /進貨單/);
    assert.match(html, /HKCN0001\/26/);
    assert.match(html, /Ec trading/);
    assert.match(html, /294\.00/);
    assert.match(html, /8 盒/);
    assert.match(html, /4 kg/);
    assert.equal(
      (db.prepare('SELECT pdf_path FROM goods_receipts WHERE id = ?').get(posted.receipt.id) as { pdf_path: string }).pdf_path.length > 0,
      true,
    );
  } finally {
    await closePdfRenderer();
    db.close();
    platformDb.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
