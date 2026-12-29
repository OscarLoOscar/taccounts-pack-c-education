import type { Db } from '../db/connection.ts';
import { withTransaction } from '../db/connection.ts';
import { assertISODate, nowISO, todayISO } from '../lib/dates.ts';
import { newId } from '../lib/ids.ts';
import { getAccountByCode } from './accounts.ts';
import { auditCompany } from './audit.ts';
import {
  getJournalEntry,
  insertJournalEntry,
  type JournalEntryDetail,
} from './journal.ts';
import {
  convertQtyToBase,
  formatQtyNumber,
  normalizeUnit,
  parseQtyUnit,
  UnitConversionError,
} from './inventory-units.ts';
import {
  applyStockMovement,
  getStockBalance,
} from './inventory-stock.ts';
import {
  getProductById,
  learnProductAlias,
  matchProduct,
  resolveProductRef,
  type ProductMatchCandidate,
  type ProductRow,
} from './products.ts';
import {
  createParty,
  findPartyByName,
} from './parties.ts';
import {
  nextDailyNumber,
  nextGoodsReceiptNumber,
} from './numbering.ts';
import type { PartyRow } from './parties.ts';

export type GoodsReceiptStatus = 'draft' | 'posted' | 'void';

export type GoodsReceiptRow = {
  id: string;
  number: string | null;
  supplier_id: string | null;
  supplier_name_text: string | null;
  invoice_date: string | null;
  received_date: string;
  handler: string | null;
  operator: string | null;
  remark: string | null;
  status: GoodsReceiptStatus;
  source_kind: 'whatsapp' | 'cli' | 'web' | 'manual';
  source_message_id: string | null;
  source_document_id: string | null;
  source_image_path: string | null;
  ai_raw_json: string | null;
  ai_model: string | null;
  ocr_status: string | null;
  pdf_path: string | null;
  bill_id: string | null;
  journal_entry_id: string | null;
  total_qty: number;
  total_cents: number;
  created_at: string;
  updated_at: string;
  confirmed_at: string | null;
  voided_at: string | null;
};

export type GoodsReceiptItemRow = {
  id: string;
  receipt_id: string;
  line_no: number;
  ai_text: string;
  ai_qty_text: string | null;
  product_id: string | null;
  match_status: 'auto' | 'manual' | 'unmatched' | 'needs_review';
  matched_candidates_json: string | null;
  qty: number;
  unit: string;
  base_qty: number;
  base_unit: string | null;
  unit_cost_cents: number;
  discount_pct: number;
  amount_cents: number;
  stock_before: number | null;
  created_at: string;
  updated_at: string;
};

export type GoodsReceiptItemView = GoodsReceiptItemRow & {
  sku: string | null;
  product_name: string | null;
};

export type GoodsReceiptDetail = {
  receipt: GoodsReceiptRow;
  supplier: PartyRow | null;
  items: GoodsReceiptItemView[];
  bill: { id: string; number: string; bill_date: string; total_cents: number } | null;
  journal: JournalEntryDetail | null;
  warnings: string[];
};

export type GoodsReceiptDraftLineInput = {
  aiText: string;
  qty: number;
  unit?: string | null;
  unitCostCents?: number | null;
  discountPct?: number;
};

type ComputedLine = {
  ai_text: string;
  ai_qty_text: string | null;
  product: ProductRow | null;
  match_status: GoodsReceiptItemRow['match_status'];
  matched_candidates_json: string | null;
  qty: number;
  unit: string;
  base_qty: number;
  base_unit: string;
  unit_cost_cents: number;
  discount_pct: number;
  amount_cents: number;
  warning: string | null;
};

function lineAmount(
  qty: number,
  unitCostCents: number,
  discountPct: number,
): number {
  const gross = qty * unitCostCents;
  const discounted = gross * (1 - discountPct / 100);
  return Math.max(0, Math.round(discounted));
}

function autoUnitCost(
  product: ProductRow,
  factor: number,
): number {
  const baseCost =
    product.last_cost_cents > 0
      ? product.last_cost_cents
      : product.default_cost_cents;
  return Math.round(baseCost * factor);
}

function computeLine(
  db: Db,
  input: {
    aiText: string;
    qty: number;
    unit?: string | null;
    unitCostCents?: number | null;
    discountPct?: number;
    product?: ProductRow | null;
    productExplicit?: boolean;
  },
): ComputedLine {
  const aiText = String(input.aiText ?? '').trim();
  if (!aiText) throw new Error('Line description is required.');
  if (!Number.isFinite(input.qty) || input.qty <= 0) {
    throw new Error(`Line "${aiText}": qty must be greater than zero.`);
  }
  const discountPct = input.discountPct ?? 0;
  if (!Number.isFinite(discountPct) || discountPct < 0 || discountPct > 100) {
    throw new Error(`Line "${aiText}": discount must be between 0 and 100.`);
  }
  if (
    input.unitCostCents !== undefined &&
    input.unitCostCents !== null &&
    (!Number.isSafeInteger(input.unitCostCents) || input.unitCostCents < 0)
  ) {
    throw new Error(
      `Line "${aiText}": unit cost must be a non-negative integer cents.`,
    );
  }

  let product: ProductRow | null;
  let candidates: ProductMatchCandidate[] = [];
  let matchStatus: GoodsReceiptItemRow['match_status'];
  if (input.product !== undefined) {
    product = input.product;
    matchStatus = product
      ? input.productExplicit
        ? 'manual'
        : 'auto'
      : 'unmatched';
  } else {
    const match = matchProduct(db, aiText);
    product = match.product;
    candidates = match.candidates;
    matchStatus = product ? 'auto' : 'unmatched';
  }

  const unit = normalizeUnit(input.unit ?? '') || product?.base_unit || '件';
  let baseQty = input.qty;
  let baseUnit = unit;
  let factor = 1;
  let warning: string | null = null;

  if (product) {
    try {
      const converted = convertQtyToBase(db, product, input.qty, unit);
      baseQty = converted.baseQty;
      baseUnit = converted.baseUnit;
      factor = converted.factor;
    } catch (error) {
      if (!(error instanceof UnitConversionError)) throw error;
      matchStatus = 'needs_review';
      baseQty = input.qty;
      baseUnit = product.base_unit;
      factor = 1;
      warning = `Line "${aiText}": ${error.message}`;
    }
  }

  const unitCostCents =
    input.unitCostCents !== undefined && input.unitCostCents !== null
      ? input.unitCostCents
      : product
        ? autoUnitCost(product, factor)
        : 0;
  const amountCents = lineAmount(input.qty, unitCostCents, discountPct);

  const aiQtyText = `${formatQtyNumber(input.qty)}${unit}`;
  return {
    ai_text: aiText,
    ai_qty_text: aiQtyText,
    product,
    match_status: matchStatus,
    matched_candidates_json: candidates.length
      ? JSON.stringify(candidates)
      : null,
    qty: input.qty,
    unit,
    base_qty: baseQty,
    base_unit: baseUnit,
    unit_cost_cents: unitCostCents,
    discount_pct: discountPct,
    amount_cents: amountCents,
    warning,
  };
}

function insertItem(
  db: Db,
  receiptId: string,
  lineNo: number,
  line: ComputedLine,
): void {
  const now = nowISO();
  db.prepare(
    `INSERT INTO goods_receipt_items
       (id, receipt_id, line_no, ai_text, ai_qty_text, product_id,
        match_status, matched_candidates_json, qty, unit, base_qty,
        base_unit, unit_cost_cents, discount_pct, amount_cents, stock_before,
        created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
  ).run(
    newId('gri'),
    receiptId,
    lineNo,
    line.ai_text,
    line.ai_qty_text,
    line.product?.id ?? null,
    line.match_status,
    line.matched_candidates_json,
    line.qty,
    line.unit,
    line.base_qty,
    line.base_unit,
    line.unit_cost_cents,
    line.discount_pct,
    line.amount_cents,
    now,
    now,
  );
}

function recalcTotals(db: Db, receiptId: string): void {
  const row = db
    .prepare(
      `SELECT COALESCE(SUM(qty), 0) AS total_qty,
              COALESCE(SUM(amount_cents), 0) AS total_cents
       FROM goods_receipt_items WHERE receipt_id = ?`,
    )
    .get(receiptId) as { total_qty: number; total_cents: number };
  db.prepare(
    `UPDATE goods_receipts
     SET total_qty = ?, total_cents = ?, updated_at = ?
     WHERE id = ?`,
  ).run(row.total_qty, row.total_cents, nowISO(), receiptId);
}

export function createGoodsReceiptDraft(
  db: Db,
  input: {
    lines: GoodsReceiptDraftLineInput[];
    supplierName?: string | null;
    invoiceDate?: string | null;
    receivedDate?: string;
    handler?: string | null;
    operator?: string | null;
    remark?: string | null;
    sourceKind?: 'whatsapp' | 'cli' | 'web' | 'manual';
    sourceMessageId?: string | null;
    sourceImagePath?: string | null;
    sourceDocumentId?: string | null;
    aiRawJson?: string | null;
    aiModel?: string | null;
    ocrStatus?: string | null;
    actorUserId?: string | null;
  },
): GoodsReceiptDetail {
  return withTransaction(db, () => {
    if (!input.lines.length) {
      throw new Error('A goods receipt needs at least one line item.');
    }
    const receivedDate = assertISODate(input.receivedDate ?? todayISO());
    const invoiceDate = input.invoiceDate
      ? assertISODate(input.invoiceDate)
      : null;
    const id = newId('grn');
    const now = nowISO();
    db.prepare(
      `INSERT INTO goods_receipts
         (id, number, supplier_id, supplier_name_text, invoice_date,
          received_date, handler, operator, remark, status, source_kind,
          source_message_id, source_document_id, source_image_path,
          ai_raw_json, ai_model, ocr_status, pdf_path, bill_id,
          journal_entry_id, total_qty, total_cents, created_at, updated_at,
          confirmed_at, voided_at)
       VALUES (?, NULL, NULL, ?, ?, ?, ?, ?, ?, 'draft', ?, ?, ?, ?, ?, ?, ?,
               NULL, NULL, NULL, 0, 0, ?, ?, NULL, NULL)`,
    ).run(
      id,
      input.supplierName?.trim() || null,
      invoiceDate,
      receivedDate,
      input.handler?.trim() || null,
      input.operator?.trim() || null,
      input.remark?.trim() || null,
      input.sourceKind ?? 'manual',
      input.sourceMessageId ?? null,
      input.sourceDocumentId ?? null,
      input.sourceImagePath ?? null,
      input.aiRawJson ?? null,
      input.aiModel ?? null,
      input.ocrStatus ?? null,
      now,
      now,
    );
    input.lines.forEach((line, index) => {
      const computed = computeLine(db, {
        aiText: line.aiText,
        qty: line.qty,
        unit: line.unit,
        unitCostCents: line.unitCostCents,
        discountPct: line.discountPct,
      });
      insertItem(db, id, index + 1, computed);
    });
    recalcTotals(db, id);
    auditCompany(db, {
      actorUserId: input.actorUserId,
      action: 'goods_receipt.draft',
      entityType: 'goods_receipt',
      entityId: id,
      after: {
        lines: input.lines.length,
        source: input.sourceKind ?? 'manual',
      },
    });
    return getGoodsReceipt(db, id);
  });
}

export function getGoodsReceipt(
  db: Db,
  idOrNumber: string,
): GoodsReceiptDetail {
  const ref = String(idOrNumber ?? '').trim();
  const receipt = db
    .prepare('SELECT * FROM goods_receipts WHERE id = ? OR number = ?')
    .get(ref, ref) as GoodsReceiptRow | undefined;
  if (!receipt) throw new Error(`Goods receipt not found: ${ref}`);
  const supplier = receipt.supplier_id
    ? ((db
        .prepare('SELECT * FROM parties WHERE id = ?')
        .get(receipt.supplier_id) as PartyRow | undefined) ?? null)
    : null;
  const rows = db
    .prepare(
      `SELECT gri.*, p.sku AS sku, p.name AS product_name
       FROM goods_receipt_items gri
       LEFT JOIN products p ON p.id = gri.product_id
       WHERE gri.receipt_id = ?
       ORDER BY gri.line_no`,
    )
    .all(receipt.id) as GoodsReceiptItemView[];
  const bill = receipt.bill_id
    ? ((db
        .prepare(
          'SELECT id, number, bill_date, total_cents FROM bills WHERE id = ?',
        )
        .get(receipt.bill_id) as {
        id: string;
        number: string;
        bill_date: string;
        total_cents: number;
      } | undefined) ?? null)
    : null;
  const journal = receipt.journal_entry_id
    ? getJournalEntry(db, receipt.journal_entry_id)
    : null;

  const warnings: string[] = [];
  for (const item of rows) {
    if (!item.product_id) {
      warnings.push(
        `Line ${item.line_no} "${item.ai_text}" has no matching product.`,
      );
    } else if (item.match_status === 'needs_review') {
      warnings.push(
        `Line ${item.line_no} "${item.ai_text}" has a unit conversion problem.`,
      );
    }
  }

  return { receipt, supplier, items: rows, bill, journal, warnings };
}

export function listGoodsReceipts(
  db: Db,
  options: { status?: GoodsReceiptStatus } = {},
): GoodsReceiptRow[] {
  if (options.status) {
    return db
      .prepare(
        'SELECT * FROM goods_receipts WHERE status = ? ORDER BY created_at DESC',
      )
      .all(options.status) as GoodsReceiptRow[];
  }
  return db
    .prepare('SELECT * FROM goods_receipts ORDER BY created_at DESC')
    .all() as GoodsReceiptRow[];
}

function requireDraft(receipt: GoodsReceiptRow): void {
  if (receipt.status !== 'draft') {
    throw new Error(
      `Goods receipt ${receipt.number ?? receipt.id} is ${receipt.status}; only draft receipts can be edited.`,
    );
  }
}

export function updateGoodsReceiptHeader(
  db: Db,
  idOrNumber: string,
  patch: {
    supplierName?: string | null;
    invoiceDate?: string | null;
    receivedDate?: string;
    handler?: string | null;
    operator?: string | null;
    remark?: string | null;
  },
): GoodsReceiptDetail {
  return withTransaction(db, () => {
    const detail = getGoodsReceipt(db, idOrNumber);
    requireDraft(detail.receipt);
    const receivedDate =
      patch.receivedDate !== undefined
        ? assertISODate(patch.receivedDate)
        : detail.receipt.received_date;
    const invoiceDate =
      patch.invoiceDate !== undefined
        ? patch.invoiceDate
          ? assertISODate(patch.invoiceDate)
          : null
        : detail.receipt.invoice_date;
    db.prepare(
      `UPDATE goods_receipts
       SET supplier_name_text = ?, invoice_date = ?, received_date = ?,
           handler = ?, operator = ?, remark = ?, updated_at = ?
       WHERE id = ?`,
    ).run(
      patch.supplierName !== undefined
        ? patch.supplierName?.trim() || null
        : detail.receipt.supplier_name_text,
      invoiceDate,
      receivedDate,
      patch.handler !== undefined
        ? patch.handler?.trim() || null
        : detail.receipt.handler,
      patch.operator !== undefined
        ? patch.operator?.trim() || null
        : detail.receipt.operator,
      patch.remark !== undefined
        ? patch.remark?.trim() || null
        : detail.receipt.remark,
      nowISO(),
      detail.receipt.id,
    );
    return getGoodsReceipt(db, detail.receipt.id);
  });
}

export function addGoodsReceiptItem(
  db: Db,
  idOrNumber: string,
  input: {
    aiText?: string;
    product?: string;
    qty: number;
    unit?: string | null;
    unitCostCents?: number | null;
    discountPct?: number;
  },
): GoodsReceiptDetail {
  return withTransaction(db, () => {
    const detail = getGoodsReceipt(db, idOrNumber);
    requireDraft(detail.receipt);
    let product: ProductRow | null | undefined;
    let aiText = input.aiText?.trim() ?? '';
    if (input.product) {
      product = resolveProductRef(db, input.product);
      if (!aiText) aiText = product.name;
    }
    if (!aiText) {
      throw new Error('Provide a product or line description (--name).');
    }
    const nextLine =
      detail.items.reduce((max, item) => Math.max(max, item.line_no), 0) + 1;
    const computed = computeLine(db, {
      aiText,
      qty: input.qty,
      unit: input.unit,
      unitCostCents: input.unitCostCents,
      discountPct: input.discountPct,
      product,
      productExplicit: Boolean(input.product),
    });
    insertItem(db, detail.receipt.id, nextLine, computed);
    recalcTotals(db, detail.receipt.id);
    return getGoodsReceipt(db, detail.receipt.id);
  });
}

function resolveItem(
  detail: GoodsReceiptDetail,
  lineRef: number | string,
): GoodsReceiptItemView {
  if (typeof lineRef === 'number') {
    const byLine = detail.items.find((item) => item.line_no === lineRef);
    if (!byLine) throw new Error(`Line ${lineRef} not found.`);
    return byLine;
  }
  const ref = String(lineRef).trim();
  const byId = detail.items.find((item) => item.id === ref);
  if (byId) return byId;
  const asNumber = Number(ref);
  if (Number.isInteger(asNumber)) return resolveItem(detail, asNumber);
  throw new Error(`Line not found: ${lineRef}`);
}

export function updateGoodsReceiptItem(
  db: Db,
  idOrNumber: string,
  lineRef: number | string,
  patch: {
    product?: string | null;
    aiText?: string;
    qty?: number;
    unit?: string | null;
    unitCostCents?: number | null;
    discountPct?: number;
  },
): GoodsReceiptDetail {
  return withTransaction(db, () => {
    const detail = getGoodsReceipt(db, idOrNumber);
    requireDraft(detail.receipt);
    const item = resolveItem(detail, lineRef);

    let product: ProductRow | null = item.product_id
      ? getProductById(db, item.product_id)
      : null;
    let productChanged = false;
    if (patch.product !== undefined) {
      if (patch.product === null || patch.product === '') {
        product = null;
        productChanged = true;
      } else {
        product = resolveProductRef(db, patch.product);
        productChanged = product.id !== item.product_id;
        if (productChanged && item.ai_text) {
          learnProductAlias(db, product.id, item.ai_text);
        }
      }
    }

    const aiText = patch.aiText !== undefined ? patch.aiText : item.ai_text;
    const qty = patch.qty !== undefined ? patch.qty : item.qty;
    const unit =
      patch.unit !== undefined
        ? patch.unit || undefined
        : productChanged && product
          ? undefined
          : item.unit;
    const unitCost =
      patch.unitCostCents !== undefined
        ? patch.unitCostCents
        : productChanged
          ? undefined
          : item.unit_cost_cents;
    const discountPct =
      patch.discountPct !== undefined ? patch.discountPct : item.discount_pct;

    const computed = computeLine(db, {
      aiText,
      qty,
      unit: unit ?? null,
      unitCostCents: unitCost,
      discountPct,
      product,
      productExplicit: productChanged || item.match_status === 'manual',
    });
    if (
      product &&
      !productChanged &&
      (item.match_status === 'auto' || item.match_status === 'manual')
    ) {
      // Preserve an auto/manual label unless the conversion now fails.
      if (computed.match_status !== 'needs_review') {
        computed.match_status = item.match_status;
      }
    }
    if (productChanged && product) {
      computed.match_status =
        computed.match_status === 'needs_review' ? 'needs_review' : 'manual';
    }

    db.prepare(
      `UPDATE goods_receipt_items
       SET ai_text = ?, ai_qty_text = ?, product_id = ?, match_status = ?,
           matched_candidates_json = ?, qty = ?, unit = ?, base_qty = ?,
           base_unit = ?, unit_cost_cents = ?, discount_pct = ?,
           amount_cents = ?, updated_at = ?
       WHERE id = ?`,
    ).run(
      computed.ai_text,
      computed.ai_qty_text,
      computed.product?.id ?? null,
      computed.match_status,
      computed.matched_candidates_json,
      computed.qty,
      computed.unit,
      computed.base_qty,
      computed.base_unit,
      computed.unit_cost_cents,
      computed.discount_pct,
      computed.amount_cents,
      nowISO(),
      item.id,
    );
    recalcTotals(db, detail.receipt.id);
    auditCompany(db, {
      action: 'goods_receipt.item-update',
      entityType: 'goods_receipt',
      entityId: detail.receipt.id,
      before: {
        line: item.line_no,
        product_id: item.product_id,
        qty: item.qty,
        unit: item.unit,
        unit_cost_cents: item.unit_cost_cents,
      },
      after: {
        line: item.line_no,
        product_id: computed.product?.id ?? null,
        qty: computed.qty,
        unit: computed.unit,
        unit_cost_cents: computed.unit_cost_cents,
      },
    });
    return getGoodsReceipt(db, detail.receipt.id);
  });
}

export function removeGoodsReceiptItem(
  db: Db,
  idOrNumber: string,
  lineRef: number | string,
): GoodsReceiptDetail {
  return withTransaction(db, () => {
    const detail = getGoodsReceipt(db, idOrNumber);
    requireDraft(detail.receipt);
    const item = resolveItem(detail, lineRef);
    db.prepare('DELETE FROM goods_receipt_items WHERE id = ?').run(item.id);
    const remaining = detail.items.filter((row) => row.id !== item.id);
    remaining.forEach((row, index) => {
      db.prepare(
        'UPDATE goods_receipt_items SET line_no = ?, updated_at = ? WHERE id = ?',
      ).run(index + 1, nowISO(), row.id);
    });
    recalcTotals(db, detail.receipt.id);
    return getGoodsReceipt(db, detail.receipt.id);
  });
}

export type CorrectionTemplate = {
  lines: Array<{ aiText: string; qty: number; unit: string | null }>;
  invoiceDate?: string;
  receivedDate?: string;
  supplierName?: string;
};

const CORRECTION_IGNORE = /^(?:入貨|入庫)?(?:修改|更正|改|模板|如下)[:：]?\s*/u;

/**
 * Parse a WhatsApp correction template, e.g.:
 *   修改
 *   牛腱肉 8盒
 *   美國肥牛片 4盒
 *   日期 2026-10-31
 *   供應商 Ec trading
 * Lines may be separated by newline, "/" or ";".
 */
export function parseCorrectionTemplate(text: string): CorrectionTemplate {
  let source = String(text ?? '').trim();
  source = source.replace(/^\//, '').trim();
  source = source.replace(CORRECTION_IGNORE, '').trim();
  const tokens = source
    .split(/[\n\r/／;；]+/)
    .map((part) => part.trim())
    .filter(Boolean);
  const result: CorrectionTemplate = { lines: [] };
  for (const token of tokens) {
    const dateMatch = token.match(
      /^(?:入倉|入貨|送貨|單據)?日期[:：\s]*(\d{4}[-/]\d{1,2}[-/]\d{1,2})$/u,
    );
    if (dateMatch?.[1]) {
      const [y, m, d] = dateMatch[1].split(/[-/]/);
      result.receivedDate = assertISODate(
        `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`,
      );
      result.invoiceDate = result.receivedDate;
      continue;
    }
    const supplierMatch = token.match(/^供應商(?:名稱)?[:：\s]*(.+)$/u);
    if (supplierMatch?.[1]) {
      result.supplierName = supplierMatch[1].trim();
      continue;
    }
    const parsed = parseQtyUnit(token);
    if (parsed.qty !== null && parsed.qty > 0 && parsed.rest) {
      result.lines.push({
        aiText: parsed.rest,
        qty: parsed.qty,
        unit: parsed.unit,
      });
    }
  }
  return result;
}

export function applyGoodsReceiptCorrection(
  db: Db,
  idOrNumber: string,
  text: string,
): GoodsReceiptDetail {
  const template = parseCorrectionTemplate(text);
  if (
    !template.lines.length &&
    !template.supplierName &&
    !template.receivedDate
  ) {
    throw new Error(
      'Cannot read correction template. Example: 修改 / 牛腱肉 8盒 / 美國肥牛片 4盒 / 日期 2026-10-31',
    );
  }
  return withTransaction(db, () => {
    const detail = getGoodsReceipt(db, idOrNumber);
    requireDraft(detail.receipt);
    if (template.lines.length) {
      // Reuse the previous product mapping / cost when the name matches.
      const previous = new Map(
        detail.items.map((item) => [item.ai_text.trim(), item]),
      );
      db.prepare('DELETE FROM goods_receipt_items WHERE receipt_id = ?').run(
        detail.receipt.id,
      );
      template.lines.forEach((line, index) => {
        const prior = previous.get(line.aiText);
        const priorProduct = prior?.product_id
          ? getProductById(db, prior.product_id)
          : undefined;
        const computed = computeLine(db, {
          aiText: line.aiText,
          qty: line.qty,
          unit: line.unit,
          product: priorProduct,
          productExplicit: Boolean(priorProduct),
          unitCostCents:
            prior && prior.ai_text.trim() === line.aiText && prior.qty === line.qty
              ? prior.unit_cost_cents
              : undefined,
          discountPct: prior?.discount_pct ?? 0,
        });
        insertItem(db, detail.receipt.id, index + 1, computed);
      });
    }
    const receivedDate = template.receivedDate ?? detail.receipt.received_date;
    const invoiceDate = template.invoiceDate ?? detail.receipt.invoice_date;
    const supplierName =
      template.supplierName ?? detail.receipt.supplier_name_text;
    db.prepare(
      `UPDATE goods_receipts
       SET supplier_name_text = ?, invoice_date = ?, received_date = ?,
           updated_at = ?
       WHERE id = ?`,
    ).run(supplierName, invoiceDate, receivedDate, nowISO(), detail.receipt.id);
    recalcTotals(db, detail.receipt.id);
    return getGoodsReceipt(db, detail.receipt.id);
  });
}

function resolveSupplier(db: Db, text: string): PartyRow {
  const trimmed = String(text ?? '').trim();
  if (!trimmed) throw new Error('Supplier name is required.');
  const byCode = db
    .prepare(
      'SELECT * FROM parties WHERE code IS NOT NULL AND UPPER(code) = UPPER(?) LIMIT 1',
    )
    .get(trimmed) as PartyRow | undefined;
  if (byCode) {
    if (byCode.type === 'customer') {
      db.prepare('UPDATE parties SET type = ? WHERE id = ?').run(
        'both',
        byCode.id,
      );
      return { ...byCode, type: 'both' };
    }
    return byCode;
  }
  const existing = findPartyByName(db, trimmed);
  if (existing) {
    if (existing.type === 'customer') {
      db.prepare('UPDATE parties SET type = ? WHERE id = ?').run(
        'both',
        existing.id,
      );
      return { ...existing, type: 'both' };
    }
    return existing;
  }
  return createParty(db, { name: trimmed, type: 'supplier' });
}

export type GoodsReceiptConfirmInput = {
  supplierName?: string | null;
  invoiceDate?: string | null;
  receivedDate?: string;
  handler?: string | null;
  operator?: string | null;
  remark?: string | null;
  actorUserId?: string | null;
};

/**
 * Confirm and post a goods receipt:
 *  1. allocate HKCN####/YY number
 *  2. stock in each line (latest-cost rule) + update balances
 *  3. auto-create supplier bill + journal: Dr 1300 Inventory / Cr 2000 AP
 * Everything runs in one transaction.
 */
export function confirmGoodsReceipt(
  db: Db,
  idOrNumber: string,
  input: GoodsReceiptConfirmInput = {},
): GoodsReceiptDetail {
  return withTransaction(db, () => {
    const detail = getGoodsReceipt(db, idOrNumber);
    const receipt = detail.receipt;
    if (receipt.status !== 'draft') {
      throw new Error(
        `Goods receipt ${receipt.number ?? receipt.id} is already ${receipt.status}.`,
      );
    }
    const blocked = detail.items.filter(
      (item) => !item.product_id || item.match_status === 'needs_review',
    );
    if (blocked.length) {
      const labels = blocked
        .map((item) => `line ${item.line_no} "${item.ai_text}"`)
        .join(', ');
      throw new Error(
        `Cannot confirm goods receipt: unresolved product match or unit conversion on ${labels}.`,
      );
    }

    const supplierText = (
      input.supplierName ??
      receipt.supplier_name_text ??
      ''
    ).trim();
    if (!supplierText) {
      throw new Error('Supplier name is required to confirm a goods receipt.');
    }
    const supplier = resolveSupplier(db, supplierText);

    const receivedDate = input.receivedDate
      ? assertISODate(input.receivedDate)
      : receipt.received_date;
    const invoiceDate =
      input.invoiceDate !== undefined
        ? input.invoiceDate
          ? assertISODate(input.invoiceDate)
          : null
        : receipt.invoice_date;
    const handler =
      input.handler !== undefined ? input.handler?.trim() || null : receipt.handler;
    const operator =
      input.operator !== undefined
        ? input.operator?.trim() || null
        : receipt.operator;
    const remark =
      input.remark !== undefined ? input.remark?.trim() || null : receipt.remark;

    const number = nextGoodsReceiptNumber(db, receivedDate);
    const now = nowISO();
    const updatedItems: Array<{
      item: GoodsReceiptItemView;
      product: ProductRow;
    }> = [];
    for (const item of detail.items) {
      const product = getProductById(db, item.product_id!);
      const factor = item.qty > 0 ? item.base_qty / item.qty : 1;
      const baseCostCents =
        factor > 0 ? Math.round(item.unit_cost_cents / factor) : item.unit_cost_cents;
      const before = getStockBalance(db, product.id).qty_on_hand;
      applyStockMovement(db, {
        productId: product.id,
        direction: 'in',
        qty: item.qty,
        unit: item.unit,
        qtyBase: item.base_qty,
        unitCostCents: baseCostCents,
        amountCents: item.amount_cents,
        refType: 'goods_receipt',
        refId: receipt.id,
        refNo: number,
        occurredAt: receivedDate,
        note: `入庫 ${number}`,
        supplierId: supplier.id,
      });
      db.prepare(
        `UPDATE goods_receipt_items
         SET stock_before = ?, base_unit = ?, updated_at = ?
         WHERE id = ?`,
      ).run(before, product.base_unit, now, item.id);
      updatedItems.push({ item, product });
    }

    const totalCents = detail.items.reduce(
      (sum, item) => sum + item.amount_cents,
      0,
    );
    const totalQty = detail.items.reduce((sum, item) => sum + item.qty, 0);

    let billId: string | null = null;
    let journalEntryId: string | null = null;
    if (totalCents > 0) {
      const inventoryAccount = getAccountByCode(db, '1300');
      const billDate = invoiceDate ?? receivedDate;
      const billNumber = nextDailyNumber(db, 'BILL', billDate);
      billId = newId('bill');
      db.prepare(
        `INSERT INTO bills
           (id, party_id, supplier_bill_no, number, bill_date, due_date,
            status, currency, subtotal_cents, total_cents, paid_cents,
            created_at)
         VALUES (?, ?, NULL, ?, ?, NULL, 'received', 'HKD', ?, ?, 0, ?)`,
      ).run(billId, supplier.id, billNumber, billDate, totalCents, totalCents, now);
      const insertBillItem = db.prepare(
        `INSERT INTO bill_items
           (id, bill_id, line_no, description, qty, unit_price_cents,
            amount_cents, account_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      updatedItems.forEach(({ item, product }, index) => {
        insertBillItem.run(
          newId('bit'),
          billId,
          index + 1,
          `${product.name} (${product.sku}) ${formatQtyNumber(item.qty)}${item.unit}`,
          item.qty,
          item.unit_cost_cents,
          item.amount_cents,
          inventoryAccount.id,
        );
      });
      const journal = insertJournalEntry(db, {
        entryDate: billDate,
        memo: `Goods receipt ${number} — ${supplier.name}`,
        sourceType: 'goods_receipt',
        sourceId: receipt.id,
        actorUserId: input.actorUserId ?? null,
        lines: [
          {
            accountCode: '1300',
            description: `Goods receipt ${number}`,
            debitCents: totalCents,
          },
          {
            accountCode: '2000',
            partyId: supplier.id,
            description: `Goods receipt ${number}`,
            creditCents: totalCents,
          },
        ],
      });
      journalEntryId = journal.id;
      auditCompany(db, {
        actorUserId: input.actorUserId ?? null,
        action: 'bill.create',
        entityType: 'bill',
        entityId: billId,
        after: {
          number: billNumber,
          supplier: supplier.name,
          total_cents: totalCents,
          journal_entry: journal.entry_no,
          source: 'goods_receipt',
          goods_receipt: number,
        },
      });
    }

    db.prepare(
      `UPDATE goods_receipts
       SET number = ?, supplier_id = ?, supplier_name_text = ?,
           invoice_date = ?, received_date = ?, handler = ?, operator = ?,
           remark = ?, status = 'posted', bill_id = ?, journal_entry_id = ?,
           total_qty = ?, total_cents = ?, confirmed_at = ?, updated_at = ?
       WHERE id = ?`,
    ).run(
      number,
      supplier.id,
      supplier.name,
      invoiceDate,
      receivedDate,
      handler,
      operator,
      remark,
      billId,
      journalEntryId,
      totalQty,
      totalCents,
      now,
      now,
      receipt.id,
    );

    auditCompany(db, {
      actorUserId: input.actorUserId ?? null,
      action: 'goods_receipt.confirm',
      entityType: 'goods_receipt',
      entityId: receipt.id,
      after: {
        number,
        supplier: supplier.name,
        total_cents: totalCents,
        bill_id: billId,
        journal_entry_id: journalEntryId,
        lines: updatedItems.length,
      },
    });

    return getGoodsReceipt(db, receipt.id);
  });
}

export function formatGoodsReceiptLine(
  item: Pick<GoodsReceiptItemRow, 'qty' | 'unit'>,
): string {
  return `${formatQtyNumber(item.qty)}${item.unit}`;
}

/**
 * WhatsApp confirmation card shown before YES, in the same shape as the demo
 * video: 供應商 / 入倉日期 / 產品信息 + instruction line.
 */
export function goodsReceiptSummaryText(detail: GoodsReceiptDetail): string {
  const supplier =
    detail.supplier?.name ?? detail.receipt.supplier_name_text ?? '';
  const lines = detail.items.map(
    (item) => `${item.ai_text} ${formatGoodsReceiptLine(item)}`,
  );
  return [
    `供應商: ${supplier}`,
    `入倉日期: ${detail.receipt.received_date}`,
    '產品信息:',
    ...lines,
    '',
    '請確認信息是否正確，正確回覆 yes，非正確請按照模板重新修改發送，謝謝您的配合',
  ].join('\n');
}
