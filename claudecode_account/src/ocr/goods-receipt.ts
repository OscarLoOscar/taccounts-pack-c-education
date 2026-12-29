import fs from 'node:fs';
import path from 'node:path';
import { OLLAMA_BASE_URL, VISION_MODEL } from '../config.ts';
import { normalizeDate, parseJsonLoose } from './extract.ts';

/**
 * AI extraction for handwritten wholesale delivery notes (入貨單 / 送貨單).
 *
 * Uses the local Ollama vision model (default qwen3-vl:8b-instruct).
 * NOTE: this machine currently has no Ollama daemon running — when the
 * daemon is unreachable we throw OcrUnavailableError so callers can reply
 * with a reminder instead of crashing (see docs/INVENTORY.md).
 */

export type GoodsReceiptExtractionLine = {
  raw_text: string;
  qty_text: string | null;
};

export type GoodsReceiptExtraction = {
  supplier_text: string | null;
  date_text: string | null;
  lines: GoodsReceiptExtractionLine[];
  confidence: number;
  warnings: string[];
};

export type GoodsReceiptOcrResult = {
  extraction: GoodsReceiptExtraction;
  rawText: string;
  model: string;
};

export type GoodsReceiptOcr = (
  imagePath: string,
) => Promise<GoodsReceiptOcrResult>;

export class OcrUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OcrUnavailableError';
  }
}

export const OLLAMA_SETUP_REMINDER =
  'AI 辨識暫時停用：此電腦未偵測到 Ollama（qwen3-vl:8b-instruct）。請先啟動 Ollama，執行 `ollama pull qwen3-vl:8b-instruct` 後再試。';

export const GOODS_RECEIPT_PROMPT = `You are reading a handwritten Hong Kong wholesale delivery note or goods receipt (送貨單 / 來貨單 / 手寫入貨單).
Return ONLY one JSON object with these fields:
{
  "supplier_text": string|null,
  "date_text": "YYYY-MM-DD"|null,
  "lines": [ { "raw_text": string, "qty_text": string } ],
  "confidence": number,
  "warnings": string[]
}
Rules:
- One entry per product line, in the order written on the note.
- raw_text is the product name exactly as written (for example 美國肥牛片). Do not translate, expand, or normalise product names.
- qty_text is the quantity and unit exactly as written, for example "8kg", "4盒", "2箱", "1.5斤". Keep the unit from the note.
- date_text is the delivery / invoice date as YYYY-MM-DD; use null if no date is visible.
- supplier_text is the supplier or shop name if visible; use null otherwise.
- If a word is hard to read, give your best reading and add a short warning. Do not invent lines.
- confidence is 0.0 to 1.0.`;

function cleanText(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const text = String(value).trim();
  return text ? text : null;
}

export function normalizeGoodsReceiptExtraction(
  raw: unknown,
): GoodsReceiptExtraction {
  const source =
    raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const rawLines = Array.isArray(source.lines)
    ? source.lines
    : Array.isArray(source.items)
      ? source.items
      : [];
  const lines: GoodsReceiptExtractionLine[] = [];
  for (const entry of rawLines) {
    if (typeof entry === 'string') {
      const text = entry.trim();
      if (text) lines.push({ raw_text: text, qty_text: null });
      continue;
    }
    if (!entry || typeof entry !== 'object') continue;
    const row = entry as Record<string, unknown>;
    const rawText = cleanText(
      row.raw_text ?? row.name ?? row.text ?? row.description,
    );
    if (!rawText) continue;
    let qtyText = cleanText(row.qty_text ?? row.qty ?? row.quantity);
    if (row.unit !== undefined && row.unit !== null) {
      const unit = cleanText(row.unit);
      if (unit && qtyText && !/[a-zA-Z\u4e00-\u9fff]/.test(qtyText)) {
        qtyText = `${qtyText}${unit}`;
      }
    }
    lines.push({ raw_text: rawText, qty_text: qtyText });
  }

  const confidenceRaw =
    typeof source.confidence === 'number'
      ? source.confidence
      : typeof source.confidence === 'string'
        ? Number(source.confidence.replace('%', ''))
        : 0.5;
  const confidence = Number.isFinite(confidenceRaw)
    ? Math.min(1, Math.max(0, confidenceRaw > 1 ? confidenceRaw / 100 : confidenceRaw))
    : 0.5;
  const warnings = Array.isArray(source.warnings)
    ? source.warnings.map((item) => String(item))
    : [];
  if (!lines.length) {
    warnings.push('No product lines were recognised.');
  }

  return {
    supplier_text: cleanText(
      source.supplier_text ?? source.supplier ?? source.vendor ?? source.supplier_name,
    ),
    date_text: normalizeDate(
      cleanText(source.date_text ?? source.date ?? source.invoice_date),
    ),
    lines,
    confidence,
    warnings,
  };
}

function isConnectionError(error: unknown): boolean {
  const seen = new Set<unknown>();
  let current: unknown = error;
  while (current && !seen.has(current)) {
    seen.add(current);
    const candidate = current as {
      code?: string;
      errno?: string;
      cause?: unknown;
      message?: string;
      name?: string;
    };
    const code = candidate.code ?? candidate.errno ?? '';
    const message = String(candidate.message ?? '');
    if (
      code === 'ECONNREFUSED' ||
      code === 'EHOSTUNREACH' ||
      code === 'ENOTFOUND' ||
      candidate.name === 'TimeoutError' ||
      candidate.name === 'AbortError' ||
      /fetch failed|ECONNREFUSED|connect ECONNREFUSED|timed? ?out|aborted/i.test(
        message,
      )
    ) {
      return true;
    }
    current = candidate.cause;
  }
  return false;
}

export async function ocrGoodsReceiptWithOllama(
  imagePath: string,
  options: {
    baseUrl?: string;
    model?: string;
    timeoutMs?: number;
    prompt?: string;
  } = {},
): Promise<GoodsReceiptOcrResult> {
  const baseUrl = options.baseUrl ?? OLLAMA_BASE_URL;
  const model = options.model ?? VISION_MODEL;
  if (!fs.existsSync(imagePath)) {
    throw new Error(`Image not found: ${imagePath}`);
  }
  const ext = path.extname(imagePath).toLowerCase();
  if (ext === '.pdf') {
    throw new Error(
      'Goods receipt intake expects a photo (image), not a PDF. Send a JPG/PNG photo.',
    );
  }
  const image = fs.readFileSync(imagePath).toString('base64');

  let response: Response;
  try {
    response = await fetch(`${baseUrl}/api/generate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model,
        prompt: options.prompt ?? GOODS_RECEIPT_PROMPT,
        images: [image],
        stream: false,
        format: 'json',
        options: { temperature: 0, num_predict: 2048 },
      }),
      signal: AbortSignal.timeout(options.timeoutMs ?? 120_000),
    });
  } catch (error) {
    if (isConnectionError(error)) {
      throw new OcrUnavailableError(OLLAMA_SETUP_REMINDER);
    }
    throw error;
  }

  if (!response.ok) {
    const text = await response.text().catch(() => '');
    if (response.status === 404 && /not found|try pulling/i.test(text)) {
      throw new OcrUnavailableError(
        `AI 辨識暫時停用：Ollama 未安裝模型 ${model}。請執行 \`ollama pull ${model}\` 後再試。`,
      );
    }
    throw new Error(
      `${model} goods-receipt OCR failed (${response.status}): ${text.slice(0, 300)}`,
    );
  }

  const data = (await response.json()) as { response?: string };
  const rawText = data.response ?? '';
  const extraction = normalizeGoodsReceiptExtraction(
    parseJsonLoose(rawText),
  );
  return { extraction, rawText, model };
}
