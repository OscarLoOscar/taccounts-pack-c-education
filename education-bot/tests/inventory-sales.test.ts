import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Db } from '../src/db/connection.ts';
import { openDatabase } from '../src/db/connection.ts';
import { initializeProject } from '../src/db/seed.ts';
import { companyDbPath, getProjectPaths } from '../src/lib/paths.ts';
import { createProduct, getProductDetail } from '../src/services/products.ts';
import { intakeGoodsReceipt } from '../src/services/goods-receipt-intake.ts';
import { confirmGoodsReceipt } from '../src/services/goods-receipts.ts';
import {
  getStockBalance,
  listStockMovements,
} from '../src/services/inventory-stock.ts';
import {
  acceptQuote,
  createQuote,
} from '../src/services/quotes.ts';
import { issueInvoice } from '../src/services/invoices.ts';
import { voidInvoice } from '../src/services/voids.ts';
import { listJournalEntries, getJournalEntry } from '../src/services/journal.ts';

function setup(): { root: string; db: Db; cleanup: () => void } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lobster-inv-sales-'));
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

async function seedStock(db: Db): Promise<void> {
  createProduct(db, {
    sku: 'A0016',
    name: '肥牛仔片',
    baseUnit: 'kg',
    costCents: 1_250,
    aliases: ['美國肥牛片'],
  });
  createProduct(db, {
    sku: 'A0013',
    name: '牛腩肉',
    baseUnit: '盒',
    costCents: 2_300,
    aliases: ['牛腱肉'],
    units: [{ unit: '箱', factorToBase: 12 }],
  });
  const intake = await intakeGoodsReceipt(db, {
    extraction: {
      supplier_text: 'Ec trading',
      date_text: '2026-10-31',
      lines: [
        { raw_text: '美國肥牛片', qty_text: '4kg' },
        { raw_text: '牛腩肉', qty_text: '10盒' },
      ],
      confidence: 0.9,
      warnings: [],
    } as never,
  });
  assert.equal(intake.status, 'awaiting_confirm');
  if (intake.status !== 'awaiting_confirm') return;
  confirmGoodsReceipt(db, intake.receipt.receipt.id, {
    supplierName: 'Ec trading',
  });
}

test('invoice issue deducts stock (latest cost) and posts Dr 5000 / Cr 1300', async () => {
  const { db, cleanup } = setup();
  try {
    await seedStock(db);
    const product = getProductDetail(db, 'A0016').product;
    assert.equal(getStockBalance(db, product.id).qty_on_hand, 4);
    assert.equal(getStockBalance(db, product.id).last_cost_cents, 1_250);

    const quote = createQuote(db, {
      partyName: 'ABC Ltd',
      caseDate: '2026-11-20',
      items: [
        {
          description: '肥牛仔片',
          qty: 2,
          unitPriceCents: 20_000,
          accountCode: '4000',
        },
        {
          description: 'Consulting service',
          qty: 1,
          unitPriceCents: 50_000,
          accountCode: '4100',
        },
        {
          description: '牛腱肉',
          qty: 1,
          unitPriceCents: 3_000,
          accountCode: '4000',
        },
      ],
    });
    acceptQuote(db, { quoteNumber: quote.quotation.number });
    const invoice = issueInvoice(db, {
      quoteNumber: quote.quotation.number,
      issueDate: '2026-11-21',
    });
    assert.equal(invoice.invoice.status, 'issued');

    // 肥牛仔片: 4 − 2 = 2 kg. 牛腩肉: 10 − 1 = 9 盒. Consulting untouched.
    assert.equal(getStockBalance(db, product.id).qty_on_hand, 2);
    const boxProduct = getProductDetail(db, 'A0013').product;
    assert.equal(getStockBalance(db, boxProduct.id).qty_on_hand, 9);

    const outMovements = listStockMovements(db).filter(
      (m) => m.direction === 'out' && m.ref_type === 'invoice',
    );
    assert.equal(outMovements.length, 2);
    assert.ok(outMovements.every((m) => m.ref_no === invoice.invoice.number));
    const beefOut = outMovements.find((m) => m.product_id === product.id);
    assert.equal(beefOut?.qty_base, 2);
    assert.equal(beefOut?.unit_cost_cents, 1_250);
    assert.equal(beefOut?.amount_cents, 2_500);

    // COGS journal: Dr 5000 (2×1250 + 1×2300 = 4800) / Cr 1300.
    const entries = listJournalEntries(db).filter(
      (entry) => entry.source_type === 'invoice_cogs',
    );
    assert.equal(entries.length, 1);
    const cogs = getJournalEntry(db, entries[0]!.id);
    const debit = cogs.lines.find((line) => line.debit_cents > 0);
    const credit = cogs.lines.find((line) => line.credit_cents > 0);
    assert.equal(debit?.account_code, '5000');
    assert.equal(debit?.debit_cents, 4_800);
    assert.equal(credit?.account_code, '1300');
    assert.equal(credit?.credit_cents, 4_800);
    assert.equal(cogs.source_id, invoice.invoice.id);

    // Inventory account balance = 4×1250 + 10×2300 − 4800 = 23200.
    const account1300 = db
      .prepare(
        `SELECT COALESCE(SUM(jl.debit_cents - jl.credit_cents), 0) AS balance
         FROM journal_lines jl JOIN accounts a ON a.id = jl.account_id
         WHERE a.code = '1300'`,
      )
      .get() as { balance: number };
    assert.equal(account1300.balance, 4 * 1_250 + 10 * 2_300 - 4_800);
  } finally {
    cleanup();
  }
});

test('selling more than stock is allowed with a negative-stock warning', async () => {
  const { db, cleanup } = setup();
  try {
    await seedStock(db);
    const product = getProductDetail(db, 'A0016').product;
    const quote = createQuote(db, {
      partyName: 'ABC Ltd',
      caseDate: '2026-11-22',
      items: [
        {
          description: '肥牛仔片',
          qty: 10,
          unitPriceCents: 20_000,
          accountCode: '4000',
        },
      ],
    });
    acceptQuote(db, { quoteNumber: quote.quotation.number });
    const invoice = issueInvoice(db, {
      quoteNumber: quote.quotation.number,
      issueDate: '2026-11-22',
    });
    assert.equal(getStockBalance(db, product.id).qty_on_hand, -6);
    const audit = db
      .prepare(
        `SELECT after_json FROM audit_log
         WHERE action = 'invoice.issue' AND entity_id = ?`,
      )
      .get(invoice.invoice.id) as { after_json: string };
    const after = JSON.parse(audit.after_json) as {
      stock_movements: number;
      cogs_cents: number;
    };
    assert.equal(after.stock_movements, 1);
    assert.equal(after.cogs_cents, 10 * 1_250);
  } finally {
    cleanup();
  }
});

test('voiding an invoice restores stock and reverses the COGS journal once', async () => {
  const { db, cleanup } = setup();
  try {
    await seedStock(db);
    const product = getProductDetail(db, 'A0016').product;
    const quote = createQuote(db, {
      partyName: 'ABC Ltd',
      caseDate: '2026-11-23',
      items: [
        {
          description: '肥牛仔片',
          qty: 3,
          unitPriceCents: 20_000,
          accountCode: '4000',
        },
      ],
    });
    acceptQuote(db, { quoteNumber: quote.quotation.number });
    const invoice = issueInvoice(db, {
      quoteNumber: quote.quotation.number,
      issueDate: '2026-11-23',
    });
    assert.equal(getStockBalance(db, product.id).qty_on_hand, 1);

    const voided = voidInvoice(db, {
      invoiceNumber: invoice.invoice.number,
      reason: '打錯單',
    });
    assert.equal(voided.invoice.status, 'void');
    assert.equal(getStockBalance(db, product.id).qty_on_hand, 4);

    const restoreMovements = listStockMovements(db).filter(
      (m) => m.ref_type === 'invoice_void',
    );
    assert.equal(restoreMovements.length, 1);
    assert.equal(restoreMovements[0]?.qty_base, 3);

    const reversals = db
      .prepare(
        `SELECT id, source_type, source_id FROM journal_entries
         WHERE source_type = 'reversal'`,
      )
      .all() as Array<{ id: string; source_type: string; source_id: string }>;
    const cogsEntry = db
      .prepare(
        `SELECT id FROM journal_entries
         WHERE source_type = 'invoice_cogs' AND source_id = ?`,
      )
      .get(invoice.invoice.id) as { id: string };
    assert.ok(reversals.some((row) => row.source_id === cogsEntry.id));

    // Net inventory movement for the product is zero after void.
    const account1300 = db
      .prepare(
        `SELECT COALESCE(SUM(jl.debit_cents - jl.credit_cents), 0) AS balance
         FROM journal_lines jl JOIN accounts a ON a.id = jl.account_id
         WHERE a.code = '1300'`,
      )
      .get() as { balance: number };
    assert.equal(account1300.balance, 4 * 1_250 + 10 * 2_300);

    // Voiding again is a no-op (no double restore).
    voidInvoice(db, {
      invoiceNumber: invoice.invoice.number,
      reason: '再次作廢',
    });
    assert.equal(getStockBalance(db, product.id).qty_on_hand, 4);
    assert.equal(
      listStockMovements(db).filter((m) => m.ref_type === 'invoice_void').length,
      1,
    );
  } finally {
    cleanup();
  }
});
