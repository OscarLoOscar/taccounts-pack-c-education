import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../src/db/connection.ts';
import { initializeProject } from '../src/db/seed.ts';
import { getProjectPaths } from '../src/lib/paths.ts';
import {
  bindGroup,
  completeGroupOnboarding,
  getGroupBinding,
  groupBindingToJson,
  setGroupInviteUrl,
} from '../src/services/group-bindings.ts';

function setup() {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), 'lobster-group-bind-'),
  );
  const paths = getProjectPaths(root);
  initializeProject(paths);
  const platformDb = openDatabase(paths.platformDb);
  return {
    platformDb,
    cleanup: () => {
      platformDb.close();
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}

test('binds a group once, prompts once, and completes onboarding', () => {
  const context = setup();
  try {
    const groupJid = '120363000000000000@g.us';
    const first = bindGroup(context.platformDb, {
      accountId: 'test01',
      groupJid,
      companyCode: 'TEST01',
      label: 'B + 政行助手',
      createdBy: '98765432',
    });
    assert.equal(first.prompted, true);
    assert.equal(first.company.code, 'TEST01');
    assert.equal(first.company.company_no, '000');
    assert.ok(first.binding.onboarding_prompted_at);

    const second = bindGroup(context.platformDb, {
      accountId: 'test01',
      groupJid,
      companyCode: 'TEST01',
    });
    assert.equal(second.prompted, false);

    const completed = completeGroupOnboarding(
      context.platformDb,
      { accountId: 'test01', groupJid },
    );
    assert.ok(completed.binding.onboarding_completed_at);
    const resolved = getGroupBinding(context.platformDb, {
      accountId: 'test01',
      groupJid,
    });
    assert.equal(resolved?.company.code, 'TEST01');
    assert.ok(resolved?.binding.onboarding_completed_at);
  } finally {
    context.cleanup();
  }
});



test('stores a WhatsApp group invite URL', () => {
  const context = setup();
  try {
    const groupJid = '120363000000000010@g.us';
    bindGroup(context.platformDb, {
      accountId: 'test01',
      groupJid,
      companyCode: 'TEST01',
    });
    const detail = setGroupInviteUrl(context.platformDb, {
      accountId: 'test01',
      groupJid,
      url: 'https://chat.whatsapp.com/AbCdEf123456',
    });
    assert.equal(
      groupBindingToJson(detail).inviteUrl,
      'https://chat.whatsapp.com/AbCdEf123456',
    );
  } finally {
    context.cleanup();
  }
});
