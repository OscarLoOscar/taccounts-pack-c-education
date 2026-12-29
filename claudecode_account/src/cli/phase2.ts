import fs from 'node:fs';
import type { Command } from 'commander';
import { paths } from '../config.ts';
import {
  parseBalanceSpec,
  parseBillItemSpec,
  parseJournalLineSpec,
  parseOpeningItemSpec,
  parseQuoteItemSpec,
  toPaymentAllocations,
} from '../lib/cli-parse.ts';
import { formatCents, parseHKDToCents } from '../lib/money.ts';
import {
  withCompany,
  withCompanyAsync,
} from '../services/company-context.ts';
import {
  renderInvoicePdf,
  renderQuotationPdf,
  renderReceiptPdf,
} from '../pdf/documents.ts';
import { closePdfRenderer } from '../pdf/render.ts';
import { createParty, listParties } from '../services/parties.ts';
import {
  acceptQuote,
  createQuote,
  getQuoteByNumber,
  listQuotes,
  reviseQuote,
  sendQuote,
  type QuoteDetail,
} from '../services/quotes.ts';
import {
  getInvoiceByNumber,
  issueInvoice,
  listInvoices,
  type InvoiceDetail,
} from '../services/invoices.ts';
import {
  issueInvoiceVersion,
  planInvoiceVersion,
} from '../services/invoice-version.ts';
import {
  previewQuoteRenumber,
  renumberLegacyQuotes,
} from '../services/quote-renumber.ts';
import {
  createBill,
  getBillByNumber,
  listBills,
  type BillDetail,
} from '../services/bills.ts';
import {
  confirmPayment,
  getPayment,
  listPayments,
  recordPayment,
  type PaymentDetail,
} from '../services/payments.ts';
import {
  getJournalEntry,
  listJournalEntries,
  postJournal,
  reverseJournal,
} from '../services/journal.ts';
import {
  confirmOpening,
  getOpening,
  importOpeningCsv,
  setOpening,
  type OpeningSummary,
} from '../services/opening.ts';
import {
  agingReport,
  cashBook,
  generalJournal,
  trialBalance,
} from '../services/reports.ts';

function collect(value: string, previous: string[] = []): string[] {
  return [...previous, value];
}

function printQuoteDetail(detail: QuoteDetail): void {
  const quote = detail.quotation;
  console.log(
    `Quote ${quote.number}  v${quote.version}  [${quote.status}]  case=${detail.quoteCase.status}`,
  );
  console.log(
    `Customer: ${detail.party.name}   Date: ${quote.issue_date}   Valid until: ${quote.valid_until ?? '-'}`,
  );
  console.log(
    `Subtotal: ${formatCents(quote.subtotal_cents)}   Discount: ${formatCents(quote.discount_cents)}   Total: ${formatCents(quote.total_cents)} ${quote.currency}`,
  );
  console.table(
    detail.items.map((item) => ({
      line: item.line_no,
      description: item.description,
      qty: item.qty,
      unitPrice: formatCents(item.unit_price_cents),
      amount: formatCents(item.amount_cents),
      account: item.account_code ?? '-',
    })),
  );
}

function printInvoiceDetail(detail: InvoiceDetail): void {
  const invoice = detail.invoice;
  console.log(
    `Invoice ${invoice.number}  [${invoice.status}]   Customer: ${detail.party.name}`,
  );
  console.log(
    `Issue: ${invoice.issue_date}   Due: ${invoice.due_date ?? '-'}   Total: ${formatCents(invoice.total_cents)}   Paid: ${formatCents(invoice.paid_cents)}   Balance: ${formatCents(invoice.total_cents - invoice.paid_cents)}`,
  );
  console.table(
    detail.items.map((item) => ({
      line: item.line_no,
      description: item.description,
      qty: item.qty,
      unitPrice: formatCents(item.unit_price_cents),
      amount: formatCents(item.amount_cents),
      account: item.account_code,
    })),
  );
  if (detail.journal) {
    console.log(`Journal: ${detail.journal.entry_no}`);
  }
}

function printBillDetail(detail: BillDetail): void {
  const bill = detail.bill;
  console.log(
    `Supplier bill ${bill.number}  [${bill.status}]   Supplier: ${detail.party.name}`,
  );
  console.log(
    `Bill date: ${bill.bill_date}   Due: ${bill.due_date ?? '-'}   Supplier ref: ${bill.supplier_bill_no ?? '-'}   Total: ${formatCents(bill.total_cents)}   Paid: ${formatCents(bill.paid_cents)}   Balance: ${formatCents(bill.total_cents - bill.paid_cents)}`,
  );
  console.table(
    detail.items.map((item) => ({
      line: item.line_no,
      description: item.description,
      qty: item.qty,
      unitPrice: formatCents(item.unit_price_cents),
      amount: formatCents(item.amount_cents),
      account: item.account_code,
    })),
  );
  if (detail.journal) {
    console.log(`Journal: ${detail.journal.entry_no}`);
  }
}

function printPaymentDetail(detail: PaymentDetail): void {
  const payment = detail.payment;
  console.log(
    `${payment.number ?? 'Payment'}  [${payment.status}]  ${payment.direction === 'in' ? 'RECEIPT' : 'PAYMENT'}`,
  );
  console.log(
    `Party: ${detail.party.name}   Date: ${payment.payment_date}   Amount: ${formatCents(payment.amount_cents)}   Bank account: ${payment.bank_account_code}`,
  );
  console.table(
    detail.allocations.map((allocation) => ({
      invoice: allocation.invoice_number ?? '-',
      bill: allocation.bill_number ?? '-',
      amount: formatCents(allocation.amount_cents),
    })),
  );
  if (detail.journal) {
    console.log(`Journal: ${detail.journal.entry_no}`);
  }
}

function printOpening(summary: OpeningSummary): void {
  console.log(
    `Opening balances FY${summary.fiscalYear}   Debit: ${formatCents(summary.totalDebitCents)}   Credit: ${formatCents(summary.totalCreditCents)}   ${summary.journal ? `Journal: ${summary.journal.entry_no}` : 'NOT POSTED'}`,
  );
  console.table(
    summary.balances.map((balance) => ({
      account: balance.account_code,
      name: balance.account_name,
      side: balance.side,
      amount: formatCents(balance.display_cents),
    })),
  );
  if (summary.items.length) {
    console.table(
      summary.items.map((item) => ({
        type: item.type.toUpperCase(),
        party: item.party_name,
        reference: item.reference_no ?? '-',
        date: item.doc_date,
        due: item.due_date ?? '-',
        amount: formatCents(item.amount_cents),
      })),
    );
  }
  if (summary.journal) {
    console.log(`Opening journal: ${summary.journal.entry_no}`);
  }
}

function printJournalDetail(
  entry: ReturnType<typeof getJournalEntry>,
): void {
  console.log(
    `${entry.entry_date}  ${entry.entry_no}  [${entry.status}]  ${entry.memo ?? ''}`,
  );
  console.table(
    entry.lines.map((line) => ({
      account: line.account_code,
      name: line.account_name,
      party: line.party_name ?? '-',
      description: line.description ?? '',
      debit: line.debit_cents ? formatCents(line.debit_cents) : '',
      credit: line.credit_cents ? formatCents(line.credit_cents) : '',
    })),
  );
}

type CompanyOptions = { company: string };

type QuoteNewOptions = CompanyOptions & {
  customer: string;
  date: string;
  item: string[];
  discount?: string;
  notes?: string;
  validUntil?: string;
  json?: boolean;
};

type QuoteReviseOptions = CompanyOptions & {
  number: string;
  item: string[];
  discount?: string;
  notes?: string;
  validUntil?: string;
  json?: boolean;
};

type QuoteNumberOptions = CompanyOptions & {
  number: string;
  pdf?: boolean;
  json?: boolean;
};
type QuoteRenumberOptions = CompanyOptions & {
  dryRun?: boolean;
  json?: boolean;
};
type QuoteListOptions = CompanyOptions & { json?: boolean };

type InvoiceIssueOptions = CompanyOptions & {
  quote: string;
  date?: string;
  due?: string;
  pdf?: boolean;
  allowSuperseded?: boolean;
  json?: boolean;
};

type InvoiceListOptions = CompanyOptions & { json?: boolean };
type InvoiceShowOptions = CompanyOptions & {
  number: string;
  json?: boolean;
};
type InvoicePlanOptions = CompanyOptions & {
  quote: string;
  json?: boolean;
};
type InvoiceVersionOptions = CompanyOptions & {
  quote: string;
  date?: string;
  due?: string;
  json?: boolean;
  pdf?: boolean;
};

type BillCreateOptions = CompanyOptions & {
  supplier: string;
  billNo?: string;
  date: string;
  due?: string;
  item: string[];
  json?: boolean;
};

type BillListOptions = CompanyOptions & { json?: boolean };
type BillShowOptions = CompanyOptions & {
  number: string;
  json?: boolean;
};

type PaymentRecordOptions = CompanyOptions & {
  direction: string;
  party: string;
  date: string;
  amount: string;
  method?: string;
  ref?: string;
  bankAccount?: string;
  invoice: string[];
  bill: string[];
  pending?: boolean;
  receiptPdf?: boolean;
  json?: boolean;
};

type PaymentConfirmOptions = CompanyOptions & {
  id: string;
  json?: boolean;
};
type PaymentListOptions = CompanyOptions & { json?: boolean };

type JournalPostOptions = CompanyOptions & {
  date: string;
  memo: string;
  line: string[];
  json?: boolean;
};

type JournalListOptions = CompanyOptions & {
  month: string;
  json?: boolean;
};
type JournalShowOptions = CompanyOptions & {
  id: string;
  json?: boolean;
};

type OpeningSetOptions = CompanyOptions & {
  year: string;
  balance: string[];
  ar: string[];
  ap: string[];
  json?: boolean;
};

type OpeningYearOptions = CompanyOptions & {
  year: string;
  json?: boolean;
};

type ReportAsOfOptions = CompanyOptions & {
  asOf: string;
  json?: boolean;
};
type ReportMonthOptions = CompanyOptions & {
  month: string;
  account?: string;
  json?: boolean;
};

export function registerPhase2(program: Command): void {
  const party = program.command('party').description('Customers and suppliers');

  party
    .command('create')
    .description('Create a customer or supplier')
    .requiredOption('--company <code>')
    .requiredOption('--name <name>')
    .requiredOption('--type <type>', 'customer, supplier, or both')
    .option('--code <code>')
    .option('--email <email>')
    .option('--phone <phone>')
    .option('--json', 'Output JSON')
    .action(
      (
        options: CompanyOptions & {
          name: string;
          type: string;
          code?: string;
          email?: string;
          phone?: string;
          json?: boolean;
        },
      ) => {
        if (!['customer', 'supplier', 'both'].includes(options.type)) {
          throw new Error('Party type must be customer, supplier, or both.');
        }
        withCompany(paths, options.company, ({ db }) => {
          const row = createParty(db, {
            name: options.name,
            type: options.type as 'customer' | 'supplier' | 'both',
            code: options.code,
            email: options.email,
            phone: options.phone,
          });
          if (options.json) {
            console.log(JSON.stringify({ party: row }, null, 2));
            return;
          }
          console.log(`Created ${row.type}: ${row.name} (${row.id})`);
        });
      },
    );

  party
    .command('list')
    .description('List customers and suppliers')
    .requiredOption('--company <code>')
    .option('--json', 'Output JSON only')
    .action((options: CompanyOptions & { json?: boolean }) => {
      withCompany(paths, options.company, ({ db }) => {
        const rows = listParties(db).map((row) => ({
          type: row.type,
          name: row.name,
          partyNo: row.party_no ?? null,
          code: row.code ?? null,
          phone: row.phone ?? null,
          email: row.email ?? null,
        }));
        if (options.json) {
          console.log(JSON.stringify({ parties: rows }, null, 2));
          return;
        }
        console.table(
          rows.map((row) => ({
            type: row.type,
            no: row.partyNo ?? '-',
            name: row.name,
            code: row.code ?? '-',
            phone: row.phone ?? '-',
            email: row.email ?? '-',
          })),
        );
      });
    });

  const quote = program.command('quote').description('Quotations');

  quote
    .command('new')
    .description('Create a new quotation case and version 01')
    .requiredOption('--company <code>')
    .requiredOption('--customer <name>')
    .requiredOption('--date <YYYY-MM-DD>')
    .option('--item <spec>', 'description|qty|unit-price|account-code (repeatable)', collect, [])
    .option('--discount <amount>', 'Discount in HKD')
    .option('--notes <text>')
    .option('--valid-until <YYYY-MM-DD>')
    .option('--json', 'Output JSON')
    .action((options: QuoteNewOptions) => {
      const items = options.item.map(parseQuoteItemSpec);
      withCompany(paths, options.company, ({ db }) => {
        const detail = createQuote(db, {
          partyName: options.customer,
          caseDate: options.date,
          items,
          discountCents: options.discount
            ? parseHKDToCents(options.discount)
            : 0,
          notes: options.notes,
          validUntil: options.validUntil,
        });
        if (options.json) {
          console.log(JSON.stringify(detail, null, 2));
          return;
        }
        printQuoteDetail(detail);
      });
    });

  quote
    .command('revise')
    .description('Create a new version of an open quotation case')
    .requiredOption('--company <code>')
    .requiredOption('--number <quote-number>')
    .option('--item <spec>', 'replace lines (repeatable)', collect, [])
    .option('--discount <amount>')
    .option('--notes <text>')
    .option('--valid-until <YYYY-MM-DD>')
    .option('--json', 'Output JSON')
    .action((options: QuoteReviseOptions) => {
      const items = options.item.length
        ? options.item.map(parseQuoteItemSpec)
        : undefined;
      withCompany(paths, options.company, ({ db }) => {
        const detail = reviseQuote(db, {
          quoteNumber: options.number,
          items,
          discountCents: options.discount
            ? parseHKDToCents(options.discount)
            : undefined,
          notes: options.notes,
          validUntil: options.validUntil,
        });
        if (options.json) {
          console.log(JSON.stringify(detail, null, 2));
          return;
        }
        printQuoteDetail(detail);
      });
    });

  quote
    .command('send')
    .description('Mark a quotation as sent')
    .requiredOption('--company <code>')
    .requiredOption('--number <quote-number>')
    .option('--pdf', 'Generate the quotation PDF immediately')
    .option('--json', 'Output JSON')
    .action(async (options: QuoteNumberOptions) => {
      try {
        await withCompanyAsync(
          paths,
          options.company,
          async ({ db, company }) => {
            const detail = sendQuote(db, {
              quoteNumber: options.number,
            });
            let pdfPath: string | undefined;
            if (options.pdf) {
              const artifact = await renderQuotationPdf(
                { root: paths.root, db, company },
                options.number,
              );
              pdfPath = artifact.pdfPath;
            }
            if (options.json) {
              console.log(
                JSON.stringify(
                  { ...detail, ...(pdfPath ? { pdfPath } : {}) },
                  null,
                  2,
                ),
              );
              return;
            }
            printQuoteDetail(detail);
            if (pdfPath) console.log(`PDF: ${pdfPath}`);
          },
        );
      } finally {
        await closePdfRenderer();
      }
    });

  quote
    .command('accept')
    .description('Accept a quotation, lock the case, and store its number')
    .requiredOption('--company <code>')
    .requiredOption('--number <quote-number>')
    .option('--pdf', 'Generate the accepted quotation PDF immediately')
    .option('--json', 'Output JSON')
    .action(async (options: QuoteNumberOptions) => {
      try {
        await withCompanyAsync(
          paths,
          options.company,
          async ({ db, company }) => {
            const detail = acceptQuote(db, {
              quoteNumber: options.number,
            });
            let pdfPath: string | undefined;
            if (options.pdf) {
              const artifact = await renderQuotationPdf(
                { root: paths.root, db, company },
                options.number,
              );
              pdfPath = artifact.pdfPath;
            }
            if (options.json) {
              console.log(
                JSON.stringify(
                  { ...detail, ...(pdfPath ? { pdfPath } : {}) },
                  null,
                  2,
                ),
              );
              return;
            }
            printQuoteDetail(detail);
            if (pdfPath) console.log(`PDF: ${pdfPath}`);
          },
        );
      } finally {
        await closePdfRenderer();
      }
    });

  quote
    .command('renumber')
    .description(
      'Convert legacy 12-digit quote numbers to 15-digit company-scoped numbers',
    )
    .requiredOption('--company <code>')
    .option('--dry-run', 'Preview only; do not write')
    .option('--json', 'Output JSON only')
    .action((options: QuoteRenumberOptions) => {
      withCompany(paths, options.company, ({ db }) => {
        const rows = options.dryRun
          ? previewQuoteRenumber(db)
          : renumberLegacyQuotes(db);
        if (options.json) {
          console.log(JSON.stringify(rows, null, 2));
          return;
        }
        if (!rows.length) {
          console.log('No legacy 12-digit quote numbers found.');
          return;
        }
        console.table(
          rows.map((row) => ({
            old: row.oldNumber,
            new: row.newNumber,
            oldVersion: row.oldVersion,
            newVersion: row.newVersion,
            collision: row.collision ? 'yes' : 'no',
          })),
        );
      });
    });

  quote
    .command('show')
    .description('Show a quotation with its line items')
    .requiredOption('--company <code>')
    .requiredOption('--number <quote-number>')
    .option('--json', 'Output JSON only')
    .action((options: QuoteNumberOptions) => {
      withCompany(paths, options.company, ({ db }) => {
        const detail = getQuoteByNumber(db, options.number);
        if (options.json) {
          console.log(JSON.stringify(detail, null, 2));
          return;
        }
        printQuoteDetail(detail);
      });
    });

  quote
    .command('list')
    .description('List all quotation cases and versions')
    .requiredOption('--company <code>')
    .option('--json', 'Output JSON')
    .action((options: QuoteListOptions) => {
      withCompany(paths, options.company, ({ db }) => {
        const rows = listQuotes(db);
        if (options.json) {
          console.log(JSON.stringify(rows, null, 2));
          return;
        }
        console.table(
          rows.map((row) => ({
            number: row.number,
            version: row.version,
            status: row.status,
            caseStatus: row.case_status,
            customer: row.party_name,
            date: row.issue_date,
            total: formatCents(row.total_cents),
          })),
        );
      });
    });

  const invoice = program.command('invoice').description('Sales invoices');

  invoice
    .command('issue')
    .description('Issue a sales invoice from an accepted quotation')
    .requiredOption('--company <code>')
    .requiredOption('--quote <quote-number>')
    .option('--date <YYYY-MM-DD>')
    .option('--due <YYYY-MM-DD>')
    .option('--pdf', 'Generate the invoice PDF immediately')
    .option(
      '--allow-superseded',
      'Allow invoicing a superseded quote version',
    )
    .option('--json', 'Output JSON')
    .action(async (options: InvoiceIssueOptions) => {
      try {
        await withCompanyAsync(
          paths,
          options.company,
          async ({ db, company }) => {
            const detail = issueInvoice(db, {
              quoteNumber: options.quote,
              issueDate: options.date,
              dueDate: options.due,
              allowSuperseded: options.allowSuperseded === true,
            });
            let pdfPath: string | undefined;
            if (options.pdf) {
              const artifact = await renderInvoicePdf(
                { root: paths.root, db, company },
                detail.invoice.number,
              );
              pdfPath = artifact.pdfPath;
            }
            if (options.json) {
              console.log(
                JSON.stringify(
                  { ...detail, ...(pdfPath ? { pdfPath } : {}) },
                  null,
                  2,
                ),
              );
              return;
            }
            printInvoiceDetail(detail);
            if (pdfPath) console.log(`PDF: ${pdfPath}`);
          },
        );
      } finally {
        await closePdfRenderer();
      }
    });

  invoice
    .command('plan')
    .description(
      'Preview invoicing a specific quote version, including replacement actions',
    )
    .requiredOption('--company <code>')
    .requiredOption('--quote <quote-number>')
    .option('--json', 'Output JSON only')
    .action((options: InvoicePlanOptions) => {
      withCompany(paths, options.company, ({ db }) => {
        const plan = planInvoiceVersion(db, options.quote);
        if (options.json) {
          console.log(JSON.stringify(plan, null, 2));
          return;
        }
        console.log(`Quote: ${plan.quote.number} (v${plan.quote.version})`);
        console.log(
          `Status: quote=${plan.quote.status} case=${plan.quote.caseStatus}`,
        );
        console.log(`Customer: ${plan.quote.partyName}`);
        console.log(`Total: ${formatCents(plan.quote.totalCents)}`);
        if (plan.existingInvoice) {
          console.log(
            `Existing invoice: ${plan.existingInvoice.number} status=${plan.existingInvoice.status} paid=${formatCents(plan.existingInvoice.paidCents)}/${formatCents(plan.existingInvoice.totalCents)}`,
          );
        }
        if (plan.pendingPayments.length) {
          console.log(
            `Pending payments: ${plan.pendingPayments
              .map((payment) => payment.number ?? payment.id)
              .join(', ')}`,
          );
        }
        console.log(`Action: ${plan.action}`);
        if (plan.reason) console.log(`Reason: ${plan.reason}`);
      });
    });

  invoice
    .command('issue-version')
    .description(
      'Issue an invoice from a specific quote version, replacing the existing case invoice',
    )
    .requiredOption('--company <code>')
    .requiredOption('--quote <quote-number>')
    .option('--date <YYYY-MM-DD>')
    .option('--due <YYYY-MM-DD>')
    .option('--json', 'Output JSON only')
    .option('--pdf', 'Generate the invoice PDF immediately')
    .action(async (options: InvoiceVersionOptions) => {
      try {
        await withCompanyAsync(
          paths,
          options.company,
          async ({ db, company }) => {
            const result = issueInvoiceVersion(db, {
              quoteNumber: options.quote,
              issueDate: options.date,
              dueDate: options.due,
            });
            let pdfPath: string | undefined;
            let pdfError: string | undefined;
            if (options.pdf && result.invoice) {
              try {
                const artifact = await renderInvoicePdf(
                  { root: paths.root, db, company },
                  result.invoice.invoice.number,
                );
                pdfPath = artifact.pdfPath;
              } catch (error) {
                pdfError =
                  error instanceof Error
                    ? error.message
                    : String(error);
              }
            }
            if (options.json) {
              console.log(
                JSON.stringify(
                  {
                    plan: result.plan,
                    invoice: result.invoice
                      ? {
                          number: result.invoice.invoice.number,
                          status: result.invoice.invoice.status,
                          issueDate: result.invoice.invoice.issue_date,
                          dueDate: result.invoice.invoice.due_date,
                          totalCents: result.invoice.invoice.total_cents,
                          paidCents: result.invoice.invoice.paid_cents,
                          creditedCents:
                            result.invoice.invoice.credited_cents,
                        }
                      : null,
                    voidedInvoiceNumber:
                      result.voidedInvoiceNumber ?? null,
                    creditNoteNumber: result.creditNoteNumber ?? null,
                    confirmedPaymentIds:
                      result.confirmedPaymentIds ?? [],
                    pdfPath: pdfPath ?? null,
                    pdfError: pdfError ?? null,
                  },
                  null,
                  2,
                ),
              );
              return;
            }
            if (result.invoice) {
              printInvoiceDetail(result.invoice);
            }
            if (result.voidedInvoiceNumber) {
              console.log(`Voided invoice: ${result.voidedInvoiceNumber}`);
            }
            if (result.creditNoteNumber) {
              console.log(`Credit note: ${result.creditNoteNumber}`);
            }
            if (result.confirmedPaymentIds?.length) {
              console.log(
                `Confirmed payments: ${result.confirmedPaymentIds.join(', ')}`,
              );
            }
            if (pdfPath) console.log(`PDF: ${pdfPath}`);
            if (pdfError) console.log(`PDF failed: ${pdfError}`);
          },
        );
      } finally {
        await closePdfRenderer();
      }
    });

  invoice
    .command('list')
    .description('List sales invoices with balances')
    .requiredOption('--company <code>')
    .option('--json', 'Output JSON')
    .action((options: InvoiceListOptions) => {
      withCompany(paths, options.company, ({ db }) => {
        const rows = listInvoices(db);
        if (options.json) {
          console.log(JSON.stringify({ invoices: rows }, null, 2));
          return;
        }
        console.table(
          rows.map((row) => ({
            number: row.number,
            status: row.status,
            customer: row.party_name,
            issue: row.issue_date,
            due: row.due_date ?? '-',
            total: formatCents(row.total_cents),
            paid: formatCents(row.paid_cents),
            balance: formatCents(row.balance_cents),
          })),
        );
      });
    });

  invoice
    .command('show')
    .description('Show an invoice with line items and journal')
    .requiredOption('--company <code>')
    .requiredOption('--number <invoice-number>')
    .option('--json', 'Output JSON')
    .action((options: InvoiceShowOptions) => {
      withCompany(paths, options.company, ({ db }) => {
        const detail = getInvoiceByNumber(db, options.number);
        if (options.json) {
          console.log(JSON.stringify(detail, null, 2));
          return;
        }
        printInvoiceDetail(detail);
      });
    });

  const bill = program.command('bill').description('Supplier bills (AP)');

  bill
    .command('create')
    .description('Record a supplier bill (accounts payable)')
    .requiredOption('--company <code>')
    .requiredOption('--supplier <name>')
    .requiredOption('--date <YYYY-MM-DD>')
    .option('--bill-no <supplier-reference>')
    .option('--due <YYYY-MM-DD>')
    .option('--item <spec>', 'description|qty|unit-price|account-code (repeatable)', collect, [])
    .option('--json', 'Output JSON')
    .action((options: BillCreateOptions) => {
      const items = options.item.map(parseBillItemSpec);
      withCompany(paths, options.company, ({ db }) => {
        const detail = createBill(db, {
          supplierName: options.supplier,
          supplierBillNo: options.billNo,
          billDate: options.date,
          dueDate: options.due,
          items,
        });
        if (options.json) {
          console.log(JSON.stringify(detail, null, 2));
          return;
        }
        printBillDetail(detail);
      });
    });

  bill
    .command('list')
    .description('List supplier bills with balances')
    .requiredOption('--company <code>')
    .option('--json', 'Output JSON')
    .action((options: BillListOptions) => {
      withCompany(paths, options.company, ({ db }) => {
        const rows = listBills(db);
        if (options.json) {
          console.log(JSON.stringify({ bills: rows }, null, 2));
          return;
        }
        console.table(
          rows.map((row) => ({
            number: row.number,
            status: row.status,
            supplier: row.party_name,
            supplierRef: row.supplier_bill_no ?? '-',
            date: row.bill_date,
            due: row.due_date ?? '-',
            total: formatCents(row.total_cents),
            paid: formatCents(row.paid_cents),
            balance: formatCents(row.balance_cents),
          })),
        );
      });
    });

  bill
    .command('show')
    .description('Show a supplier bill with line items and journal')
    .requiredOption('--company <code>')
    .requiredOption('--number <bill-number>')
    .option('--json', 'Output JSON')
    .action((options: BillShowOptions) => {
      withCompany(paths, options.company, ({ db }) => {
        const detail = getBillByNumber(db, options.number);
        if (options.json) {
          console.log(JSON.stringify(detail, null, 2));
          return;
        }
        printBillDetail(detail);
      });
    });

  const payment = program.command('payment').description('Receipts and payments');

  payment
    .command('record')
    .description('Record a receipt or payment and allocate it to invoices/bills')
    .requiredOption('--company <code>')
    .requiredOption('--direction <in|out>')
    .requiredOption('--party <name>')
    .requiredOption('--date <YYYY-MM-DD>')
    .requiredOption('--amount <amount>')
    .option('--method <method>')
    .option('--ref <bank-reference>')
    .option('--bank-account <account-code>', 'default 1010')
    .option('--invoice <doc:amount>', 'repeatable', collect, [])
    .option('--bill <doc:amount>', 'repeatable', collect, [])
    .option('--pending', 'Create but do not confirm/post')
    .option('--receipt-pdf', 'Generate a receipt PDF for an incoming payment')
    .option('--json', 'Output JSON')
    .action(async (options: PaymentRecordOptions) => {
      const direction = options.direction.toLowerCase();
      if (direction !== 'in' && direction !== 'out') {
        throw new Error('Payment direction must be in or out.');
      }
      const allocations = toPaymentAllocations(
        direction,
        options.invoice,
        options.bill,
      );
      try {
        await withCompanyAsync(
          paths,
          options.company,
          async ({ db, company }) => {
            const detail = recordPayment(db, {
              direction,
              partyName: options.party,
              paymentDate: options.date,
              amountCents: parseHKDToCents(options.amount),
              method: options.method,
              bankRef: options.ref,
              bankAccountCode: options.bankAccount,
              allocations,
              confirm: !options.pending,
            });
            if (!options.json) printPaymentDetail(detail);

            let receiptPdfPath: string | undefined;
            let receiptPdfSkipped = false;
            if (options.receiptPdf) {
              if (detail.payment.status !== 'confirmed') {
                receiptPdfSkipped = true;
                if (!options.json) {
                  console.log(
                    'Receipt PDF skipped: confirm the payment first.',
                  );
                }
              } else {
                const artifact = await renderReceiptPdf(
                  { root: paths.root, db, company },
                  detail.payment.id,
                );
                receiptPdfPath = artifact.pdfPath;
                if (!options.json) {
                  console.log(`Receipt PDF: ${receiptPdfPath}`);
                }
              }
            }
            if (options.json) {
              console.log(
                JSON.stringify(
                  {
                    ...detail,
                    ...(receiptPdfPath
                      ? { receiptPdfPath }
                      : {}),
                    ...(receiptPdfSkipped
                      ? { receiptPdfSkipped: true }
                      : {}),
                  },
                  null,
                  2,
                ),
              );
            }
          },
        );
      } finally {
        await closePdfRenderer();
      }
    });

  payment
    .command('confirm')
    .description('Confirm a pending payment and post its journal')
    .requiredOption('--company <code>')
    .requiredOption('--id <payment-id>')
    .option('--json', 'Output JSON')
    .action((options: PaymentConfirmOptions) => {
      withCompany(paths, options.company, ({ db }) => {
        const detail = confirmPayment(db, options.id);
        if (options.json) {
          console.log(JSON.stringify(detail, null, 2));
          return;
        }
        printPaymentDetail(detail);
      });
    });

  payment
    .command('show')
    .description('Show a receipt/payment with allocations and journal')
    .requiredOption('--company <code>')
    .requiredOption('--id <payment-id>')
    .option('--json', 'Output JSON')
    .action((options: PaymentConfirmOptions) => {
      withCompany(paths, options.company, ({ db }) => {
        const detail = getPayment(db, options.id);
        if (options.json) {
          console.log(JSON.stringify(detail, null, 2));
          return;
        }
        printPaymentDetail(detail);
      });
    });

  payment
    .command('list')
    .description('List receipts and payments')
    .requiredOption('--company <code>')
    .option('--json', 'Output JSON')
    .action((options: PaymentListOptions) => {
      withCompany(paths, options.company, ({ db }) => {
        const rows = listPayments(db);
        if (options.json) {
          console.log(JSON.stringify({ payments: rows }, null, 2));
          return;
        }
        console.table(
          rows.map((row) => ({
            number: row.number ?? '-',
            id: row.id,
            direction: row.direction,
            party: row.party_name ?? '-',
            date: row.payment_date,
            amount: formatCents(row.amount_cents),
            status: row.status,
            bankRef: row.bank_ref ?? '-',
          })),
        );
      });
    });

  const journal = program.command('journal').description('General journal');

  journal
    .command('post')
    .description('Post a balanced manual journal entry')
    .requiredOption('--company <code>')
    .requiredOption('--date <YYYY-MM-DD>')
    .requiredOption('--memo <text>')
    .option('--line <spec>', 'account|debit-or-credit|amount (repeatable)', collect, [])
    .option('--json', 'Output JSON')
    .action((options: JournalPostOptions) => {
      const lines = options.line.map(parseJournalLineSpec);
      withCompany(paths, options.company, ({ db }) => {
        const entry = postJournal(db, {
          entryDate: options.date,
          memo: options.memo,
          sourceType: 'manual',
          lines,
        });
        if (options.json) {
          console.log(JSON.stringify(entry, null, 2));
          return;
        }
        printJournalDetail(entry);
      });
    });

  journal
    .command('list')
    .description('List journal entries for a month')
    .requiredOption('--company <code>')
    .requiredOption('--month <YYYY-MM>')
    .option('--json', 'Output JSON')
    .action((options: JournalListOptions) => {
      withCompany(paths, options.company, ({ db }) => {
        const rows = listJournalEntries(db, { month: options.month });
        if (options.json) {
          console.log(JSON.stringify({ entries: rows }, null, 2));
          return;
        }
        console.table(
          rows.map((entry) => ({
            date: entry.entry_date,
            entryNo: entry.entry_no,
            source: entry.source_type,
            memo: entry.memo ?? '',
            status: entry.status,
          })),
        );
      });
    });

  journal
    .command('show')
    .description('Show a journal entry with its lines')
    .requiredOption('--company <code>')
    .requiredOption('--id <entry-id>')
    .option('--json', 'Output JSON')
    .action((options: JournalShowOptions) => {
      withCompany(paths, options.company, ({ db }) => {
        const entry = getJournalEntry(db, options.id);
        if (options.json) {
          console.log(JSON.stringify(entry, null, 2));
          return;
        }
        printJournalDetail(entry);
      });
    });

  journal
    .command('reverse')
    .description('Reverse a posted journal entry with an opposite entry')
    .requiredOption('--company <code>')
    .requiredOption('--id <entry-id>')
    .requiredOption('--reason <text>')
    .option('--json', 'Output JSON')
    .action(
      (options: {
        company: string;
        id: string;
        reason: string;
        json?: boolean;
      }) => {
        withCompany(paths, options.company, ({ db }) => {
          const entry = reverseJournal(
            db,
            options.id,
            options.reason,
          );
          if (options.json) {
            console.log(JSON.stringify(entry, null, 2));
            return;
          }
          printJournalDetail(entry);
        });
      },
    );

  const opening = program.command('opening').description('Opening balances');

  opening
    .command('set')
    .description('Set opening balances and opening AR/AP items')
    .requiredOption('--company <code>')
    .requiredOption('--year <fiscal-year>')
    .option('--balance <spec>', 'account|debit-or-credit|amount (repeatable)', collect, [])
    .option('--ar <spec>', 'party|reference|doc-date|amount (repeatable)', collect, [])
    .option('--ap <spec>', 'party|reference|doc-date|amount (repeatable)', collect, [])
    .option('--json', 'Output JSON')
    .action((options: OpeningSetOptions) => {
      const year = Number(options.year);
      const balances = options.balance.map(parseBalanceSpec);
      const items = [
        ...options.ar.map((spec) => ({
          ...parseOpeningItemSpec(spec),
          type: 'ar' as const,
        })),
        ...options.ap.map((spec) => ({
          ...parseOpeningItemSpec(spec),
          type: 'ap' as const,
        })),
      ];
      withCompany(paths, options.company, ({ db }) => {
        const result = setOpening(db, {
          fiscalYear: year,
          balances,
          items,
        });
        if (options.json) {
          console.log(JSON.stringify(result, null, 2));
          return;
        }
        printOpening(result);
      });
    });

  opening
    .command('show')
    .description('Show opening balances and opening AR/AP items')
    .requiredOption('--company <code>')
    .requiredOption('--year <fiscal-year>')
    .option('--json', 'Output JSON')
    .action((options: OpeningYearOptions) => {
      withCompany(paths, options.company, ({ db }) => {
        const opening = getOpening(db, Number(options.year));
        if (options.json) {
          console.log(JSON.stringify(opening, null, 2));
          return;
        }
        printOpening(opening);
      });
    });

  opening
    .command('confirm')
    .description('Post opening balances and lock them')
    .requiredOption('--company <code>')
    .requiredOption('--year <fiscal-year>')
    .option('--json', 'Output JSON')
    .action((options: OpeningYearOptions) => {
      withCompany(paths, options.company, ({ db }) => {
        const result = confirmOpening(db, {
          fiscalYear: Number(options.year),
        });
        if (options.json) {
          console.log(JSON.stringify(result, null, 2));
          return;
        }
        printOpening(result);
      });
    });

  opening
    .command('import')
    .description('Import opening balances and AR/AP items from CSV')
    .requiredOption('--company <code>')
    .requiredOption('--year <fiscal-year>')
    .requiredOption('--file <path>')
    .option('--dry-run', 'Validate only; do not write')
    .option('--json', 'Output JSON')
    .action(
      (
        options: OpeningYearOptions & {
          file: string;
          dryRun?: boolean;
          json?: boolean;
        },
      ) => {
        const year = Number(options.year);
        withCompany(paths, options.company, ({ db }) => {
          const result = importOpeningCsv(db, {
            fiscalYear: year,
            filePath: options.file,
            dryRun: options.dryRun === true,
          });
          if (options.json) {
            console.log(JSON.stringify(result, null, 2));
            return;
          }
          const arCount = result.items.filter(
            (item) => item.type === 'ar',
          ).length;
          const apCount = result.items.filter(
            (item) => item.type === 'ap',
          ).length;
          console.log(
            `Opening CSV FY${result.fiscalYear}: balances ${result.balances.length}, AR ${arCount}, AP ${apCount}`,
          );
          console.log(
            `Debit ${formatCents(result.totalDebitCents)} / Credit ${formatCents(result.totalCreditCents)} — BALANCED`,
          );
          if (result.dryRun) {
            console.log('Dry run: no changes written.');
            return;
          }
          if (result.summary) {
            printOpening(result.summary);
          }
          console.log(
            `Review, then confirm: acc opening confirm --company ${options.company} --year ${result.fiscalYear}`,
          );
        });
      },
    );

  opening
    .command('template')
    .description('Print or write an opening CSV template')
    .requiredOption('--year <fiscal-year>')
    .option('--out <path>', 'Write the template to a file')
    .option('--json', 'Output JSON')
    .action(
      (options: { year: string; out?: string; json?: boolean }) => {
        const year = Number(options.year);
        if (!Number.isInteger(year)) {
          throw new Error(`Invalid fiscal year: ${options.year}`);
        }
        const docDate = `${year}-01-01`;
        const dueDate = `${year}-02-01`;
        const csv =
          [
            'type,account_code,side,amount,party,reference_no,doc_date,due_date',
            'balance,1010,debit,500000,,,,',
            'balance,1100,debit,50000,,,,',
            'balance,2000,credit,80000,,,,',
            'balance,3000,credit,440000,,,,',
            'balance,3900,credit,30000,,,,',
            `ar,1100,debit,50000,ABC Ltd,INV-OPEN-1,${docDate},${dueDate}`,
            `ap,2000,credit,80000,Supplier A,BILL-OPEN-1,${docDate},${dueDate}`,
          ].join('\n') + '\n';
        if (options.out) {
          fs.writeFileSync(options.out, csv, 'utf8');
        }
        if (options.json) {
          console.log(
            JSON.stringify(
              {
                fiscalYear: year,
                outPath: options.out ?? null,
                csv,
              },
              null,
              2,
            ),
          );
          return;
        }
        if (options.out) {
          console.log(`Opening template written: ${options.out}`);
        } else {
          console.log(csv.trimEnd());
        }
      },
    );

  const report = program.command('report').description('Reports');

  report
    .command('trial-balance')
    .description('Trial balance as of a date')
    .requiredOption('--company <code>')
    .requiredOption('--as-of <YYYY-MM-DD>')
    .option('--json', 'Output JSON')
    .action((options: ReportAsOfOptions) => {
      withCompany(paths, options.company, ({ db }) => {
        const result = trialBalance(db, options.asOf);
        if (options.json) {
          console.log(JSON.stringify(result, null, 2));
          return;
        }
        console.table(
          result.rows.map((row) => ({
            account: row.account_code,
            name: row.account_name,
            type: row.account_type,
            debit: row.debit_cents ? formatCents(row.debit_cents) : '',
            credit: row.credit_cents ? formatCents(row.credit_cents) : '',
          })),
        );
        console.log(
          `TOTAL  Debit ${formatCents(result.totalDebitCents)}  Credit ${formatCents(result.totalCreditCents)}`,
        );
      });
    });

  report
    .command('cashbook')
    .description('Cash book for a bank account and month')
    .requiredOption('--company <code>')
    .requiredOption('--month <YYYY-MM>')
    .option('--account <account-code>', 'default 1010')
    .option('--json', 'Output JSON')
    .action((options: ReportMonthOptions) => {
      withCompany(paths, options.company, ({ db }) => {
        const result = cashBook(db, {
          month: options.month,
          accountCode: options.account,
        });
        if (options.json) {
          console.log(JSON.stringify(result, null, 2));
          return;
        }
        console.log(
          `Cash book ${result.accountCode} ${result.accountName} ${result.month}  Opening ${formatCents(result.openingBalanceCents)}`,
        );
        console.table(
          result.rows.map((row) => ({
            date: row.entry_date,
            entryNo: row.entry_no,
            description: row.memo ?? row.description ?? '',
            in: row.debit_cents ? formatCents(row.debit_cents) : '',
            out: row.credit_cents ? formatCents(row.credit_cents) : '',
            balance: formatCents(row.balance_cents),
          })),
        );
        console.log(
          `In ${formatCents(result.totalInCents)}  Out ${formatCents(result.totalOutCents)}  Closing ${formatCents(result.closingBalanceCents)}`,
        );
      });
    });

  report
    .command('journal')
    .description('General journal for a month')
    .requiredOption('--company <code>')
    .requiredOption('--month <YYYY-MM>')
    .option('--json', 'Output JSON')
    .action((options: ReportMonthOptions) => {
      withCompany(paths, options.company, ({ db }) => {
        const result = generalJournal(db, { month: options.month });
        if (options.json) {
          console.log(JSON.stringify(result, null, 2));
          return;
        }
        for (const entry of result.entries) {
          printJournalDetail(entry);
        }
      });
    });

  for (const kind of ['ar', 'ap'] as const) {
    report
      .command(`${kind}-aging`)
      .description(`${kind.toUpperCase()} aging as of a date`)
      .requiredOption('--company <code>')
      .requiredOption('--as-of <YYYY-MM-DD>')
      .option('--json', 'Output JSON')
      .action((options: ReportAsOfOptions) => {
        withCompany(paths, options.company, ({ db }) => {
          const result = agingReport(db, {
            type: kind,
            asOf: options.asOf,
          });
          if (options.json) {
            console.log(JSON.stringify(result, null, 2));
            return;
          }
          if (kind === 'ar') {
            console.log(
              `AR aging as of ${result.asOf}  Invoices ${formatCents(result.totals.total)}  Credits ${formatCents(result.creditTotalCents)}  Net ${formatCents(result.netTotalCents)}`,
            );
          } else {
            console.log(
              `AP aging as of ${result.asOf}  Total ${formatCents(result.totals.total)}`,
            );
          }
          console.table(
            result.parties.map((row) => ({
              party: row.partyName,
              current: formatCents(row.current),
              '1-30': formatCents(row.days1to30),
              '31-60': formatCents(row.days31to60),
              '61-90': formatCents(row.days61to90),
              '90+': formatCents(row.days90plus),
              total: formatCents(row.total),
            })),
          );
          if (kind === 'ar' && result.credits.length) {
            console.log('Unapplied customer credits');
            console.table(
              result.credits.map((credit) => ({
                creditNote: credit.creditNoteNumber,
                party: credit.partyName,
                date: credit.issueDate,
                amount: formatCents(credit.unappliedCents),
              })),
            );
          }
        });
      });
  }
}
