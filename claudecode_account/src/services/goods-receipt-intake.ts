import type { Db } from '../db/connection.ts';
import {
  ocrGoodsReceiptWithOllama,
  normalizeGoodsReceiptExtraction,
  OcrUnavailableError,
  type GoodsReceiptExtraction,
  type GoodsReceiptOcr,
} from '../ocr/goods-receipt.ts';
import { parseQtyUnit } from './inventory-units.ts';
import {
  createGoodsReceiptDraft,
  goodsReceiptSummaryText,
  type GoodsReceiptDetail,
} from './goods-receipts.ts';

export type GoodsReceiptIntakeResult =
  | {
      status: 'awaiting_confirm';
      receipt: GoodsReceiptDetail;
      summaryText: string;
      model: string | null;
    }
  | { status: 'ocr_unavailable'; message: string }
  | { status: 'ocr_failed'; message: string };

function extractionToLines(extraction: GoodsReceiptExtraction): Array<{
  aiText: string;
  qty: number;
  unit: string | null;
}> {
  const lines: Array<{ aiText: string; qty: number; unit: string | null }> = [];
  for (const line of extraction.lines) {
    const fromQty = parseQtyUnit(line.qty_text ?? '');
    const fromRaw = parseQtyUnit(line.raw_text);
    let aiText = line.raw_text.trim();
    let qty = fromQty.qty ?? fromRaw.qty;
    let unit = fromQty.unit ?? fromRaw.unit;
    if (!fromQty.qty && fromRaw.qty && fromRaw.rest) {
      aiText = fromRaw.rest;
    }
    if (!aiText) continue;
    if (qty === null || !(qty > 0)) {
      qty = 1;
      unit = unit ?? null;
    }
    lines.push({ aiText, qty, unit });
  }
  return lines;
}

/**
 * Run AI OCR on a delivery-note photo (or accept pre-extracted JSON) and
 * create a draft goods receipt ready for YES confirmation.
 */
export async function intakeGoodsReceipt(
  db: Db,
  input: {
    imagePath?: string;
    extraction?: GoodsReceiptExtraction;
    ocr?: GoodsReceiptOcr;
    sourceKind?: 'whatsapp' | 'cli' | 'web' | 'manual';
    sourceMessageId?: string | null;
    sourceImagePath?: string | null;
    operator?: string | null;
    receivedDate?: string;
  },
): Promise<GoodsReceiptIntakeResult> {
  let extraction: GoodsReceiptExtraction;
  let model: string | null = null;

  if (input.extraction) {
    extraction = normalizeGoodsReceiptExtraction(input.extraction);
    model = 'provided';
  } else {
    const imagePath = input.imagePath ?? input.sourceImagePath;
    if (!imagePath) {
      return { status: 'ocr_failed', message: 'No image path was provided.' };
    }
    const ocr = input.ocr ?? ocrGoodsReceiptWithOllama;
    try {
      const result = await ocr(imagePath);
      extraction = normalizeGoodsReceiptExtraction(result.extraction);
      model = result.model;
    } catch (error) {
      if (error instanceof OcrUnavailableError) {
        return { status: 'ocr_unavailable', message: error.message };
      }
      return {
        status: 'ocr_failed',
        message: `AI 辨識失敗：${
          error instanceof Error ? error.message : String(error)
        }`,
      };
    }
  }

  if (!extraction.lines.length) {
    return {
      status: 'ocr_failed',
      message:
        'AI 未能辨識到任何貨品行，請重拍一張清晰啲嘅相片再試。',
    };
  }

  const lines = extractionToLines(extraction);
  if (!lines.length) {
    return {
      status: 'ocr_failed',
      message: 'AI 未能辨識到任何貨品名稱，請重拍相片或使用修改模板。',
    };
  }

  const receipt = createGoodsReceiptDraft(db, {
    lines,
    supplierName: extraction.supplier_text,
    invoiceDate: extraction.date_text,
    receivedDate: input.receivedDate ?? extraction.date_text ?? undefined,
    operator: input.operator ?? null,
    sourceKind: input.sourceKind ?? 'whatsapp',
    sourceMessageId: input.sourceMessageId ?? null,
    sourceImagePath: input.sourceImagePath ?? input.imagePath ?? null,
    aiRawJson: JSON.stringify(extraction),
    aiModel: model,
    ocrStatus: 'ok',
  });

  return {
    status: 'awaiting_confirm',
    receipt,
    summaryText: goodsReceiptSummaryText(receipt),
    model,
  };
}
