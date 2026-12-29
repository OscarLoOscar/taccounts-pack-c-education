import type { Db } from '../db/connection.ts';
import { withTransaction } from '../db/connection.ts';
import { nowISO } from '../lib/dates.ts';
import { newId } from '../lib/ids.ts';
import { auditCompany } from './audit.ts';
import {
  normalizeProductText,
  normalizeUnit,
} from './inventory-units.ts';

export type ProductRow = {
  id: string;
  sku: string;
  name: string;
  category: string | null;
  base_unit: string;
  default_cost_cents: number;
  last_cost_cents: number;
  last_supplier_id: string | null;
  last_received_at: string | null;
  active: number;
  notes: string | null;
  created_at: string;
  updated_at: string;
};

export type ProductAliasRow = {
  id: string;
  product_id: string;
  alias: string;
  alias_norm: string;
  source: 'staff' | 'learned' | 'ai';
  created_at: string;
};

export type ProductUnitRow = {
  id: string;
  product_id: string;
  unit: string;
  unit_norm: string;
  factor_to_base: number;
  created_at: string;
};

export type ProductDetail = {
  product: ProductRow;
  aliases: ProductAliasRow[];
  units: ProductUnitRow[];
  stock: {
    qty_on_hand: number;
    last_cost_cents: number;
    updated_at: string | null;
  };
};

export type ProductMatchCandidate = {
  productId: string;
  sku: string;
  name: string;
  matchedOn: string;
  method: 'sku' | 'name' | 'alias' | 'contains';
  score: number;
};

export type ProductMatchResult = {
  product: ProductRow | null;
  method: 'sku' | 'name' | 'alias' | 'contains' | 'none';
  score: number;
  candidates: ProductMatchCandidate[];
};

const SKU_RE = /^[A-Z0-9][A-Z0-9_-]{0,31}$/;

function assertSku(sku: string): string {
  const normalized = String(sku ?? '').trim().toUpperCase();
  if (!SKU_RE.test(normalized)) {
    throw new Error(
      'SKU must be 1-32 characters of A-Z, 0-9, "_" or "-" (for example A0013).',
    );
  }
  return normalized;
}

function nextSku(db: Db): string {
  const row = db
    .prepare(
      `SELECT MAX(CAST(substr(sku, 2) AS INTEGER)) AS max_no
       FROM products
       WHERE sku GLOB 'A[0-9][0-9][0-9][0-9]'`,
    )
    .get() as { max_no: number | null } | undefined;
  const next = (row?.max_no ?? 0) + 1;
  if (next > 9999) {
    throw new Error('Maximum 9999 auto SKUs reached; pass --sku explicitly.');
  }
  return `A${String(next).padStart(4, '0')}`;
}

export function getProductById(db: Db, id: string): ProductRow {
  const row = db
    .prepare('SELECT * FROM products WHERE id = ?')
    .get(id) as ProductRow | undefined;
  if (!row) throw new Error(`Product not found: ${id}`);
  return row;
}

export function getProductBySku(db: Db, sku: string): ProductRow {
  const row = db
    .prepare('SELECT * FROM products WHERE sku = ?')
    .get(String(sku ?? '').trim().toUpperCase()) as ProductRow | undefined;
  if (!row) throw new Error(`Product not found: ${sku}`);
  return row;
}

export function findProductBySku(
  db: Db,
  sku: string,
): ProductRow | undefined {
  return db
    .prepare('SELECT * FROM products WHERE sku = ?')
    .get(String(sku ?? '').trim().toUpperCase()) as ProductRow | undefined;
}

export function resolveProductRef(db: Db, ref: string): ProductRow {
  const trimmed = String(ref ?? '').trim();
  if (!trimmed) throw new Error('Product reference is required.');
  const bySku = findProductBySku(db, trimmed);
  if (bySku) return bySku;
  const match = matchProduct(db, trimmed);
  if (match.product) return match.product;
  throw new Error(`Product not found: ${ref}`);
}

export function listProducts(
  db: Db,
  options: { includeInactive?: boolean } = {},
): ProductRow[] {
  const where = options.includeInactive ? '' : 'WHERE active = 1';
  return db
    .prepare(`SELECT * FROM products ${where} ORDER BY sku`)
    .all() as ProductRow[];
}

export function getProductDetail(db: Db, sku: string): ProductDetail {
  const product = getProductBySku(db, sku);
  const aliases = db
    .prepare(
      'SELECT * FROM product_aliases WHERE product_id = ? ORDER BY alias',
    )
    .all(product.id) as ProductAliasRow[];
  const units = db
    .prepare(
      'SELECT * FROM product_units WHERE product_id = ? ORDER BY unit_norm',
    )
    .all(product.id) as ProductUnitRow[];
  const balance = db
    .prepare(
      `SELECT qty_on_hand, last_cost_cents, updated_at
       FROM stock_balances WHERE product_id = ?`,
    )
    .get(product.id) as
    | { qty_on_hand: number; last_cost_cents: number; updated_at: string }
    | undefined;
  return {
    product,
    aliases,
    units,
    stock: {
      qty_on_hand: balance?.qty_on_hand ?? 0,
      last_cost_cents: balance?.last_cost_cents ?? product.last_cost_cents,
      updated_at: balance?.updated_at ?? null,
    },
  };
}

export function addProductAlias(
  db: Db,
  productId: string,
  alias: string,
  source: 'staff' | 'learned' | 'ai' = 'staff',
): ProductAliasRow | null {
  const clean = String(alias ?? '').trim();
  const norm = normalizeProductText(clean);
  if (!norm) return null;
  const existing = db
    .prepare(
      'SELECT * FROM product_aliases WHERE product_id = ? AND alias_norm = ?',
    )
    .get(productId, norm) as ProductAliasRow | undefined;
  if (existing) return existing;
  const id = newId('pal');
  db.prepare(
    `INSERT INTO product_aliases
       (id, product_id, alias, alias_norm, source, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(id, productId, clean, norm, source, nowISO());
  return db
    .prepare('SELECT * FROM product_aliases WHERE id = ?')
    .get(id) as ProductAliasRow;
}

export function setProductUnit(
  db: Db,
  productId: string,
  unit: string,
  factorToBase: number,
): ProductUnitRow {
  const unitNorm = normalizeUnit(unit);
  if (!unitNorm) throw new Error('Unit is required.');
  if (!Number.isFinite(factorToBase) || factorToBase <= 0) {
    throw new Error('factor must be a positive number.');
  }
  const existing = db
    .prepare(
      'SELECT * FROM product_units WHERE product_id = ? AND unit_norm = ?',
    )
    .get(productId, unitNorm) as ProductUnitRow | undefined;
  if (existing) {
    db.prepare(
      'UPDATE product_units SET unit = ?, factor_to_base = ? WHERE id = ?',
    ).run(unit.trim(), factorToBase, existing.id);
    return db
      .prepare('SELECT * FROM product_units WHERE id = ?')
      .get(existing.id) as ProductUnitRow;
  }
  const id = newId('pun');
  db.prepare(
    `INSERT INTO product_units
       (id, product_id, unit, unit_norm, factor_to_base, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(id, productId, unit.trim(), unitNorm, factorToBase, nowISO());
  return db
    .prepare('SELECT * FROM product_units WHERE id = ?')
    .get(id) as ProductUnitRow;
}

export function createProduct(
  db: Db,
  input: {
    sku?: string;
    name: string;
    baseUnit: string;
    costCents?: number;
    category?: string | null;
    notes?: string | null;
    aliases?: string[];
    units?: Array<{ unit: string; factorToBase: number }>;
  },
): ProductDetail {
  return withTransaction(db, () => {
    const name = String(input.name ?? '').trim();
    if (!name) throw new Error('Product name is required.');
    const baseUnit = normalizeUnit(input.baseUnit);
    if (!baseUnit) throw new Error('Product base unit is required.');
    const costCents = input.costCents ?? 0;
    if (!Number.isSafeInteger(costCents) || costCents < 0) {
      throw new Error('Product cost must be a non-negative integer cents.');
    }
    const sku = input.sku ? assertSku(input.sku) : nextSku(db);
    if (findProductBySku(db, sku)) {
      throw new Error(`Product SKU already exists: ${sku}`);
    }
    const id = newId('prd');
    const now = nowISO();
    db.prepare(
      `INSERT INTO products
         (id, sku, name, category, base_unit, default_cost_cents,
          last_cost_cents, last_supplier_id, last_received_at, active,
          notes, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 0, NULL, NULL, 1, ?, ?, ?)`,
    ).run(
      id,
      sku,
      name,
      input.category ?? null,
      baseUnit,
      costCents,
      input.notes ?? null,
      now,
      now,
    );

    for (const alias of input.aliases ?? []) {
      addProductAlias(db, id, alias, 'staff');
    }
    for (const unit of input.units ?? []) {
      setProductUnit(db, id, unit.unit, unit.factorToBase);
    }

    auditCompany(db, {
      action: 'product.create',
      entityType: 'product',
      entityId: id,
      after: { sku, name, base_unit: baseUnit, cost_cents: costCents },
    });

    return getProductDetail(db, sku);
  });
}

export function updateProduct(
  db: Db,
  sku: string,
  patch: {
    name?: string;
    category?: string | null;
    notes?: string | null;
    defaultCostCents?: number;
    active?: boolean;
    addAliases?: string[];
    units?: Array<{ unit: string; factorToBase: number }>;
    removeAlias?: string;
  },
): ProductDetail {
  return withTransaction(db, () => {
    const product = getProductBySku(db, sku);
    const nextName =
      patch.name !== undefined ? patch.name.trim() : product.name;
    if (!nextName) throw new Error('Product name cannot be empty.');
    if (
      patch.defaultCostCents !== undefined &&
      (!Number.isSafeInteger(patch.defaultCostCents) ||
        patch.defaultCostCents < 0)
    ) {
      throw new Error('Product cost must be a non-negative integer cents.');
    }
    const nextCategory =
      patch.category !== undefined ? patch.category : product.category;
    const nextNotes = patch.notes !== undefined ? patch.notes : product.notes;
    const nextCost =
      patch.defaultCostCents !== undefined
        ? patch.defaultCostCents
        : product.default_cost_cents;
    const nextActive =
      patch.active !== undefined ? (patch.active ? 1 : 0) : product.active;

    db.prepare(
      `UPDATE products
       SET name = ?, category = ?, notes = ?, default_cost_cents = ?,
           active = ?, updated_at = ?
       WHERE id = ?`,
    ).run(
      nextName,
      nextCategory,
      nextNotes,
      nextCost,
      nextActive,
      nowISO(),
      product.id,
    );

    for (const alias of patch.addAliases ?? []) {
      addProductAlias(db, product.id, alias, 'staff');
    }
    if (patch.removeAlias) {
      const norm = normalizeProductText(patch.removeAlias);
      db.prepare(
        'DELETE FROM product_aliases WHERE product_id = ? AND alias_norm = ?',
      ).run(product.id, norm);
    }
    for (const unit of patch.units ?? []) {
      setProductUnit(db, product.id, unit.unit, unit.factorToBase);
    }

    auditCompany(db, {
      action: 'product.update',
      entityType: 'product',
      entityId: product.id,
      before: { sku: product.sku, name: product.name, active: product.active },
      after: { sku: product.sku, name: nextName, active: nextActive },
    });

    return getProductDetail(db, product.sku);
  });
}

/**
 * Learn an alias from a manual correction: when staff maps an AI text to a
 * product, remember the text so the next delivery note matches automatically.
 * An alias already owned by another product is never stolen.
 */
export function learnProductAlias(
  db: Db,
  productId: string,
  aiText: string,
): void {
  const norm = normalizeProductText(aiText);
  if (!norm) return;
  const existing = db
    .prepare('SELECT product_id FROM product_aliases WHERE alias_norm = ? LIMIT 1')
    .get(norm) as { product_id: string } | undefined;
  if (existing) return;
  addProductAlias(db, productId, aiText, 'learned');
}

/**
 * Match an AI-extracted (or staff-typed) product name to the product master.
 * Order: SKU → exact name → exact alias → partial contains.
 * Ambiguous partial matches return candidates with product = null.
 */
export function matchProduct(db: Db, text: string): ProductMatchResult {
  const raw = String(text ?? '').trim();
  const norm = normalizeProductText(raw);
  const empty: ProductMatchResult = {
    product: null,
    method: 'none',
    score: 0,
    candidates: [],
  };
  if (!norm) return empty;

  const products = listProducts(db);
  const aliases = db
    .prepare('SELECT * FROM product_aliases')
    .all() as ProductAliasRow[];

  const bySku = products.find(
    (product) => product.sku.toLowerCase() === raw.toLowerCase(),
  );
  if (bySku) {
    return {
      product: bySku,
      method: 'sku',
      score: 1,
      candidates: [
        {
          productId: bySku.id,
          sku: bySku.sku,
          name: bySku.name,
          matchedOn: bySku.sku,
          method: 'sku',
          score: 1,
        },
      ],
    };
  }

  const byName = products.find(
    (product) => normalizeProductText(product.name) === norm,
  );
  if (byName) {
    return {
      product: byName,
      method: 'name',
      score: 0.98,
      candidates: [
        {
          productId: byName.id,
          sku: byName.sku,
          name: byName.name,
          matchedOn: byName.name,
          method: 'name',
          score: 0.98,
        },
      ],
    };
  }

  const productById = new Map(products.map((product) => [product.id, product]));
  const aliasHits = aliases
    .filter((alias) => alias.alias_norm === norm)
    .map((alias) => productById.get(alias.product_id))
    .filter((product): product is ProductRow => Boolean(product));
  if (aliasHits.length === 1) {
    const product = aliasHits[0]!;
    return {
      product,
      method: 'alias',
      score: 0.96,
      candidates: [
        {
          productId: product.id,
          sku: product.sku,
          name: product.name,
          matchedOn: raw,
          method: 'alias',
          score: 0.96,
        },
      ],
    };
  }

  // Partial (contains) matching against names and aliases.
  const candidateMap = new Map<string, ProductMatchCandidate>();
  const consider = (
    product: ProductRow,
    haystack: string,
    matchedOn: string,
  ) => {
    if (haystack.length < 2) return;
    if (!norm.includes(haystack) && !haystack.includes(norm)) return;
    const overlap =
      Math.min(norm.length, haystack.length) /
      Math.max(norm.length, haystack.length);
    const score = Math.round((0.55 + overlap * 0.3) * 1000) / 1000;
    const existing = candidateMap.get(product.id);
    if (!existing || score > existing.score) {
      candidateMap.set(product.id, {
        productId: product.id,
        sku: product.sku,
        name: product.name,
        matchedOn,
        method: 'contains',
        score,
      });
    }
  };
  for (const product of products) {
    consider(product, normalizeProductText(product.name), product.name);
  }
  for (const alias of aliases) {
    const product = productById.get(alias.product_id);
    if (!product) continue;
    consider(product, alias.alias_norm, alias.alias);
  }
  const candidates = [...candidateMap.values()]
    .sort((a, b) => b.score - a.score || a.sku.localeCompare(b.sku))
    .slice(0, 5);
  if (candidates.length === 1) {
    const only = candidates[0]!;
    const product = productById.get(only.productId) ?? null;
    return { product, method: 'contains', score: only.score, candidates };
  }
  return { product: null, method: 'none', score: 0, candidates };
}
