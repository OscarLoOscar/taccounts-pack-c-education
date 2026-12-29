import fs from 'node:fs';
import type { Command } from 'commander';
import { paths } from '../config.ts';
import { formatCents, parseHKDToCents } from '../lib/money.ts';
import { withCompany, withCompanyAsync } from '../services/company-context.ts';
import {
  createProduct,
  getProductDetail,
  listProducts,
  updateProduct,
} from '../services/products.ts';
import {
  adjustStock,
  listStock,
  listStockMovements,
} from '../services/inventory-stock.ts';
import { formatQtyNumber } from '../services/inventory-units.ts';
import {
  addGoodsReceiptItem,
  applyGoodsReceiptCorrection,
  confirmGoodsReceipt,
  getGoodsReceipt,
  goodsReceiptSummaryText,
  listGoodsReceipts,
  removeGoodsReceiptItem,
  updateGoodsReceiptHeader,
  updateGoodsReceiptItem,
  type GoodsReceiptDetail,
  type GoodsReceiptStatus,
} from '../services/goods-receipts.ts';
import { intakeGoodsReceipt } from '../services/goods-receipt-intake.ts';
import { renderGoodsReceiptPdf } from '../pdf/documents.ts';
import { closePdfRenderer } from '../pdf/render.ts';
import type { GoodsReceiptExtraction } from '../ocr/goods-receipt.ts';

function collect(value: string, previous: string[] = []): string[] {
  return [...previous, value];
}

function parseConvSpecs(
  specs: string[] | undefined,
): Array<{ unit: string; factorToBase: number }> {
  return (specs ?? []).map((spec) => {
    const [unit, factorText] = spec.split('=');
    const factor = Number(factorText);
    if (!unit || !Number.isFinite(factor) || factor <= 0) {
      throw new Error(
        `Invalid --conv "${spec}". Use <unit>=<factor>, for example 箱=12.`,
      );
    }
    return { unit: unit.trim(), factorToBase: factor };
  });
}

function parseCostCents(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  return parseHKDToCents(value);
}

function printGoodsReceipt(detail: GoodsReceiptDetail): void {
  const receipt = detail.receipt;
  console.log(
    `Goods receipt ${receipt.number ?? receipt.id}  [${receipt.status}]  source=${receipt.source_kind}`,
  );
  console.log(
    `Supplier: ${detail.supplier?.name ?? receipt.supplier_name_text ?? '-'}   Received: ${receipt.received_date}   Invoice date: ${receipt.invoice_date ?? '-'}`,
  );
  console.log(
    `Total qty: ${formatQtyNumber(receipt.total_qty)}   Total: HK$${formatCents(receipt.total_cents)}   Bill: ${detail.bill?.number ?? '-'}   Journal: ${detail.journal?.entry_no ?? '-'}`,
  );
  console.table(
    detail.items.map((item) => ({
      line: item.line_no,
      aiText: item.ai_text,
      product: item.product_name ?? '-',
      sku: item.sku ?? '-',
      match: item.match_status,
      qty: `${formatQtyNumber(item.qty)} ${item.unit}`,
      baseQty: `${formatQtyNumber(item.base_qty)} ${item.base_unit ?? ''}`.trim(),
      cost: formatCents(item.unit_cost_cents),
      amount: formatCents(item.amount_cents),
      stockBefore: item.stock_before ?? '-',
    })),
  );
  for (const warning of detail.warnings) {
    console.log(`⚠️ ${warning}`);
  }
}

export function registerInventory(program: Command): void {
  // ── product ────────────────────────────────────────────────────────
  const product = program
    .command('product')
    .description('Product master (產品): SKU, aliases, unit conversions, latest cost');

  product
    .command('list')
    .description('List products and current stock')
    .requiredOption('--company <code>')
    .option('--all', 'Include inactive products')
    .option('--json', 'Output JSON')
    .action(
      (
        options: { company: string; all?: boolean; json?: boolean },
      ) => {
        withCompany(paths, options.company, ({ db }) => {
          const rows = listProducts(db, {
            includeInactive: Boolean(options.all),
          });
          if (options.json) {
            console.log(JSON.stringify(rows, null, 2));
            return;
          }
          console.table(
            rows.map((row) => ({
              sku: row.sku,
              name: row.name,
              unit: row.base_unit,
              defaultCost: formatCents(row.default_cost_cents),
              lastCost: formatCents(row.last_cost_cents),
              active: row.active ? 'yes' : 'no',
            })),
          );
        });
      },
    );

  product
    .command('add')
    .description('Add a product to the product master')
    .requiredOption('--company <code>')
    .option('--sku <sku>', 'SKU, e.g. A0013 (auto A0001… if omitted)')
    .requiredOption('--name <name>', 'Product name, e.g. 肥牛仔片')
    .requiredOption('--unit <unit>', 'Base unit, e.g. 盒 or kg')
    .option('--cost <hkd>', 'Default cost per base unit in HKD')
    .option('--category <category>')
    .option('--notes <text>')
    .option(
      '--alias <text>',
      'Alias for AI matching (repeatable), e.g. 美國肥牛片',
      collect,
      [],
    )
    .option(
      '--conv <unit=factor>',
      'Unit conversion to base unit (repeatable), e.g. 箱=12',
      collect,
      [],
    )
    .option('--json', 'Output JSON')
    .action(
      (options: {
        company: string;
        sku?: string;
        name: string;
        unit: string;
        cost?: string;
        category?: string;
        notes?: string;
        alias: string[];
        conv: string[];
        json?: boolean;
      }) => {
        withCompany(paths, options.company, ({ db }) => {
          const detail = createProduct(db, {
            sku: options.sku,
            name: options.name,
            baseUnit: options.unit,
            costCents: parseCostCents(options.cost) ?? 0,
            category: options.category ?? null,
            notes: options.notes ?? null,
            aliases: options.alias,
            units: parseConvSpecs(options.conv),
          });
          if (options.json) {
            console.log(JSON.stringify(detail, null, 2));
            return;
          }
          console.log(`Product ${detail.product.sku} ${detail.product.name} (${detail.product.base_unit}) created.`);
        });
      },
    );

  product
    .command('show')
    .description('Show one product with aliases, conversions and stock')
    .requiredOption('--company <code>')
    .requiredOption('--sku <sku>')
    .option('--json', 'Output JSON')
    .action((options: { company: string; sku: string; json?: boolean }) => {
      withCompany(paths, options.company, ({ db }) => {
        const detail = getProductDetail(db, options.sku);
        if (options.json) {
          console.log(JSON.stringify(detail, null, 2));
          return;
        }
        const p = detail.product;
        console.log(
          `${p.sku}  ${p.name}  base=${p.base_unit}  default_cost=${formatCents(p.default_cost_cents)}  last_cost=${formatCents(p.last_cost_cents)}  active=${p.active ? 'yes' : 'no'}`,
        );
        console.log(
          `Aliases: ${detail.aliases.map((a) => a.alias).join(', ') || '-'}`,
        );
        console.log(
          `Units: ${detail.units.map((u) => `${u.unit}=${u.factor_to_base}${p.base_unit}`).join(', ') || '-'}`,
        );
        console.log(
          `Stock: ${formatQtyNumber(detail.stock.qty_on_hand)} ${p.base_unit}`,
        );
      });
    });

  product
    .command('update')
    .description('Update a product (name, cost, aliases, conversions, active)')
    .requiredOption('--company <code>')
    .requiredOption('--sku <sku>')
    .option('--name <name>')
    .option('--cost <hkd>', 'Default cost per base unit in HKD')
    .option('--category <category>')
    .option('--notes <text>')
    .option('--alias <text>', 'Add alias (repeatable)', collect, [])
    .option('--remove-alias <text>')
    .option('--conv <unit=factor>', 'Set conversion (repeatable)', collect, [])
    .option('--active', 'Set active')
    .option('--inactive', 'Set inactive')
    .option('--json', 'Output JSON')
    .action(
      (options: {
        company: string;
        sku: string;
        name?: string;
        cost?: string;
        category?: string;
        notes?: string;
        alias: string[];
        removeAlias?: string;
        conv: string[];
        active?: boolean;
        inactive?: boolean;
        json?: boolean;
      }) => {
        withCompany(paths, options.company, ({ db }) => {
          const detail = updateProduct(db, options.sku, {
            name: options.name,
            category: options.category,
            notes: options.notes,
            defaultCostCents: parseCostCents(options.cost),
            active: options.active
              ? true
              : options.inactive
                ? false
                : undefined,
            addAliases: options.alias,
            removeAlias: options.removeAlias,
            units: parseConvSpecs(options.conv),
          });
          if (options.json) {
            console.log(JSON.stringify(detail, null, 2));
            return;
          }
          console.log(`Product ${detail.product.sku} updated.`);
        });
      },
    );

  product
    .command('conv')
    .description('Set a custom unit conversion to base unit, e.g. 1 箱 = 12 盒')
    .requiredOption('--company <code>')
    .requiredOption('--sku <sku>')
    .requiredOption('--unit <unit>', 'Unit, e.g. 箱')
    .requiredOption('--factor <n>', 'How many base units in 1 unit, e.g. 12')
    .option('--json', 'Output JSON')
    .action(
      (options: {
        company: string;
        sku: string;
        unit: string;
        factor: string;
        json?: boolean;
      }) => {
        withCompany(paths, options.company, ({ db }) => {
          const factor = Number(options.factor);
          const detail = updateProduct(db, options.sku, {
            units: [{ unit: options.unit, factorToBase: factor }],
          });
          if (options.json) {
            console.log(JSON.stringify(detail, null, 2));
            return;
          }
          console.log(
            `Product ${detail.product.sku}: 1 ${options.unit} = ${formatQtyNumber(factor)} ${detail.product.base_unit}`,
          );
        });
      },
    );

  product
    .command('alias')
    .description('Add aliases used by AI product matching')
    .requiredOption('--company <code>')
    .requiredOption('--sku <sku>')
    .requiredOption('--add <text>', 'Alias text (repeatable)', collect, [])
    .option('--json', 'Output JSON')
    .action(
      (options: { company: string; sku: string; add: string[]; json?: boolean }) => {
        withCompany(paths, options.company, ({ db }) => {
          const detail = updateProduct(db, options.sku, {
            addAliases: options.add,
          });
          if (options.json) {
            console.log(JSON.stringify(detail, null, 2));
            return;
          }
          console.log(
            `Product ${detail.product.sku} aliases: ${detail.aliases.map((a) => a.alias).join(', ')}`,
          );
        });
      },
    );

  // ── stock ──────────────────────────────────────────────────────────
  const stock = program
    .command('stock')
    .description('Stock on hand (庫存) and stock movements');

  stock
    .command('list')
    .description('List stock on hand per product')
    .requiredOption('--company <code>')
    .option('--json', 'Output JSON')
    .action((options: { company: string; json?: boolean }) => {
      withCompany(paths, options.company, ({ db }) => {
        const rows = listStock(db);
        if (options.json) {
          console.log(JSON.stringify(rows, null, 2));
          return;
        }
        console.table(
          rows.map((row) => ({
            sku: row.sku,
            name: row.name,
            qty: formatQtyNumber(row.qty_on_hand),
            unit: row.base_unit,
            lastCost: formatCents(row.last_cost_cents),
            value: formatCents(row.stock_value_cents),
          })),
        );
      });
    });

  stock
    .command('show')
    .description('Show stock for one product')
    .requiredOption('--company <code>')
    .requiredOption('--sku <sku>')
    .option('--json', 'Output JSON')
    .action((options: { company: string; sku: string; json?: boolean }) => {
      withCompany(paths, options.company, ({ db }) => {
        const detail = getProductDetail(db, options.sku);
        const payload = {
          sku: detail.product.sku,
          name: detail.product.name,
          base_unit: detail.product.base_unit,
          qty_on_hand: detail.stock.qty_on_hand,
          last_cost_cents: detail.stock.last_cost_cents,
          stock_value_cents: Math.round(
            detail.stock.qty_on_hand * detail.stock.last_cost_cents,
          ),
        };
        if (options.json) {
          console.log(JSON.stringify(payload, null, 2));
          return;
        }
        console.log(
          `${payload.sku} ${payload.name}: ${formatQtyNumber(payload.qty_on_hand)} ${payload.base_unit} @ HK$${formatCents(payload.last_cost_cents)} = HK$${formatCents(payload.stock_value_cents)}`,
        );
      });
    });

  stock
    .command('movements')
    .description('List stock movements (in / out / adjustment)')
    .requiredOption('--company <code>')
    .option('--sku <sku>')
    .option('--limit <n>')
    .option('--json', 'Output JSON')
    .action(
      (options: {
        company: string;
        sku?: string;
        limit?: string;
        json?: boolean;
      }) => {
        withCompany(paths, options.company, ({ db }) => {
          const rows = listStockMovements(db, {
            sku: options.sku,
            limit: options.limit ? Number(options.limit) : 100,
          });
          if (options.json) {
            console.log(JSON.stringify(rows, null, 2));
            return;
          }
          console.table(
            rows.map((row) => ({
              date: row.occurred_at,
              sku: row.sku,
              dir: row.direction,
              qty: `${formatQtyNumber(row.qty)} ${row.unit}`,
              baseQty: formatQtyNumber(row.qty_base),
              cost: formatCents(row.unit_cost_cents),
              amount: formatCents(row.amount_cents),
              ref: `${row.ref_type} ${row.ref_no ?? ''}`.trim(),
            })),
          );
        });
      },
    );

  stock
    .command('adjust')
    .description('Adjust stock in base units (signed delta, e.g. opening stock)')
    .requiredOption('--company <code>')
    .requiredOption('--sku <sku>')
    .requiredOption('--qty <n>', 'Signed delta in base unit, e.g. 10 or -2')
    .option('--note <text>')
    .option('--date <YYYY-MM-DD>')
    .option('--json', 'Output JSON')
    .action(
      (options: {
        company: string;
        sku: string;
        qty: string;
        note?: string;
        date?: string;
        json?: boolean;
      }) => {
        withCompany(paths, options.company, ({ db }) => {
          const result = adjustStock(db, {
            sku: options.sku,
            qtyBase: Number(options.qty),
            note: options.note,
            occurredAt: options.date,
          });
          if (options.json) {
            console.log(JSON.stringify(result, null, 2));
            return;
          }
          console.log(
            `Adjusted ${result.product.sku}: ${formatQtyNumber(result.balance.qty_on_hand)} ${result.product.base_unit}`,
          );
        });
      },
    );

  // ── goods-receipt (入貨單 / 進貨單) ───────────────────────────────
  const gr = program
    .command('goods-receipt')
    .description('Goods receipts (入貨單 / 進貨單): AI intake, edit, confirm, PDF');

  gr.command('intake')
    .description('AI-read a delivery note photo (入貨) into a draft goods receipt')
    .requiredOption('--company <code>')
    .option('--file <image>', 'Photo of the handwritten delivery note')
    .option('--extract <json>', 'Pre-extracted JSON file (skips Ollama OCR)')
    .option('--received-date <YYYY-MM-DD>')
    .option('--operator <name>')
    .option('--source <source>', 'whatsapp | cli | web | manual', 'cli')
    .option('--message-id <id>')
    .option('--json', 'Output JSON')
    .action(
      async (options: {
        company: string;
        file?: string;
        extract?: string;
        receivedDate?: string;
        operator?: string;
        source?: string;
        messageId?: string;
        json?: boolean;
      }) => {
        await withCompanyAsync(paths, options.company, async ({ db }) => {
          if (!options.file && !options.extract) {
            throw new Error('Provide --file <image> or --extract <json>.');
          }
          let extraction: GoodsReceiptExtraction | undefined;
          if (options.extract) {
            extraction = JSON.parse(
              fs.readFileSync(options.extract, 'utf8'),
            ) as GoodsReceiptExtraction;
          }
          const result = await intakeGoodsReceipt(db, {
            imagePath: options.file,
            extraction,
            sourceKind:
              options.source === 'whatsapp'
                ? 'whatsapp'
                : options.source === 'web'
                  ? 'web'
                  : options.source === 'manual'
                    ? 'manual'
                    : 'cli',
            sourceMessageId: options.messageId ?? null,
            sourceImagePath: options.file ?? null,
            operator: options.operator ?? null,
            receivedDate: options.receivedDate,
          });
          if (options.json) {
            console.log(JSON.stringify(result, null, 2));
            return;
          }
          if (result.status === 'awaiting_confirm') {
            console.log(result.summaryText);
            console.log(`\nDraft id: ${result.receipt.receipt.id}`);
          } else {
            console.error(result.message);
            process.exitCode = 1;
          }
        });
      },
    );

  gr.command('list')
    .description('List goods receipts')
    .requiredOption('--company <code>')
    .option('--status <status>', 'draft | posted | void')
    .option('--json', 'Output JSON')
    .action(
      (options: {
        company: string;
        status?: GoodsReceiptStatus;
        json?: boolean;
      }) => {
        withCompany(paths, options.company, ({ db }) => {
          const rows = listGoodsReceipts(db, {
            status: options.status,
          });
          if (options.json) {
            console.log(JSON.stringify(rows, null, 2));
            return;
          }
          console.table(
            rows.map((row) => ({
              id: row.id,
              number: row.number ?? '(draft)',
              status: row.status,
              received: row.received_date,
              supplier: row.supplier_name_text ?? '-',
              totalQty: formatQtyNumber(row.total_qty),
              total: formatCents(row.total_cents),
            })),
          );
        });
      },
    );

  gr.command('show')
    .description('Show a goods receipt (by id or number)')
    .requiredOption('--company <code>')
    .requiredOption('--id <id-or-number>')
    .option('--json', 'Output JSON')
    .action(
      (options: { company: string; id: string; json?: boolean }) => {
        withCompany(paths, options.company, ({ db }) => {
          const detail = getGoodsReceipt(db, options.id);
          if (options.json) {
            console.log(JSON.stringify(detail, null, 2));
            return;
          }
          printGoodsReceipt(detail);
          console.log(`\n${goodsReceiptSummaryText(detail)}`);
        });
      },
    );

  gr.command('header')
    .description('Update draft header fields (supplier, dates, handler, remark)')
    .requiredOption('--company <code>')
    .requiredOption('--id <id-or-number>')
    .option('--supplier <name>')
    .option('--received-date <YYYY-MM-DD>')
    .option('--invoice-date <YYYY-MM-DD>')
    .option('--handler <name>')
    .option('--operator <name>')
    .option('--remark <text>')
    .option('--json', 'Output JSON')
    .action(
      (options: {
        company: string;
        id: string;
        supplier?: string;
        receivedDate?: string;
        invoiceDate?: string;
        handler?: string;
        operator?: string;
        remark?: string;
        json?: boolean;
      }) => {
        withCompany(paths, options.company, ({ db }) => {
          const detail = updateGoodsReceiptHeader(db, options.id, {
            supplierName: options.supplier,
            receivedDate: options.receivedDate,
            invoiceDate: options.invoiceDate,
            handler: options.handler,
            operator: options.operator,
            remark: options.remark,
          });
          if (options.json) {
            console.log(JSON.stringify(detail, null, 2));
            return;
          }
          printGoodsReceipt(detail);
        });
      },
    );

  gr.command('add-item')
    .description('Add a line to a draft goods receipt')
    .requiredOption('--company <code>')
    .requiredOption('--id <id-or-number>')
    .option('--name <text>', 'AI / product text, e.g. 美國肥牛片')
    .option('--product <sku-or-name>', 'Map directly to a product')
    .requiredOption('--qty <n>')
    .option('--unit <unit>')
    .option('--cost <hkd>', 'Unit cost per entered unit')
    .option('--discount <pct>')
    .option('--json', 'Output JSON')
    .action(
      (options: {
        company: string;
        id: string;
        name?: string;
        product?: string;
        qty: string;
        unit?: string;
        cost?: string;
        discount?: string;
        json?: boolean;
      }) => {
        withCompany(paths, options.company, ({ db }) => {
          const detail = addGoodsReceiptItem(db, options.id, {
            aiText: options.name,
            product: options.product,
            qty: Number(options.qty),
            unit: options.unit,
            unitCostCents: parseCostCents(options.cost),
            discountPct: options.discount ? Number(options.discount) : 0,
          });
          if (options.json) {
            console.log(JSON.stringify(detail, null, 2));
            return;
          }
          printGoodsReceipt(detail);
        });
      },
    );

  gr.command('set-item')
    .description('Edit a line: map product, qty, unit, cost or discount')
    .requiredOption('--company <code>')
    .requiredOption('--id <id-or-number>')
    .requiredOption('--line <line>')
    .option('--product <sku-or-name>', 'Map to product (learns alias from AI text)')
    .option('--name <text>')
    .option('--qty <n>')
    .option('--unit <unit>')
    .option('--cost <hkd>')
    .option('--discount <pct>')
    .option('--json', 'Output JSON')
    .action(
      (options: {
        company: string;
        id: string;
        line: string;
        product?: string;
        name?: string;
        qty?: string;
        unit?: string;
        cost?: string;
        discount?: string;
        json?: boolean;
      }) => {
        withCompany(paths, options.company, ({ db }) => {
          const lineRef = /^\d+$/.test(options.line)
            ? Number(options.line)
            : options.line;
          const detail = updateGoodsReceiptItem(db, options.id, lineRef, {
            product: options.product,
            aiText: options.name,
            qty: options.qty !== undefined ? Number(options.qty) : undefined,
            unit: options.unit,
            unitCostCents: parseCostCents(options.cost),
            discountPct:
              options.discount !== undefined
                ? Number(options.discount)
                : undefined,
          });
          if (options.json) {
            console.log(JSON.stringify(detail, null, 2));
            return;
          }
          printGoodsReceipt(detail);
        });
      },
    );

  gr.command('remove-item')
    .description('Remove a line from a draft goods receipt')
    .requiredOption('--company <code>')
    .requiredOption('--id <id-or-number>')
    .requiredOption('--line <line>')
    .option('--json', 'Output JSON')
    .action(
      (options: {
        company: string;
        id: string;
        line: string;
        json?: boolean;
      }) => {
        withCompany(paths, options.company, ({ db }) => {
          const lineRef = /^\d+$/.test(options.line)
            ? Number(options.line)
            : options.line;
          const detail = removeGoodsReceiptItem(db, options.id, lineRef);
          if (options.json) {
            console.log(JSON.stringify(detail, null, 2));
            return;
          }
          printGoodsReceipt(detail);
        });
      },
    );

  gr.command('correct')
    .description(
      'Apply a WhatsApp correction template, e.g. "修改 / 牛腱肉 8盒 / 美國肥牛片 4盒 / 日期 2026-10-31"',
    )
    .requiredOption('--company <code>')
    .requiredOption('--id <id-or-number>')
    .requiredOption('--text <template>')
    .option('--json', 'Output JSON')
    .action(
      (options: {
        company: string;
        id: string;
        text: string;
        json?: boolean;
      }) => {
        withCompany(paths, options.company, ({ db }) => {
          const detail = applyGoodsReceiptCorrection(
            db,
            options.id,
            options.text,
          );
          if (options.json) {
            console.log(JSON.stringify(detail, null, 2));
            return;
          }
          printGoodsReceipt(detail);
        });
      },
    );

  gr.command('confirm')
    .description(
      'Confirm + post: stock in, HKCN number, supplier bill & Dr 1300 / Cr 2000',
    )
    .requiredOption('--company <code>')
    .requiredOption('--id <id-or-number>')
    .option('--supplier <name>')
    .option('--received-date <YYYY-MM-DD>')
    .option('--invoice-date <YYYY-MM-DD>')
    .option('--handler <name>')
    .option('--operator <name>')
    .option('--remark <text>')
    .option('--json', 'Output JSON')
    .action(
      (options: {
        company: string;
        id: string;
        supplier?: string;
        receivedDate?: string;
        invoiceDate?: string;
        handler?: string;
        operator?: string;
        remark?: string;
        json?: boolean;
      }) => {
        withCompany(paths, options.company, ({ db }) => {
          const detail = confirmGoodsReceipt(db, options.id, {
            supplierName: options.supplier,
            receivedDate: options.receivedDate,
            invoiceDate: options.invoiceDate,
            handler: options.handler,
            operator: options.operator,
            remark: options.remark,
          });
          if (options.json) {
            console.log(JSON.stringify(detail, null, 2));
            return;
          }
          printGoodsReceipt(detail);
        });
      },
    );

  gr.command('pdf')
    .description('Generate the 進貨單 PDF for a confirmed goods receipt')
    .requiredOption('--company <code>')
    .requiredOption('--id <id-or-number>')
    .option('--out <path>')
    .option('--json', 'Output JSON')
    .action(
      async (options: {
        company: string;
        id: string;
        out?: string;
        json?: boolean;
      }) => {
        try {
          await withCompanyAsync(
            paths,
            options.company,
            async ({ db, company }) => {
              const artifact = await renderGoodsReceiptPdf(
                { root: paths.root, db, company },
                options.id,
                options.out,
              );
              if (options.json) {
                console.log(JSON.stringify(artifact, null, 2));
                return;
              }
              console.log(`Goods receipt PDF: ${artifact.pdfPath}`);
              console.log(`HTML:              ${artifact.htmlPath}`);
              console.log(`SHA-256:           ${artifact.sha256}`);
            },
          );
        } finally {
          await closePdfRenderer();
        }
      },
    );
}
