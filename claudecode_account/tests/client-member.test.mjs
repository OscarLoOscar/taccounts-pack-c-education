import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isClientMember,
  isUploadFiler,
} from '../src/bridge/router/lib/roles.mjs';

const boundClient = {
  isGroup: true,
  groupActor: { found: true, role: 'client_user' },
  companyRole: 'client_user',
};

test('client_user in a bound group is a client member', () => {
  assert.equal(isClientMember(boundClient), true);
});

test('staff and admin roles are not client members', () => {
  for (const companyRole of [
    'viewer',
    'accountant',
    'company_admin',
    'platform_admin',
    null,
  ]) {
    assert.equal(
      isClientMember({ ...boundClient, companyRole }),
      false,
      String(companyRole),
    );
  }
});

test('client membership is limited to bound groups', () => {
  assert.equal(
    isClientMember({ ...boundClient, isGroup: false }),
    false,
  );
  assert.equal(
    isClientMember({
      ...boundClient,
      groupActor: { found: false, role: 'client_user' },
    }),
    false,
  );
});

test('client_user can file uploads; plain members without a role cannot', () => {
  assert.equal(
    isUploadFiler({ privileged: false, groupRole: 'client_user' }),
    true,
  );
  assert.equal(
    isUploadFiler({ privileged: false, groupRole: 'they_admin' }),
    true,
  );
  assert.equal(
    isUploadFiler({ privileged: true, groupRole: null }),
    true,
  );
  assert.equal(
    isUploadFiler({ privileged: false, groupRole: 'viewer' }),
    false,
  );
});
