import type { Command } from 'commander';
import { paths } from '../config.ts';
import { withCompanyAsync } from '../services/company-context.ts';
import {
  REPORT_PDF_META,
  REPORT_PDF_TYPES,
  renderReportPdf,
  type ReportPdfType,
} from '../pdf/reports.ts';
import { closePdfRenderer } from '../pdf/render.ts';

type CompanyOptions = { company: string };

export function registerReportPdf(program: Command): void {
  const existing = program.commands.find(
    (command) => command.name() === 'report',
  );
  const report = existing ?? program.command('report').description('Reports');

  report
    .command('pdf')
    .description(
      `Generate a T0 business-insight report PDF (${REPORT_PDF_TYPES.join(' | ')})`,
    )
    .requiredOption('--company <code>')
    .requiredOption('--type <type>')
    .option('--period <YYYY-MM>', 'report month (default current month)')
    .option('--out <path>', 'Optional output PDF path')
    .option('--json', 'Output JSON')
    .action(
      async (
        options: CompanyOptions & {
          type: string;
          period?: string;
          out?: string;
          json?: boolean;
        },
      ) => {
        if (!(REPORT_PDF_TYPES as readonly string[]).includes(options.type)) {
          throw new Error(
            `Unsupported report type: ${options.type}. Available: ${REPORT_PDF_TYPES.join(', ')}`,
          );
        }
        const type = options.type as ReportPdfType;
        try {
          await withCompanyAsync(
            paths,
            options.company,
            async ({ db, company }) => {
              const artifact = await renderReportPdf(
                { root: paths.root, db, company },
                { type, period: options.period },
                options.out,
              );
              if (options.json) {
                console.log(JSON.stringify(artifact, null, 2));
                return;
              }
              const meta = REPORT_PDF_META[type];
              console.log(`${meta.title} (${meta.ecst})  ${artifact.period}`);
              console.log(`Report PDF: ${artifact.pdfPath}`);
              console.log(`HTML:       ${artifact.htmlPath}`);
              console.log(`JSON:       ${artifact.jsonPath}`);
              console.log(`SHA-256:    ${artifact.sha256}`);
            },
          );
        } finally {
          await closePdfRenderer();
        }
      },
    );
}
