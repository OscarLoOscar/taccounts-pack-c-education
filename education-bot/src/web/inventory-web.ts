import http from 'node:http';
import fs from 'node:fs';
import { URL } from 'node:url';
import type { ProjectPaths } from '../lib/paths.ts';
import { formatCents, parseHKDToCents } from '../lib/money.ts';
import { withCompany, withCompanyAsync } from '../services/company-context.ts';
import {
  addGoodsReceiptItem,
  confirmGoodsReceipt,
  getGoodsReceipt,
  listGoodsReceipts,
  removeGoodsReceiptItem,
  updateGoodsReceiptHeader,
  updateGoodsReceiptItem,
  type GoodsReceiptDetail,
  type GoodsReceiptItemView,
} from '../services/goods-receipts.ts';
import {
  createProduct,
  getProductDetail,
  listProducts,
  updateProduct,
  type ProductRow,
} from '../services/products.ts';
import {
  getStockBalance,
  listStock,
  listStockMovements,
} from '../services/inventory-stock.ts';
import {
  formatQtyNumber,
  normalizeUnit,
} from '../services/inventory-units.ts';
import { renderGoodsReceiptPdf } from '../pdf/documents.ts';
import { closePdfRenderer } from '../pdf/render.ts';

export type InventoryWebOptions = {
  paths: ProjectPaths;
  companyCode: string;
};

function esc(value: unknown): string {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function centsToInput(cents: number): string {
  return (Number(cents ?? 0) / 100).toFixed(2);
}

function layout(title: string, body: string, companyCode: string): string {
  return `<!doctype html>
<html lang="zh-Hant">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)} · 政行助手 後台</title>
<style>
  :root { --navy:#0f2f3f; --line:#d9e2ec; --bg:#f1f5f9; --muted:#52606d; --ok:#166534; --err:#991b1b; --accent:#0f766e; }
  * { box-sizing: border-box; }
  body { margin: 0; background: var(--bg); color: #1f2933; font: 14px/1.5 -apple-system, "PingFang TC", "Noto Sans TC", "Microsoft JhengHei", Arial, sans-serif; }
  header.top { background: var(--navy); color: #fff; padding: 12px 20px; display: flex; gap: 18px; align-items: center; flex-wrap: wrap; }
  header.top b { font-size: 16px; }
  header.top nav a { color: #d9e2ec; text-decoration: none; margin-right: 14px; font-weight: 600; }
  header.top nav a.active { color: #fff; text-decoration: underline; }
  header.top .co { margin-left: auto; opacity: .85; font-size: 13px; }
  main { max-width: 1280px; margin: 0 auto; padding: 18px 20px 40px; }
  .card { background: #fff; border: 1px solid var(--line); border-radius: 10px; padding: 16px 18px; margin-bottom: 16px; }
  h1 { font-size: 20px; margin: 0 0 10px; }
  h2 { font-size: 15px; margin: 0 0 10px; color: var(--navy); }
  table { width: 100%; border-collapse: collapse; font-size: 13px; }
  th, td { border-bottom: 1px solid var(--line); padding: 7px 6px; text-align: left; vertical-align: middle; }
  th { background: #e8f1f5; font-weight: 600; white-space: nowrap; }
  td.num, th.num { text-align: right; white-space: nowrap; }
  input[type=text], input[type=number], input[type=date], select, textarea { padding: 5px 7px; border: 1px solid #bcccdc; border-radius: 6px; font-size: 13px; font-family: inherit; }
  input.small { width: 80px; } input.tiny { width: 64px; }
  button { background: var(--navy); color: #fff; border: 0; border-radius: 7px; padding: 6px 12px; font-size: 13px; font-weight: 600; cursor: pointer; }
  button.secondary { background: #64748b; } button.danger { background: var(--err); } button.ok { background: var(--ok); }
  button:disabled { opacity: .5; cursor: not-allowed; }
  .grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 10px 16px; }
  .grid label { display: flex; flex-direction: column; gap: 3px; font-size: 12px; color: var(--muted); }
  .full { grid-column: 1 / -1; }
  .flash { padding: 9px 12px; border-radius: 8px; margin-bottom: 12px; font-weight: 600; }
  .flash.ok { background: #dcfce7; color: var(--ok); }
  .flash.err { background: #fee2e2; color: var(--err); }
  .pill { display: inline-block; padding: 1px 8px; border-radius: 999px; font-size: 11px; font-weight: 700; }
  .pill.draft { background: #fef3c7; color: #92400e; }
  .pill.posted { background: #dcfce7; color: var(--ok); }
  .pill.auto { background: #e0f2fe; color: #075985; }
  .pill.manual { background: #ede9fe; color: #5b21b6; }
  .pill.unmatched, .pill.needs_review { background: #fee2e2; color: var(--err); }
  .muted { color: var(--muted); font-size: 12px; }
  .row-actions { display: flex; gap: 5px; }
</style>
</head>
<body>
<header class="top">
  <b>政行助手 · 存貨後台</b>
  <nav>
    <a href="/goods-receipts">入庫單</a>
    <a href="/products">產品主檔</a>
    <a href="/stock">庫存</a>
  </nav>
  <span class="co">公司：${esc(companyCode)}</span>
</header>
<main>${body}</main>
</body>
</html>`;
}

function sendHtml(
  res: http.ServerResponse,
  status: number,
  html: string,
): void {
  res.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(html);
}

function redirect(
  res: http.ServerResponse,
  location: string,
): void {
  res.writeHead(303, { Location: location });
  res.end();
}

async function readForm(
  req: http.IncomingMessage,
): Promise<URLSearchParams> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
}

function flashHtml(url: URL): string {
  const msg = url.searchParams.get('msg');
  const err = url.searchParams.get('err');
  const parts: string[] = [];
  if (msg) parts.push(`<div class="flash ok">${esc(msg)}</div>`);
  if (err) parts.push(`<div class="flash err">${esc(err)}</div>`);
  return parts.join('');
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// ── pages ───────────────────────────────────────────────────────────

function renderListPage(
  rows: ReturnType<typeof listGoodsReceipts>,
  url: URL,
): string {
  const body = rows.length
    ? rows
        .map(
          (row) => `<tr>
  <td><a href="/goods-receipts/${encodeURIComponent(row.number ?? row.id)}">${esc(row.number ?? '(草稿)')}</a></td>
  <td><span class="pill ${esc(row.status)}">${esc(row.status)}</span></td>
  <td>${esc(row.received_date)}</td>
  <td>${esc(row.supplier_name_text ?? '-')}</td>
  <td class="num">${esc(formatQtyNumber(row.total_qty))}</td>
  <td class="num">HK$${esc(formatCents(row.total_cents))}</td>
  <td>${esc(row.source_kind)}</td>
  <td class="muted">${esc(row.created_at.slice(0, 16).replace('T', ' '))}</td>
</tr>`,
        )
        .join('')
    : '<tr><td colspan="8" class="muted">仲未有入庫單。喺 WhatsApp 傳送手寫送貨單相片（caption：入貨）或建立草稿。</td></tr>';

  return `
  ${flashHtml(url)}
  <div class="card">
    <h1>入庫單 / 進貨單</h1>
    <p class="muted">AI 入貨（WhatsApp 相片）會自動建立草稿並同步到呢個頁面。</p>
    <table>
      <thead><tr>
        <th>文件編號</th><th>狀態</th><th>入庫日期</th><th>供應商</th>
        <th class="num">數量</th><th class="num">總額</th><th>來源</th><th>建立時間</th>
      </tr></thead>
      <tbody>${body}</tbody>
    </table>
  </div>`;
}

function itemRowHtml(
  detail: GoodsReceiptDetail,
  item: GoodsReceiptItemView,
  products: ProductRow[],
  editable: boolean,
  stockByProduct: Map<string, number>,
): string {
  const productOptions = [
    `<option value="">— 未配對 —</option>`,
    ...products.map(
      (p) =>
        `<option value="${esc(p.sku)}" ${p.id === item.product_id ? 'selected' : ''}>${esc(p.sku)} ${esc(p.name)}</option>`,
    ),
  ].join('');
  const stockDisplay =
    item.stock_before !== null
      ? formatQtyNumber(item.stock_before)
      : item.product_id
        ? formatQtyNumber(stockByProduct.get(item.product_id) ?? 0)
        : '0';
  if (!editable) {
    return `<tr>
  <td>${item.line_no}</td>
  <td>${esc(item.ai_text)}</td>
  <td>${esc(item.product_name ?? '-')} <span class="muted">${esc(item.sku ?? '')}</span></td>
  <td><span class="pill ${esc(item.match_status)}">${esc(item.match_status)}</span></td>
  <td class="num">${esc(formatQtyNumber(item.qty))}</td>
  <td>${esc(item.unit)}</td>
  <td class="num">${esc(formatQtyNumber(item.base_qty))} ${esc(item.base_unit ?? '')}</td>
  <td class="num">${esc(stockDisplay)}</td>
  <td class="num">HK$${esc(formatCents(item.unit_cost_cents))}</td>
  <td class="num">${esc(item.discount_pct)}%</td>
  <td class="num">HK$${esc(formatCents(item.amount_cents))}</td>
  <td></td>
</tr>`;
  }
  const formId = `row-${item.line_no}`;
  const delId = `del-${item.line_no}`;
  const action = `/goods-receipts/${encodeURIComponent(detail.receipt.id)}/items/${item.line_no}`;
  const delAction = `/goods-receipts/${encodeURIComponent(detail.receipt.id)}/items/${item.line_no}/delete`;
  return `<tr>
  <td>${item.line_no}
    <form id="${formId}" method="post" action="${action}"></form>
    <form id="${delId}" method="post" action="${delAction}"></form>
  </td>
  <td>${esc(item.ai_text)}${item.matched_candidates_json ? `<div class="muted">候選：${esc(candidateText(item.matched_candidates_json))}</div>` : ''}</td>
  <td><select name="product" form="${formId}">${productOptions}</select></td>
  <td><span class="pill ${esc(item.match_status)}">${esc(item.match_status)}</span></td>
  <td><input class="small" type="number" step="any" min="0.0001" name="qty" value="${esc(formatQtyNumber(item.qty))}" form="${formId}"></td>
  <td><input class="tiny" type="text" name="unit" value="${esc(item.unit)}" form="${formId}"></td>
  <td class="num">${esc(formatQtyNumber(item.base_qty))} ${esc(item.base_unit ?? '')}</td>
  <td class="num">${esc(stockDisplay)}</td>
  <td><input class="small" type="text" name="cost" value="${esc(centsToInput(item.unit_cost_cents))}" form="${formId}"></td>
  <td><input class="tiny" type="number" step="any" min="0" max="100" name="discount" value="${esc(item.discount_pct)}" form="${formId}"></td>
  <td class="num">HK$${esc(formatCents(item.amount_cents))}</td>
  <td><div class="row-actions">
    <button type="submit" form="${formId}">更新</button>
    <button type="submit" class="danger" form="${delId}">刪除</button>
  </div></td>
</tr>`;
}

function candidateText(json: string | null): string {
  if (!json) return '';
  try {
    const rows = JSON.parse(json) as Array<{ sku?: string; name?: string }>;
    return rows
      .slice(0, 4)
      .map((row) => `${row.sku ?? ''} ${row.name ?? ''}`.trim())
      .join('、');
  } catch {
    return '';
  }
}

function renderDetailPage(
  detail: GoodsReceiptDetail,
  products: ProductRow[],
  stockByProduct: Map<string, number>,
  url: URL,
): string {
  const receipt = detail.receipt;
  const editable = receipt.status === 'draft';
  const idEnc = encodeURIComponent(receipt.id);
  const rows = detail.items
    .map((item) =>
      itemRowHtml(detail, item, products, editable, stockByProduct),
    )
    .join('');

  const header = editable
    ? `<form method="post" action="/goods-receipts/${idEnc}/header">
        <div class="grid">
          <label>供應商 <input type="text" name="supplier" value="${esc(receipt.supplier_name_text ?? '')}" placeholder="例：Ec trading"></label>
          <label>經手人 <input type="text" name="handler" value="${esc(receipt.handler ?? '')}"></label>
          <label>操作人 <input type="text" name="operator" value="${esc(receipt.operator ?? '')}"></label>
          <label>發票日期 <input type="date" name="invoiceDate" value="${esc(receipt.invoice_date ?? '')}"></label>
          <label>入庫日期 <input type="date" name="receivedDate" value="${esc(receipt.received_date)}"></label>
          <label>備註 <input type="text" name="remark" value="${esc(receipt.remark ?? '')}"></label>
        </div>
        <p><button type="submit" class="secondary">儲存標題資料</button></p>
      </form>`
    : `<div class="grid">
        <label>供應商 <b>${esc(detail.supplier?.name ?? receipt.supplier_name_text ?? '-')}</b></label>
        <label>經手人 <b>${esc(receipt.handler ?? '-')}</b></label>
        <label>操作人 <b>${esc(receipt.operator ?? '-')}</b></label>
        <label>發票日期 <b>${esc(receipt.invoice_date ?? '-')}</b></label>
        <label>入庫日期 <b>${esc(receipt.received_date)}</b></label>
        <label>備註 <b>${esc(receipt.remark ?? '-')}</b></label>
      </div>`;

  const addForm = editable
    ? `<div class="card">
    <h2>新增貨品行</h2>
    <form method="post" action="/goods-receipts/${idEnc}/items">
      <div class="grid">
        <label>AI／貨品名稱 <input type="text" name="name" placeholder="例：美國肥牛片"></label>
        <label>配對產品（可選） <select name="product">
          <option value="">— 自動配對 —</option>
          ${products.map((p) => `<option value="${esc(p.sku)}">${esc(p.sku)} ${esc(p.name)}</option>`).join('')}
        </select></label>
        <label>數量 <input type="number" step="any" min="0.0001" name="qty" required></label>
        <label>單位 <input type="text" name="unit" placeholder="盒 / kg / 箱 / 斤"></label>
        <label>成本 HKD（每單位） <input type="text" name="cost" placeholder="可留空用最近來貨價"></label>
        <label>折扣 % <input type="number" step="any" min="0" max="100" name="discount" value="0"></label>
      </div>
      <p><button type="submit">新增行</button></p>
    </form>
  </div>`
    : '';

  const confirmForm = editable
    ? `<div class="card">
    <h2>確認入庫</h2>
    <p class="muted">確認後會：分配 HKCN####/YY 進貨單號、自動入庫存（最近來貨價）、自動出供應商帳單及分錄（Dr 1300 存貨 / Cr 2000 應付）。</p>
    <form method="post" action="/goods-receipts/${idEnc}/confirm">
      <label>供應商 <input type="text" name="supplier" value="${esc(receipt.supplier_name_text ?? '')}" placeholder="例：Ec trading" required></label>
      <button type="submit" class="ok">確認入庫並出單</button>
    </form>
  </div>`
    : '';

  const postedInfo = !editable
    ? `<div class="card">
    <h2>已確認</h2>
    <p>文件編號：<b>${esc(receipt.number ?? '-')}</b>　供應商帳單：<b>${esc(detail.bill?.number ?? '-')}</b>　分錄：<b>${esc(detail.journal?.entry_no ?? '-')}</b></p>
    <p><a href="/goods-receipts/${idEnc}/pdf">下載進貨單 PDF</a></p>
  </div>`
    : '';

  const warnings = detail.warnings.length
    ? `<div class="flash err">${detail.warnings.map((w) => esc(w)).join('<br>')}</div>`
    : '';

  return `
  ${flashHtml(url)}
  ${warnings}
  <div class="card">
    <h1>入庫單 ${esc(receipt.number ?? '(草稿)')} <span class="pill ${esc(receipt.status)}">${esc(receipt.status)}</span></h1>
    <p class="muted">合計數量 ${esc(formatQtyNumber(receipt.total_qty))}　合計金額 HK$${esc(formatCents(receipt.total_cents))}　草稿 ID：${esc(receipt.id)}</p>
    ${header}
  </div>

  <div class="card">
    <h2>貨品明細（AI 入貨同步）</h2>
    <div style="overflow-x:auto">
    <table>
      <thead><tr>
        <th>#</th><th>AI 入貨</th><th>產品（SKU）</th><th>匹配</th>
        <th class="num">數量</th><th>單位</th><th class="num">自動換算數</th>
        <th class="num">庫存</th><th class="num">成本 HKD</th><th class="num">折扣</th>
        <th class="num">小計</th><th>操作</th>
      </tr></thead>
      <tbody>${rows || '<tr><td colspan="12" class="muted">未有貨品行</td></tr>'}</tbody>
    </table>
    </div>
  </div>

  ${addForm}
  ${confirmForm}
  ${postedInfo}
  <p><a href="/goods-receipts">← 返回入庫單清單</a></p>`;
}

function renderProductsPage(
  products: Array<{
    product: ProductRow;
    aliases: string[];
    units: string[];
    qty: number;
  }>,
  url: URL,
): string {
  const rows = products
    .map(
      (row) => `<tr>
  <td><a href="/products/${encodeURIComponent(row.product.sku)}">${esc(row.product.sku)}</a></td>
  <td>${esc(row.product.name)}</td>
  <td>${esc(row.product.base_unit)}</td>
  <td>${esc(row.aliases.join('、') || '-')}</td>
  <td>${esc(row.units.join('、') || '-')}</td>
  <td class="num">${esc(formatQtyNumber(row.qty))} ${esc(row.product.base_unit)}</td>
  <td class="num">HK$${esc(formatCents(row.product.last_cost_cents))}</td>
  <td class="num">HK$${esc(formatCents(row.product.default_cost_cents))}</td>
  <td>${row.product.active ? '啟用' : '停用'}</td>
</tr>`,
    )
    .join('');
  return `
  ${flashHtml(url)}
  <div class="card">
    <h1>產品主檔</h1>
    <table>
      <thead><tr><th>SKU</th><th>名稱</th><th>基本單位</th><th>別名（AI 配對）</th><th>換算</th><th class="num">庫存</th><th class="num">最近來貨價</th><th class="num">預設成本</th><th>狀態</th></tr></thead>
      <tbody>${rows || '<tr><td colspan="9" class="muted">未有產品</td></tr>'}</tbody>
    </table>
  </div>
  <div class="card">
    <h2>新增產品</h2>
    <form method="post" action="/products">
      <div class="grid">
        <label>SKU（可留空自動 A0001…） <input type="text" name="sku" placeholder="例：A0016"></label>
        <label>名稱 <input type="text" name="name" required placeholder="例：肥牛仔片"></label>
        <label>基本單位 <input type="text" name="unit" required placeholder="盒 / kg"></label>
        <label>成本 HKD（每基本單位） <input type="text" name="cost" placeholder="12.50"></label>
        <label>別名（逗號分隔） <input type="text" name="aliases" placeholder="美國肥牛片,澳洲肥牛片"></label>
        <label>自訂換算（例：箱=12） <input type="text" name="conv" placeholder="箱=12"></label>
      </div>
      <p><button type="submit">新增產品</button></p>
    </form>
  </div>`;
}

function renderProductEditPage(
  detail: ReturnType<typeof getProductDetail>,
  url: URL,
): string {
  const p = detail.product;
  const skuEnc = encodeURIComponent(p.sku);
  return `
  ${flashHtml(url)}
  <div class="card">
    <h1>${esc(p.sku)} · ${esc(p.name)}</h1>
    <p class="muted">目前庫存：${esc(formatQtyNumber(detail.stock.qty_on_hand))} ${esc(p.base_unit)}　最近來貨價：HK$${esc(formatCents(detail.stock.last_cost_cents))}</p>
    <form method="post" action="/products/${skuEnc}">
      <div class="grid">
        <label>名稱 <input type="text" name="name" value="${esc(p.name)}" required></label>
        <label>類別 <input type="text" name="category" value="${esc(p.category ?? '')}"></label>
        <label>預設成本 HKD <input type="text" name="cost" value="${esc(centsToInput(p.default_cost_cents))}"></label>
        <label>新增別名 <input type="text" name="addAlias" placeholder="例：巴西肥牛片"></label>
        <label>換算單位 <input type="text" name="convUnit" placeholder="例：箱"></label>
        <label>1 換算單位 = 幾多 ${esc(p.base_unit)} <input type="number" step="any" min="0.0001" name="convFactor" placeholder="例：12"></label>
        <label class="full">備註 <input type="text" name="notes" value="${esc(p.notes ?? '')}"></label>
        <label>狀態 <select name="active"><option value="1" ${p.active ? 'selected' : ''}>啟用</option><option value="0" ${!p.active ? 'selected' : ''}>停用</option></select></label>
      </div>
      <p><button type="submit">儲存產品</button></p>
    </form>
    <p class="muted">別名：${esc(detail.aliases.map((a) => `${a.alias}（${a.source}）`).join('、') || '-')}</p>
    <p class="muted">換算：${esc(detail.units.map((u) => `1 ${u.unit} = ${formatQtyNumber(u.factor_to_base)} ${p.base_unit}`).join('、') || '-')}</p>
  </div>
  <p><a href="/products">← 返回產品主檔</a></p>`;
}

function renderStockPage(
  stock: ReturnType<typeof listStock>,
  movements: ReturnType<typeof listStockMovements>,
  url: URL,
): string {
  const stockRows = stock
    .map(
      (row) => `<tr>
  <td>${esc(row.sku)}</td><td>${esc(row.name)}</td>
  <td class="num">${esc(formatQtyNumber(row.qty_on_hand))} ${esc(row.base_unit)}</td>
  <td class="num">HK$${esc(formatCents(row.last_cost_cents))}</td>
  <td class="num">HK$${esc(formatCents(row.stock_value_cents))}</td>
</tr>`,
    )
    .join('');
  const moveRows = movements
    .map(
      (m) => `<tr>
  <td>${esc(m.occurred_at)}</td><td>${esc(m.sku)} ${esc(m.name)}</td>
  <td>${esc(m.direction)}</td>
  <td class="num">${esc(formatQtyNumber(m.qty))} ${esc(m.unit)}</td>
  <td class="num">${esc(formatQtyNumber(m.qty_base))}</td>
  <td class="num">HK$${esc(formatCents(m.unit_cost_cents))}</td>
  <td class="num">HK$${esc(formatCents(m.amount_cents))}</td>
  <td>${esc(m.ref_type)} ${esc(m.ref_no ?? '')}</td>
</tr>`,
    )
    .join('');
  return `
  ${flashHtml(url)}
  <div class="card">
    <h1>目前庫存</h1>
    <table>
      <thead><tr><th>SKU</th><th>名稱</th><th class="num">數量</th><th class="num">最近來貨價</th><th class="num">存貨值</th></tr></thead>
      <tbody>${stockRows || '<tr><td colspan="5" class="muted">未有產品</td></tr>'}</tbody>
    </table>
  </div>
  <div class="card">
    <h2>最近庫存變動</h2>
    <table>
      <thead><tr><th>日期</th><th>貨品</th><th>方向</th><th class="num">數量</th><th class="num">基本數量</th><th class="num">單位成本</th><th class="num">金額</th><th>來源</th></tr></thead>
      <tbody>${moveRows || '<tr><td colspan="8" class="muted">未有庫存變動</td></tr>'}</tbody>
    </table>
  </div>`;
}

// ── request handling ────────────────────────────────────────────────

export function createInventoryWebServer(
  options: InventoryWebOptions,
): http.Server {
  const { paths, companyCode } = options;

  async function handle(
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const method = (req.method ?? 'GET').toUpperCase();
    const pathname = url.pathname.replace(/\/+$/, '') || '/';

    if (method === 'GET' && pathname === '/') {
      redirect(res, '/goods-receipts');
      return;
    }

    if (method === 'GET' && pathname === '/goods-receipts') {
      const rows = withCompany(paths, companyCode, ({ db }) =>
        listGoodsReceipts(db),
      );
      sendHtml(
        res,
        200,
        layout('入庫單', renderListPage(rows, url), companyCode),
      );
      return;
    }

    let match = pathname.match(/^\/goods-receipts\/([^/]+)$/);
    if (method === 'GET' && match?.[1]) {
      const id = decodeURIComponent(match[1]);
      const payload = withCompany(paths, companyCode, ({ db }) => {
        const detail = getGoodsReceipt(db, id);
        const products = listProducts(db);
        const stock = new Map<string, number>();
        for (const p of products) {
          stock.set(p.id, getStockBalance(db, p.id).qty_on_hand);
        }
        return { detail, products, stock };
      });
      sendHtml(
        res,
        200,
        layout(
          `入庫單 ${payload.detail.receipt.number ?? '(草稿)'}`,
          renderDetailPage(
            payload.detail,
            payload.products,
            payload.stock,
            url,
          ),
          companyCode,
        ),
      );
      return;
    }

    match = pathname.match(/^\/goods-receipts\/([^/]+)\/header$/);
    if (method === 'POST' && match?.[1]) {
      const id = decodeURIComponent(match[1]);
      const form = await readForm(req);
      const back = `/goods-receipts/${encodeURIComponent(id)}`;
      try {
        withCompany(paths, companyCode, ({ db }) => {
          updateGoodsReceiptHeader(db, id, {
            supplierName: form.get('supplier') ?? '',
            handler: form.get('handler') ?? '',
            operator: form.get('operator') ?? '',
            invoiceDate: form.get('invoiceDate') || null,
            receivedDate: form.get('receivedDate') || undefined,
            remark: form.get('remark') ?? '',
          });
        });
        redirect(res, `${back}?msg=${encodeURIComponent('已儲存標題資料')}`);
      } catch (error) {
        redirect(res, `${back}?err=${encodeURIComponent(errorMessage(error))}`);
      }
      return;
    }

    match = pathname.match(/^\/goods-receipts\/([^/]+)\/items$/);
    if (method === 'POST' && match?.[1]) {
      const id = decodeURIComponent(match[1]);
      const form = await readForm(req);
      const back = `/goods-receipts/${encodeURIComponent(id)}`;
      try {
        withCompany(paths, companyCode, ({ db }) => {
          const costRaw = (form.get('cost') ?? '').trim();
          const productSku = (form.get('product') ?? '').trim();
          const name = (form.get('name') ?? '').trim();
          addGoodsReceiptItem(db, id, {
            aiText: name || undefined,
            product: productSku || undefined,
            qty: Number(form.get('qty')),
            unit: (form.get('unit') ?? '').trim() || null,
            unitCostCents: costRaw ? parseHKDToCents(costRaw) : undefined,
            discountPct: Number(form.get('discount') ?? '0') || 0,
          });
        });
        redirect(res, `${back}?msg=${encodeURIComponent('已新增貨品行')}`);
      } catch (error) {
        redirect(res, `${back}?err=${encodeURIComponent(errorMessage(error))}`);
      }
      return;
    }

    match = pathname.match(/^\/goods-receipts\/([^/]+)\/items\/([^/]+)$/);
    if (method === 'POST' && match?.[1] && match[2]) {
      const id = decodeURIComponent(match[1]);
      const line = decodeURIComponent(match[2]);
      const form = await readForm(req);
      const back = `/goods-receipts/${encodeURIComponent(id)}`;
      try {
        withCompany(paths, companyCode, ({ db }) => {
          const lineRef = /^\d+$/.test(line) ? Number(line) : line;
          const costRaw = (form.get('cost') ?? '').trim();
          const productSku = (form.get('product') ?? '').trim();
          const qtyRaw = (form.get('qty') ?? '').trim();
          const unitRaw = (form.get('unit') ?? '').trim();
          const discountRaw = (form.get('discount') ?? '').trim();
          updateGoodsReceiptItem(db, id, lineRef, {
            product: productSku || null,
            qty: qtyRaw ? Number(qtyRaw) : undefined,
            unit: unitRaw || undefined,
            unitCostCents: costRaw ? parseHKDToCents(costRaw) : undefined,
            discountPct: discountRaw ? Number(discountRaw) : undefined,
          });
        });
        redirect(res, `${back}?msg=${encodeURIComponent('已更新貨品行')}`);
      } catch (error) {
        redirect(res, `${back}?err=${encodeURIComponent(errorMessage(error))}`);
      }
      return;
    }

    match = pathname.match(/^\/goods-receipts\/([^/]+)\/items\/([^/]+)\/delete$/);
    if (method === 'POST' && match?.[1] && match[2]) {
      const id = decodeURIComponent(match[1]);
      const line = decodeURIComponent(match[2]);
      const back = `/goods-receipts/${encodeURIComponent(id)}`;
      try {
        withCompany(paths, companyCode, ({ db }) => {
          const lineRef = /^\d+$/.test(line) ? Number(line) : line;
          removeGoodsReceiptItem(db, id, lineRef);
        });
        redirect(res, `${back}?msg=${encodeURIComponent('已刪除貨品行')}`);
      } catch (error) {
        redirect(res, `${back}?err=${encodeURIComponent(errorMessage(error))}`);
      }
      return;
    }

    match = pathname.match(/^\/goods-receipts\/([^/]+)\/confirm$/);
    if (method === 'POST' && match?.[1]) {
      const id = decodeURIComponent(match[1]);
      const form = await readForm(req);
      const supplier = (form.get('supplier') ?? '').trim();
      const back = `/goods-receipts/${encodeURIComponent(id)}`;
      try {
        const result = withCompany(paths, companyCode, ({ db }) =>
          confirmGoodsReceipt(db, id, {
            supplierName: supplier || undefined,
          }),
        );
        redirect(
          res,
          `/goods-receipts/${encodeURIComponent(result.receipt.number ?? result.receipt.id)}?msg=${encodeURIComponent(`已確認入庫 ${result.receipt.number ?? ''}`)}`,
        );
      } catch (error) {
        redirect(res, `${back}?err=${encodeURIComponent(errorMessage(error))}`);
      }
      return;
    }

    match = pathname.match(/^\/goods-receipts\/([^/]+)\/pdf$/);
    if (method === 'GET' && match?.[1]) {
      const id = decodeURIComponent(match[1]);
      try {
        const artifact = await withCompanyAsync(
          paths,
          companyCode,
          async ({ db, company }) =>
            renderGoodsReceiptPdf({ root: paths.root, db, company }, id),
        );
        const bytes = fs.readFileSync(artifact.pdfPath);
        res.writeHead(200, {
          'Content-Type': 'application/pdf',
          'Content-Disposition': `inline; filename="${artifact.pdfPath.split('/').pop() ?? 'goods-receipt.pdf'}"`,
        });
        res.end(bytes);
      } catch (error) {
        sendHtml(
          res,
          400,
          layout('PDF 錯誤', `<p class="flash err">${esc(errorMessage(error))}</p>`, companyCode),
        );
      }
      return;
    }

    if (method === 'GET' && pathname === '/products') {
      const rows = withCompany(paths, companyCode, ({ db }) =>
        listProducts(db, { includeInactive: true }).map((product) => {
          const detail = getProductDetail(db, product.sku);
          return {
            product,
            aliases: detail.aliases.map((a) => a.alias),
            units: detail.units.map(
              (u) => `1 ${u.unit} = ${formatQtyNumber(u.factor_to_base)}${product.base_unit}`,
            ),
            qty: detail.stock.qty_on_hand,
          };
        }),
      );
      sendHtml(
        res,
        200,
        layout('產品主檔', renderProductsPage(rows, url), companyCode),
      );
      return;
    }

    if (method === 'POST' && pathname === '/products') {
      const form = await readForm(req);
      try {
        withCompany(paths, companyCode, ({ db }) => {
          const aliases = (form.get('aliases') ?? '')
            .split(/[,，、\n]/)
            .map((s) => s.trim())
            .filter(Boolean);
          const convRaw = (form.get('conv') ?? '').trim();
          const units: Array<{ unit: string; factorToBase: number }> = [];
          if (convRaw) {
            const [unit, factorText] = convRaw.split('=');
            const factor = Number(factorText);
            if (!unit || !(factor > 0)) {
              throw new Error('自訂換算格式要係 單位=數字，例如 箱=12');
            }
            units.push({ unit: unit.trim(), factorToBase: factor });
          }
          const costRaw = (form.get('cost') ?? '').trim();
          createProduct(db, {
            sku: (form.get('sku') ?? '').trim() || undefined,
            name: (form.get('name') ?? '').trim(),
            baseUnit: normalizeUnit(form.get('unit') ?? ''),
            costCents: costRaw ? parseHKDToCents(costRaw) : 0,
            aliases,
            units,
          });
        });
        redirect(res, `/products?msg=${encodeURIComponent('已新增產品')}`);
      } catch (error) {
        redirect(res, `/products?err=${encodeURIComponent(errorMessage(error))}`);
      }
      return;
    }

    match = pathname.match(/^\/products\/([^/]+)$/);
    if (match?.[1] && method === 'GET') {
      const sku = decodeURIComponent(match[1]);
      try {
        const detail = withCompany(paths, companyCode, ({ db }) =>
          getProductDetail(db, sku),
        );
        sendHtml(
          res,
          200,
          layout(`產品 ${sku}`, renderProductEditPage(detail, url), companyCode),
        );
      } catch (error) {
        redirect(res, `/products?err=${encodeURIComponent(errorMessage(error))}`);
      }
      return;
    }
    if (match?.[1] && method === 'POST') {
      const sku = decodeURIComponent(match[1]);
      const form = await readForm(req);
      const back = `/products/${encodeURIComponent(sku)}`;
      try {
        withCompany(paths, companyCode, ({ db }) => {
          const costRaw = (form.get('cost') ?? '').trim();
          const convUnit = (form.get('convUnit') ?? '').trim();
          const convFactorRaw = (form.get('convFactor') ?? '').trim();
          const addAlias = (form.get('addAlias') ?? '').trim();
          const units =
            convUnit && convFactorRaw
              ? [{ unit: convUnit, factorToBase: Number(convFactorRaw) }]
              : [];
          updateProduct(db, sku, {
            name: (form.get('name') ?? '').trim() || undefined,
            category: (form.get('category') ?? '').trim() || null,
            notes: (form.get('notes') ?? '').trim() || null,
            defaultCostCents: costRaw ? parseHKDToCents(costRaw) : undefined,
            active: form.get('active') !== '0',
            addAliases: addAlias ? [addAlias] : [],
            units,
          });
        });
        redirect(res, `${back}?msg=${encodeURIComponent('已儲存產品')}`);
      } catch (error) {
        redirect(res, `${back}?err=${encodeURIComponent(errorMessage(error))}`);
      }
      return;
    }

    if (method === 'GET' && pathname === '/stock') {
      const payload = withCompany(paths, companyCode, ({ db }) => ({
        stock: listStock(db),
        movements: listStockMovements(db, { limit: 50 }),
      }));
      sendHtml(
        res,
        200,
        layout(
          '庫存',
          renderStockPage(payload.stock, payload.movements, url),
          companyCode,
        ),
      );
      return;
    }

    sendHtml(
      res,
      404,
      layout('404', '<div class="card"><h1>搵唔到頁面</h1></div>', companyCode),
    );
  }

  return http.createServer((req, res) => {
    void handle(req, res).catch((error) => {
      if (!res.headersSent) {
        sendHtml(
          res,
          500,
          layout(
            '錯誤',
            `<div class="flash err">${esc(errorMessage(error))}</div>`,
            companyCode,
          ),
        );
      } else {
        res.end();
      }
    });
  });
}

export async function closeInventoryWeb(): Promise<void> {
  await closePdfRenderer();
}
