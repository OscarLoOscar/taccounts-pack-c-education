import type { DatabaseSync } from 'node:sqlite';
import { nowISO } from '../lib/dates.ts';
import { newId } from '../lib/ids.ts';
import { assertCompanyCode } from '../lib/paths.ts';
import { companyToJson, type CompanyJson } from './company-management.ts';
import {
  getCompanyByCode,
  type CompanyRow,
} from '../repositories/platform-repo.ts';

export type GroupBindingRow = {
  id: string;
  channel: string;
  account_id: string;
  group_jid: string;
  company_id: string;
  label: string | null;
  customer_name: string | null;
  status: 'active' | 'paused' | 'disabled';
  onboarding_prompted_at: string | null;
  onboarding_completed_at: string | null;
  invite_url: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
};

export type GroupBindingDetail = {
  binding: GroupBindingRow;
  company: CompanyRow;
};

export type GroupBindResult = GroupBindingDetail & {
  prompted: boolean;
};

function groupKey(input: {
  channel?: string;
  accountId: string;
  groupJid: string;
}) {
  return {
    channel: input.channel ?? 'whatsapp',
    accountId: input.accountId,
    groupJid: input.groupJid,
  };
}

export function getGroupBinding(
  platformDb: DatabaseSync,
  input: {
    channel?: string;
    accountId: string;
    groupJid: string;
  },
): GroupBindingDetail | undefined {
  const { channel, accountId, groupJid } = groupKey(input);
  const binding = platformDb
    .prepare(
      `SELECT * FROM group_bindings
       WHERE channel = ? AND account_id = ? AND group_jid = ?`,
    )
    .get(channel, accountId, groupJid) as
    | GroupBindingRow
    | undefined;
  if (!binding) return undefined;
  const company = platformDb
    .prepare('SELECT * FROM companies WHERE id = ?')
    .get(binding.company_id) as CompanyRow | undefined;
  if (!company) return undefined;
  return { binding, company };
}

export function listGroupBindingsForCompany(
  platformDb: DatabaseSync,
  input: { accountId: string; companyCode: string },
): GroupBindingDetail[] {
  const company = getCompanyByCode(platformDb, input.companyCode);
  if (!company) return [];
  const rows = platformDb
    .prepare(
      `SELECT * FROM group_bindings
       WHERE channel = 'whatsapp'
         AND account_id = ?
         AND company_id = ?
         AND status = 'active'
       ORDER BY updated_at DESC`,
    )
    .all(input.accountId, company.id) as GroupBindingRow[];
  return rows.map((binding) => ({ binding, company }));
}

export function bindGroup(
  platformDb: DatabaseSync,
  input: {
    channel?: string;
    accountId: string;
    groupJid: string;
    companyCode: string;
    label?: string | null;
    customerName?: string | null;
    createdBy?: string | null;
  },
): GroupBindResult {
  const companyCode = assertCompanyCode(input.companyCode);
  const company = getCompanyByCode(platformDb, companyCode);
  if (!company) {
    throw new Error(`Company not found: ${companyCode}`);
  }
  const { channel, accountId, groupJid } = groupKey(input);
  const existing = platformDb
    .prepare(
      `SELECT * FROM group_bindings
       WHERE channel = ? AND account_id = ? AND group_jid = ?`,
    )
    .get(channel, accountId, groupJid) as
    | GroupBindingRow
    | undefined;
  const now = nowISO();

  if (existing) {
    const companyChanged = existing.company_id !== company.id;
    const promptedAt = companyChanged
      ? now
      : existing.onboarding_prompted_at;
    platformDb
      .prepare(
        `UPDATE group_bindings
         SET company_id = ?, label = ?, customer_name = ?,
             status = 'active',
             onboarding_prompted_at = ?,
             onboarding_completed_at = ?,
             updated_at = ?
         WHERE id = ?`,
      )
      .run(
        company.id,
        input.label ?? existing.label,
        input.customerName ?? existing.customer_name,
        promptedAt,
        companyChanged ? null : existing.onboarding_completed_at,
        now,
        existing.id,
      );
    const detail = getGroupBinding(platformDb, input)!;
    return {
      ...detail,
      prompted: companyChanged || !existing.onboarding_prompted_at,
    };
  }

  const id = newId('grp');
  platformDb
    .prepare(
      `INSERT INTO group_bindings
         (id, channel, account_id, group_jid, company_id, label,
          customer_name, status,
          onboarding_prompted_at, onboarding_completed_at,
          created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?, NULL, ?, ?, ?)`,
    )
    .run(
      id,
      channel,
      accountId,
      groupJid,
      company.id,
      input.label ?? null,
      input.customerName ?? null,
      now,
      input.createdBy ?? null,
      now,
      now,
    );
  const detail = getGroupBinding(platformDb, input)!;
  return { ...detail, prompted: true };
}

export function completeGroupOnboarding(
  platformDb: DatabaseSync,
  input: {
    channel?: string;
    accountId: string;
    groupJid: string;
  },
): GroupBindingDetail {
  const detail = getGroupBinding(platformDb, input);
  if (!detail) {
    throw new Error('Group is not bound to a company.');
  }
  const now = nowISO();
  platformDb
    .prepare(
      `UPDATE group_bindings
       SET onboarding_prompted_at = COALESCE(onboarding_prompted_at, ?),
           onboarding_completed_at = ?,
           updated_at = ?
       WHERE id = ?`,
    )
    .run(now, now, now, detail.binding.id);
  return getGroupBinding(platformDb, input)!;
}

export function setGroupInviteUrl(
  platformDb: DatabaseSync,
  input: {
    accountId: string;
    groupJid: string;
    url: string;
  },
): GroupBindingDetail {
  const { accountId, groupJid } = input;
  const url = input.url.trim();
  if (!/^https:\/\/chat\.whatsapp\.com\/[A-Za-z0-9]+$/i.test(url)) {
    throw new Error('Group invite URL must be https://chat.whatsapp.com/...');
  }
  const result = platformDb
    .prepare(
      `UPDATE group_bindings
       SET invite_url = ?, updated_at = ?
       WHERE account_id = ? AND group_jid = ?`,
    )
    .run(url, nowISO(), accountId, groupJid);
  if (result.changes === 0) {
    throw new Error('Group is not bound.');
  }
  return getGroupBinding(platformDb, { accountId, groupJid })!;
}

export type GroupRoleRow = {
  id: string;
  channel: string;
  account_id: string;
  group_jid: string;
  external_id: string;
  phone_e164: string | null;
  display_name: string | null;
  role:
    | 'we_super_admin'
    | 'they_admin'
    | 'accountant'
    | 'client_user'
    | 'viewer';
  status: 'active' | 'disabled';
  created_at: string;
  updated_at: string;
};

export function setGroupRole(
  platformDb: DatabaseSync,
  input: {
    channel?: string;
    accountId: string;
    groupJid?: string;
    externalId: string;
    phoneE164?: string | null;
    displayName?: string | null;
    role: GroupRoleRow['role'];
    actorUserId?: string | null;
  },
): GroupRoleRow {
  const channel = input.channel ?? 'whatsapp';
  const groupJid = input.groupJid ?? '';
  const externalId = String(input.externalId).trim();
  if (!externalId) {
    throw new Error('externalId is required.');
  }
  const now = nowISO();
  const existing = platformDb
    .prepare(
      `SELECT * FROM group_roles
       WHERE channel = ? AND account_id = ?
         AND group_jid = ? AND external_id = ?`,
    )
    .get(channel, input.accountId, groupJid, externalId) as
    | GroupRoleRow
    | undefined;
  if (existing) {
    platformDb
      .prepare(
        `UPDATE group_roles
         SET phone_e164 = ?, display_name = ?, role = ?,
             status = 'active', updated_at = ?
         WHERE id = ?`,
      )
      .run(
        input.phoneE164 ?? existing.phone_e164,
        input.displayName ?? existing.display_name,
        input.role,
        now,
        existing.id,
      );
  } else {
    platformDb
      .prepare(
        `INSERT INTO group_roles
           (id, channel, account_id, group_jid, external_id,
            phone_e164, display_name, role, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)`,
      )
      .run(
        newId('role'),
        channel,
        input.accountId,
        groupJid,
        externalId,
        input.phoneE164 ?? null,
        input.displayName ?? null,
        input.role,
        now,
        now,
      );
  }
  return getGroupRole(platformDb, {
    channel,
    accountId: input.accountId,
    groupJid,
    externalId,
  })!;
}

export function listGroupRoles(
  platformDb: DatabaseSync,
  input: {
    channel?: string;
    accountId: string;
    groupJid?: string;
  },
): GroupRoleRow[] {
  const groupJid = input.groupJid ?? '';
  if (!groupJid) {
    return platformDb
      .prepare(
        `SELECT * FROM group_roles
         WHERE channel = ? AND account_id = ?
           AND group_jid = '' AND status = 'active'
         ORDER BY updated_at DESC`,
      )
      .all(input.channel ?? 'whatsapp', input.accountId) as GroupRoleRow[];
  }
  return platformDb
    .prepare(
      `SELECT * FROM group_roles
       WHERE channel = ? AND account_id = ?
         AND (group_jid = ? OR group_jid = '')
         AND status = 'active'
       ORDER BY CASE WHEN group_jid = ? THEN 0 ELSE 1 END,
                updated_at DESC`,
    )
    .all(
      input.channel ?? 'whatsapp',
      input.accountId,
      groupJid,
      groupJid,
    ) as GroupRoleRow[];
}

export function getGroupRole(
  platformDb: DatabaseSync,
  input: {
    channel?: string;
    accountId: string;
    groupJid?: string;
    externalId: string;
  },
): GroupRoleRow | undefined {
  return platformDb
    .prepare(
      `SELECT * FROM group_roles
       WHERE channel = ? AND account_id = ?
         AND group_jid = ? AND external_id = ?
         AND status = 'active'`,
    )
    .get(
      input.channel ?? 'whatsapp',
      input.accountId,
      input.groupJid ?? '',
      input.externalId,
    ) as GroupRoleRow | undefined;
}

export function resolveGroupActorRole(
  platformDb: DatabaseSync,
  input: {
    channel?: string;
    accountId: string;
    groupJid: string;
    externalId: string;
    fallback?: GroupRoleRow['role'];
  },
): GroupRoleRow['role'] {
  const roles = [
    getGroupRole(platformDb, {
      channel: input.channel,
      accountId: input.accountId,
      groupJid: input.groupJid,
      externalId: input.externalId,
    }),
    getGroupRole(platformDb, {
      channel: input.channel,
      accountId: input.accountId,
      groupJid: '',
      externalId: input.externalId,
    }),
  ].filter(Boolean) as GroupRoleRow[];
  const admin =
    roles.find((role) =>
      ['we_super_admin', 'they_admin'].includes(role.role),
    ) ?? roles[0];
  if (admin) return admin.role;
  return input.fallback ?? 'client_user';
}

export function groupRoleToJson(role: GroupRoleRow) {
  return {
    id: role.id,
    channel: role.channel,
    accountId: role.account_id,
    groupJid: role.group_jid,
    externalId: role.external_id,
    phone: role.phone_e164,
    displayName: role.display_name,
    role: role.role,
    status: role.status,
  };
}

export function groupBindingToJson(
  detail: GroupBindingDetail,
): {
  id: string;
  channel: string;
  accountId: string;
  groupJid: string;
  label: string | null;
  customerName: string | null;
  status: string;
  onboardingPromptedAt: string | null;
  onboardingCompletedAt: string | null;
  inviteUrl: string | null;
  company: CompanyJson;
} {
  return {
    id: detail.binding.id,
    channel: detail.binding.channel,
    accountId: detail.binding.account_id,
    groupJid: detail.binding.group_jid,
    label: detail.binding.label,
    customerName: detail.binding.customer_name ?? null,
    status: detail.binding.status,
    onboardingPromptedAt: detail.binding.onboarding_prompted_at,
    onboardingCompletedAt: detail.binding.onboarding_completed_at,
    inviteUrl: detail.binding.invite_url ?? null,
    company: companyToJson(detail.company),
  };
}
