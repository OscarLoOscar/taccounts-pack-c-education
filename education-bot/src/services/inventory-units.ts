import type { Db } from '../db/connection.ts';

/**
 * Units and conversion rules for the inventory (入庫單) module.
 *
 * Standard weight conversions to kilograms (per business decision):
 *   1 斤 = 0.6048 kg
 *   1 磅 = 0.4536 kg
 *   1 kg = 1 kg
 *   1 克 (g) = 0.001 kg
 *
 * Counting units (盒 / 箱 / 包 …) are product-specific: each product can
 * configure `1 箱 = N 盒` (or any other unit) via `product_units`.
 */

export const STANDARD_KG_FACTORS: Record<string, number> = {
  kg: 1,
  g: 0.001,
  斤: 0.6048,
  磅: 0.4536,
};

const UNIT_SYNONYMS: Record<string, string> = {
  kg: 'kg',
  kgs: 'kg',
  kilogram: 'kg',
  kilograms: 'kg',
  公斤: 'kg',
  千克: 'kg',
  g: 'g',
  gram: 'g',
  grams: 'g',
  克: 'g',
  公克: 'g',
  斤: '斤',
  司斤: '斤',
  catty: '斤',
  磅: '磅',
  lb: '磅',
  lbs: '磅',
  pound: '磅',
  pounds: '磅',
  盒: '盒',
  box: '盒',
  箱: '箱',
  ctn: '箱',
  carton: '箱',
  包: '包',
  件: '件',
  支: '支',
  隻: '隻',
  只: '隻',
  打: '打',
  dozen: '打',
  dz: '打',
  樽: '樽',
  瓶: '樽',
  袋: '袋',
  罐: '罐',
  條: '條',
  片: '片',
  個: '個',
  pcs: '件',
  pc: '件',
};

const TRAD_SIMP_MAP: Record<string, string> = {
  國: '国',
  臺: '台',
  麵: '面',
  鮮: '鲜',
  雞: '鸡',
  豬: '猪',
  魚: '鱼',
  蝦: '虾',
  凍: '冻',
  靚: '靓',
  裝: '装',
  頭: '头',
  腸: '肠',
  齊: '齐',
  豐: '丰',
  廣: '广',
  東: '东',
  雜: '杂',
  萬: '万',
  寶: '宝',
  貨: '货',
  髮: '发',
  醬: '酱',
  油: '油',
  鹽: '盐',
  糖: '糖',
};

export class UnitConversionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UnitConversionError';
  }
}

export function normalizeUnit(unit: string | null | undefined): string {
  const raw = String(unit ?? '')
    .normalize('NFKC')
    .trim()
    .toLowerCase()
    .replace(/[\s.]+/g, '');
  if (!raw) return '';
  return UNIT_SYNONYMS[raw] ?? raw;
}

/**
 * Normalise product / alias text for matching:
 * NFKC, lower-case, drop whitespace and punctuation, light traditional →
 * simplified folding so 「美國肥牛片」 and 「美国肥牛片」 match.
 */
export function normalizeProductText(text: string | null | undefined): string {
  const base = String(text ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s\-_/\\()（）[\]【】·.,，、:：;；'"“”‘’]+/g, '');
  let out = '';
  for (const char of base) {
    out += TRAD_SIMP_MAP[char] ?? char;
  }
  return out;
}

const QTY_UNIT_RE =
  /(\d+(?:\.\d+)?)\s*(公斤|千克|kg|kgs|kilogram|kilograms|公克|克|g|斤|司斤|磅|lbs?|pounds?|盒|箱|包|件|支|隻|只|打|樽|瓶|袋|罐|條|片|個|pcs?|ctn|carton|box|dozen)?/i;

export type ParsedQtyUnit = {
  qty: number | null;
  unit: string | null;
  rest: string;
};

/**
 * Parse a quantity + unit out of text such as "8kg", "4 盒", "牛腱肉 8 斤".
 * Returns the text with the matched quantity removed as `rest`.
 */
export function parseQtyUnit(text: string | null | undefined): ParsedQtyUnit {
  const input = String(text ?? '').trim();
  if (!input) return { qty: null, unit: null, rest: '' };
  const match = QTY_UNIT_RE.exec(input);
  if (!match || match.index === undefined) {
    return { qty: null, unit: null, rest: input };
  }
  const qty = Number(match[1]);
  const unit = match[2] ? normalizeUnit(match[2]) : null;
  const rest = `${input.slice(0, match.index)} ${input.slice(match.index + match[0].length)}`
    .replace(/\s+/g, ' ')
    .trim();
  return {
    qty: Number.isFinite(qty) ? qty : null,
    unit: unit || null,
    rest,
  };
}

export function roundQty(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

export function formatQtyNumber(value: number): string {
  const rounded = roundQty(value);
  if (Number.isInteger(rounded)) return String(rounded);
  return String(Number(rounded.toFixed(4)));
}

/**
 * Conversion factor from `unit` to the product's base unit.
 * Order: same unit → product-specific unit table → standard kg table.
 */
export function factorToBase(
  db: Db,
  product: { id: string; sku: string; base_unit: string },
  unit: string,
): number {
  const unitNorm = normalizeUnit(unit);
  const baseNorm = normalizeUnit(product.base_unit);
  if (!unitNorm || unitNorm === baseNorm) {
    return 1;
  }

  const row = db
    .prepare(
      `SELECT factor_to_base FROM product_units
       WHERE product_id = ? AND unit_norm = ?`,
    )
    .get(product.id, unitNorm) as { factor_to_base: number } | undefined;
  if (row && row.factor_to_base > 0) {
    return row.factor_to_base;
  }

  const unitKg = STANDARD_KG_FACTORS[unitNorm];
  const baseKg = STANDARD_KG_FACTORS[baseNorm];
  if (unitKg !== undefined && baseKg !== undefined) {
    return unitKg / baseKg;
  }

  throw new UnitConversionError(
    `Cannot convert unit "${unit}" to base unit "${product.base_unit}" for product ${product.sku}. Configure it with: acc product conv --sku ${product.sku} --unit ${unit} --factor <n>`,
  );
}

export function convertQtyToBase(
  db: Db,
  product: { id: string; sku: string; base_unit: string },
  qty: number,
  unit: string,
): { baseQty: number; factor: number; baseUnit: string } {
  const factor = factorToBase(db, product, unit);
  const baseQty = roundQty(qty * factor);
  if (!(baseQty > 0)) {
    throw new UnitConversionError(
      `Converted quantity must be greater than zero (${qty} ${unit} → ${product.base_unit}).`,
    );
  }
  return { baseQty, factor, baseUnit: product.base_unit };
}

export function unitFactorLabel(
  db: Db,
  product: { id: string; sku: string; base_unit: string },
  unit: string,
): string | null {
  try {
    const factor = factorToBase(db, product, unit);
    return `1 ${normalizeUnit(unit)} = ${formatQtyNumber(factor)} ${product.base_unit}`;
  } catch {
    return null;
  }
}
