import path from 'node:path';
import type { Command } from 'commander';
import { benchmarkOcr } from '../services/ocr-benchmark.ts';
import { closeTesseract } from '../ocr/tesseract.ts';

type BenchmarkOptions = {
  dir: string;
  limit?: string;
  json?: boolean;
  out?: string;
};

export function registerOcr(program: Command): void {
  const ocr = program
    .command('ocr')
    .description('OCR utilities');

  ocr
    .command('benchmark')
    .description('Run OCR over a folder of images/PDFs sequentially')
    .requiredOption('--dir <path>')
    .option('--limit <n>')
    .option('--json', 'Output JSON')
    .option('--out <path>', 'Write JSON report')
    .action(async (options: BenchmarkOptions) => {
      try {
        const limit = options.limit
          ? Number(options.limit)
          : undefined;
        const result = await benchmarkOcr({
          directory: options.dir,
          limit,
        });
        if (options.out) {
          const output = path.resolve(options.out);
          const fs = await import('node:fs');
          fs.writeFileSync(
            output,
            JSON.stringify(result, null, 2),
            { mode: 0o600 },
          );
        }
        if (options.json) {
          console.log(JSON.stringify(result, null, 2));
          return;
        }
        console.log(
          `OCR benchmark: ${result.succeeded}/${result.total} succeeded, ${result.totalMs}ms total, ${result.averageMs}ms avg`,
        );
        for (const file of result.files) {
          console.log(
            `${file.ok ? '✅' : '❌'} ${path.basename(file.file)} ${file.ms}ms ${
              file.amountCents === null
                ? '-'
                : `HK$${(file.amountCents / 100).toFixed(2)}`
            } ${file.paymentDate ?? '-'} ${file.error ?? ''}`,
          );
        }
      } finally {
        await closeTesseract();
      }
    });
}
