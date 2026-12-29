import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  checkDueReminders,
  handleRemind,
  loadReminders,
  msToWhen,
  parseOnce,
  saveReminders,
} from '../src/bridge/router/lib/reminders.mjs';

function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lobster-reminders-'));
  const file = path.join(root, 'reminders.json');
  return {
    root,
    file,
    context: {
      file,
      chatKey: 'chat-1',
      target: '+15550009007',
      channel: 'whatsapp',
      accountId: 'test01',
      sender: '15550009007',
    },
    cleanup: () => fs.rmSync(root, { recursive: true, force: true }),
  };
}

test('parses supported one-off date formats', () => {
  const cases = [
    ['9-Mar-2027 10:00 x', '2027-03-09T10:00'],
    ['2027-03-10 11:30 x', '2027-03-10T11:30'],
    ['27年3月11日 12:00 x', '2027-03-11T12:00'],
    ['9/3/2027 14:00 x', '2027-03-09T14:00'],
  ];
  for (const [input, when] of cases) {
    assert.equal(parseOnce(input)?.when, when);
  }
});

test('adds, lists, edits and deletes reminders per chat', () => {
  const { file, context, cleanup } = setup();
  try {
    assert.match(
      handleRemind('9-Mar-2027 10:00 開會', context),
      /已加入提醒/,
    );
    assert.match(
      handleRemind('everyday 09:00 飲水', context),
      /已加入每日提醒/,
    );
    assert.match(
      handleRemind('weekly 週一 09:30 開會', context),
      /已加入每週提醒/,
    );
    assert.match(
      handleRemind('monthly 1號 10:00 交租', context),
      /已加入每月提醒/,
    );
    assert.match(
      handleRemind('news 08:00 AI 新聞', context),
      /已加入每日推送/,
    );

    const list = handleRemind('list', context);
    assert.match(list, /共 5 項/);
    assert.match(list, /飲水/);
    assert.match(list, /AI 新聞/);

    assert.match(handleRemind('Del 1', context), /已刪除/);
    assert.match(handleRemind('Del 飲水', context), /已刪除「飲水」/);

    const remaining = handleRemind('list', context);
    assert.match(remaining, /共 3 項/);

    assert.match(
      handleRemind('交租 改為 10-Mar-2027 11:00', context),
      /已將「交租」改為/,
    );
    assert.equal(loadReminders(file).length, 3);
  } finally {
    cleanup();
  }
});

test('a reminder is not visible to another chat', () => {
  const { context, cleanup } = setup();
  try {
    handleRemind('9-Mar-2027 10:00 開會', context);
    assert.match(
      handleRemind('list', { ...context, chatKey: 'chat-2' }),
      /你未有設定任何提醒/,
    );
  } finally {
    cleanup();
  }
});

test('due one-off reminders send once and are removed', async () => {
  const { file, context, cleanup } = setup();
  try {
    const reminders = loadReminders(file);
    reminders.push({
      id: 'due-1',
      chatKey: context.chatKey,
      target: context.target,
      accountId: context.accountId,
      type: 'once',
      when: msToWhen(Date.now() - 1_000),
      text: 'due now',
      lastFired: null,
      retryAfter: 0,
    });
    saveReminders(file, reminders);

    const sent = [];
    await checkDueReminders({
      file,
      sendMessage: async (reminder) => {
        sent.push(reminder.text);
        return true;
      },
      log: () => {},
    });

    assert.equal(sent.length, 1);
    assert.match(sent[0], /due now/);
    assert.equal(loadReminders(file).length, 0);
  } finally {
    cleanup();
  }
});
