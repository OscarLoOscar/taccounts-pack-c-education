import type { Command } from 'commander';
import { paths } from '../config.ts';
import { openDatabase } from '../db/connection.ts';
import { runMigrations } from '../db/migrate.ts';
import {
  getCompanyByCode,
} from '../repositories/platform-repo.ts';
import {
  getTenantStatus,
  listTenantStatuses,
  type TenantStatus,
} from '../services/tenant-status.ts';

type TenantOptions = {
  company?: string;
  json?: boolean;
};

function withPlatform<T>(
  fn: (platformDb: ReturnType<typeof openDatabase>) => T,
): T {
  const platformDb = openDatabase(paths.platformDb);
  try {
    runMigrations(platformDb, 'platform');
    return fn(platformDb);
  } finally {
    platformDb.close();
  }
}

function formatStatus(status: TenantStatus): string {
  const lines = [
    `Tenant: ${status.company.code} (${status.company.companyNo ?? '-'}) — ${status.company.legalName}`,
    `Ready: ${status.ready ? 'yes' : 'no'}`,
    `Group: ${status.group.groupJid ?? 'not bound'} / onboarding ${
      status.group.onboardingCompleted ? 'complete' : 'pending'
    }`,
    `Dropbox: ${status.dropbox.connected ? status.dropbox.rootPath : 'not connected'}`,
    `Backup: ${
      status.backup.ageHours === null
        ? 'missing'
        : `${status.backup.ageHours}h ago`
    }`,
    `Data: parties=${status.data.parties} quotes=${status.data.quotations} invoices=${status.data.invoices} pendingUploads=${status.data.pendingUploads}`,
    '',
    'Checks:',
    ...status.checks.map(
      (check) =>
        `${check.ok ? '✅' : check.required ? '❌' : '⚠️'} ${check.label}: ${check.detail}`,
    ),
  ];
  if (status.nextSteps.length) {
    lines.push('', 'Next:');
    lines.push(...status.nextSteps.map((step) => `- ${step}`));
  }
  return lines.join('\n');
}

export function registerTenant(program: Command): void {
  const tenant = program
    .command('tenant')
    .description('Multi-tenant onboarding and readiness');

  tenant
    .command('list')
    .description('List tenants and readiness')
    .option('--json', 'Output JSON')
    .action((options: TenantOptions) => {
      withPlatform((platformDb) => {
        const rows = listTenantStatuses(paths, platformDb);
        if (options.json) {
          console.log(JSON.stringify(rows, null, 2));
          return;
        }
        for (const row of rows) {
          console.log(
            `${row.ready ? '✅' : '❌'} ${row.company.code} (${row.company.companyNo ?? '-'}) ${row.company.legalName}`,
          );
        }
      });
    });

  tenant
    .command('status')
    .description('Show tenant onboarding readiness')
    .requiredOption('--company <code>')
    .option('--json', 'Output JSON')
    .action((options: TenantOptions) => {
      withPlatform((platformDb) => {
        const company = getCompanyByCode(platformDb, options.company!);
        if (!company) {
          throw new Error(`Company not found: ${options.company}`);
        }
        const status = getTenantStatus(paths, platformDb, company);
        if (options.json) {
          console.log(JSON.stringify(status, null, 2));
          return;
        }
        console.log(formatStatus(status));
      });
    });
}
