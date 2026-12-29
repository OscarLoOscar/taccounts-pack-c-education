import type { Db } from '../db/connection.ts';
import { nowISO } from '../lib/dates.ts';
import { newId } from '../lib/ids.ts';

export type CompanyRole =
  | 'platform_admin'
  | 'company_admin'
  | 'accountant'
  | 'viewer'
  | 'client_user';

export type AuthorizationAction =
  | 'report.read'
  | 'document.issue'
  | 'payment.post'
  | 'void'
  | 'upload.intake'
  | 'upload.file'
  | 'upload.confirm'
  | 'company.edit'
  | 'user.manage'
  | 'group.manage'
  | 'tenant.read'
  | 'monitor.read';

const ALL: CompanyRole[] = [
  'platform_admin',
  'company_admin',
  'accountant',
  'viewer',
  'client_user',
];

const STAFF: CompanyRole[] = [
  'platform_admin',
  'company_admin',
  'accountant',
  'viewer',
];

const ACCOUNTING: CompanyRole[] = [
  'platform_admin',
  'company_admin',
  'accountant',
];

const ADMIN: CompanyRole[] = [
  'platform_admin',
  'company_admin',
];

const PERMISSIONS: Record<AuthorizationAction, CompanyRole[]> = {
  'report.read': STAFF,
  'document.issue': ACCOUNTING,
  'payment.post': ACCOUNTING,
  void: ACCOUNTING,
  'upload.intake': [
    'platform_admin',
    'company_admin',
    'accountant',
    'client_user',
  ],
  'upload.file': ACCOUNTING,
  'upload.confirm': ACCOUNTING,
  'company.edit': ADMIN,
  'user.manage': ADMIN,
  'group.manage': ADMIN,
  'tenant.read': ALL,
  'monitor.read': STAFF,
};

const ROLE_WEIGHT: Record<CompanyRole, number> = {
  viewer: 1,
  client_user: 2,
  accountant: 3,
  company_admin: 4,
  platform_admin: 5,
};

export function can(
  role: CompanyRole | null | undefined,
  action: AuthorizationAction,
): boolean {
  if (!role) return false;
  return PERMISSIONS[action].includes(role);
}

export function highestRole(
  roles: Array<CompanyRole | null | undefined>,
): CompanyRole | null {
  let best: CompanyRole | null = null;
  for (const role of roles) {
    if (!role) continue;
    if (!best || ROLE_WEIGHT[role] > ROLE_WEIGHT[best]) {
      best = role;
    }
  }
  return best;
}

export function normalizeE164(input: string): string {
  const compact = String(input ?? '').replace(/[\s()-]/g, '');
  const digits = compact.replace(/^\+/, '');
  return digits ? `+${digits}` : '';
}

export function getCompanyUserRole(
  platformDb: Db,
  input: { companyId: string; phone: string },
): CompanyRole | null {
  const phone = normalizeE164(input.phone);
  if (!phone) return null;
  const row = platformDb
    .prepare(
      `SELECT cu.role
       FROM company_users cu
       JOIN users u ON u.id = cu.user_id
       WHERE cu.company_id = ?
         AND cu.status = 'active'
         AND u.status = 'active'
         AND u.phone_e164 = ?
       LIMIT 1`,
    )
    .get(input.companyId, phone) as { role: CompanyRole } | undefined;
  return row?.role ?? null;
}

export function getGroupRoleForAuthorization(
  platformDb: Db,
  input: {
    accountId: string;
    groupJid: string;
    phone: string;
  },
): CompanyRole | null {
  const externalId = normalizeE164(input.phone).replace(/^\+/, '');
  if (!externalId) return null;
  const row = platformDb
    .prepare(
      `SELECT role
       FROM group_roles
       WHERE account_id = ?
         AND status = 'active'
         AND (external_id = ? OR phone_e164 = ?)
         AND (group_jid = ? OR group_jid = '')
       ORDER BY CASE WHEN group_jid = ? THEN 0 ELSE 1 END, updated_at DESC
       LIMIT 1`,
    )
    .get(
      input.accountId,
      externalId,
      normalizeE164(input.phone),
      input.groupJid,
      input.groupJid,
    ) as { role: string } | undefined;
  if (row) {
    const map: Record<string, CompanyRole> = {
      we_super_admin: 'company_admin',
      they_admin: 'company_admin',
      accountant: 'accountant',
      client_user: 'client_user',
      viewer: 'viewer',
    };
    return map[row.role] ?? null;
  }
  // A group member without an explicit group_roles row is the client lane.
  const binding = platformDb
    .prepare(
      `SELECT 1 AS found
       FROM group_bindings
       WHERE account_id = ? AND group_jid = ? AND status = 'active'
       LIMIT 1`,
    )
    .get(input.accountId, input.groupJid) as { found: number } | undefined;
  return binding ? 'client_user' : null;
}

export function resolveEffectiveRole(
  platformDb: Db,
  input: {
    companyId: string;
    phone: string;
    accountId: string;
    groupJid?: string;
    legacyAdmin?: boolean;
  },
): CompanyRole | null {
  const companyRole = getCompanyUserRole(platformDb, input);
  const groupRole = input.groupJid
    ? getGroupRoleForAuthorization(platformDb, {
        accountId: input.accountId,
        groupJid: input.groupJid,
        phone: input.phone,
      })
    : null;
  return highestRole([
    input.legacyAdmin ? 'platform_admin' : null,
    companyRole,
    groupRole,
  ]);
}

export function authorize(
  platformDb: Db,
  input: {
    companyId: string;
    phone: string;
    accountId: string;
    groupJid?: string;
    legacyAdmin?: boolean;
    action: AuthorizationAction;
  },
): {
  allowed: boolean;
  role: CompanyRole | null;
  action: AuthorizationAction;
} {
  const role = resolveEffectiveRole(platformDb, input);
  const allowed = can(role, input.action);
  if (!allowed) {
    platformDb
      .prepare(
        `INSERT INTO platform_audit
           (id, actor_user_id, action, company_id, payload_json, created_at)
         VALUES (?, NULL, 'auth.denied', ?, ?, ?)`,
      )
      .run(
        newId('paud'),
        input.companyId,
        JSON.stringify({
          phone: normalizeE164(input.phone),
          accountId: input.accountId,
          groupJid: input.groupJid ?? null,
          role,
          action: input.action,
        }),
        nowISO(),
      );
  }
  return {
    allowed,
    role,
    action: input.action,
  };
}
