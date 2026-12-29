import type { Command } from 'commander';
import { paths } from '../config.ts';
import { openDatabase } from '../db/connection.ts';
import { runMigrations } from '../db/migrate.ts';
import {
  bindGroup,
  completeGroupOnboarding,
  getGroupBinding,
  groupBindingToJson,
  groupRoleToJson,
  listGroupBindingsForCompany,
  listGroupRoles,
  resolveGroupActorRole,
  setGroupInviteUrl,
  setGroupRole,
} from '../services/group-bindings.ts';

function withPlatform<T>(fn: (platformDb: ReturnType<typeof openDatabase>) => T): T {
  const platformDb = openDatabase(paths.platformDb);
  try {
    runMigrations(platformDb, 'platform');
    return fn(platformDb);
  } finally {
    platformDb.close();
  }
}

type BindOptions = {
  company: string;
  groupJid: string;
  account: string;
  label?: string;
  customer?: string;
  createdBy?: string;
  json?: boolean;
};

type ResolveOptions = {
  groupJid: string;
  account: string;
  sender?: string;
  json?: boolean;
};

type RoleOptions = {
  groupJid?: string;
  account: string;
  externalId: string;
  phone?: string;
  name?: string;
  role:
    | 'we_super_admin'
    | 'they_admin'
    | 'accountant'
    | 'client_user'
    | 'viewer';
  json?: boolean;
};

export function registerGroup(program: Command): void {
  const group = program
    .command('group')
    .description('WhatsApp group to company binding');

  group
    .command('bind')
    .description('Bind a WhatsApp group to a company')
    .requiredOption('--company <code>')
    .requiredOption('--group-jid <jid>')
    .option('--account <id>', 'WhatsApp bridge account id', 'test01')
    .option('--label <label>')
    .option('--customer <name>', 'Customer/party bound to this group')
    .option('--created-by <id>')
    .option('--json', 'Output JSON')
    .action((options: BindOptions) => {
      withPlatform((platformDb) => {
        const result = bindGroup(platformDb, {
          accountId: options.account,
          groupJid: options.groupJid,
          companyCode: options.company,
          label: options.label,
          customerName: options.customer,
          createdBy: options.createdBy,
        });
        if (options.json) {
          console.log(
            JSON.stringify(
              {
                ...groupBindingToJson(result),
                prompted: result.prompted,
              },
              null,
              2,
            ),
          );
          return;
        }
        console.log(
          `Group ${result.binding.group_jid} -> ${result.company.code} ${result.company.legal_name}`,
        );
        console.log(
          `Onboarding prompted: ${result.prompted ? 'yes' : 'no'}`,
        );
      });
    });

  group
    .command('resolve')
    .description('Resolve a WhatsApp group to its company')
    .requiredOption('--group-jid <jid>')
    .option('--account <id>', 'WhatsApp bridge account id', 'test01')
    .option('--sender <external-id>')
    .option('--json', 'Output JSON')
    .action((options: ResolveOptions) => {
      withPlatform((platformDb) => {
        const detail = getGroupBinding(platformDb, {
          accountId: options.account,
          groupJid: options.groupJid,
        });
        if (!detail) {
          if (options.json) {
            console.log(JSON.stringify({ found: false }));
            return;
          }
          console.log('Group is not bound.');
          return;
        }
        if (options.json) {
          const role = options.sender
            ? resolveGroupActorRole(platformDb, {
                accountId: options.account,
                groupJid: options.groupJid,
                externalId: options.sender,
                fallback: 'client_user',
              })
            : undefined;
          console.log(
            JSON.stringify(
              { found: true, ...groupBindingToJson(detail), role },
              null,
              2,
            ),
          );
          return;
        }
        console.log(
          `${detail.binding.group_jid} -> ${detail.company.code} ${detail.company.legal_name}`,
        );
      });
    });

  group
    .command('find')
    .description('List active groups bound to a company')
    .requiredOption('--company <code>')
    .option('--account <id>', 'WhatsApp bridge account id', 'test01')
    .option('--json', 'Output JSON')
    .action(
      (options: {
        company: string;
        account: string;
        json?: boolean;
      }) => {
        withPlatform((platformDb) => {
          const rows = listGroupBindingsForCompany(platformDb, {
            accountId: options.account,
            companyCode: options.company,
          });
          if (options.json) {
            console.log(
              JSON.stringify(
                { groups: rows.map(groupBindingToJson) },
                null,
                2,
              ),
            );
            return;
          }
          if (!rows.length) {
            console.log(`No active group bound to ${options.company}`);
            return;
          }
          for (const detail of rows) {
            console.log(
              `${detail.binding.group_jid}${detail.binding.label ? ` ${detail.binding.label}` : ''}`,
            );
          }
        });
      },
    );

  group
    .command('invite')
    .description('Set the WhatsApp group invite URL used by tenant invites')
    .requiredOption('--group-jid <jid>')
    .requiredOption('--url <url>')
    .option('--account <id>', 'WhatsApp bridge account id', 'test01')
    .option('--json', 'Output JSON')
    .action(
      (options: {
        groupJid: string;
        url: string;
        account: string;
        json?: boolean;
      }) => {
        withPlatform((platformDb) => {
          const detail = setGroupInviteUrl(platformDb, {
            accountId: options.account,
            groupJid: options.groupJid,
            url: options.url,
          });
          if (options.json) {
            console.log(
              JSON.stringify(groupBindingToJson(detail), null, 2),
            );
            return;
          }
          console.log(`Invite URL: ${detail.binding.invite_url}`);
        });
      },
    );

  group
    .command('complete')
    .description('Mark group onboarding as completed')
    .requiredOption('--group-jid <jid>')
    .option('--account <id>', 'WhatsApp bridge account id', 'test01')
    .option('--json', 'Output JSON')
    .action((options: ResolveOptions) => {
      withPlatform((platformDb) => {
        const detail = completeGroupOnboarding(platformDb, {
          accountId: options.account,
          groupJid: options.groupJid,
        });
        if (options.json) {
          console.log(
            JSON.stringify(groupBindingToJson(detail), null, 2),
          );
          return;
        }
        console.log(
          `Onboarding completed: ${detail.binding.group_jid}`,
        );
      });
    });
  const role = group
    .command('role')
    .description('Group-scoped roles');

  role
    .command('list')
    .description('List group-scoped roles')
    .requiredOption('--account <id>', 'WhatsApp bridge account id', 'test01')
    .option('--group-jid <jid>')
    .option('--json', 'Output JSON')
    .action((options: { account: string; groupJid?: string; json?: boolean }) => {
      withPlatform((platformDb) => {
        const rows = listGroupRoles(platformDb, {
          accountId: options.account,
          groupJid: options.groupJid ?? '',
        });
        if (options.json) {
          console.log(
            JSON.stringify(rows.map((row) => groupRoleToJson(row))),
          );
          return;
        }
        if (!rows.length) {
          console.log('No group roles.');
          return;
        }
        for (const row of rows) {
          console.log(
            `${row.phone_e164 ?? row.external_id}  ${row.role}  group=${row.group_jid || '*'}`,
          );
        }
      });
    });

  role
    .command('set')
    .description('Set a group/global role for an external WhatsApp id')
    .option('--group-jid <jid>')
    .requiredOption('--account <id>', 'WhatsApp bridge account id', 'test01')
    .requiredOption('--external-id <id>')
    .option('--phone <phone>')
    .option('--name <name>')
    .requiredOption('--role <role>')
    .option('--json', 'Output JSON')
    .action((options: RoleOptions) => {
      withPlatform((platformDb) => {
        const row = setGroupRole(platformDb, {
          accountId: options.account,
          groupJid: options.groupJid ?? '',
          externalId: options.externalId,
          phoneE164: options.phone,
          displayName: options.name,
          role: options.role,
        });
        if (options.json) {
          console.log(JSON.stringify(groupRoleToJson(row), null, 2));
          return;
        }
        console.log(
          `${row.role} ${row.external_id} group=${row.group_jid || '*'}`,
        );
      });
    });

}