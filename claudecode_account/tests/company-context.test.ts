import test from 'node:test';
import assert from 'node:assert/strict';
import {
  companyContextLine,
  companyLabel,
  companyReplyPrefix,
  decideCompanySwitch,
  partyNumberReference,
} from '../src/bridge/company-context.ts';

const test01 = {
  code: 'TEST01',
  companyNo: '000',
  legalName: 'openclaw_account',
};
const dfg = {
  code: 'CLIENT01',
  companyNo: '001',
  legalName: 'CLIENT01',
};

test('formats a company label with code, number, and name', () => {
  assert.equal(companyLabel(test01), 'TEST01 (000) — openclaw_account');
  assert.equal(companyLabel(dfg), 'CLIENT01 (001)');
  assert.equal(companyContextLine(test01, 'group'), '🏢 目前公司（group 綁定）\nTEST01 (000) — openclaw_account');
  assert.equal(companyContextLine(test01, 'dm'), '🏢 目前公司（DM）\nTEST01 (000) — openclaw_account');
  assert.equal(companyReplyPrefix('TEST01', true), '🏢 TEST01\n');
  assert.equal(
    companyReplyPrefix('TEST01', true, 'Test Company'),
    '🏢 Test Company\n',
  );
  assert.equal(companyReplyPrefix('TEST01', false), '');
});

test('recognises 3-digit party references', () => {
  assert.equal(partyNumberReference('001'), '001');
  assert.equal(partyNumberReference('#002'), '002');
  assert.equal(partyNumberReference('Watsons Water'), null);
  assert.equal(partyNumberReference('1'), null);
  assert.equal(partyNumberReference('ABCD'), null);
});

test('group company switching is bound to the group', () => {
  assert.deepEqual(
    decideCompanySwitch({
      isGroup: false,
      boundCompany: null,
      requestedCode: 'CLIENT01',
    }),
    { action: 'switch', code: 'CLIENT01' },
  );

  const unbound = decideCompanySwitch({
    isGroup: true,
    boundCompany: null,
    requestedCode: 'TEST01',
  });
  assert.equal(unbound.action, 'unbound');

  const already = decideCompanySwitch({
    isGroup: true,
    boundCompany: 'TEST01',
    requestedCode: 'TEST01',
  });
  assert.equal(already.action, 'already');
  if (already.action === 'already') {
    assert.match(already.message, /已經係 TEST01/);
  }

  const blocked = decideCompanySwitch({
    isGroup: true,
    boundCompany: 'TEST01',
    requestedCode: 'CLIENT01',
  });
  assert.equal(blocked.action, 'blocked');
  if (blocked.action === 'blocked') {
    assert.match(blocked.message, /已綁定 TEST01/);
    assert.match(blocked.message, /\/group bind CLIENT01/);
  }
});
