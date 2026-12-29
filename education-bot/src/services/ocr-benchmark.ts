import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { ocrReceiptWithModels } from '../ocr/ollama.ts';
import type { ReceiptOcr } from '../ocr/types.ts';

export type OcrBenchmarkFile = {
  file: string;
  ms: number;
  ok: boolean;
  amountCents: number | null;
  paymentDate: string | null;
  confidence: number | null;
  pageCount?: number;
  multiDocument?: boolean;
  warnings: string[];
  error?: string;
};

export type OcrBenchmarkResult = {
  directory: string;
  files: OcrBenchmarkFile[];
  total: number;
  succeeded: number;
  failed: number;
  totalMs: number;
  averageMs: number;
};

export async function benchmarkOcr(input: {
  directory: string;
  limit?: number;
  ocr?: ReceiptOcr;
}): Promise<OcrBenchmarkResult> {
  const directory = path.resolve(input.directory);
  if (!fs.existsSync(directory)) {
    throw new Error(`Directory not found: ${directory}`);
  }
  const files = fs
    .readdirSync(directory)
    .filter((name) =>
      /\.(jpe?g|png|webp|pdf)$/i.test(name),
    )
    .sort()
    .slice(0, input.limit && input.limit > 0 ? input.limit : undefined)
    .map((name) => path.join(directory, name));
  if (!files.length) {
    throw new Error(`No image or PDF files found in ${directory}.`);
  }

  const ocr = input.ocr ?? ocrReceiptWithModels;
  const results: OcrBenchmarkFile[] = [];
  const startedAll = performance.now();
  for (const file of files) {
    const started = performance.now();
    try {
      const result = await ocr(file);
      results.push({
        file,
        ms: Math.round(performance.now() - started),
        ok: true,
        amountCents: result.extraction.amount_cents,
        paymentDate: result.extraction.payment_date,
        confidence: result.extraction.confidence,
        pageCount: result.pageCount,
        multiDocument: result.extraction.multi_document,
        warnings: result.extraction.warnings,
      });
    } catch (error) {
      results.push({
        file,
        ms: Math.round(performance.now() - started),
        ok: false,
        amountCents: null,
        paymentDate: null,
        confidence: null,
        warnings: [],
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  const totalMs = Math.round(performance.now() - startedAll);
  return {
    directory,
    files: results,
    total: results.length,
    succeeded: results.filter((result) => result.ok).length,
    failed: results.filter((result) => !result.ok).length,
    totalMs,
    averageMs: Math.round(totalMs / results.length),
  };
}
