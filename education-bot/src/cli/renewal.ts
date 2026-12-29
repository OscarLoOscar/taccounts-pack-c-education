import { Command } from 'commander';
import { paths } from '../config.ts';
import { openDatabase } from '../db/connection.ts';
import { listCompanies } from '../repositories/platform-repo.ts';
import { withCompany } from '../services/company-context.ts';
import {
  createRenewal,
  dueRenewals,
  listRenewals,
  markRenewalReminded,
  setRenewalStatus,
  type RenewalRow,
} from '../services/renewals.ts';

type RenewalOptions = {
  company: string;
  status: string;
  json?: boolean;
};

type AddOptions = {
  company: string;
  type: string;
  expiry: string;
  reference?: string;
  name?: string;
  remindDays: string;
  groupJid?: string;
  account?: string;
  json?: boolean;
};

type IdOptions = {
  company: string;
  id: string;
  json?: boolean;
};

type DueOptions = {
  company?: string;
  all?: boolean;
  asOf?: string;
  includeOverdue?: boolean;
  json?: boolean;
};

function renewalToJson(row: RenewalRow): Record<string, unknown> {
  return {
    id: row.id,
    documentType: row.document_type,
    reference: row.reference_no,
    name: row.entity_name,
    expiryDate: row.expiry_date,
    remindDays: row.remind_days,
    status: row.status,
    targetGroupJid: row.target_group_jid,
    accountId: row.account_id,
    lastRemindedFor: row.last_reminded_for,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function registerRenewal(program: Command): void {
  const renewal = program
    .command('renewal')
    .description('Document renewal dates (BR, NAR1, etc.)');

  renewal
    .command('list')
    .description('List renewal records for a company')
    .requiredOption('--company <code>')
    .option(
      '--status <status>',
      'active, done, cancelled, or all',
      'active',
    )
    .option('--json', 'Output JSON')
    .action((options: RenewalOptions) => {
      withCompany(paths, options.company, ({ db }) => {
        const rows = listRenewals(db, {
          status: options.status,
        });
        if (options.json) {
          console.log(
            JSON.stringify(
              { renewals: rows.map(renewalToJson) },
              null,
              2,
            ),
          );
          return;
        }
        if (!rows.length) {
          console.log('No renewals.');
          return;
        }
        for (const row of rows) {
          console.log(
            `${row.id}\t${row.expiry_date}\t${row.document_type}\t${row.entity_name ?? '-'}\t${row.status}`,
          );
        }
      });
    });

  renewal
    .command('add')
    .description('Add a renewal date manually')
    .requiredOption('--company <code>')
    .requiredOption('--expiry <YYYY-MM-DD>')
    .option('--type <type>', 'Document type', 'br')
    .option('--reference <reference>', 'Document/reference number')
    .option('--name <name>', 'Company or entity name')
    .option(
      '--remind-days <days>',
      'Comma-separated days before expiry',
      '30,14,7',
    )
    .option('--group-jid <jid>', 'WhatsApp group for reminders')
    .option('--account <id>', 'WhatsApp bridge account id')
    .option('--json', 'Output JSON')
    .action((options: AddOptions) => {
      withCompany(paths, options.company, ({ db }) => {
        const result = createRenewal(db, {
          documentType: options.type,
          referenceNo: options.reference ?? null,
          entityName: options.name ?? null,
          expiryDate: options.expiry,
          remindDays: options.remindDays
            .split(',')
            .map((value) => Number(value.trim()))
            .filter((value) => Number.isInteger(value)),
          targetGroupJid: options.groupJid ?? null,
          accountId: options.account ?? null,
        });
        if (options.json) {
          console.log(
            JSON.stringify(
              {
                created: result.created,
                renewal: renewalToJson(result.renewal),
              },
              null,
              2,
            ),
          );
          return;
        }
        console.log(
          `${result.created ? 'Created' : 'Exists'}: ${result.renewal.id} ${result.renewal.expiry_date}`,
        );
      });
    });

  renewal
    .command('done')
    .description('Mark a renewal as renewed/done')
    .requiredOption('--company <code>')
    .requiredOption('--id <id>')
    .option('--json', 'Output JSON')
    .action((options: IdOptions) => {
      withCompany(paths, options.company, ({ db }) => {
        const row = setRenewalStatus(db, options.id, 'done');
        if (options.json) {
          console.log(JSON.stringify({ renewal: renewalToJson(row) }));
          return;
        }
        console.log(`Done: ${row.id} ${row.entity_name ?? ''}`);
      });
    });

  renewal
    .command('cancel')
    .description('Cancel a renewal and its reminders')
    .requiredOption('--company <code>')
    .requiredOption('--id <id>')
    .option('--json', 'Output JSON')
    .action((options: IdOptions) => {
      withCompany(paths, options.company, ({ db }) => {
        const row = setRenewalStatus(db, options.id, 'cancelled');
        if (options.json) {
          console.log(JSON.stringify({ renewal: renewalToJson(row) }));
          return;
        }
        console.log(`Cancelled: ${row.id} ${row.entity_name ?? ''}`);
      });
    });

  renewal
    .command('due')
    .description(
      'List renewals with a reached reminder checkpoint',
    )
    .option('--company <code>')
    .option('--all', 'Check every company')
    .option('--as-of <YYYY-MM-DD>')
    .option('--include-overdue', 'Include renewals already past expiry')
    .option('--json', 'Output JSON')
    .action((options: DueOptions) => {
      const query = {
        asOf: options.asOf,
        includeOverdue: options.includeOverdue === true,
      };
      const output: Array<Record<string, unknown>> = [];
      if (options.all) {
        const platformDb = openDatabase(paths.platformDb);
        let codes: string[] = [];
        try {
          codes = listCompanies(platformDb).map(
            (company) => company.code,
          );
        } finally {
          platformDb.close();
        }
        for (const code of codes) {
          withCompany(paths, code, ({ db }) => {
            for (const item of dueRenewals(db, query)) {
              output.push({
                company: code,
                daysUntil: item.daysUntil,
                checkpoint: item.checkpoint,
                pendingCheckpoints: item.pendingCheckpoints,
                renewal: renewalToJson(item.renewal),
              });
            }
          });
        }
      } else {
        if (!options.company) {
          throw new Error('Use --company <code> or --all.');
        }
        withCompany(paths, options.company, ({ db }) => {
          for (const item of dueRenewals(db, query)) {
            output.push({
              company: options.company,
              daysUntil: item.daysUntil,
              checkpoint: item.checkpoint,
              pendingCheckpoints: item.pendingCheckpoints,
              renewal: renewalToJson(item.renewal),
            });
          }
        });
      }
      if (options.json) {
        console.log(JSON.stringify({ due: output }, null, 2));
        return;
      }
      if (!output.length) {
        console.log('No renewals due.');
        return;
      }
      for (const item of output) {
        const record = item.renewal as Record<string, unknown>;
        console.log(
          `${record.expiryDate}\t${record.documentType}\t${record.name ?? '-'}\t剩 ${item.daysUntil} 日`,
        );
      }
    });

  renewal
    .command('mark')
    .description('Mark reminder checkpoints as sent')
    .requiredOption('--company <code>')
    .requiredOption('--id <id>')
    .requiredOption('--checkpoint <days>')
    .option('--json', 'Output JSON')
    .action(
      (options: {
        company: string;
        id: string;
        checkpoint: string;
        json?: boolean;
      }) => {
        withCompany(paths, options.company, ({ db }) => {
          const checkpoints = options.checkpoint
            .split(',')
            .map((value) => Number(value.trim()))
            .filter((value) => Number.isInteger(value));
          const row = markRenewalReminded(
            db,
            options.id,
            checkpoints,
          );
          if (options.json) {
            console.log(
              JSON.stringify({ renewal: renewalToJson(row) }),
            );
            return;
          }
          console.log(
            `Marked: ${row.id} [${row.last_reminded_for}]`,
          );
        });
      },
    );
}
