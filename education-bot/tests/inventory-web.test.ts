import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { openDatabase } from '../src/db/connection.ts';
import { initializeProject } from '../src/db/seed.ts';
import { companyDbPath, getProjectPaths } from '../src/lib/paths.ts';
import {
  createInventoryWebServer,
  closeInventoryWeb,
} from '../src/web/inventory-web.ts';
import {
  createProduct,
  getProductDetail,
} from '../src/services/products.ts';
import {
  getGoodsReceipt,
  confirmGoodsReceipt,
} from '../src/services/goods-receipts.ts';
import { createGoodsReceiptDraft } from '../src/services/goods-receipts.ts';
import { getStockBalance } from '../src/services/inventory-stock.ts';

test('inventory web admin: 入庫單 list/detail/edit/confirm + products + stock', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lobster-inv-web-'));
  const paths = getProjectPaths(root);
  initializeProject(paths);
  const db = openDatabase(companyDbPath(root, 'TEST01'));
  const server = createInventoryWebServer({ paths, companyCode: 'TEST01' });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  const base = `http://127.0.0.1:${port}`;

  const get = (url: string) => fetch(`${base}${url}`);
  const post = (url: string, fields: Record<string, string>) =>
    fetch(`${base}${url}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(fields).toString(),
      redirect: 'manual',
    });

  try {
    createProduct(db, {
      sku: 'A0016',
      name: '肥牛仔片',
      baseUnit: 'kg',
      costCents: 1_250,
      aliases: ['美國肥牛片'],
      units: [{ unit: '箱', factorToBase: 10 }],
    });
    createProduct(db, {
      sku: 'A0013',
      name: '牛腩肉',
      baseUnit: '盒',
      costCents: 2_300,
      aliases: ['牛腱肉'],
      units: [{ unit: '箱', factorToBase: 12 }],
    });
    createProduct(db, {
      sku: 'A0011',
      name: '雙喜',
      baseUnit: 'kg',
      costCents: 1_500,
      aliases: ['爽肉'],
    });

    const draft = createGoodsReceiptDraft(db, {
      lines: [
        { aiText: '美國肥牛片', qty: 4, unit: 'kg' },
        { aiText: '牛腩肉', qty: 8, unit: '盒' },
        { aiText: '澳洲和牛片', qty: 2, unit: 'kg' },
      ],
      receivedDate: '2026-10-31',
      invoiceDate: '2026-10-31',
      sourceKind: 'whatsapp',
    });
    const draftId = draft.receipt.id;
    const draftIdEnc = encodeURIComponent(draftId);

    // Root redirects to the goods receipt list.
    const rootRes = await fetch(`${base}/`, { redirect: 'manual' });
    assert.equal(rootRes.status, 303);
    assert.equal(rootRes.headers.get('location'), '/goods-receipts');

    // List page.
    const listHtml = await (await get('/goods-receipts')).text();
    assert.match(listHtml, /入庫單 \/ 進貨單/);
    assert.match(listHtml, /\(草稿\)/);
    assert.ok(listHtml.includes(draftId));

    // Detail page mirrors the 入庫單 admin screen.
    const detailHtml = await (await get(`/goods-receipts/${draftIdEnc}`)).text();
    assert.match(detailHtml, /入庫單 \(草稿\)/);
    assert.match(detailHtml, /美國肥牛片/);
    assert.match(detailHtml, /肥牛仔片/);
    assert.match(detailHtml, /A0016/);
    assert.match(detailHtml, /自動換算數/);
    assert.match(detailHtml, /庫存/);
    assert.match(detailHtml, /成本 HKD/);
    assert.match(detailHtml, /小計/);
    assert.match(detailHtml, /確認入庫/);
    assert.match(detailHtml, /儲存標題資料/);
    assert.match(detailHtml, /澳洲和牛片/);
    assert.match(detailHtml, /候選：/);

    // Edit header.
    let res = await post(`/goods-receipts/${draftIdEnc}/header`, {
      supplier: 'Ec trading',
      handler: '阿明',
      operator: 'oscar',
      invoiceDate: '2026-10-31',
      receivedDate: '2026-10-31',
      remark: '凍肉入庫',
    });
    assert.equal(res.status, 303);
    assert.match(res.headers.get('location') ?? '', /msg=/);
    let detail = getGoodsReceipt(db, draftId);
    assert.equal(detail.receipt.supplier_name_text, 'Ec trading');
    assert.equal(detail.receipt.handler, '阿明');
    assert.equal(detail.receipt.remark, '凍肉入庫');

    // Update line 1: cost 12.50 → 13.50 HKD, qty 5.
    res = await post(`/goods-receipts/${draftIdEnc}/items/1`, {
      product: 'A0016',
      qty: '5',
      unit: 'kg',
      cost: '13.50',
      discount: '0',
    });
    assert.equal(res.status, 303);
    detail = getGoodsReceipt(db, draftId);
    assert.equal(detail.items[0]?.qty, 5);
    assert.equal(detail.items[0]?.unit_cost_cents, 1_350);
    assert.equal(detail.items[0]?.amount_cents, 6_750);
    // Same product (already auto-matched): keep the auto label.
    assert.equal(detail.items[0]?.match_status, 'auto');

    // Map line 3 (unmatched) to A0016 → learns alias from AI text.
    res = await post(`/goods-receipts/${draftIdEnc}/items/3`, {
      product: 'A0016',
      qty: '2',
      unit: 'kg',
      cost: '12.50',
      discount: '0',
    });
    assert.equal(res.status, 303);
    detail = getGoodsReceipt(db, draftId);
    assert.equal(detail.items[2]?.product_id, getProductDetail(db, 'A0016').product.id);
    assert.equal(detail.items[2]?.match_status, 'manual');
    assert.ok(
      getProductDetail(db, 'A0016').aliases.some(
        (alias) => alias.alias === '澳洲和牛片' && alias.source === 'learned',
      ),
    );

    // Unconfigured unit (袋 for A0013) is saved as needs_review and blocks
    // confirmation until a conversion is configured.
    res = await post(`/goods-receipts/${draftIdEnc}/items/2`, {
      product: 'A0013',
      qty: '8',
      unit: '袋',
      cost: '23',
      discount: '0',
    });
    assert.equal(res.status, 303);
    assert.match(res.headers.get('location') ?? '', /msg=/);
    assert.equal(
      getGoodsReceipt(db, draftId).items[1]?.match_status,
      'needs_review',
    );

    // Fix line 2 back to 盒 + add a custom unit first via products page.
    res = await post('/products/A0013', {
      name: '牛腩肉',
      category: '',
      cost: '23.00',
      addAlias: '腩肉',
      convUnit: '袋',
      convFactor: '5',
      notes: '',
      active: '1',
    });
    assert.equal(res.status, 303);
    assert.match(res.headers.get('location') ?? '', /msg=/);
    res = await post(`/goods-receipts/${draftIdEnc}/items/2`, {
      product: 'A0013',
      qty: '2',
      unit: '袋',
      cost: '115',
      discount: '0',
    });
    assert.equal(res.headers.get('location')?.includes('err='), false);
    detail = getGoodsReceipt(db, draftId);
    assert.equal(detail.items[1]?.base_qty, 10); // 2 袋 × 5 盒
    assert.equal(detail.items[1]?.unit_cost_cents, 11_500);
    assert.equal(detail.items[1]?.amount_cents, 23_000);
    assert.notEqual(detail.items[1]?.match_status, 'needs_review');

    // Add a new line via the form (爽肉, 2 斤 → 1.2096 kg, auto latest cost).
    res = await post(`/goods-receipts/${draftIdEnc}/items`, {
      name: '爽肉',
      product: '',
      qty: '2',
      unit: '斤',
      cost: '',
      discount: '0',
    });
    assert.equal(res.status, 303);
    detail = getGoodsReceipt(db, draftId);
    const added = detail.items.find((item) => item.ai_text === '爽肉');
    assert.ok(added);
    assert.equal(added?.product_id, getProductDetail(db, 'A0011').product.id);
    assert.equal(added?.base_qty, 1.2096);
    assert.equal(added?.unit_cost_cents, 907);

    // Remove the added line.
    res = await post(`/goods-receipts/${draftIdEnc}/items/${added!.line_no}/delete`, {});
    assert.equal(res.status, 303);
    detail = getGoodsReceipt(db, draftId);
    assert.equal(detail.items.length, 3);

    // Confirm via the web form.
    res = await post(`/goods-receipts/${draftIdEnc}/confirm`, {
      supplier: 'Ec trading',
    });
    assert.equal(res.status, 303);
    const location = res.headers.get('location') ?? '';
    assert.match(location, /^\/goods-receipts\/HKCN0001%2F26\?msg=/);
    detail = getGoodsReceipt(db, 'HKCN0001/26');
    assert.equal(detail.receipt.status, 'posted');
    assert.equal(detail.receipt.supplier_id, detail.supplier?.id);
    // 6750 + 23000 + 2×1250 = 32250.
    assert.equal(detail.receipt.total_cents, 32_250);
    assert.ok(detail.bill);
    assert.ok(detail.journal);
    assert.equal(detail.journal?.entry_no.slice(0, 3), 'JE-');
    assert.equal(
      getStockBalance(db, getProductDetail(db, 'A0016').product.id).qty_on_hand,
      7,
    );
    assert.equal(
      getStockBalance(db, getProductDetail(db, 'A0013').product.id).qty_on_hand,
      10,
    );
    // Stock column on the posted page shows stock_before (snapshot).
    assert.equal(detail.items[0]?.stock_before, 0);

    const postedHtml = await (await get(location)).text();
    assert.match(postedHtml, /HKCN0001\/26/);
    assert.match(postedHtml, /已確認/);
    assert.match(postedHtml, /供應商帳單：<b>BILL-20261031-01<\/b>/);
    assert.match(postedHtml, /分錄：<b>JE-20261031-0001<\/b>/);
    assert.match(postedHtml, /下載進貨單 PDF/);
    assert.match(postedHtml, /\/goods-receipts\/[^"]+\/pdf/);
    assert.doesNotMatch(postedHtml, /確認入庫並出單/);

    // Posted receipts are read-only on the web page.
    res = await post(`/goods-receipts/HKCN0001%2F26/items/1/delete`, {});
    assert.equal(res.status, 303);
    assert.match(res.headers.get('location') ?? '', /err=/);

    // Products pages.
    const productsHtml = await (await get('/products')).text();
    assert.match(productsHtml, /產品主檔/);
    assert.match(productsHtml, /A0016/);
    assert.match(productsHtml, /肥牛仔片/);
    res = await post('/products', {
      sku: 'A0020',
      name: '和牛西冷',
      unit: 'kg',
      cost: '200.00',
      aliases: '和牛,西冷',
      conv: '箱=5',
    });
    assert.equal(res.status, 303);
    assert.match(res.headers.get('location') ?? '', /msg=/);
    const created = getProductDetail(db, 'A0020');
    assert.equal(created.product.default_cost_cents, 20_000);
    assert.equal(created.aliases.length, 2);
    assert.equal(created.units[0]?.factor_to_base, 5);

    const editHtml = await (await get('/products/A0016')).text();
    assert.match(editHtml, /肥牛仔片/);
    assert.match(editHtml, /美國肥牛片/);

    // Stock page.
    const stockHtml = await (await get('/stock')).text();
    assert.match(stockHtml, /目前庫存/);
    assert.match(stockHtml, /HKCN0001\/26/);
    assert.match(stockHtml, /最近庫存變動/);

    // 404.
    const notFound = await get('/nope');
    assert.equal(notFound.status, 404);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await closeInventoryWeb();
    db.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('web confirm errors redirect back with a message', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lobster-inv-web-err-'));
  const paths = getProjectPaths(root);
  initializeProject(paths);
  const db = openDatabase(companyDbPath(root, 'TEST01'));
  const server = createInventoryWebServer({ paths, companyCode: 'TEST01' });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  const base = `http://127.0.0.1:${port}`;
  try {
    const draft = createGoodsReceiptDraft(db, {
      lines: [{ aiText: '未知貨品', qty: 1, unit: 'kg' }],
      receivedDate: '2026-10-31',
    });
    const res = await fetch(
      `${base}/goods-receipts/${encodeURIComponent(draft.receipt.id)}/confirm`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ supplier: 'Ec trading' }).toString(),
        redirect: 'manual',
      },
    );
    assert.equal(res.status, 303);
    const loc = res.headers.get('location') ?? '';
    assert.match(loc, /err=/);
    assert.match(decodeURIComponent(loc), /unresolved product match/);
    // Draft still draft; confirm directly also fails.
    assert.equal(getGoodsReceipt(db, draft.receipt.id).receipt.status, 'draft');
    assert.throws(() =>
      confirmGoodsReceipt(db, draft.receipt.id, { supplierName: 'Ec trading' }),
    );
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await closeInventoryWeb();
    db.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
