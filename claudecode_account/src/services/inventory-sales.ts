import type { Db } from '../db/connection.ts';
import { todayISO } from '../lib/dates.ts';
import { insertJournalEntry, insertReversalEntry } from './journal.ts';
import {
  applyStockMovement,
  getStockBalance,
} from './inventory-stock.ts';
import { formatQtyNumber, roundQty } from './inventory-units.ts';
import { matchProduct } from './products.ts';

export type InvoiceStockLine = {
  description: string;
  qty: number;
  unit?: string | null;
};

export type InvoiceStockOutResult = {
  movements: number;
  cogsCents: number;
  journalEntryId: string | null;
  warnings: string[];
};

/**
 * Sales / invoice issue automatically deducts stock for invoice lines whose
 * description matches a product (name / SKU / alias).
 *
 * Cost rule: 最近來貨價 (product last_cost_cents per base unit).
 * Journal: Dr 5000 Cost of Sales / Cr 1300 Inventory.
 *
 * Assumes the caller is already inside a transaction (issueInvoice).
 */
export function deductStockForInvoice(
  db: Db,
  input: {
    invoiceId: string;
    invoiceNumber: string;
    issueDate: string;
    lines: InvoiceStockLine[];
    actorUserId?: string | null;
  },
): InvoiceStockOutResult {
  const warnings: string[] = [];
  let movements = 0;
  let cogsCents = 0;

  for (const line of input.lines) {
    const match = matchProduct(db, line.description);
    if (!match.product) continue;
    const product = match.product;
    if (!Number.isFinite(line.qty) || line.qty <= 0) continue;

    const unit = line.unit || product.base_unit;
    // Invoice lines carry no unit column — treat qty as base unit unless a
    // unit is explicitly given and equals the base unit.
    const qtyBase = roundQty(line.qty);
    if (!(qtyBase > 0)) continue;

    const balance = getStockBalance(db, product.id);
    const unitCost = balance.last_cost_cents || product.last_cost_cents;
    const amountCents = Math.round(qtyBase * unitCost);

    applyStockMovement(db, {
      productId: product.id,
      direction: 'out',
      qty: line.qty,
      unit: product.base_unit,
      qtyBase,
      unitCostCents: unitCost,
      amountCents,
      refType: 'invoice',
      refId: input.invoiceId,
      refNo: input.invoiceNumber,
      occurredAt: input.issueDate,
      note: `銷售 ${input.invoiceNumber}`,
    });
    movements += 1;
    cogsCents += amountCents;

    const after = getStockBalance(db, product.id).qty_on_hand;
    if (after < 0) {
      warnings.push(
        `Invoice ${input.invoiceNumber}: stock for ${product.sku} ${product.name} is negative (${formatQtyNumber(after)} ${product.base_unit}) after deducting ${formatQtyNumber(qtyBase)}.`,
      );
    }
  }

  let journalEntryId: string | null = null;
  if (cogsCents > 0) {
    const journal = insertJournalEntry(db, {
      entryDate: input.issueDate,
      memo: `COGS invoice ${input.invoiceNumber}`,
      sourceType: 'invoice_cogs',
      sourceId: input.invoiceId,
      actorUserId: input.actorUserId ?? null,
      lines: [
        {
          accountCode: '5000',
          description: `COGS ${input.invoiceNumber}`,
          debitCents: cogsCents,
        },
        {
          accountCode: '1300',
          description: `COGS ${input.invoiceNumber}`,
          creditCents: cogsCents,
        },
      ],
    });
    journalEntryId = journal.id;
  }

  return { movements, cogsCents, journalEntryId, warnings };
}

/**
 * When an invoice is voided, put the deducted stock back and reverse the
 * COGS journal entry. Assumes the caller is inside a transaction.
 */
export function restoreStockForInvoiceVoid(
  db: Db,
  input: {
    invoiceId: string;
    invoiceNumber: string;
    reason: string;
  },
): { restored: number; reversedJournalId: string | null } {
  const rows = db
    .prepare(
      `SELECT m.*, p.base_unit
       FROM stock_movements m
       JOIN products p ON p.id = m.product_id
       WHERE m.ref_type = 'invoice' AND m.ref_id = ? AND m.direction = 'out'`,
    )
    .all(input.invoiceId) as Array<{
    product_id: string;
    qty_base: number;
    unit_cost_cents: number;
    amount_cents: number;
    base_unit: string;
  }>;

  const alreadyRestored = db
    .prepare(
      `SELECT COUNT(*) AS total FROM stock_movements
       WHERE ref_type = 'invoice_void' AND ref_id = ?`,
    )
    .get(input.invoiceId) as { total: number };
  if (alreadyRestored.total > 0 || rows.length === 0) {
    return { restored: 0, reversedJournalId: null };
  }

  for (const row of rows) {
    applyStockMovement(db, {
      productId: row.product_id,
      direction: 'adjustment',
      qty: row.qty_base,
      unit: row.base_unit,
      qtyBase: row.qty_base,
      unitCostCents: row.unit_cost_cents,
      amountCents: row.amount_cents,
      refType: 'invoice_void',
      refId: input.invoiceId,
      refNo: input.invoiceNumber,
      occurredAt: todayISO(),
      note: `取消發票 ${input.invoiceNumber}: ${input.reason}`,
    });
  }

  let reversedJournalId: string | null = null;
  const cogs = db
    .prepare(
      `SELECT id FROM journal_entries
       WHERE source_type = 'invoice_cogs' AND source_id = ? AND status = 'posted'`,
    )
    .get(input.invoiceId) as { id: string } | undefined;
  if (cogs) {
    const reversal = insertReversalEntry(
      db,
      cogs.id,
      `Invoice ${input.invoiceNumber} voided: ${input.reason}`,
    );
    reversedJournalId = reversal.id;
  }

  return { restored: rows.length, reversedJournalId };
}
