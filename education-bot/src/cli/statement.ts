import type { Command } from 'commander';
import { paths } from '../config.ts';
import { formatCents } from '../lib/money.ts';
import { withCompanyAsync } from '../services/company-context.ts';
import { renderStatementPdf } from '../pdf/statements.ts';
import { closePdfRenderer } from '../pdf/render.ts';

type CompanyOptions = { company: string };

export function registerStatement(program: Command): void {
  const statement = program
    .command('statement')
    .description('Customer month-end statements (月結對帳單)');

  statement
    .command('pdf')
    .description('Generate a month-end customer statement PDF')
    .requiredOption('--company <code>')
    .requiredOption(
      '--party <party-no-or-name-or-quote>',
      'party number (e.g. 001), party name, or quote number',
    )
    .requiredOption('--month <YYYY-MM>')
    .option('--out <path>', 'Optional output PDF path')
    .option('--json', 'Output JSON')
    .action(
      async (
        options: CompanyOptions & {
          party: string;
          month: string;
          out?: string;
          json?: boolean;
        },
      ) => {
        try {
          await withCompanyAsync(
            paths,
            options.company,
            async ({ db, company }) => {
              const artifact = await renderStatementPdf(
                { root: paths.root, db, company },
                { partyRef: options.party, month: options.month },
                options.out,
              );
              if (options.json) {
                console.log(JSON.stringify(artifact, null, 2));
                return;
              }
              const statement = artifact.statement;
              console.log(
                `Statement ${options.month}: ${statement.party.name} (${statement.party.party_no ?? '-'})`,
              );
              console.log(
                `Opening ${formatCents(statement.openingBalanceCents)}  Invoiced ${formatCents(statement.totalInvoicedCents)}  Received ${formatCents(statement.totalReceivedCents)}  Closing ${formatCents(statement.closingBalanceCents)}`,
              );
              console.log(`Statement PDF: ${artifact.pdfPath}`);
              console.log(`HTML:          ${artifact.htmlPath}`);
              console.log(`JSON:          ${artifact.jsonPath}`);
              console.log(`SHA-256:       ${artifact.sha256}`);
            },
          );
        } finally {
          await closePdfRenderer();
        }
      },
    );
}
