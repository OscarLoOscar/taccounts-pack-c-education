import type { Command } from 'commander';
import { paths } from '../config.ts';
import { openDatabase } from '../db/connection.ts';
import { runMigrations } from '../db/migrate.ts';
import {
  getMonitorIssues,
  getMonitorStatus,
} from '../services/monitoring.ts';

type MonitorOptions = { json?: boolean };

export function registerMonitor(program: Command): void {
  const monitor = program
    .command('monitor')
    .description('Lightweight system and backup monitoring');

  monitor
    .command('status')
    .description('Show backup, restore, Dropbox, disk, and alert status')
    .option('--json', 'Output JSON')
    .action((options: MonitorOptions) => {
      const platformDb = openDatabase(paths.platformDb);
      try {
        runMigrations(platformDb, 'platform');
        const status = getMonitorStatus(paths, platformDb);
        if (options.json) {
          console.log(JSON.stringify(status, null, 2));
          return;
        }
        console.log('📊 System status');
        console.log(
          `Daily:   ${status.daily.status} (${status.daily.ageHours ?? '-'}h ago)`,
        );
        console.log(
          `Restore: ${status.restore.status} (${status.restore.ageDays ?? '-'}d ago)`,
        );
        console.log(
          `Disk:    ${status.disk.freeGb ?? '-'} GiB free`,
        );
        console.log(
          `Dropbox: ${status.dropbox.connected ? status.dropbox.rootPath : 'not connected'}`,
        );
        for (const company of status.companies) {
          console.log(
            `Company ${company.code}: backup ${company.backupAgeHours ?? '-'}h, pending ${company.pendingUploads}`,
          );
        }
        console.log(
          `Alerts:  ${status.alerts.count} recorded`,
        );
        for (const check of status.checks) {
          console.log(
            `${check.ok ? '✅' : '❌'} ${check.key}: ${check.detail}`,
          );
        }
      } finally {
        platformDb.close();
      }
    });
  monitor
    .command('check')
    .description('Exit 1 when daily, restore, backup, Dropbox, or disk is unhealthy')
    .option('--json', 'Output JSON')
    .action((options: MonitorOptions) => {
      const platformDb = openDatabase(paths.platformDb);
      try {
        runMigrations(platformDb, 'platform');
        const status = getMonitorStatus(paths, platformDb);
        const issues = getMonitorIssues(status);
        const result = {
          ok: issues.length === 0,
          checkedAt: status.checkedAt,
          issues,
        };
        if (options.json) {
          console.log(JSON.stringify(result, null, 2));
        } else {
          console.log(
            result.ok
              ? 'Monitor: OK'
              : `Monitor: ${issues.length} issue(s)`,
          );
          for (const issue of issues) {
            console.log(`- ${issue.key}: ${issue.message}`);
          }
        }
        if (!result.ok) process.exitCode = 1;
      } finally {
        platformDb.close();
      }
    });

}
