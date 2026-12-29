import { randomBytes } from 'node:crypto';
import type { Db } from '../db/connection.ts';
import { nowISO } from '../lib/dates.ts';
import { newId } from '../lib/ids.ts';
import { normalizePhoneE164 } from '../lib/phone.ts';
import {
  getCompanyByCode,
  listCompanies,
  type CompanyRow,
} from '../repositories/platform-repo.ts';
import type { CompanyRole } from './authorization.ts';
import { normalizeE164 } from './authorization.ts';

export type UserInviteRow = {
  id: string;
  company_id: string;
  phone_e164: string;
  name: string | null;
  role: CompanyRole;
  token: string;
  status: 'pending' | 'accepted' | 'revoked' | 'expired';
  invited_by: string | null;
  expires_at: string;
  accepted_at: string | null;
  revoked_at: string | null;
  created_at: string;
};

function companyOrThrow(
  platformDb: Db,
  code: string,
): CompanyRow {
  const company = getCompanyByCode(platformDb, code);
  if (!company) throw new Error(`Company not found: ${code}`);
  return company;
}

function findUserByPhone(
  platformDb: Db,
  phone: string,
): { id: string; name: string; phone_e164: string | null; status: string } | undefined {
  return platformDb
    .prepare(
      `SELECT id, name, phone_e164, status
       FROM users WHERE phone_e164 = ?`,
    )
    .get(phone) as
    | {
        id: string;
        name: string;
        phone_e164: string | null;
        status: string;
      }
    | undefined;
}

function ensureUser(
  platformDb: Db,
  input: { phone: string; name?: string },
): { id: string; name: string; status: string } {
  const existing = findUserByPhone(platformDb, input.phone);
  if (existing) {
    if (input.name && input.name !== existing.name) {
      platformDb
        .prepare('UPDATE users SET name = ? WHERE id = ?')
        .run(input.name, existing.id);
    }
    if (existing.status !== 'active') {
      platformDb
        .prepare('UPDATE users SET status = ? WHERE id = ?')
        .run('active', existing.id);
    }
    return {
      id: existing.id,
      name: input.name ?? existing.name,
      status: 'active',
    };
  }
  const id = newId('usr');
  platformDb
    .prepare(
      `INSERT INTO users (id, name, phone_e164, status, created_at)
       VALUES (?, ?, ?, 'active', ?)`,
    )
    .run(id, input.name ?? input.phone, input.phone, nowISO());
  return { id, name: input.name ?? input.phone, status: 'active' };
}

function setCompanyUser(
  platformDb: Db,
  input: { companyId: string; userId: string; role: CompanyRole },
): void {
  platformDb
    .prepare(
      `INSERT INTO company_users
         (company_id, user_id, role, status, created_at)
       VALUES (?, ?, ?, 'active', ?)
       ON CONFLICT(company_id, user_id) DO UPDATE SET
         role = excluded.role,
         status = 'active'`,
    )
    .run(input.companyId, input.userId, input.role, nowISO());
}

export function listCompanyUserAccess(
  platformDb: Db,
  companyCode: string,
): Array<{
  userId: string;
  name: string;
  phone: string | null;
  role: CompanyRole;
  status: string;
}> {
  const company = companyOrThrow(platformDb, companyCode);
  return platformDb
    .prepare(
      `SELECT cu.user_id AS userId, u.name, u.phone_e164 AS phone,
              cu.role, cu.status
       FROM company_users cu
       JOIN users u ON u.id = cu.user_id
       WHERE cu.company_id = ?
       ORDER BY u.name`,
    )
    .all(company.id) as Array<{
    userId: string;
    name: string;
    phone: string | null;
    role: CompanyRole;
    status: string;
  }>;
}

export function setCompanyUserRole(
  platformDb: Db,
  input: {
    companyCode: string;
    phone: string;
    name?: string;
    role: CompanyRole;
  },
): { userId: string; role: CompanyRole; phone: string } {
  const company = companyOrThrow(platformDb, input.companyCode);
  const phone = normalizePhoneE164(
    normalizeE164(input.phone),
  );
  if (!['platform_admin', 'company_admin', 'accountant', 'viewer', 'client_user'].includes(input.role)) {
    throw new Error(`Invalid role: ${input.role}`);
  }
  const user = ensureUser(platformDb, {
    phone,
    name: input.name,
  });
  setCompanyUser(platformDb, {
    companyId: company.id,
    userId: user.id,
    role: input.role,
  });
  return { userId: user.id, role: input.role, phone };
}

export function setCompanyUserStatus(
  platformDb: Db,
  input: {
    companyCode: string;
    phone: string;
    status: 'active' | 'disabled';
  },
): void {
  const company = companyOrThrow(platformDb, input.companyCode);
  const phone = normalizePhoneE164(normalizeE164(input.phone));
  platformDb
    .prepare(
      `UPDATE company_users
       SET status = ?
       WHERE company_id = ?
         AND user_id = (SELECT id FROM users WHERE phone_e164 = ?)`,
    )
    .run(input.status, company.id, phone);
}

export function createUserInvite(
  platformDb: Db,
  input: {
    companyCode: string;
    phone: string;
    name?: string;
    role: CompanyRole;
    invitedBy?: string;
    expiresHours?: number;
  },
): UserInviteRow {
  const company = companyOrThrow(platformDb, input.companyCode);
  const phone = normalizePhoneE164(normalizeE164(input.phone));
  if (!['company_admin', 'accountant', 'viewer', 'client_user'].includes(input.role)) {
    throw new Error('Invite role must be company_admin, accountant, viewer, or client_user.');
  }
  const now = Date.now();
  platformDb
    .prepare(
      `UPDATE user_invites
       SET status = 'revoked', revoked_at = ?
       WHERE company_id = ? AND phone_e164 = ? AND status = 'pending'`,
    )
    .run(nowISO(), company.id, phone);
  const token = randomBytes(5).toString('hex');
  const expiresAt = new Date(
    now + (input.expiresHours ?? 72) * 3_600_000,
  ).toISOString();
  const id = newId('inv');
  platformDb
    .prepare(
      `INSERT INTO user_invites
         (id, company_id, phone_e164, name, role, token, status,
          invited_by, expires_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)`,
    )
    .run(
      id,
      company.id,
      phone,
      input.name ?? null,
      input.role,
      token,
      input.invitedBy ?? null,
      expiresAt,
      nowISO(),
    );
  return getInviteByToken(platformDb, token)!;
}

export function getInviteByToken(
  platformDb: Db,
  token: string,
): UserInviteRow | undefined {
  return platformDb
    .prepare('SELECT * FROM user_invites WHERE token = ?')
    .get(token) as UserInviteRow | undefined;
}

export function listUserInvites(
  platformDb: Db,
  companyCode: string,
): UserInviteRow[] {
  const company = companyOrThrow(platformDb, companyCode);
  return platformDb
    .prepare(
      `SELECT * FROM user_invites
       WHERE company_id = ?
       ORDER BY created_at DESC LIMIT 50`,
    )
    .all(company.id) as UserInviteRow[];
}

export function acceptUserInvite(
  platformDb: Db,
  input: { token: string; phone: string; name?: string },
): {
  invite: UserInviteRow;
  userId: string;
  company: CompanyRow;
} {
  const invite = getInviteByToken(platformDb, input.token);
  if (!invite) throw new Error('Invite not found.');
  if (invite.status !== 'pending') {
    throw new Error(`Invite is ${invite.status}.`);
  }
  if (Date.parse(invite.expires_at) <= Date.now()) {
    platformDb
      .prepare('UPDATE user_invites SET status = \'expired\' WHERE id = ?')
      .run(invite.id);
    throw new Error('Invite has expired.');
  }
  const phone = normalizePhoneE164(normalizeE164(input.phone));
  if (phone !== invite.phone_e164) {
    throw new Error('This invite was sent to a different phone number.');
  }
  const company = platformDb
    .prepare('SELECT * FROM companies WHERE id = ?')
    .get(invite.company_id) as CompanyRow | undefined;
  if (!company) throw new Error('Invite company not found.');
  const user = ensureUser(platformDb, {
    phone,
    name: input.name ?? invite.name ?? undefined,
  });
  setCompanyUser(platformDb, {
    companyId: company.id,
    userId: user.id,
    role: invite.role,
  });
  platformDb
    .prepare(
      `UPDATE user_invites
       SET status = 'accepted', accepted_at = ?
       WHERE id = ?`,
    )
    .run(nowISO(), invite.id);
  return {
    invite: {
      ...invite,
      status: 'accepted',
      accepted_at: nowISO(),
    },
    userId: user.id,
    company,
  };
}

export function revokeUserInvite(
  platformDb: Db,
  input: { token: string },
): UserInviteRow {
  const invite = getInviteByToken(platformDb, input.token);
  if (!invite) throw new Error('Invite not found.');
  platformDb
    .prepare(
      `UPDATE user_invites
       SET status = 'revoked', revoked_at = ?
       WHERE id = ? AND status = 'pending'`,
    )
    .run(nowISO(), invite.id);
  return getInviteByToken(platformDb, input.token)!;
}

export function bootstrapOwnerUser(
  platformDb: Db,
  input: { phone: string; name?: string },
): Array<{
  companyCode: string;
  userId: string;
  role: CompanyRole;
}> {
  const phone = normalizePhoneE164(normalizeE164(input.phone));
  const companies = listCompanies(platformDb);
  if (!companies.length) {
    throw new Error('No companies found.');
  }
  const user = ensureUser(platformDb, {
    phone,
    name: input.name ?? 'Owner',
  });
  return companies.map((company) => {
    setCompanyUser(platformDb, {
      companyId: company.id,
      userId: user.id,
      role: 'platform_admin',
    });
    return {
      companyCode: company.code,
      userId: user.id,
      role: 'platform_admin' as const,
    };
  });
}

export function acceptPendingInviteForPhone(
  platformDb: Db,
  input: { companyCode: string; phone: string },
): UserInviteRow | null {
  const company = companyOrThrow(platformDb, input.companyCode);
  const phone = normalizePhoneE164(normalizeE164(input.phone));
  const invite = platformDb
    .prepare(
      `SELECT * FROM user_invites
       WHERE company_id = ? AND phone_e164 = ? AND status = 'pending'
       ORDER BY created_at DESC LIMIT 1`,
    )
    .get(company.id, phone) as UserInviteRow | undefined;
  if (!invite) return null;
  if (Date.parse(invite.expires_at) <= Date.now()) {
    platformDb
      .prepare("UPDATE user_invites SET status = 'expired' WHERE id = ?")
      .run(invite.id);
    return null;
  }
  const accepted = acceptUserInvite(platformDb, {
    token: invite.token,
    phone,
  });
  return accepted.invite;
}
