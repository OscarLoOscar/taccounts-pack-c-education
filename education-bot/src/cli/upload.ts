import fs from 'node:fs';
import path from 'node:path';
import type { Command } from 'commander';
import { paths } from '../config.ts';
import {
  createServiceDropboxClient,
} from '../dropbox/connection.ts';
import {
  withCompany,
  withCompanyAsync,
  withCompanyPlatformAsync,
} from '../services/company-context.ts';
import {
  findLatestInboundImage,
} from '../services/receipt-ingest.ts';
import {
  confirmUploads,
  editUploadItem,
  getUploadBatchCard,
  intakeUpload,
  latestOpenBatch,
  listUploadHistory,
  matchUploadItem,
  prepareUploads,
  skipUploads,
  type UploadFileType,
} from '../services/upload-intake.ts';
import { closePdfRenderer } from '../pdf/render.ts';
import { parseHKDToCents } from '../lib/money.ts';
import { closeTesseract } from '../ocr/tesseract.ts';

type CompanyOptions = { company: string };

type IntakeOptions = CompanyOptions & {
  groupJid: string;
  account: string;
  uploader: string;
  uploaderPhone?: string;
  sourceMessageId?: string;
  file?: string;
  originalFilename?: string;
  latest?: boolean;
  json?: boolean;
};

type BatchOptions = CompanyOptions & {
  batchId?: string;
  groupJid?: string;
  account?: string;
  json?: boolean;
};

type HistoryOptions = CompanyOptions & {
  groupJid?: string;
  status?: string;
  month?: string;
  batchId?: string;
  limit?: string;
  json?: boolean;
};

type FileOptions = CompanyOptions & {
  batchId: string;
  items: string;
  type: UploadFileType;
  actor: string;
  json?: boolean;
};

type ConfirmOptions = CompanyOptions & {
  batchId: string;
  items: string;
  actor: string;
  json?: boolean;
};

type EditOptions = CompanyOptions & {
  batchId: string;
  items: string;
  actor: string;
  amount?: string;
  date?: string;
  ref?: string;
  payer?: string;
  payee?: string;
  invoice?: string;
  quote?: string;
  expiry?: string;
  docType?: string;
  json?: boolean;
};

type MatchOptions = CompanyOptions & {
  batchId: string;
  items: string;
  actor: string;
  invoice?: string;
  quote?: string;
  json?: boolean;
};

function targets(value: string): string[] {
  return String(value)
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

export function registerUpload(program: Command): void {
  const upload = program
    .command('upload')
    .description('Client upload intake and filing');

  upload
    .command('intake')
    .description('Record a group upload, OCR it, and deduplicate')
    .requiredOption('--company <code>')
    .requiredOption('--group-jid <jid>')
    .requiredOption('--account <id>', 'WhatsApp bridge account id', 'test01')
    .requiredOption('--uploader <external-id>')
    .option('--uploader-phone <phone>')
    .option('--source-message-id <id>')
    .option('--file <path>')
    .option('--original-filename <name>', 'Original WhatsApp file name')
    .option('--latest', 'Use the latest inbound WhatsApp image')
    .option('--json', 'Output JSON')
    .action(async (options: IntakeOptions) => {
      const imagePath =
        options.file ??
        (options.latest
          ? findLatestInboundImage({ includeDocuments: true })
          : undefined);
      if (!imagePath) {
        throw new Error('No upload image found. Use --file or --latest.');
      }
      try {
        await withCompanyAsync(
          paths,
          options.company,
          async ({ db, company }) => {
            const result = await intakeUpload({
              db,
              paths,
              company,
              groupJid: options.groupJid,
              accountId: options.account,
              uploaderExternalId: options.uploader,
              uploaderPhone: options.uploaderPhone,
              sourceMessageId:
                options.sourceMessageId ??
                `${path.basename(imagePath)}:${Date.now()}`,
              imagePath,
              originalFilename: options.originalFilename,
            });
            if (options.json) {
              console.log(JSON.stringify(result, null, 2));
              return;
            }
            console.log(
              `Upload #${result.sequenceNo} ${result.status} batch=${result.batchId} item=${result.itemId}`,
            );
            if (result.duplicateOf) {
              console.log(`Duplicate of: ${result.duplicateOf}`);
            }
            if (result.possibleDuplicateOf) {
              console.log(`Possible duplicate of: ${result.possibleDuplicateOf}`);
            }
          },
        );
      } finally {
        await closeTesseract();
      }
    });

  upload
    .command('batch')
    .description('Show a batch and its upload items')
    .requiredOption('--company <code>')
    .requiredOption('--batch-id <id>')
    .option('--json', 'Output JSON')
    .action((options: BatchOptions) => {
      withCompany(paths, options.company, ({ db }) => {
        const card = getUploadBatchCard(db, options.batchId!);
        if (options.json) {
          console.log(JSON.stringify(card, null, 2));
          return;
        }
        console.log(
          `Batch ${card.batch.batch_no ?? card.batch.id} [${card.batch.status}]`,
        );
        for (const item of card.items) {
          console.log(
            `#${item.sequence_no} ${item.status} ${item.extraction?.amount_cents ?? '-'} ${item.extraction?.bank_reference ?? '-'}`,
          );
        }
      });
    });

  upload
    .command('list')
    .description('List the latest upload batch for a group')
    .requiredOption('--company <code>')
    .requiredOption('--group-jid <jid>')
    .option(
      '--account <id>',
      'WhatsApp bridge account id',
      process.env.LOBSTER_WA_ACCOUNT ?? 'test01',
    )
    .option('--json', 'Output JSON')
    .action((options: BatchOptions) => {
      withCompany(paths, options.company, ({ db }) => {
        const batch = latestOpenBatch(db, {
          groupJid: options.groupJid!,
          accountId:
            options.account ??
            process.env.LOBSTER_WA_ACCOUNT ??
            'test01',
          includePartiallyFiled: true,
        });
        if (!batch) {
          if (options.json) {
            console.log(JSON.stringify({ found: false }));
            return;
          }
          console.log('No open upload batch.');
          return;
        }
        const card = getUploadBatchCard(db, batch.id);
        if (options.json) {
          console.log(JSON.stringify({ found: true, ...card }, null, 2));
          return;
        }
        console.log(
          `Batch ${batch.batch_no ?? batch.id} [${batch.status}]`,
        );
      });
    });

  upload
    .command('history')
    .description('List filed upload batches for a group')
    .requiredOption('--company <code>')
    .option('--group-jid <jid>')
    .option('--status <list>', 'Comma-separated statuses', 'filed,partially_filed')
    .option('--month <YYYY-MM>')
    .option('--batch-id <id>')
    .option('--limit <n>', 'Maximum batches', '10')
    .option('--json', 'Output JSON')
    .action((options: HistoryOptions) => {
      withCompany(paths, options.company, ({ db }) => {
        const batches = listUploadHistory(db, {
          groupJid: options.groupJid,
          statuses: String(options.status ?? '')
            .split(',')
            .map((status) => status.trim())
            .filter(Boolean),
          month: options.month,
          batchId: options.batchId,
          limit: Number(options.limit ?? 10),
          includeItems: Boolean(options.batchId),
        });
        if (options.json) {
          console.log(
            JSON.stringify(
              {
                company: options.company,
                groupJid: options.groupJid ?? null,
                batches,
              },
              null,
              2,
            ),
          );
          return;
        }
        if (!batches.length) {
          console.log('No filed upload batches.');
          return;
        }
        for (const batch of batches) {
          console.log(
            `${batch.filedAt ?? batch.createdAt} ${batch.batchNo ?? batch.id} [${batch.status}] ${batch.itemCount} items`,
          );
          for (const folder of batch.folders) {
            console.log(`  ${folder}`);
          }
          for (const item of batch.items ?? []) {
            const amount =
              item.amountCents === null
                ? '-'
                : `HK$${(item.amountCents / 100).toFixed(2)}`;
            console.log(
              `  #${item.sequenceNo} ${item.status} ${item.fileType ?? 'other'} ${amount} ${item.dropboxPath ?? '-'}`,
            );
          }
        }
      });
    });

  upload
    .command('file')
    .description('Prepare selected uploads without posting or Dropbox')
    .requiredOption('--company <code>')
    .requiredOption('--batch-id <id>')
    .requiredOption('--items <ids|all>')
    .requiredOption('--type <type>')
    .requiredOption('--actor <external-id>')
    .option('--json', 'Output JSON')
    .action((options: FileOptions) => {
      withCompany(paths, options.company, ({ db }) => {
        const result = prepareUploads({
          db,
          batchId: options.batchId,
          targets: targets(options.items),
          fileType: options.type,
          actor: options.actor,
        });
        if (options.json) {
          console.log(JSON.stringify(result, null, 2));
          return;
        }
        console.log(
          `Prepared: ${result.prepared.length}, skipped: ${result.skipped.length}`,
        );
      });
    });

  upload
    .command('confirm')
    .description('Post receipt accounting and archive to Dropbox')
    .requiredOption('--company <code>')
    .requiredOption('--batch-id <id>')
    .requiredOption('--items <ids|all>')
    .requiredOption('--actor <external-id>')
    .option('--json', 'Output JSON')
    .action(async (options: ConfirmOptions) => {
      try {
        await withCompanyPlatformAsync(
          paths,
          options.company,
          async ({ db, company, platformDb }) => {
            const dropbox = createServiceDropboxClient(platformDb);
            const result = await confirmUploads({
              db,
              paths,
              company,
              batchId: options.batchId,
              targets: targets(options.items),
              actor: options.actor,
              dropboxClient: dropbox.client,
              dropboxRootPath: dropbox.serviceBaseRoot,
            });
            if (options.json) {
              console.log(JSON.stringify(result, null, 2));
              return;
            }
            console.log(
              `Confirmed: ${result.confirmed.length}, failed: ${result.failures.length}`,
            );
            for (const item of result.confirmed) {
              console.log(
                `#${item.sequenceNo} ${item.fileType} ${item.paymentNumber ?? '-'} ${item.dropboxPath}`,
              );
            }
            for (const failure of result.failures) {
              console.log(
                `#${failure.sequenceNo} ${failure.code}: ${failure.message}`,
              );
            }
          },
        );
      } finally {
        await closePdfRenderer();
        await closeTesseract();
      }
    });
  upload
    .command('edit')
    .description('Manually correct OCR data for an upload item')
    .requiredOption('--company <code>')
    .requiredOption('--batch-id <id>')
    .requiredOption('--items <sequence>')
    .requiredOption('--actor <external-id>')
    .option('--amount <amount>')
    .option('--date <YYYY-MM-DD>')
    .option('--ref <reference>')
    .option('--payer <name>')
    .option('--payee <name>')
    .option('--invoice <number>')
    .option('--quote <number>')
    .option('--expiry <YYYY-MM-DD>')
    .option('--doc-type <type>')
    .option('--json', 'Output JSON')
    .action((options: EditOptions) => {
      const sequenceNo = Number(options.items);
      if (!Number.isInteger(sequenceNo) || sequenceNo <= 0) {
        throw new Error('--items must be an upload sequence number.');
      }
      if (
        options.amount === undefined &&
        options.date === undefined &&
        options.ref === undefined &&
        options.payer === undefined &&
        options.payee === undefined &&
        options.invoice === undefined &&
        options.quote === undefined &&
        options.expiry === undefined &&
        options.docType === undefined
      ) {
        throw new Error('Provide at least one field to edit.');
      }
      withCompany(paths, options.company, ({ db }) => {
        const item = editUploadItem({
          db,
          batchId: options.batchId,
          sequenceNo,
          actor: options.actor,
          edit: {
            amountCents:
              options.amount !== undefined
                ? parseHKDToCents(options.amount)
                : undefined,
            paymentDate: options.date,
            bankReference: options.ref,
            payer: options.payer,
            payee: options.payee,
            invoiceNumber: options.invoice,
            quoteNumber: options.quote,
            expiryDate: options.expiry,
            documentType: options.docType,
          },
        });
        if (options.json) {
          console.log(JSON.stringify(item, null, 2));
          return;
        }
        console.log(`Edited: #${item.sequence_no} ${item.status}`);
      });
    });

  upload
    .command('match')
    .description('Attach an invoice or quote to an upload item')
    .requiredOption('--company <code>')
    .requiredOption('--batch-id <id>')
    .requiredOption('--items <sequence>')
    .requiredOption('--actor <external-id>')
    .option('--invoice <number>')
    .option('--quote <number>')
    .option('--json', 'Output JSON')
    .action((options: MatchOptions) => {
      const sequenceNo = Number(options.items);
      if (!Number.isInteger(sequenceNo) || sequenceNo <= 0) {
        throw new Error('--items must be an upload sequence number.');
      }
      withCompany(paths, options.company, ({ db }) => {
        const item = matchUploadItem({
          db,
          batchId: options.batchId,
          sequenceNo,
          actor: options.actor,
          invoiceNumber: options.invoice,
          quoteNumber: options.quote,
        });
        if (options.json) {
          console.log(JSON.stringify(item, null, 2));
          return;
        }
        console.log(`Matched: #${item.sequence_no} ${item.status}`);
      });
    });

  upload
    .command('skip')
    .description('Skip selected uploads')
    .requiredOption('--company <code>')
    .requiredOption('--batch-id <id>')
    .requiredOption('--items <ids|all>')
    .requiredOption('--actor <external-id>')
    .option('--json', 'Output JSON')
    .action((options: FileOptions) => {
      withCompany(paths, options.company, ({ db }) => {
        const result = skipUploads({
          db,
          batchId: options.batchId,
          targets: targets(options.items),
          actor: options.actor,
        });
        if (options.json) {
          console.log(JSON.stringify(result, null, 2));
          return;
        }
        console.log(`Skipped: ${result.skipped.length}`);
      });
    });

}
