import fs from 'node:fs';
import path from 'node:path';
import type { Command } from 'commander';
import { paths } from '../config.ts';
import { formatCents, parseHKDToCents } from '../lib/money.ts';
import { withCompany } from '../services/company-context.ts';
import {
  applyCreditNote,
  getCreditNote,
  issueCreditNote,
  listCreditNotes,
  unapplyCreditNote,
  voidCreditNote,
} from '../services/credit-notes.ts';
import { voidBill, voidInvoice } from '../services/voids.ts';
import {
  checkMonth,
  closeMonth,
  listMonthClosings,
} from '../services/month-end.ts';
import {
  balanceSheet,
  compareBalanceSheet,
  compareProfitAndLoss,
  profitAndLoss,
  type ComparativeRow,
} from '../services/reports.ts';
import {
  auditLogToCsv,
  listAuditLog,
} from '../services/audit.ts';
import {
  autoMatchBankTransactions,
  importBankStatement,
  listBankTransactions,
  matchBankTransaction,
  reconcileBank,
} from '../services/bank.ts';
import { listBankAdapters } from '../services/bank-adapters.ts';
import {
  closeFiscalYear,
  getFiscalYearClosingDetail,
  listFiscalYearClosings,
} from '../services/year-end.ts';

type CompanyOptions = { company: string };

function collect(value: string, previous: string[] = []): string[] {
  return [...previous, value];
}

function csvEscape(value: unknown): string {
  const text = value === null || value === undefined ? '' : String(value);
  return /[",\n\r]/.test(text)
    ? `"${text.replaceAll('"', '""')}"`
    : text;
}

function printComparisonRows(
  label: string,
  rows: ComparativeRow[],
): void {
  console.log(label);
  console.table(
    rows.map((row) => ({
      account: row.account_code,
      name: row.account_name,
      current: formatCents(row.current_cents),
      previous: formatCents(row.previous_cents),
      variance: formatCents(row.variance_cents),
    })),
  );
}

function group(
  program: Command,
  name: string,
  description?: string,
): Command {
  const existing = program.commands.find(
    (command) => command.name() === name,
  );
  if (existing) {
    return existing;
  }
  const created = program.command(name);
  if (description) {
    created.description(description);
  }
  return created;
}

export function registerPhase7(program: Command): void {
  const creditNote = program
    .command('credit-note')
    .description('Credit notes (sales returns / AR reductions)');

  creditNote
    .command('issue')
    .description('Issue a credit note against an invoice')
    .requiredOption('--company <code>')
    .requiredOption('--invoice <invoice-number>')
    .option('--amount <amount>', 'Partial credit amount in HKD')
    .option('--date <YYYY-MM-DD>')
    .option('--reason <text>')
    .option(
      '--no-apply',
      'Keep as customer credit; do not apply to the invoice now',
    )
    .option('--json', 'Output JSON')
    .action(
      (
        options: CompanyOptions & {
          invoice: string;
          amount?: string;
          date?: string;
          reason?: string;
          apply?: boolean;
          json?: boolean;
        },
      ) => {
        withCompany(paths, options.company, ({ db }) => {
          const detail = issueCreditNote(db, {
            invoiceNumber: options.invoice,
            amountCents: options.amount
              ? parseHKDToCents(options.amount)
              : undefined,
            issueDate: options.date,
            reason: options.reason,
            applyImmediately: options.apply !== false,
          });
          if (options.json) {
            console.log(JSON.stringify(detail, null, 2));
            return;
          }
          console.log(
            `Credit note ${detail.creditNote.number}  ${formatCents(detail.creditNote.total_cents)}  [${detail.creditNote.status}]`,
          );
          console.log(`Invoice: ${detail.invoiceNumber}`);
          console.log(`Customer: ${detail.party.name}`);
          console.log(
            `Applied: ${formatCents(detail.creditNote.applied_cents)}  Unapplied: ${formatCents(detail.creditNote.total_cents - detail.creditNote.applied_cents)}`,
          );
          if (detail.journal) {
            console.log(`Journal: ${detail.journal.entry_no}`);
          }
          console.log(
            `PDF: npm run acc -- pdf credit-note --company ${options.company} --number ${detail.creditNote.number}`,
          );
        });
      },
    );

  creditNote
    .command('list')
    .description('List credit notes')
    .requiredOption('--company <code>')
    .option('--unapplied', 'Only show issued credit notes with unapplied balance')
    .option('--json', 'Output JSON')
    .action(
      (options: CompanyOptions & {
        unapplied?: boolean;
        json?: boolean;
      }) => {
      withCompany(paths, options.company, ({ db }) => {
        const rows = listCreditNotes(db).filter((row) =>
          options.unapplied
            ? row.status === 'issued' && row.applied_cents < row.total_cents
            : true,
        );
        if (options.json) {
          console.log(JSON.stringify({ creditNotes: rows }, null, 2));
          return;
        }
        console.table(
          rows.map((row) => ({
            number: row.number,
            invoice: row.invoice_number,
            customer: row.party_name,
            date: row.issue_date,
            amount: formatCents(row.total_cents),
            applied: formatCents(row.applied_cents),
            unapplied: formatCents(
              row.status === 'void'
                ? 0
                : row.total_cents - row.applied_cents,
            ),
            status: row.status,
          })),
        );
      });
    });

  creditNote
    .command('show')
    .description('Show a credit note')
    .requiredOption('--company <code>')
    .requiredOption('--number <credit-note-number>')
    .option('--json', 'Output JSON')
    .action(
      (options: CompanyOptions & {
        number: string;
        json?: boolean;
      }) => {
        withCompany(paths, options.company, ({ db }) => {
          const detail = getCreditNote(db, options.number);
          if (options.json) {
            console.log(JSON.stringify(detail, null, 2));
            return;
          }
          console.log(
            `Credit note ${detail.creditNote.number}  ${formatCents(detail.creditNote.total_cents)}  [${detail.creditNote.status}]`,
          );
          console.log(`Invoice: ${detail.invoiceNumber}`);
          console.log(`Customer: ${detail.party.name}`);
          console.log(`Reason: ${detail.creditNote.reason ?? '-'}`);
          console.log(
            `Applied: ${formatCents(detail.creditNote.applied_cents)}  Unapplied: ${formatCents(
              detail.creditNote.status === 'void'
                ? 0
                : detail.creditNote.total_cents -
                    detail.creditNote.applied_cents,
            )}`,
          );
          if (detail.creditNote.status === 'void') {
            console.log(
              `Void: ${detail.creditNote.void_reason ?? '-'} at ${detail.creditNote.voided_at ?? '-'}`,
            );
          }
          console.table(
            detail.items.map((item) => ({
              line: item.line_no,
              description: item.description,
              amount: formatCents(item.amount_cents),
              account: item.account_code,
            })),
          );
          if (detail.applications.length) {
            console.table(
              detail.applications.map((application) => ({
                invoice: application.invoice_number,
                amount: formatCents(application.amount_cents),
                applied_at: application.applied_at,
                status: application.reversed_at ? 'reversed' : 'active',
              })),
            );
          }
          if (detail.journal) {
            console.log(`Journal: ${detail.journal.entry_no}`);
          }
        });
      },
    );

  creditNote
    .command('void')
    .description('Void an unapplied credit note and reverse its journal')
    .requiredOption('--company <code>')
    .requiredOption('--number <credit-note-number>')
    .requiredOption('--reason <text>')
    .option('--date <YYYY-MM-DD>', 'Void date (default today)')
    .option('--json', 'Output JSON')
    .action(
      (
        options: CompanyOptions & {
          number: string;
          reason: string;
          date?: string;
          json?: boolean;
        },
      ) => {
        withCompany(paths, options.company, ({ db }) => {
          const detail = voidCreditNote(db, {
            number: options.number,
            reason: options.reason,
            voidDate: options.date,
          });
          if (options.json) {
            console.log(JSON.stringify(detail, null, 2));
            return;
          }
          console.log(
            `Credit note ${detail.creditNote.number}: ${detail.creditNote.status}`,
          );
          console.log(`Void journal: ${detail.voidJournal.entry_no}`);
        });
      },
    );

  creditNote
    .command('apply')
    .description('Apply an unapplied credit note to an invoice')
    .requiredOption('--company <code>')
    .requiredOption('--number <credit-note-number>')
    .requiredOption('--invoice <invoice-number>')
    .option('--amount <amount>', 'Partial apply amount in HKD')
    .option('--json', 'Output JSON')
    .action(
      (
        options: CompanyOptions & {
          number: string;
          invoice: string;
          amount?: string;
          json?: boolean;
        },
      ) => {
        withCompany(paths, options.company, ({ db }) => {
          const detail = applyCreditNote(db, {
            creditNoteNumber: options.number,
            invoiceNumber: options.invoice,
            amountCents: options.amount
              ? parseHKDToCents(options.amount)
              : undefined,
          });
          if (options.json) {
            console.log(JSON.stringify(detail, null, 2));
            return;
          }
          console.log(
            `Credit note ${detail.creditNote.number} applied to ${options.invoice}`,
          );
          console.log(
            `Applied: ${formatCents(detail.creditNote.applied_cents)}  Unapplied: ${formatCents(detail.creditNote.total_cents - detail.creditNote.applied_cents)}`,
          );
        });
      },
    );

  creditNote
    .command('unapply')
    .description('Reverse a credit note application')
    .requiredOption('--company <code>')
    .requiredOption('--number <credit-note-number>')
    .option('--application <application-id>')
    .option('--invoice <invoice-number>')
    .option('--json', 'Output JSON')
    .action(
      (
        options: CompanyOptions & {
          number: string;
          application?: string;
          invoice?: string;
          json?: boolean;
        },
      ) => {
        if (!options.application && !options.invoice) {
          throw new Error('Provide --application or --invoice.');
        }
        if (options.application && options.invoice) {
          throw new Error('Use either --application or --invoice, not both.');
        }
        withCompany(paths, options.company, ({ db }) => {
          const detail = unapplyCreditNote(db, {
            creditNoteNumber: options.number,
            applicationId: options.application,
            invoiceNumber: options.invoice,
          });
          if (options.json) {
            console.log(JSON.stringify(detail, null, 2));
            return;
          }
          console.log(`Credit note ${detail.creditNote.number}: unapplied`);
          console.log(
            `Applied: ${formatCents(detail.creditNote.applied_cents)}  Unapplied: ${formatCents(detail.creditNote.total_cents - detail.creditNote.applied_cents)}`,
          );
        });
      },
    );

  const invoice = group(program, 'invoice');
  invoice
    .command('void')
    .description('Void an unpaid invoice and reverse its journal')
    .requiredOption('--company <code>')
    .requiredOption('--number <invoice-number>')
    .requiredOption('--reason <text>')
    .option('--json', 'Output JSON')
    .action(
      (
        options: CompanyOptions & {
          number: string;
          reason: string;
          json?: boolean;
        },
      ) => {
        withCompany(paths, options.company, ({ db }) => {
          const detail = voidInvoice(db, {
            invoiceNumber: options.number,
            reason: options.reason,
          });
          if (options.json) {
            console.log(JSON.stringify(detail, null, 2));
            return;
          }
          console.log(`Invoice ${detail.invoice.number}: ${detail.invoice.status}`);
        });
      },
    );

  const bill = group(program, 'bill');
  bill
    .command('void')
    .description('Void an unpaid supplier bill and reverse its journal')
    .requiredOption('--company <code>')
    .requiredOption('--number <bill-number>')
    .requiredOption('--reason <text>')
    .option('--json', 'Output JSON')
    .action(
      (
        options: CompanyOptions & {
          number: string;
          reason: string;
          json?: boolean;
        },
      ) => {
        withCompany(paths, options.company, ({ db }) => {
          const detail = voidBill(db, {
            billNumber: options.number,
            reason: options.reason,
          });
          if (options.json) {
            console.log(JSON.stringify(detail, null, 2));
            return;
          }
          console.log(`Supplier bill ${detail.bill.number}: ${detail.bill.status}`);
        });
      },
    );

  const month = group(program, 'month', 'Month-end closing');

  month
    .command('close')
    .description('Close a month and lock its journal entries')
    .requiredOption('--company <code>')
    .requiredOption('--month <YYYY-MM>')
    .option(
      '--require-bank-recon',
      'Require a clean bank reconciliation before closing',
    )
    .option(
      '--allow-unreconciled',
      'Override bank reconciliation (audited)',
    )
    .option(
      '--bank-account <code>',
      'Bank account to check (repeatable)',
      collect,
      [],
    )
    .option('--json', 'Output JSON')
    .action(
      (
        options: CompanyOptions & {
          month: string;
          requireBankRecon?: boolean;
          allowUnreconciled?: boolean;
          bankAccount?: string[];
          json?: boolean;
        },
      ) => {
        withCompany(paths, options.company, ({ db }) => {
          const row = closeMonth(db, {
            yearMonth: options.month,
            requireBankRecon: options.requireBankRecon === true,
            allowUnreconciled: options.allowUnreconciled === true,
            bankAccounts: options.bankAccount?.length
              ? options.bankAccount
              : undefined,
          });
          if (options.json) {
            console.log(JSON.stringify(row, null, 2));
            return;
          }
          console.log(
            `${row.year_month}: ${row.status}${row.closed_at ? ` at ${row.closed_at}` : ''}`,
          );
        });
      },
    );

  month
    .command('check')
    .description('Check whether a month is ready to close')
    .requiredOption('--company <code>')
    .requiredOption('--month <YYYY-MM>')
    .option(
      '--bank-account <code>',
      'Bank account to check (repeatable)',
      collect,
      [],
    )
    .option('--json', 'Output JSON')
    .action(
      (
        options: CompanyOptions & {
          month: string;
          bankAccount?: string[];
          json?: boolean;
        },
      ) => {
        withCompany(paths, options.company, ({ db }) => {
          const check = checkMonth(db, {
            yearMonth: options.month,
            bankAccounts: options.bankAccount?.length
              ? options.bankAccount
              : undefined,
          });
          if (options.json) {
            console.log(JSON.stringify(check, null, 2));
            return;
          }
          console.log(`Month ${check.yearMonth}`);
          console.log(
            `Ledger balanced: ${check.ledgerBalanced ? 'YES' : `NO (${check.ledgerError ?? 'unknown'})`}`,
          );
          console.log(`Draft entries: ${check.draftEntries}`);
          for (const bank of check.banks) {
            console.log(
              `Bank ${bank.accountCode}: ledger ${formatCents(bank.ledgerMovementCents)} / statement ${formatCents(bank.statementMovementCents)} / difference ${formatCents(bank.differenceCents)} / unmatched ${bank.unmatchedCount}`,
            );
          }
          console.log(`Ready: ${check.ready ? 'YES' : 'NO'}`);
        });
      },
    );

  month
    .command('list')
    .description('List month-end closings')
    .requiredOption('--company <code>')
    .option('--json', 'Output JSON')
    .action(
      (options: CompanyOptions & { json?: boolean }) => {
        withCompany(paths, options.company, ({ db }) => {
          const rows = listMonthClosings(db);
          if (options.json) {
            console.log(
              JSON.stringify({ closings: rows }, null, 2),
            );
            return;
          }
          console.table(rows);
        });
      },
    );

  const year = group(program, 'year', 'Fiscal year closing');

  year
    .command('close')
    .description('Close a fiscal year and roll P&L into retained earnings')
    .requiredOption('--company <code>')
    .requiredOption('--year <year>')
    .option('--json', 'Output JSON')
    .action(
      (options: CompanyOptions & { year: string; json?: boolean }) => {
        withCompany(paths, options.company, ({ db, company }) => {
          const yearNumber = Number(options.year);
          if (!Number.isInteger(yearNumber)) {
            throw new Error(`Invalid fiscal year: ${options.year}`);
          }
          const detail = closeFiscalYear(db, {
            year: yearNumber,
            fiscalYearStartMonth: company.fiscal_year_start_month,
          });
          if (options.json) {
            console.log(JSON.stringify(detail, null, 2));
            return;
          }
          console.log(
            `Fiscal year ${detail.closing.fiscal_year}: ${detail.closing.status}`,
          );
        console.log(
          `Range: ${detail.closing.start_date} to ${detail.closing.end_date}`,
        );
        console.log(
          `Net income: ${formatCents(detail.closing.net_income_cents)}`,
        );
        console.log(
          detail.journal
            ? `Closing journal: ${detail.journal.entry_no}`
            : 'Closing journal: none (no P&L activity)',
        );
      });
    });

  year
    .command('list')
    .description('List fiscal year closings')
    .requiredOption('--company <code>')
    .option('--json', 'Output JSON')
    .action(
      (options: CompanyOptions & { json?: boolean }) => {
      withCompany(paths, options.company, ({ db }) => {
        const rows = listFiscalYearClosings(db);
        if (options.json) {
          console.log(JSON.stringify({ closings: rows }, null, 2));
          return;
        }
        console.table(
          rows.map((row) => ({
            year: row.fiscal_year,
            start: row.start_date,
            end: row.end_date,
            netIncome: formatCents(row.net_income_cents),
            status: row.status,
            closedAt: row.closed_at,
          })),
        );
      });
    });

  year
    .command('show')
    .description('Show a fiscal year closing')
    .requiredOption('--company <code>')
    .requiredOption('--year <year>')
    .option('--json', 'Output JSON')
    .action(
      (options: CompanyOptions & {
        year: string;
        json?: boolean;
      }) => {
      withCompany(paths, options.company, ({ db }) => {
        const detail = getFiscalYearClosingDetail(
          db,
          Number(options.year),
        );
        if (!detail) {
          throw new Error(`Fiscal year ${options.year} is not closed.`);
        }
        if (options.json) {
          console.log(JSON.stringify(detail, null, 2));
          return;
        }
        console.log(
          `Fiscal year ${detail.closing.fiscal_year}: ${detail.closing.status}`,
        );
        console.log(
          `Range: ${detail.closing.start_date} to ${detail.closing.end_date}`,
        );
        console.log(
          `Net income: ${formatCents(detail.closing.net_income_cents)}`,
        );
        console.log(`Closed at: ${detail.closing.closed_at}`);
        if (detail.journal) {
          console.log(`Closing journal: ${detail.journal.entry_no}`);
          console.table(
            detail.journal.lines.map((line) => ({
              account: line.account_code,
              name: line.account_name,
              debit: formatCents(line.debit_cents),
              credit: formatCents(line.credit_cents),
            })),
          );
        } else {
          console.log('Closing journal: none (no P&L activity)');
        }
      });
    });

  const report = group(program, 'report');

  report
    .command('pnl')
    .description('Profit and loss for a date range (with optional comparison)')
    .requiredOption('--company <code>')
    .requiredOption('--from <YYYY-MM-DD>')
    .requiredOption('--to <YYYY-MM-DD>')
    .option('--compare-from <YYYY-MM-DD>')
    .option('--compare-to <YYYY-MM-DD>')
    .option('--json', 'Output JSON')
    .action(
      (
        options: CompanyOptions & {
          from: string;
          to: string;
          compareFrom?: string;
          compareTo?: string;
          json?: boolean;
        },
      ) => {
        withCompany(paths, options.company, ({ db }) => {
          if (
            Boolean(options.compareFrom) !==
            Boolean(options.compareTo)
          ) {
            throw new Error(
              'Provide both --compare-from and --compare-to.',
            );
          }
          if (options.compareFrom && options.compareTo) {
            const comparison = compareProfitAndLoss(db, {
              current: {
                from: options.from,
                to: options.to,
              },
              previous: {
                from: options.compareFrom,
                to: options.compareTo,
              },
            });
            if (options.json) {
              console.log(JSON.stringify(comparison, null, 2));
              return;
            }
            console.log(
              `Current: ${options.from} to ${options.to}   Previous: ${options.compareFrom} to ${options.compareTo}`,
            );
            printComparisonRows('Income', comparison.income);
            printComparisonRows('Expenses', comparison.expenses);
            const currentNet = comparison.current.netProfitCents;
            const previousNet = comparison.previous.netProfitCents;
            console.log(
              `Net profit current ${formatCents(currentNet)}  previous ${formatCents(previousNet)}  variance ${formatCents(currentNet - previousNet)}`,
            );
            return;
          }

          const result = profitAndLoss(db, {
            from: options.from,
            to: options.to,
          });
          if (options.json) {
            console.log(JSON.stringify(result, null, 2));
            return;
          }
          console.log('Income');
          console.table(
            result.income.map((row) => ({
              account: row.account_code,
              name: row.account_name,
              amount: formatCents(row.amount_cents),
            })),
          );
          console.log('Expenses');
          console.table(
            result.expenses.map((row) => ({
              account: row.account_code,
              name: row.account_name,
              amount: formatCents(row.amount_cents),
            })),
          );
          console.log(
            `Total income ${formatCents(result.totalIncomeCents)}  Total expenses ${formatCents(result.totalExpenseCents)}  Net profit ${formatCents(result.netProfitCents)}`,
          );
        });
      },
    );

  report
    .command('balance-sheet')
    .description('Balance sheet as of a date (with optional comparison)')
    .requiredOption('--company <code>')
    .requiredOption('--as-of <YYYY-MM-DD>')
    .option('--compare-as-of <YYYY-MM-DD>')
    .option('--json', 'Output JSON')
    .action(
      (options: CompanyOptions & {
        asOf: string;
        compareAsOf?: string;
        json?: boolean;
      }) => {
        withCompany(paths, options.company, ({ db }) => {
          if (options.compareAsOf) {
            const comparison = compareBalanceSheet(db, {
              asOf: options.asOf,
              compareAsOf: options.compareAsOf,
            });
            if (options.json) {
              console.log(JSON.stringify(comparison, null, 2));
              return;
            }
            console.log(
              `Current: ${options.asOf}   Previous: ${options.compareAsOf}`,
            );
            printComparisonRows('Assets', comparison.assets);
            printComparisonRows(
              'Liabilities',
              comparison.liabilities,
            );
            printComparisonRows('Equity', comparison.equity);
            console.log(
              `Assets current ${formatCents(comparison.current.assets.totalCents)}  previous ${formatCents(comparison.previous.assets.totalCents)}  variance ${formatCents(comparison.current.assets.totalCents - comparison.previous.assets.totalCents)}`,
            );
            console.log(
              `Liabilities current ${formatCents(comparison.current.liabilities.totalCents)}  previous ${formatCents(comparison.previous.liabilities.totalCents)}  variance ${formatCents(comparison.current.liabilities.totalCents - comparison.previous.liabilities.totalCents)}`,
            );
            console.log(
              `Equity current ${formatCents(comparison.current.equity.totalCents)}  previous ${formatCents(comparison.previous.equity.totalCents)}  variance ${formatCents(comparison.current.equity.totalCents - comparison.previous.equity.totalCents)}`,
            );
            console.log(
              `Balanced current: ${comparison.current.balanced ? 'YES' : 'NO'}  previous: ${comparison.previous.balanced ? 'YES' : 'NO'}`,
            );
            return;
          }

          const result = balanceSheet(db, options.asOf);
          if (options.json) {
            console.log(JSON.stringify(result, null, 2));
            return;
          }
          for (const [label, section] of [
            ['Assets', result.assets],
            ['Liabilities', result.liabilities],
            ['Equity', result.equity],
          ] as const) {
            console.log(label);
            console.table(
              section.rows.map((row) => ({
                account: row.account_code,
                name: row.account_name,
                amount: formatCents(row.amount_cents),
              })),
            );
            console.log(
              `${label} total: ${formatCents(section.totalCents)}`,
            );
          }
          console.log(
            `Assets ${formatCents(result.assets.totalCents)} = Liabilities ${formatCents(result.liabilities.totalCents)} + Equity ${formatCents(result.equity.totalCents)} → ${result.balanced ? 'BALANCED' : 'OUT OF BALANCE'}`,
          );
        });
      },
    );

  const audit = group(program, 'audit', 'Audit log');

  audit
    .command('list')
    .description('List audit log entries')
    .requiredOption('--company <code>')
    .option('--from <YYYY-MM-DD>')
    .option('--to <YYYY-MM-DD>')
    .option('--action <prefix>')
    .option('--entity-type <type>')
    .option('--entity-id <id>')
    .option('--limit <n>', 'default 500, max 5000')
    .option('--json', 'Output JSON')
    .action(
      (
        options: CompanyOptions & {
          from?: string;
          to?: string;
          action?: string;
          entityType?: string;
          entityId?: string;
          limit?: string;
          json?: boolean;
        },
      ) => {
        withCompany(paths, options.company, ({ db }) => {
          const rows = listAuditLog(db, {
            from: options.from,
            to: options.to,
            action: options.action,
            entityType: options.entityType,
            entityId: options.entityId,
            limit:
              options.limit !== undefined
                ? Number(options.limit)
                : undefined,
          });
          if (options.json) {
            console.log(JSON.stringify(rows, null, 2));
            return;
          }
          console.table(
            rows.map((row) => ({
              created_at: row.created_at,
              action: row.action,
              entity_type: row.entity_type ?? '-',
              entity_id: row.entity_id ?? '-',
              actor: row.actor_user_id ?? '-',
            })),
          );
        });
      },
    );

  audit
    .command('export')
    .description('Export audit log to CSV')
    .requiredOption('--company <code>')
    .requiredOption('--from <YYYY-MM-DD>')
    .requiredOption('--to <YYYY-MM-DD>')
    .option('--action <prefix>')
    .option('--entity-type <type>')
    .option('--entity-id <id>')
    .option('--out <path>')
    .action(
      (
        options: CompanyOptions & {
          from: string;
          to: string;
          action?: string;
          entityType?: string;
          entityId?: string;
          out?: string;
        },
      ) => {
        withCompany(paths, options.company, ({ db }) => {
          const rows = listAuditLog(db, {
            from: options.from,
            to: options.to,
            action: options.action,
            entityType: options.entityType,
            entityId: options.entityId,
            limit: 5000,
          });
          const csv = auditLogToCsv(rows);
          if (options.out) {
            fs.writeFileSync(options.out, csv, 'utf8');
            console.log(
              `Audit CSV: ${options.out} (${rows.length} rows)`,
            );
          } else {
            process.stdout.write(csv);
          }
        });
      },
    );

  const bank = group(program, 'bank', 'Bank statement import');

  bank
    .command('import')
    .description('Import a bank statement CSV')
    .requiredOption('--company <code>')
    .requiredOption('--file <path>')
    .option('--account <account-code>', 'default 1010')
    .option('--adapter <name>', 'standard | hsbc | hang-seng')
    .option('--mapping <path>', 'Custom bank CSV mapping JSON')
    .option('--json', 'Output JSON')
    .action(
      (
        options: CompanyOptions & {
          file: string;
          account?: string;
          adapter?: string;
          mapping?: string;
          json?: boolean;
        },
      ) => {
        withCompany(paths, options.company, ({ db }) => {
          const result = importBankStatement(db, {
            accountCode: options.account,
            filePath: options.file,
            adapter: options.adapter,
            mappingPath: options.mapping,
          });
          if (options.json) {
            console.log(JSON.stringify(result, null, 2));
            return;
          }
          console.log(
            `Adapter: ${result.adapter}  Imported ${result.imported}, skipped ${result.skipped}, errors ${result.errors.length}`,
          );
          for (const error of result.errors) {
            console.log(`  - ${error}`);
          }
        });
      },
    );

  bank
    .command('adapters')
    .description('List built-in bank CSV adapters')
    .option('--json', 'Output JSON')
    .action((options: { json?: boolean }) => {
      const adapters = listBankAdapters();
      if (options.json) {
        console.log(JSON.stringify({ adapters }, null, 2));
        return;
      }
      console.table(
        adapters.map((adapter) => ({
          name: adapter.name,
          label: adapter.label,
          date: adapter.mapping.date.join(', '),
          description: adapter.mapping.description.join(', '),
          amount: adapter.mapping.amount?.join(', ') ?? '',
          debit: adapter.mapping.debit?.join(', ') ?? '',
          credit: adapter.mapping.credit?.join(', ') ?? '',
          reference: adapter.mapping.reference?.join(', ') ?? '',
        })),
      );
    });

  bank
    .command('list')
    .description('List imported bank transactions')
    .requiredOption('--company <code>')
    .option('--account <account-code>')
    .option('--month <YYYY-MM>')
    .option('--status <unmatched|matched|ignored>')
    .option('--json', 'Output JSON')
    .action(
      (
        options: CompanyOptions & {
          account?: string;
          month?: string;
          status?: string;
          json?: boolean;
        },
      ) => {
        withCompany(paths, options.company, ({ db }) => {
          const status =
            options.status === 'unmatched' ||
            options.status === 'matched' ||
            options.status === 'ignored'
              ? options.status
              : undefined;
          const rows = listBankTransactions(db, {
            accountCode: options.account,
            month: options.month,
            status,
          });
          if (options.json) {
            console.log(
              JSON.stringify({ transactions: rows }, null, 2),
            );
            return;
          }
          console.table(
            rows.map((row) => ({
              date: row.txn_date,
              account: row.account_code,
              description: row.description,
              amount: formatCents(row.amount_cents),
              status: row.status,
              entry: row.matched_entry_id ?? '-',
              reference: row.reference ?? '-',
            })),
          );
        });
      },
    );

  bank
    .command('auto-match')
    .description('Auto-match bank transactions to journal entries')
    .requiredOption('--company <code>')
    .option('--account <account-code>')
    .option('--month <YYYY-MM>')
    .option('--tolerance-days <n>', 'Date tolerance in days', '0')
    .option(
      '--amount-tolerance <amount>',
      'Amount tolerance in HKD',
      '0',
    )
    .option('--no-reference', 'Do not use reference / document numbers')
    .option('--dry-run', 'Show matches without writing them')
    .action(
      (
        options: CompanyOptions & {
          account?: string;
          month?: string;
          toleranceDays?: string;
          amountTolerance?: string;
          reference?: boolean;
          dryRun?: boolean;
        },
      ) => {
        withCompany(paths, options.company, ({ db }) => {
          const result = autoMatchBankTransactions(db, {
            accountCode: options.account,
            month: options.month,
            toleranceDays:
              options.toleranceDays !== undefined
                ? Number(options.toleranceDays)
                : 0,
            amountToleranceCents:
              options.amountTolerance !== undefined
                ? parseHKDToCents(options.amountTolerance)
                : 0,
            matchByReference: options.reference !== false,
            dryRun: options.dryRun === true,
          });
          console.log(
            `Matched ${result.matched}, unmatched ${result.unmatched}${result.dryRun ? ' (dry run)' : ''}`,
          );
          for (const match of result.matches) {
            console.log(
              `  ${match.txnDate} ${match.description} → ${match.entryNo} (${match.matchedBy})`,
            );
          }
        });
      },
    );

  bank
    .command('match')
    .description('Manually match a bank transaction to a journal entry')
    .requiredOption('--company <code>')
    .requiredOption('--txn <transaction-id>')
    .requiredOption('--entry <entry-id>')
    .option('--json', 'Output JSON')
    .action(
      (
        options: CompanyOptions & {
          txn: string;
          entry: string;
          json?: boolean;
        },
      ) => {
        withCompany(paths, options.company, ({ db }) => {
          const result = matchBankTransaction(db, {
            transactionId: options.txn,
            entryId: options.entry,
          });
          if (options.json) {
            console.log(
              JSON.stringify(
                result ?? {
                  matched: true,
                  transactionId: options.txn,
                  entryId: options.entry,
                },
                null,
                2,
              ),
            );
            return;
          }
          console.log('Matched.');
        });
      },
    );

  bank
    .command('export')
    .description('Export bank transactions to CSV for reconciliation')
    .requiredOption('--company <code>')
    .requiredOption('--month <YYYY-MM>')
    .option('--account <account-code>')
    .option('--out <path>')
    .action(
      (
        options: CompanyOptions & {
          month: string;
          account?: string;
          out?: string;
        },
      ) => {
        withCompany(paths, options.company, ({ db }) => {
          const rows = listBankTransactions(db, {
            accountCode: options.account,
            month: options.month,
          });
          const outPath =
            options.out ??
            path.join(
              paths.root,
              'companies',
              options.company,
              'exports',
              'bank',
              `bank-${options.month}.csv`,
            );
          fs.mkdirSync(path.dirname(outPath), {
            recursive: true,
          });
          const lines = [
            'date,account,description,amount,reference,status,matched_entry_id',
            ...rows.map((row) =>
              [
                row.txn_date,
                row.account_code,
                row.description,
                (row.amount_cents / 100).toFixed(2),
                row.reference,
                row.status,
                row.matched_entry_id,
              ]
                .map(csvEscape)
                .join(','),
            ),
          ];
          fs.writeFileSync(outPath, `${lines.join('\n')}\n`, 'utf8');
          console.log(`Bank CSV: ${outPath}`);
          console.log(`Rows: ${rows.length}`);
        });
      },
    );

  bank
    .command('reconciliation')
    .description('Bank reconciliation for a month')
    .requiredOption('--company <code>')
    .requiredOption('--month <YYYY-MM>')
    .option('--account <account-code>')
    .option('--json', 'Output JSON')
    .action(
      (
        options: CompanyOptions & {
          month: string;
          account?: string;
          json?: boolean;
        },
      ) => {
        withCompany(paths, options.company, ({ db }) => {
          const result = reconcileBank(db, {
            accountCode: options.account,
            month: options.month,
          });
          if (options.json) {
            console.log(JSON.stringify(result, null, 2));
            return;
          }
          console.log(`Account: ${result.accountCode}`);
          console.log(`Month: ${result.month}`);
          console.log(`Ledger movement:    ${formatCents(result.ledgerMovementCents)}`);
          console.log(`Statement movement: ${formatCents(result.statementMovementCents)}`);
          console.log(`Difference:         ${formatCents(result.differenceCents)}`);
          console.log(`Unmatched bank txns: ${result.unmatchedCount}`);
        });
      },
    );
}
