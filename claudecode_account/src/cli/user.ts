import type { Command } from 'commander';
import { paths } from '../config.ts';
import { openDatabase } from '../db/connection.ts';
import { runMigrations } from '../db/migrate.ts';
import {
  acceptPendingInviteForPhone,
  acceptUserInvite,
  bootstrapOwnerUser,
  createUserInvite,
  listCompanyUserAccess,
  listUserInvites,
  revokeUserInvite,
  setCompanyUserRole,
  setCompanyUserStatus,
} from '../services/user-management.ts';
import {
  authorize,
  resolveEffectiveRole,
  type AuthorizationAction,
  type CompanyRole,
} from '../services/authorization.ts';
import { getCompanyByCode } from '../repositories/platform-repo.ts';

type CompanyOptions = { company: string; json?: boolean };
type RoleOptions = CompanyOptions & {
  phone: string;
  name?: string;
  role: CompanyRole;
};
type InviteOptions = CompanyOptions & {
  phone: string;
  name?: string;
  role: CompanyRole;
  invitedBy?: string;
};
type AcceptOptions = {
  code: string;
  phone: string;
  name?: string;
  json?: boolean;
};
type ResolveOptions = CompanyOptions & {
  phone: string;
  account?: string;
  groupJid?: string;
  legacyAdmin?: boolean;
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

export function registerUser(program: Command): void {
  const user = program
    .command('user')
    .description('Company users, roles, and invites');

  user
    .command('list')
    .description('List users and roles for a company')
    .requiredOption('--company <code>')
    .option('--json', 'Output JSON')
    .action((options: CompanyOptions) => {
      withPlatform((platformDb) => {
        const rows = listCompanyUserAccess(platformDb, options.company);
        if (options.json) {
          console.log(JSON.stringify(rows, null, 2));
          return;
        }
        if (!rows.length) {
          console.log('No users.');
          return;
        }
        for (const row of rows) {
          console.log(
            `${row.phone ?? '-'}\t${row.name}\t${row.role}\t${row.status}`,
          );
        }
      });
    });

  user
    .command('set-role')
    .description('Create/update a user and company role')
    .requiredOption('--company <code>')
    .requiredOption('--phone <phone>')
    .requiredOption('--role <role>')
    .option('--name <name>')
    .option('--json', 'Output JSON')
    .action((options: RoleOptions) => {
      withPlatform((platformDb) => {
        const result = setCompanyUserRole(platformDb, {
          companyCode: options.company,
          phone: options.phone,
          name: options.name,
          role: options.role,
        });
        if (options.json) {
          console.log(JSON.stringify(result, null, 2));
          return;
        }
        console.log(
          `User ${result.phone} role=${result.role}`,
        );
      });
    });

  user
    .command('disable')
    .description('Disable a user for a company')
    .requiredOption('--company <code>')
    .requiredOption('--phone <phone>')
    .option('--json', 'Output JSON')
    .action(
      (options: CompanyOptions & { phone: string; json?: boolean }) => {
        withPlatform((platformDb) => {
          setCompanyUserStatus(platformDb, {
            companyCode: options.company,
            phone: options.phone,
            status: 'disabled',
          });
          if (options.json) {
            console.log(
              JSON.stringify(
                {
                  companyCode: options.company,
                  phone: options.phone,
                  status: 'disabled',
                },
                null,
                2,
              ),
            );
            return;
          }
          console.log(`Disabled ${options.phone} for ${options.company}`);
        });
      },
    );

  user
    .command('enable')
    .description('Enable a user for a company')
    .requiredOption('--company <code>')
    .requiredOption('--phone <phone>')
    .option('--json', 'Output JSON')
    .action(
      (options: CompanyOptions & { phone: string; json?: boolean }) => {
        withPlatform((platformDb) => {
          setCompanyUserStatus(platformDb, {
            companyCode: options.company,
            phone: options.phone,
            status: 'active',
          });
          if (options.json) {
            console.log(
              JSON.stringify(
                {
                  companyCode: options.company,
                  phone: options.phone,
                  status: 'active',
                },
                null,
                2,
              ),
            );
            return;
          }
          console.log(`Enabled ${options.phone} for ${options.company}`);
        });
      },
    );

  user
    .command('invite')
    .description('Create a user invite token')
    .requiredOption('--company <code>')
    .requiredOption('--phone <phone>')
    .requiredOption('--role <role>')
    .option('--name <name>')
    .option('--invited-by <id>')
    .option('--json', 'Output JSON')
    .action((options: InviteOptions) => {
      withPlatform((platformDb) => {
        const invite = createUserInvite(platformDb, {
          companyCode: options.company,
          phone: options.phone,
          name: options.name,
          role: options.role,
          invitedBy: options.invitedBy,
        });
        if (options.json) {
          console.log(JSON.stringify(invite, null, 2));
          return;
        }
        console.log(`Invite: ${invite.token}`);
        console.log(`Company: ${options.company}`);
        console.log(`Phone: ${invite.phone_e164}`);
        console.log(`Role: ${invite.role}`);
        console.log(`Expires: ${invite.expires_at}`);
      });
    });

  user
    .command('invites')
    .description('List invites for a company')
    .requiredOption('--company <code>')
    .option('--json', 'Output JSON')
    .action((options: CompanyOptions) => {
      withPlatform((platformDb) => {
        const rows = listUserInvites(platformDb, options.company);
        if (options.json) {
          console.log(JSON.stringify(rows, null, 2));
          return;
        }
        for (const row of rows) {
          console.log(
            `${row.token}\t${row.phone_e164}\t${row.role}\t${row.status}\t${row.expires_at}`,
          );
        }
      });
    });

  user
    .command('revoke')
    .description('Revoke a pending invite')
    .requiredOption('--company <code>')
    .requiredOption('--token <token>')
    .option('--json', 'Output JSON')
    .action(
      (options: CompanyOptions & {
        token: string;
        json?: boolean;
      }) => {
        withPlatform((platformDb) => {
          const invite = revokeUserInvite(platformDb, {
            token: options.token,
          });
          if (options.json) {
            console.log(JSON.stringify(invite, null, 2));
            return;
          }
          console.log(`Invite ${invite.token} ${invite.status}`);
        });
      },
    );

  user
    .command('accept')
    .description('Accept an invite with the sender phone')
    .requiredOption('--code <token>')
    .requiredOption('--phone <phone>')
    .option('--name <name>')
    .option('--json', 'Output JSON')
    .action((options: AcceptOptions) => {
      withPlatform((platformDb) => {
        const result = acceptUserInvite(platformDb, {
          token: options.code,
          phone: options.phone,
          name: options.name,
        });
        if (options.json) {
          console.log(JSON.stringify(result, null, 2));
          return;
        }
        console.log(
          `Joined ${result.company.code} as ${result.invite.role}`,
        );
      });
    });

  user
    .command('bootstrap-owner')
    .description('Create/refresh the legacy owner as platform_admin for every company')
    .requiredOption('--phone <phone>')
    .option('--name <name>')
    .option('--json', 'Output JSON')
    .action((options: { phone: string; name?: string; json?: boolean }) => {
      withPlatform((platformDb) => {
        const rows = bootstrapOwnerUser(platformDb, {
          phone: options.phone,
          name: options.name,
        });
        if (options.json) {
          console.log(JSON.stringify(rows, null, 2));
          return;
        }
        for (const row of rows) {
          console.log(`${row.companyCode}: ${row.role} ${row.userId}`);
        }
      });
    });

  user
    .command('accept-pending')
    .description('Auto-accept the latest pending invite for a phone')
    .requiredOption('--company <code>')
    .requiredOption('--phone <phone>')
    .option('--json', 'Output JSON')
    .action(
      (options: { company: string; phone: string; json?: boolean }) => {
        withPlatform((platformDb) => {
          const invite = acceptPendingInviteForPhone(platformDb, {
            companyCode: options.company,
            phone: options.phone,
          });
          if (options.json) {
            console.log(JSON.stringify({ invite }, null, 2));
            return;
          }
          console.log(
            invite
              ? `Accepted ${invite.phone_e164} as ${invite.role}`
              : 'No pending invite.',
          );
        });
      },
    );

  user
    .command('resolve')
    .description('Resolve an effective company role for a phone')
    .requiredOption('--company <code>')
    .requiredOption('--phone <phone>')
    .option('--account <id>', 'WhatsApp bridge account id', 'test01')
    .option('--group-jid <jid>')
    .option('--legacy-admin', 'Treat as legacy owner/admin')
    .option('--json', 'Output JSON')
    .action((options: ResolveOptions) => {
      withPlatform((platformDb) => {
        const company = getCompanyByCode(platformDb, options.company);
        if (!company) throw new Error(`Company not found: ${options.company}`);
        const role = resolveEffectiveRole(platformDb, {
          companyId: company.id,
          phone: options.phone,
          accountId: options.account ?? 'test01',
          groupJid: options.groupJid,
          legacyAdmin: options.legacyAdmin,
        });
        if (options.json) {
          console.log(JSON.stringify({ role }, null, 2));
          return;
        }
        console.log(role ?? 'no-role');
      });
    });

  user
    .command('check')
    .description('Check an authorization action for a phone')
    .requiredOption('--company <code>')
    .requiredOption('--phone <phone>')
    .requiredOption('--action <action>')
    .option('--account <id>', 'WhatsApp bridge account id', 'test01')
    .option('--group-jid <jid>')
    .option('--legacy-admin')
    .option('--json', 'Output JSON')
    .action(
      (
        options: ResolveOptions & {
          action: AuthorizationAction;
        },
      ) => {
        withPlatform((platformDb) => {
          const company = getCompanyByCode(platformDb, options.company);
          if (!company) throw new Error(`Company not found: ${options.company}`);
          const result = authorize(platformDb, {
            companyId: company.id,
            phone: options.phone,
            accountId: options.account ?? 'test01',
            groupJid: options.groupJid,
            legacyAdmin: Boolean(options.legacyAdmin),
            action: options.action,
          });
          console.log(JSON.stringify(result, null, 2));
        });
      },
    );
}
