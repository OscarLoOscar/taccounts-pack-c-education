import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  createRecurringCommands,
  quotedDocumentReference,
} from '../src/bridge/router/lib/recurring-commands.mjs';

function harness() {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), 'lobster-recurring-quote-'),
  );
  const stateDir = path.join(root, 'accounting');
  const calls = [];
  const commands = createRecurringCommands({
    async runAcc(args) {
      calls.push(args);
      if (args[0] === 'quote' && args[1] === 'list') {
        return [{ id: 'quo_1', number: '202612080000101' }];
      }
      if (args[0] === 'quote' && args[1] === 'show') {
        return {
          party: { name: 'ABC Co.' },
          quotation: { total_cents: 100000 },
          items: [],
        };
      }
      if (args[0] === 'invoice' && args[1] === 'show') {
        return { invoice: { quote_id: 'quo_1' } };
      }
      return {};
    },
    async runAccText() {
      return '';
    },
    async sendWhatsAppMedia() {},
    async sendWhatsAppText() {},
    chatTarget() {
      return '120363000000000001@g.us';
    },
    currentGroupId() {
      return '120363000000000001@g.us';
    },
    async currentCompanyCode() {
      return 'AA';
    },
    log() {},
    errorMessage(error) {
      return String(error);
    },
    DEFAULT_ACCOUNT_ID: 'test01',
    money(value) {
      return String(value);
    },
    ensureDir() {
      fs.mkdirSync(stateDir, { recursive: true });
    },
    async persistGeneratedDocument() {},
    STATE_DIR: stateDir,
    RECURRING_FILE: path.join(stateDir, 'recurring.json'),
  });
  return {
    commands,
    calls,
    stateFile: path.join(stateDir, 'recurring.json'),
    cleanup() {
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}

test('recognises quoted quote and invoice numbers', () => {
  assert.deepEqual(
    quotedDocumentReference('🏢 AA CO.｜報價單 202612080000101'),
    { type: 'quote', number: '202612080000101' },
  );
  assert.deepEqual(
    quotedDocumentReference('🏢 AA CO.｜發票 INV-20261208-002-01'),
    { type: 'invoice', number: 'INV-20261208-002-01' },
  );
  assert.equal(quotedDocumentReference('hello'), null);
});

test('recurring create uses the replied quote as template', async () => {
  const context = harness();
  try {
    const result = await context.commands.handleRecurringCommand(
      'recurring create monthly 1 09:00',
      { accountId: 'test01' },
      { quotedText: '🏢 AA CO.｜報價單 202612080000101' },
    );
    assert.match(result.text, /Source: quote 202612080000101/);
    assert.match(result.text, /Template: 202612080000101/);
    const state = JSON.parse(fs.readFileSync(context.stateFile, 'utf8'));
    const record = Object.values(state)[0];
    assert.equal(record.sourceNumber, '202612080000101');
    assert.equal(record.templateQuote, '202612080000101');

    const duplicate =
      await context.commands.handleRecurringCommand(
        'recurring create monthly 1 09:00',
        { accountId: 'test01' },
        { quotedText: '🏢 AA CO.｜報價單 202612080000101' },
      );
    assert.match(duplicate.text, /已經有此自動出單/);
    const afterDuplicate = JSON.parse(
      fs.readFileSync(context.stateFile, 'utf8'),
    );
    assert.equal(Object.keys(afterDuplicate).length, 1);

    const missing = await context.commands.handleRecurringCommand(
      'recurring run monthly',
      { accountId: 'test01' },
      {},
    );
    assert.match(missing.text, /可用編號/);
    assert.match(missing.text, /202612080000101/);

    const run = await context.commands.handleRecurringCommand(
      'recurring run 202612080000101',
      { accountId: 'test01' },
      {},
    );
    assert.doesNotMatch(run.text, /搵唔到自動出單編號/);
  } finally {
    context.cleanup();
  }
});

test('recurring create from an invoice resolves its quote', async () => {
  const context = harness();
  try {
    const result = await context.commands.handleRecurringCommand(
      'recurring create monthly 1 09:00',
      { accountId: 'test01' },
      { quotedText: '🏢 AA CO.｜發票 INV-20261208-002-01' },
    );
    assert.match(result.text, /Source: invoice INV-20261208-002-01/);
    assert.match(result.text, /Template: 202612080000101/);
    const state = JSON.parse(fs.readFileSync(context.stateFile, 'utf8'));
    const record = Object.values(state)[0];
    assert.equal(record.sourceNumber, 'INV-20261208-002-01');
    assert.equal(record.templateQuote, '202612080000101');
  } finally {
    context.cleanup();
  }
});

test('recurring list only shows records for the current group', async () => {
  const context = harness();
  try {
    await context.commands.handleRecurringCommand(
      'recurring create monthly 1 09:00',
      { accountId: 'test01' },
      { quotedText: '🏢 AA CO.｜報價單 202612080000101' },
    );
    const state = JSON.parse(fs.readFileSync(context.stateFile, 'utf8'));
    const current = Object.values(state)[0];
    state.rec_other_group = {
      ...current,
      id: 'rec_other_group',
      groupId: '999999999999999999@g.us',
      target: '999999999999999999@g.us',
    };
    fs.writeFileSync(context.stateFile, JSON.stringify(state));
    const listed = await context.commands.handleRecurringCommand(
      'recurring list',
      { accountId: 'test01' },
      {},
    );
    assert.match(listed.text, /呢個群組/);
    assert.match(listed.text, new RegExp(current.id));
    assert.doesNotMatch(listed.text, /rec_other_group/);

    const crossGroup = await context.commands.handleRecurringCommand(
      'recurring run rec_other_group',
      { accountId: 'test01' },
      {},
    );
    assert.match(crossGroup.text, /搵唔到自動出單編號/);
    assert.doesNotMatch(crossGroup.text, /Recurring invoice failed/);
  } finally {
    context.cleanup();
  }
});
