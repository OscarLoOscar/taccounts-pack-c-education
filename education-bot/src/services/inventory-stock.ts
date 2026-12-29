import type { Db } from '../db/connection.ts';
import { withTransaction } from '../db/connection.ts';
import { assertISODate, nowISO, todayISO } from '../lib/dates.ts';
import { newId } from '../lib/ids.ts';
import { auditCompany } from './audit.ts';
import { formatQtyNumber, roundQty } from './inventory-units.ts';
import { getProductBySku, type ProductRow } from './products.ts';

export type StockBalanceRow = {
  product_id: string;
  qty_on_hand: number;
  last_cost_cents: number;
  updated_at: string;
};

export type StockMovementRow = {
  id: string;
  product_id: string;
  direction: 'in' | 'out' | 'adjustment';
  qty: number;
  unit: string;
  qty_base: number;
  unit_cost_cents: number;
  amount_cents: number;
  ref_type: string;
  ref_id: string | null;
  ref_no: string | null;
  occurred_at: string;
  note: string | null;
  created_at: string;
};

export type StockListItem = {
  sku: string;
  name: string;
  base_unit: string;
  qty_on_hand: number;
  last_cost_cents: number;
  stock_value_cents: number;
  updated_at: string | null;
};

export type StockMovementInput = {
  productId: string;
  direction: 'in' | 'out' | 'adjustment';
  qty: number;
  unit: string;
  qtyBase: number;
  unitCostCents?: number;
  amountCents?: number;
  refType: string;
  refId?: string | null;
  refNo?: string | null;
  occurredAt?: string;
  note?: string | null;
  supplierId?: string | null;
};

export function stockValueCents(
  qtyOnHand: number,
  unitCostCents: number,
): number {
  return Math.round(qtyOnHand * unitCostCents);
}

export function getStockBalance(db: Db, productId: string): StockBalanceRow {
  const row = db
    .prepare('SELECT * FROM stock_balances WHERE product_id = ?')
    .get(productId) as StockBalanceRow | undefined;
  if (row) return row;
  return {
    product_id: productId,
    qty_on_hand: 0,
    last_cost_cents: 0,
    updated_at: '',
  };
}

/**
 * Record one stock movement and update the balance snapshot.
 * Assumes the caller is already inside a transaction.
 *
 * Cost rule (business decision): 最新來貨價 (latest purchase price).
 * An `in` movement with a positive unit cost becomes the product's last cost.
 */
export function applyStockMovement(
  db: Db,
  input: StockMovementInput,
): StockMovementRow {
  const occurredAt = input.occurredAt
    ? assertISODate(input.occurredAt)
    : todayISO();
  if (!Number.isFinite(input.qtyBase) || input.qtyBase === 0) {
    throw new Error('Stock movement quantity must be non-zero.');
  }
  if (
    (input.direction === 'in' || input.direction === 'out') &&
    input.qtyBase < 0
  ) {
    throw new Error('Stock in/out quantity must be positive.');
  }
  const unitCostCents = input.unitCostCents ?? 0;
  if (!Number.isSafeInteger(unitCostCents) || unitCostCents < 0) {
    throw new Error('Stock unit cost must be a non-negative integer cents.');
  }
  const amountCents =
    input.amountCents ??
    Math.round(Math.abs(input.qtyBase) * unitCostCents);

  const balance = getStockBalance(db, input.productId);
  const delta =
    input.direction === 'in'
      ? input.qtyBase
      : input.direction === 'out'
        ? -input.qtyBase
        : input.qtyBase;
  const nextQty = roundQty(balance.qty_on_hand + delta);
  const nextCost =
    input.direction === 'in' && unitCostCents > 0
      ? unitCostCents
      : balance.last_cost_cents;

  const now = nowISO();
  db.prepare(
    `INSERT INTO stock_balances
       (product_id, qty_on_hand, last_cost_cents, updated_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(product_id) DO UPDATE SET
       qty_on_hand = excluded.qty_on_hand,
       last_cost_cents = excluded.last_cost_cents,
       updated_at = excluded.updated_at`,
  ).run(input.productId, nextQty, nextCost, now);

  if (input.direction === 'in' && unitCostCents > 0) {
    db.prepare(
      `UPDATE products
       SET last_cost_cents = ?,
           last_supplier_id = COALESCE(?, last_supplier_id),
           last_received_at = ?,
           updated_at = ?
       WHERE id = ?`,
    ).run(
      unitCostCents,
      input.supplierId ?? null,
      occurredAt,
      now,
      input.productId,
    );
  }

  const id = newId('mvt');
  db.prepare(
    `INSERT INTO stock_movements
       (id, product_id, direction, qty, unit, qty_base, unit_cost_cents,
        amount_cents, ref_type, ref_id, ref_no, occurred_at, note, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    input.productId,
    input.direction,
    roundQty(input.qty),
    input.unit,
    roundQty(input.qtyBase),
    unitCostCents,
    amountCents,
    input.refType,
    input.refId ?? null,
    input.refNo ?? null,
    occurredAt,
    input.note ?? null,
    now,
  );

  return db
    .prepare('SELECT * FROM stock_movements WHERE id = ?')
    .get(id) as StockMovementRow;
}

export function listStock(db: Db): StockListItem[] {
  const rows = db
    .prepare(
      `SELECT p.sku, p.name, p.base_unit,
              COALESCE(b.qty_on_hand, 0) AS qty_on_hand,
              COALESCE(b.last_cost_cents, p.last_cost_cents) AS last_cost_cents,
              b.updated_at AS updated_at
       FROM products p
       LEFT JOIN stock_balances b ON b.product_id = p.id
       WHERE p.active = 1
       ORDER BY p.sku`,
    )
    .all() as Array<{
    sku: string;
    name: string;
    base_unit: string;
    qty_on_hand: number;
    last_cost_cents: number;
    updated_at: string | null;
  }>;
  return rows.map((row) => ({
    ...row,
    stock_value_cents: stockValueCents(row.qty_on_hand, row.last_cost_cents),
  }));
}

export function listStockMovements(
  db: Db,
  options: { sku?: string; productId?: string; limit?: number } = {},
): Array<StockMovementRow & { sku: string; name: string }> {
  const limit = options.limit ?? 100;
  if (!Number.isInteger(limit) || limit <= 0 || limit > 1000) {
    throw new Error('limit must be between 1 and 1000.');
  }
  let productId = options.productId;
  if (options.sku) {
    productId = getProductBySku(db, options.sku).id;
  }
  const rows = productId
    ? db
        .prepare(
          `SELECT m.*, p.sku, p.name
           FROM stock_movements m
           JOIN products p ON p.id = m.product_id
           WHERE m.product_id = ?
           ORDER BY m.occurred_at DESC, m.created_at DESC
           LIMIT ?`,
        )
        .all(productId, limit)
    : db
        .prepare(
          `SELECT m.*, p.sku, p.name
           FROM stock_movements m
           JOIN products p ON p.id = m.product_id
           ORDER BY m.occurred_at DESC, m.created_at DESC
           LIMIT ?`,
        )
        .all(limit);
  return rows as Array<StockMovementRow & { sku: string; name: string }>;
}

/**
 * Manual stock adjustment (e.g. opening stock or stock count). `qtyBase` is
 * a signed delta in the product's base unit.
 */
export function adjustStock(
  db: Db,
  input: {
    sku: string;
    qtyBase: number;
    note?: string | null;
    occurredAt?: string;
    actorUserId?: string | null;
  },
): { product: ProductRow; movement: StockMovementRow; balance: StockBalanceRow } {
  return withTransaction(db, () => {
    const product = getProductBySku(db, input.sku);
    if (!Number.isFinite(input.qtyBase) || input.qtyBase === 0) {
      throw new Error('Adjustment quantity must be non-zero.');
    }
    const movement = applyStockMovement(db, {
      productId: product.id,
      direction: 'adjustment',
      qty: input.qtyBase,
      unit: product.base_unit,
      qtyBase: input.qtyBase,
      refType: 'adjustment',
      refNo: null,
      occurredAt: input.occurredAt,
      note: input.note ?? null,
    });
    auditCompany(db, {
      actorUserId: input.actorUserId,
      action: 'stock.adjust',
      entityType: 'product',
      entityId: product.id,
      after: {
        sku: product.sku,
        qty_base: formatQtyNumber(input.qtyBase),
        unit: product.base_unit,
        note: input.note ?? null,
      },
    });
    return {
      product,
      movement,
      balance: getStockBalance(db, product.id),
    };
  });
}
