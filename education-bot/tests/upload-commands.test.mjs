import test from 'node:test';
import assert from 'node:assert/strict';
import { createUploadCommands } from '../src/bridge/router/lib/upload-commands.mjs';

function harness(fileType = 'other') {
  const calls = [];
  const commands = createUploadCommands({
    async runAcc(args) {
      calls.push(args);
      if (args[0] === 'group') {
        return {
          found: true,
          company: { code: 'AA' },
          role: 'they_admin',
        };
      }
      if (args[0] === 'upload' && args[1] === 'list') {
        return {
          found: true,
          batch: { id: 'batch-1' },
          items: [{
            sequence_no: 1,
            status: 'ready_to_confirm',
            file_type: fileType,
          }],
        };
      }
      if (args[0] === 'upload' && args[1] === 'file') {
        return {
          prepared: [{ sequence_no: 1, extraction_json: '{}' }],
          skipped: [],
        };
      }
      return {};
    },
    async sendWhatsAppMedia() {},
    async waitForUploadIntake() {
      return true;
    },
    currentGroupId() {
      return '120363000000000001@g.us';
    },
    money(value) {
      return String(value);
    },
    formatUploadBatchCard() {
      return '';
    },
    log() {},
    errorMessage(error) {
      return String(error);
    },
    DEFAULT_ACCOUNT_ID: 'test01',
  });
  return { commands, calls };
}

function ctx() {
  return { accountId: 'test01', senderId: '85266771933' };
}

test('upload /file defaults to archive-only other type', async () => {
  const { commands, calls } = harness();
  const result = await commands.handleUploadFileCommand(
    'file',
    ctx(),
    {},
    true,
  );
  assert.match(result.text, /已準備/);
  const fileCall = calls.find(
    (args) => args[0] === 'upload' && args[1] === 'file',
  );
  assert.ok(fileCall);
  assert.equal(fileCall[fileCall.indexOf('--type') + 1], 'other');
});

test('upload /file receipt is explicit', async () => {
  const { commands, calls } = harness();
  await commands.handleUploadFileCommand('file 1 receipt', ctx(), {}, true);
  const fileCall = calls.find(
    (args) => args[0] === 'upload' && args[1] === 'file',
  );
  assert.equal(fileCall[fileCall.indexOf('--type') + 1], 'receipt');
  assert.equal(fileCall[fileCall.indexOf('--items') + 1], '1');
});

test('match only works for explicit receipt items', async () => {
  const { commands, calls } = harness('other');
  const result = await commands.handleUploadMatchCommand(
    'match 1 INV-20261208-002-01',
    ctx(),
    {},
    true,
  );
  assert.match(result.text, /只限收據/);
  assert.equal(
    calls.some((args) => args[0] === 'upload' && args[1] === 'match'),
    false,
  );
});

test('match accepts a receipt item', async () => {
  const { commands, calls } = harness('receipt');
  await commands.handleUploadMatchCommand(
    'match 1 INV-20261208-002-01',
    ctx(),
    {},
    true,
  );
  assert.equal(
    calls.some((args) => args[0] === 'upload' && args[1] === 'match'),
    true,
  );
});
