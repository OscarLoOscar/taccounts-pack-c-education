import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../src/db/connection.ts';
import { initializeProject } from '../src/db/seed.ts';
import { getProjectPaths } from '../src/lib/paths.ts';
import {
  createCompany,
  getCompanyByCode,
} from '../src/repositories/platform-repo.ts';
import {
  acceptPendingInviteForPhone,
  acceptUserInvite,
  bootstrapOwnerUser,
  createUserInvite,
  listCompanyUserAccess,
  setCompanyUserRole,
} from '../src/services/user-management.ts';
import {
  authorize,
  resolveEffectiveRole,
} from '../src/services/authorization.ts';
import {
  bindGroup,
  setGroupRole,
} from '../src/services/group-bindings.ts';

function setup() {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), 'lobster-users-'),
  );
  const paths = getProjectPaths(root);
  initializeProject(paths);
  const platformDb = openDatabase(paths.platformDb);
  const company = getCompanyByCode(platformDb, 'TEST01');
  assert.ok(company);
  return {
    root,
    platformDb,
    company,
    cleanup: () => {
      platformDb.close();
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}

test('group accountant role survives rebinding to another company', () => {
  const context = setup();
  try {
    const groupJid = '120363000000000098@g.us';
    bindGroup(context.platformDb, {
      accountId: 'test01',
      groupJid,
      companyCode: 'TEST01',
    });
    setGroupRole(context.platformDb, {
      accountId: 'test01',
      groupJid,
      externalId: '15550009003',
      phoneE164: '+15550009003',
      role: 'accountant',
    });
    assert.equal(
      resolveEffectiveRole(context.platformDb, {
        companyId: context.company.id,
        phone: '+15550009003',
        accountId: 'test01',
        groupJid,
      }),
      'accountant',
    );

    const second = createCompany(context.platformDb, {
      code: 'SECOND',
      name: 'Second Co.',
    });
    bindGroup(context.platformDb, {
      accountId: 'test01',
      groupJid,
      companyCode: second.code,
    });
    assert.equal(
      resolveEffectiveRole(context.platformDb, {
        companyId: second.id,
        phone: '+15550009003',
        accountId: 'test01',
        groupJid,
      }),
      'accountant',
    );
  } finally {
    context.cleanup();
  }
});

test('company role matrix allows accounting but not company administration', () => {
  const context = setup();
  try {
    setCompanyUserRole(context.platformDb, {
      companyCode: 'TEST01',
      phone: '+15550009004',
      name: 'Accountant',
      role: 'accountant',
    });
    assert.equal(
      resolveEffectiveRole(context.platformDb, {
        companyId: context.company.id,
        phone: '+15550009004',
        accountId: 'test01',
      }),
      'accountant',
    );
    assert.equal(
      authorize(context.platformDb, {
        companyId: context.company.id,
        phone: '+15550009004',
        accountId: 'test01',
        action: 'document.issue',
      }).allowed,
      true,
    );
    assert.equal(
      authorize(context.platformDb, {
        companyId: context.company.id,
        phone: '+15550009004',
        accountId: 'test01',
        action: 'company.edit',
      }).allowed,
      false,
    );
    const audit = context.platformDb
      .prepare(
        "SELECT COUNT(*) AS total FROM platform_audit WHERE action = 'auth.denied'",
      )
      .get() as { total: number };
    assert.equal(audit.total, 1);
  } finally {
    context.cleanup();
  }
});

test('creates, verifies, and accepts a company invite', () => {
  const context = setup();
  try {
    const invite = createUserInvite(context.platformDb, {
      companyCode: 'TEST01',
      phone: '+15550009003',
      name: 'Client Viewer',
      role: 'viewer',
      invitedBy: '15550009009',
    });
    assert.equal(invite.status, 'pending');

    assert.throws(
      () =>
        acceptUserInvite(context.platformDb, {
          token: invite.token,
          phone: '+15550009006',
        }),
      /different phone/,
    );

    const accepted = acceptUserInvite(context.platformDb, {
      token: invite.token,
      phone: '+15550009003',
    });
    assert.equal(accepted.invite.status, 'accepted');
    const users = listCompanyUserAccess(
      context.platformDb,
      'TEST01',
    );
    assert.equal(users.length, 1);
    assert.equal(users[0]?.role, 'viewer');
    assert.equal(users[0]?.phone, '+15550009003');
  } finally {
    context.cleanup();
  }
});


test('bootstraps the legacy owner as platform admin for every company', () => {
  const context = setup();
  try {
    const rows = bootstrapOwnerUser(context.platformDb, {
      phone: '+15550009009',
      name: 'THEY',
    });
    assert.ok(rows.length >= 1);
    assert.ok(rows.every((row) => row.role === 'platform_admin'));
    const users = listCompanyUserAccess(
      context.platformDb,
      'TEST01',
    );
    assert.equal(users[0]?.phone, '+15550009009');
    assert.equal(users[0]?.role, 'platform_admin');
  } finally {
    context.cleanup();
  }
});


test('maps group we_super_admin to company_admin, not platform_admin', () => {
  const context = setup();
  try {
    bindGroup(context.platformDb, {
      accountId: 'test01',
      groupJid: '120363000000000099@g.us',
      companyCode: 'TEST01',
    });
    setGroupRole(context.platformDb, {
      accountId: 'test01',
      groupJid: '120363000000000099@g.us',
      externalId: '15550009002',
      role: 'we_super_admin',
    });
    const role = resolveEffectiveRole(context.platformDb, {
      companyId: context.company.id,
      phone: '+15550009002',
      accountId: 'test01',
      groupJid: '120363000000000099@g.us',
    });
    assert.equal(role, 'company_admin');
    assert.equal(
      authorize(context.platformDb, {
        companyId: context.company.id,
        phone: '+15550009002',
        accountId: 'test01',
        groupJid: '120363000000000099@g.us',
        action: 'user.manage',
      }).allowed,
      true,
    );
  } finally {
    context.cleanup();
  }
});


test('auto-accepts a pending invite by matching phone', () => {
  const context = setup();
  try {
    createUserInvite(context.platformDb, {
      companyCode: 'TEST01',
      phone: '+15550009001',
      role: 'client_user',
      name: 'Client C',
    });
    const accepted = acceptPendingInviteForPhone(context.platformDb, {
      companyCode: 'TEST01',
      phone: '+15550009001',
    });
    assert.equal(accepted?.status, 'accepted');
    assert.equal(accepted?.role, 'client_user');
    const users = listCompanyUserAccess(context.platformDb, 'TEST01');
    assert.equal(users[0]?.phone, '+15550009001');
  } finally {
    context.cleanup();
  }
});
