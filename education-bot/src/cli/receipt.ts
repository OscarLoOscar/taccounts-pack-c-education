import type { Command } from 'commander';
import { paths } from '../config.ts';
import {
  withCompany,
  withCompanyPlatformAsync,
} from '../services/company-context.ts';
import {
  attachReceiptReference,
  confirmReceiptIngest,
  findLatestInboundImage,
  getReceiptIngest,
  ingestReceipt,
  type ReceiptIngestResult,
} from '../services/receipt-ingest.ts';
import {
  createDropboxClientForCompany,
} from '../dropbox/connection.ts';
import type { DropboxClient } from '../dropbox/client.ts';
import { closePdfRenderer } from '../pdf/render.ts';
import { closeTesseract } from '../ocr/tesseract.ts';

type CompanyOptions = { company: string };

function printIngest(result: ReceiptIngestResult): void {
  console.log(`Receipt ingest: ${result.ingestId}`);
  console.log(`Image: ${result.inputPath}`);
  console.log(`Status: ${result.status}`);
  console.log(
    `Extracted: ${result.extraction.invoice_number ?? '-'} / ${result.extraction.quote_number ?? '-'} / HK$${(result.extraction.amount_cents / 100).toFixed(2)} / ${result.extraction.payment_date}`,
  );
  console.log(
    `Payer: ${result.extraction.payer ?? '-'}   Bank ref: ${result.extraction.bank_reference ?? '-'}`,
  );
  console.log(
    `Match: ${result.match.method} ${result.match.invoiceNumber ?? result.match.quoteNumber ?? ''} confidence=${result.match.confidence.toFixed(2)}`,
  );
  if (result.paymentNumber) {
    console.log(`Pending payment: ${result.paymentNumber} (${result.paymentId})`);
  }
  if (result.dropboxPath) {
    console.log(`Dropbox inbox: ${result.dropboxPath}`);
  }
  if (result.extraction.warnings.length) {
    console.log('Warnings:');
    for (const warning of result.extraction.warnings) {
      console.log(`  - ${warning}`);
    }
  }
  console.log(result.message);
}

export function registerReceipt(program: Command): void {
  const receipt = program
    .command('receipt')
    .description('Receipt OCR / ingest / confirmation');

  receipt
    .command('ingest')
    .description('OCR a receipt image, match it, and stage a pending payment')
    .requiredOption('--company <code>')
    .option('--file <path>', 'Receipt image path')
    .option('--latest', 'Use the newest inbound WhatsApp image')
    .option('--invoice <invoice-number>', 'Force match to an invoice')
    .option('--json', 'Output JSON only')
    .action(
      async (
        options: CompanyOptions & {
          file?: string;
          latest?: boolean;
          invoice?: string;
          json?: boolean;
        },
      ) => {
        if (options.file && options.latest) {
          throw new Error('Use either --file or --latest, not both.');
        }
        const imagePath =
          options.file ??
          (options.latest ? findLatestInboundImage() : undefined);
        if (!imagePath) {
          throw new Error(
            'Provide --file <path> or --latest (no recent inbound image found).',
          );
        }
        try {
          await withCompanyPlatformAsync(
            paths,
            options.company,
            async ({ company, db, platformDb }) => {
              let dropboxClient: DropboxClient | undefined;
              let dropboxRootPath: string | undefined;
              try {
                const dropbox = createDropboxClientForCompany({
                  platformDb,
                  company,
                });
                dropboxClient = dropbox.client;
                dropboxRootPath = dropbox.connection.root_path;
              } catch (error) {
                if (!options.json) {
                  console.log(
                    `Dropbox unavailable; saving locally only (${error instanceof Error ? error.message : String(error)}).`,
                  );
                }
              }

              const result = await ingestReceipt({
                company,
                db,
                paths,
                imagePath,
                dropboxClient,
                dropboxRootPath,
                invoiceNumberOverride: options.invoice,
              });

              if (options.json) {
                console.log(JSON.stringify(result, null, 2));
              } else {
                printIngest(result);
              }
            },
          );
        } finally {
          await closeTesseract();
        }
      },
    );

  receipt
    .command('confirm')
    .description('Post a staged receipt payment, rename in Dropbox, and generate receipt PDF')
    .requiredOption('--company <code>')
    .requiredOption('--id <ingest-id>')
    .option('--json', 'Output JSON only')
    .action(
      async (options: CompanyOptions & { id: string; json?: boolean }) => {
        try {
          await withCompanyPlatformAsync(
            paths,
            options.company,
            async ({ company, db, platformDb }) => {
              let dropboxClient: DropboxClient | undefined;
              let dropboxRootPath: string | undefined;
              try {
                const dropbox = createDropboxClientForCompany({
                  platformDb,
                  company,
                });
                dropboxClient = dropbox.client;
                dropboxRootPath = dropbox.connection.root_path;
              } catch {
                // Payment can still be confirmed; Dropbox steps will warn.
              }

              const result = await confirmReceiptIngest({
                company,
                db,
                paths,
                ingestId: options.id,
                dropboxClient,
                dropboxRootPath,
              });

              if (options.json) {
                console.log(JSON.stringify(result, null, 2));
              } else {
                console.log(`Receipt confirmed: ${result.ingestId}`);
                console.log(`Payment: ${result.paymentNumber ?? result.paymentId}`);
                if (result.invoiceNumber) {
                  console.log(`Invoice: ${result.invoiceNumber}`);
                }
                if (result.quoteNumber) {
                  console.log(`Quote: ${result.quoteNumber}`);
                }
                if (result.finalDropboxPath) {
                  console.log(`Dropbox: ${result.finalDropboxPath}`);
                }
                if (result.receiptPdfPath) {
                  console.log(`Receipt PDF: ${result.receiptPdfPath}`);
                }
                if (result.warnings.length) {
                  console.log('Warnings:');
                  for (const warning of result.warnings) {
                    console.log(`  - ${warning}`);
                  }
                }
              }
            },
          );
        } finally {
          await closePdfRenderer();
          await closeTesseract();
        }
      },
    );

  receipt
    .command('attach')
    .description('Attach a quote/invoice reference to a needs-review OCR ingest')
    .requiredOption('--company <code>')
    .requiredOption('--id <ingest-id>')
    .requiredOption('--reference <quote-or-invoice-number>')
    .option('--json', 'Output JSON only')
    .action(
      (
        options: CompanyOptions & {
          id: string;
          reference: string;
          json?: boolean;
        },
      ) => {
        withCompany(paths, options.company, ({ db }) => {
          const detail = attachReceiptReference(db, {
            ingestId: options.id,
            reference: options.reference,
          });
          if (options.json) {
            console.log(JSON.stringify(detail, null, 2));
            return;
          }
          const extraction = JSON.parse(
            detail.extracted_json || '{}',
          );
          console.log(`Ingest: ${detail.id}`);
          console.log(`Status: ${detail.status}`);
          console.log(`Quote: ${extraction.quote_number ?? '-'}`);
          console.log(`Invoice: ${extraction.invoice_number ?? '-'}`);
        });
      },
    );

  receipt
    .command('show')
    .description('Show a receipt ingest record')
    .requiredOption('--company <code>')
    .requiredOption('--id <ingest-id>')
    .option('--json', 'Output JSON only')
    .action(
      async (options: CompanyOptions & { id: string; json?: boolean }) => {
        await withCompanyPlatformAsync(
          paths,
          options.company,
          async ({ db }) => {
            const row = getReceiptIngest(db, options.id);
            if (options.json) {
              console.log(JSON.stringify(row, null, 2));
            } else {
              console.log(`Ingest: ${row.id}`);
              console.log(`Status: ${row.status}`);
              console.log(
                `Match: ${row.matched_by} confidence=${row.confidence.toFixed(2)}`,
              );
              console.log(`Payment: ${row.payment_number ?? row.payment_id ?? '-'}`);
              console.log(`Document: ${row.document_original_filename ?? row.document_id}`);
              console.log(`Dropbox: ${row.final_dropbox_path ?? row.document_dropbox_path ?? '-'}`);
            }
          },
        );
      },
    );

  receipt
    .command('list')
    .description('List recent receipt ingest records')
    .requiredOption('--company <code>')
    .option('--status <status>')
    .option('--json', 'Output JSON only')
    .action(
      async (
        options: CompanyOptions & { status?: string; json?: boolean },
      ) => {
        await withCompanyPlatformAsync(
          paths,
          options.company,
          async ({ db }) => {
            const rows = db
              .prepare(
                `SELECT ri.id, ri.status, ri.matched_by, ri.confidence,
                        ri.created_at, d.original_filename,
                        p.number AS payment_number
                 FROM receipt_ingests ri
                 JOIN documents d ON d.id = ri.document_id
                 LEFT JOIN payments p ON p.id = ri.payment_id
                 WHERE (? IS NULL OR ri.status = ?)
                   AND ri.replaced_by IS NULL
                 ORDER BY ri.created_at DESC
                 LIMIT 50`,
              )
              .all(options.status ?? null, options.status ?? null) as Array<{
              id: string;
              status: string;
              matched_by: string;
              confidence: number;
              created_at: string;
              original_filename: string | null;
              payment_number: string | null;
            }>;
            if (options.json) {
              console.log(JSON.stringify(rows, null, 2));
              return;
            }
            console.table(
              rows.map((row) => ({
                id: row.id,
                status: row.status,
                match: row.matched_by,
                confidence: row.confidence.toFixed(2),
                file: row.original_filename ?? '-',
                payment: row.payment_number ?? '-',
                created: row.created_at,
              })),
            );
          },
        );
      },
    );
}
