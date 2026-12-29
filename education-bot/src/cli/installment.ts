import type { Command } from 'commander';
import { paths } from '../config.ts';
import { formatCents, parseHKDToCents } from '../lib/money.ts';
import { withCompany } from '../services/company-context.ts';
import {
  getInstallmentPlan,
  setInstallmentPlan,
  type InstallmentPlan,
} from '../services/installments.ts';

function collect(value: string, previous: string[] = []): string[] {
  return [...previous, value];
}

type CompanyOptions = { company: string };

function printPlan(plan: InstallmentPlan): void {
  console.log(
    `Quote ${plan.quoteNumber} 分期付款：${plan.count} 期  合計 ${formatCents(plan.totalCents)}  （首期 ${plan.firstDueDate ?? '-'}，每 ${plan.intervalMonths} 個月一期）`,
  );
  console.table(
    plan.items.map((item) => ({
      seq: item.seq,
      dueDate: item.dueDate,
      amount: formatCents(item.amountCents),
    })),
  );
}

export function registerInstallment(program: Command): void {
  const installment = program
    .command('installment')
    .description('Quote installment plans (分期付款設定)');

  installment
    .command('set')
    .description('Set an installment plan on a quotation')
    .requiredOption('--company <code>')
    .requiredOption('--quote <quote-number>')
    .requiredOption('--count <n>', 'number of installments (1-120)')
    .option('--first-date <YYYY-MM-DD>', 'first due date (default quote issue date)')
    .option('--interval-months <n>', 'months between installments (default 1)')
    .option(
      '--amount <hkd>',
      'explicit installment amount in HKD (repeatable; must total quote total)',
      collect,
      [],
    )
    .option('--json', 'Output JSON')
    .action(
      (
        options: CompanyOptions & {
          quote: string;
          count: string;
          firstDate?: string;
          intervalMonths?: string;
          amount: string[];
          json?: boolean;
        },
      ) => {
        const count = Number(options.count);
        if (!Number.isInteger(count)) {
          throw new Error('--count must be an integer.');
        }
        const intervalMonths =
          options.intervalMonths !== undefined
            ? Number(options.intervalMonths)
            : undefined;
        if (
          intervalMonths !== undefined &&
          !Number.isInteger(intervalMonths)
        ) {
          throw new Error('--interval-months must be an integer.');
        }
        const amountsCents = options.amount.length
          ? options.amount.map((value) => parseHKDToCents(value))
          : undefined;

        withCompany(paths, options.company, ({ db }) => {
          const plan = setInstallmentPlan(db, {
            quoteNumber: options.quote,
            count,
            firstDueDate: options.firstDate ?? null,
            intervalMonths,
            amountsCents,
          });
          if (options.json) {
            console.log(JSON.stringify({ plan }, null, 2));
            return;
          }
          printPlan(plan);
        });
      },
    );

  installment
    .command('show')
    .description('Show the installment plan of a quotation')
    .requiredOption('--company <code>')
    .requiredOption('--quote <quote-number>')
    .option('--json', 'Output JSON')
    .action(
      (options: CompanyOptions & { quote: string; json?: boolean }) => {
        withCompany(paths, options.company, ({ db }) => {
          const plan = getInstallmentPlan(db, options.quote);
          if (options.json) {
            console.log(JSON.stringify({ plan }, null, 2));
            return;
          }
          if (!plan) {
            console.log(`Quote ${options.quote} has no installment plan.`);
            return;
          }
          printPlan(plan);
        });
      },
    );
}
