import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  addUnique,
  canUseBot,
  defaultAccess,
  ensureAccessFile,
  isAdmin,
  isBlocked,
  loadAccess,
  normalizePhone,
  removeValue,
  saveAccess,
} from '../src/bridge/router/lib/access.mjs';

function tempFile() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lobster-access-'));
  return { root, file: path.join(root, 'access.json') };
}

test('access file seeds the owner as admin', () => {
  const { root, file } = tempFile();
  try {
    ensureAccessFile(file, '+15550009009');
    const access = loadAccess(file, '+15550009009');
    assert.equal(access.owner, '15550009009');
    assert.deepEqual(access.admins, ['15550009009']);
    assert.equal(isAdmin(access, '+15550009009'), true);
    assert.equal(isAdmin(access, '15550009007'), false);
    assert.equal(isBlocked(access, '+15550009009'), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('isAdmin matches HK numbers with or without the 852 prefix', () => {
  const access = defaultAccess('+85291850572');
  access.admins.push('91600966');
  assert.equal(isAdmin(access, '85291600966'), true);
  assert.equal(isAdmin(access, '+85291600966'), true);
  assert.equal(isAdmin(access, '91600966'), true);
  assert.equal(isAdmin(access, '7297166258329'), false);
});

test('DM access follows the allowlist and blocklist', () => {
  const access = defaultAccess('+15550009009');
  assert.equal(canUseBot(access, '+15550009007'), false);

  addUnique(access.allowlist, '+15550009007');
  assert.equal(canUseBot(access, '+15550009007'), true);

  addUnique(access.blocklist, '+15550009007');
  assert.equal(canUseBot(access, '+15550009007'), false);
  assert.equal(isBlocked(access, '+15550009007'), true);

  access.blocklist = removeValue(access.blocklist, '+15550009007');
  assert.equal(isBlocked(access, '+15550009007'), false);
  assert.equal(canUseBot(access, '+15550009007'), true);
});

test('group access requires an authorised group', () => {
  const access = defaultAccess('+15550009009');
  const user = '+15550009007';
  const group = '120363000000000000@g.us';

  assert.equal(canUseBot(access, user, { isGroup: true, groupId: group }), false);

  access.groups.push(group);
  assert.equal(canUseBot(access, user, { isGroup: true, groupId: group }), false);

  addUnique(access.allowlist, user);
  assert.equal(canUseBot(access, user, { isGroup: true, groupId: group }), true);

  access.groupOpen.push(group);
  assert.equal(
    canUseBot(access, '+15550009008', { isGroup: true, groupId: group }),
    true,
  );

  access.groups = [];
  assert.equal(
    canUseBot(access, '+15550009008', { isGroup: true, groupId: group }),
    false,
  );
});

test('access state survives a save and reload', () => {
  const { root, file } = tempFile();
  try {
    const access = defaultAccess('+15550009009');
    addUnique(access.allowlist, '+15550009007');
    saveAccess(file, access);
    const loaded = loadAccess(file, '+15550009009');
    assert.deepEqual(loaded.allowlist, ['15550009007']);
    assert.equal(normalizePhone('+15550009007'), '15550009007');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
