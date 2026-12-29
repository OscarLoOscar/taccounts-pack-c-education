import type { Command } from 'commander';
import { paths } from '../config.ts';
import { nowISO } from '../lib/dates.ts';
import {
  renderBillPdf,
  renderCreditNotePdf,
  renderGoodsReceiptPdf,
  renderInvoicePdf,
  renderQuotationPdf,
  renderReceiptPdf,
  renderStandaloneReceipt,
  renderStandaloneReceiptFromInvoice,
  renderStandaloneReceiptFromQuote,
  type PdfArtifact,
} from '../pdf/documents.ts';
import { closePdfRenderer } from '../pdf/render.ts';

function collect(value: string, previous: string[]): string[] {
  return [...previous, value];
}
import { withCompanyAsync } from '../services/company-context.ts';
import { resolveInvoiceReference } from '../services/invoices.ts';
import {
  getPayment,
  resolveReceiptReference,
} from '../services/payments.ts';

type CompanyOptions = {
  company: string;
  out?: string;
  json?: boolean;
};

export function registerPdf(program: Command): void {
  const pdf = program
    .command('pdf')
    .description('Generate A4 PDF documents from HTML');

  pdf
    .command('quote')
    .description('Generate a quotation PDF')
    .requiredOption('--company <code>')
    .requiredOption('--number <quote-number>')
    .option('--out <path>', 'Optional output PDF path')
    .option('--json', 'Output JSON')
    .action(
      async (options: CompanyOptions & { number: string }) => {
        try {
          await withCompanyAsync(
            paths,
            options.company,
            async ({ db, company }) => {
              const artifact = await renderQuotationPdf(
                { root: paths.root, db, company },
                options.number,
                options.out,
              );
              if (options.json) {
                console.log(JSON.stringify(artifact, null, 2));
                return;
              }
              console.log(`Quote PDF: ${artifact.pdfPath}`);
              console.log(`HTML:      ${artifact.htmlPath}`);
              console.log(`JSON:      ${artifact.jsonPath}`);
              console.log(`SHA-256:   ${artifact.sha256}`);
            },
          );
        } finally {
          await closePdfRenderer();
        }
      },
    );

  pdf
    .command('invoice')
    .description('Generate an invoice PDF')
    .requiredOption('--company <code>')
    .requiredOption('--number <invoice-number>')
    .option('--out <path>', 'Optional output PDF path')
    .option('--json', 'Output JSON')
    .action(
      async (options: CompanyOptions & { number: string }) => {
        try {
          await withCompanyAsync(
            paths,
            options.company,
            async ({ db, company }) => {
              const detail = resolveInvoiceReference(
                db,
                options.number,
              );
              if (!detail) {
                throw new Error(
                  `Invoice not found: ${options.number}`,
                );
              }
              const artifact = await renderInvoicePdf(
                { root: paths.root, db, company },
                detail.invoice.number,
                options.out,
              );
              if (options.json) {
                console.log(JSON.stringify(artifact, null, 2));
                return;
              }
              console.log(`Invoice PDF: ${artifact.pdfPath}`);
              console.log(`HTML:        ${artifact.htmlPath}`);
              console.log(`JSON:        ${artifact.jsonPath}`);
              console.log(`SHA-256:     ${artifact.sha256}`);
            },
          );
        } finally {
          await closePdfRenderer();
        }
      },
    );

  pdf
    .command('bill')
    .description('Generate a supplier bill PDF')
    .requiredOption('--company <code>')
    .requiredOption('--number <bill-number>')
    .option('--out <path>', 'Optional output PDF path')
    .option('--json', 'Output JSON')
    .action(
      async (options: CompanyOptions & { number: string }) => {
        try {
          await withCompanyAsync(
            paths,
            options.company,
            async ({ db, company }) => {
              const artifact = await renderBillPdf(
                { root: paths.root, db, company },
                options.number,
                options.out,
              );
              if (options.json) {
                console.log(JSON.stringify(artifact, null, 2));
                return;
              }
              console.log(`Bill PDF: ${artifact.pdfPath}`);
              console.log(`HTML:     ${artifact.htmlPath}`);
              console.log(`JSON:     ${artifact.jsonPath}`);
              console.log(`SHA-256:  ${artifact.sha256}`);
            },
          );
        } finally {
          await closePdfRenderer();
        }
      },
    );

  pdf
    .command('goods-receipt')
    .description('Generate a goods receipt (進貨單) PDF')
    .requiredOption('--company <code>')
    .requiredOption('--id <id-or-number>', 'Goods receipt id or HKCN number')
    .option('--out <path>', 'Optional output PDF path')
    .option('--json', 'Output JSON')
    .action(
      async (options: CompanyOptions & { id: string }) => {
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
              console.log(`JSON:              ${artifact.jsonPath}`);
              console.log(`SHA-256:           ${artifact.sha256}`);
            },
          );
        } finally {
          await closePdfRenderer();
        }
      },
    );

  pdf
    .command('credit-note')
    .description('Generate a credit note PDF')
    .requiredOption('--company <code>')
    .requiredOption('--number <credit-note-number>')
    .option('--out <path>', 'Optional output PDF path')
    .option('--json', 'Output JSON')
    .action(
      async (options: CompanyOptions & { number: string }) => {
        try {
          await withCompanyAsync(
            paths,
            options.company,
            async ({ db, company }) => {
              const artifact = await renderCreditNotePdf(
                { root: paths.root, db, company },
                options.number,
                options.out,
              );
              if (options.json) {
                console.log(JSON.stringify(artifact, null, 2));
                return;
              }
              console.log(`Credit note PDF: ${artifact.pdfPath}`);
              console.log(`HTML:            ${artifact.htmlPath}`);
              console.log(`JSON:            ${artifact.jsonPath}`);
              console.log(`SHA-256:         ${artifact.sha256}`);
            },
          );
        } finally {
          await closePdfRenderer();
        }
      },
    );

  // TEST MODE B: --invoice generates a standalone receipt PDF without
  // posting a payment. Production mode A should use the normal --id/--number
  // path after payment record/confirm.
  pdf
    .command('receipt')
    .description(
      'Generate a receipt PDF for an incoming payment, or a standalone receipt from an invoice',
    )
    .requiredOption('--company <code>')
    .option('--id <payment-id>')
    .option('--number <receipt-number>')
    .option(
      '--invoice <invoice-number>',
      'Standalone receipt from an invoice (no payment posting)',
    )
    .option(
      '--quote <quote-number>',
      'Standalone receipt from a quotation (no invoice/payment)',
    )
    .option('--out <path>', 'Optional output PDF path')
    .option('--json', 'Output JSON')
    .action(
      async (
        options: CompanyOptions & {
          id?: string;
          number?: string;
          invoice?: string;
          quote?: string;
        },
      ) => {
        const modes = [
          options.id,
          options.number,
          options.invoice,
          options.quote,
        ].filter(Boolean);
        if (modes.length === 0) {
          throw new Error(
            'Provide --id, --number, --invoice or --quote.',
          );
        }
        if (modes.length > 1) {
          throw new Error(
            'Use only one of --id, --number, --invoice or --quote.',
          );
        }
        try {
          await withCompanyAsync(
            paths,
            options.company,
            async ({ db, company }) => {
              let artifact: PdfArtifact & {
                receiptNumber?: string;
              };
              if (options.invoice) {
                artifact =
                  await renderStandaloneReceiptFromInvoice(
                    { root: paths.root, db, company },
                    options.invoice,
                    options.out,
                  );
              } else if (options.quote) {
                artifact =
                  await renderStandaloneReceiptFromQuote(
                    { root: paths.root, db, company },
                    options.quote,
                    options.out,
                  );
              } else {
                const payment = options.number
                  ? resolveReceiptReference(db, options.number)
                  : getPayment(db, options.id!);
                if (!payment) {
                  throw new Error(
                    `Receipt not found: ${options.number}`,
                  );
                }
                artifact = await renderReceiptPdf(
                  { root: paths.root, db, company },
                  payment.payment.id,
                  options.out,
                );
              }
              if (options.json) {
                console.log(JSON.stringify(artifact, null, 2));
                return;
              }
              if (artifact.receiptNumber) {
                console.log(
                  `Receipt number: ${artifact.receiptNumber}`,
                );
              }
              console.log(`Receipt PDF: ${artifact.pdfPath}`);
              console.log(`HTML:        ${artifact.htmlPath}`);
              console.log(`JSON:        ${artifact.jsonPath}`);
              console.log(`SHA-256:     ${artifact.sha256}`);
            },
          );
        } finally {
          await closePdfRenderer();
        }
      },
    );

  pdf
    .command('standalone-receipt')
    .description(
      'Generate a standalone receipt PDF without posting a payment',
    )
    .requiredOption('--company <code>')
    .requiredOption('--party <name>')
    .option('--date <YYYY-MM-DD>')
    .option(
      '--item <spec>',
      'description|qty|unit-price (repeatable)',
      collect,
      [],
    )
    .option('--notes <text>')
    .option('--number <receipt-number>')
    .option('--out <path>', 'Optional output PDF path')
    .option('--json', 'Output JSON')
    .action(
      async (
        options: CompanyOptions & {
          party: string;
          date?: string;
          item: string[];
          notes?: string;
          number?: string;
        },
      ) => {
        const date =
          options.date ?? nowISO().slice(0, 10);
        const items = options.item.map((spec) => {
          const parts = String(spec)
            .split('|')
            .map((part) => part.trim());
          if (parts.length < 3) {
            throw new Error(
              'Item format: description|qty|unit-price',
            );
          }
          const [description = '', qtyRaw = '', priceRaw = ''] =
            parts;
          const qty = Number(qtyRaw.replace(/,/g, ''));
          const price = Number(priceRaw.replace(/,/g, ''));
          if (
            !description ||
            !Number.isFinite(qty) ||
            qty <= 0 ||
            !Number.isFinite(price) ||
            price < 0
          ) {
            throw new Error(`Invalid item: ${spec}`);
          }
          return {
            description,
            qty,
            unitPriceCents: Math.round(price * 100),
          };
        });
        if (!items.length) {
          throw new Error('Provide at least one --item.');
        }
        try {
          await withCompanyAsync(
            paths,
            options.company,
            async ({ db, company }) => {
              const artifact = await renderStandaloneReceipt(
                { root: paths.root, db, company },
                {
                  partyName: options.party,
                  date,
                  items,
                  notes: options.notes,
                  number: options.number,
                },
                options.out,
              );
              if (options.json) {
                console.log(JSON.stringify(artifact, null, 2));
                return;
              }
              console.log(
                `Receipt number: ${artifact.receiptNumber}`,
              );
              console.log(`Receipt PDF: ${artifact.pdfPath}`);
              console.log(`HTML:        ${artifact.htmlPath}`);
              console.log(`JSON:        ${artifact.jsonPath}`);
              console.log(`SHA-256:     ${artifact.sha256}`);
            },
          );
        } finally {
          await closePdfRenderer();
        }
      },
    );
}
