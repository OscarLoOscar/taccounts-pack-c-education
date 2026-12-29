import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  applyRouterEnv,
  loadBridgeConfig,
} from '../src/bridge/config.ts';
import { createRouterHost } from '../src/bridge/host.ts';

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'lobster-bridge-'));
const OWNER = '+15550009009';
const ALLOWED = '+15550009007';

const config = loadBridgeConfig({
  ...process.env,
  LOBSTER_BRIDGE_HOME: ROOT,
  LOBSTER_WA_ACCOUNT: 'test01',
  LOBSTER_DEFAULT_COMPANY: 'TEST01',
  LOBSTER_OWNER_PHONE: OWNER,
  LOBSTER_CLAUDE_ENABLED: '1',
  WA_BRIDGE_TOKEN: 'test-token',
});
applyRouterEnv(config);

const accessLib = await import('../src/bridge/router/lib/access.mjs');
const accessFile = path.join(config.stateDir, 'access.json');
accessLib.ensureAccessFile(accessFile, OWNER);
const access = accessLib.loadAccess(accessFile, OWNER);
access.allowlist = [accessLib.normalizePhone(ALLOWED)];
accessLib.saveAccess(accessFile, access);

function message(text, sender = ALLOWED, extra = {}) {
  const phone = accessLib.normalizePhone(sender);
  return {
    id: `msg-${Math.random().toString(36).slice(2)}`,
    chatId: `${phone}@s.whatsapp.net`,
    senderId: `${phone}@s.whatsapp.net`,
    senderPhone: phone,
    isGroup: false,
    text,
    media: [],
    timestampMs: Date.now(),
    ...extra,
  };
}

function fakeTransport() {
  return {
    sent: [],
    media: [],
    async start() {},
    async stop() {},
    async sendText(target, text) {
      this.sent.push({ target, text });
    },
    async sendMedia(target, mediaPath, caption) {
      this.media.push({ target, mediaPath, caption });
    },
    status() {
      return {
        connected: true,
        healthState: 'healthy',
        lifecycle: 'connected',
        reconnectAttempts: 0,
        lastInboundAt: Date.now(),
        lastOutboundAt: Date.now(),
        detail: 'test',
      };
    },
    onMessage() {},
  };
}

const WAIT_TEXT = '⏳ 可能需要數分鐘，請耐心等待…';

function replies(transport) {
  return transport.sent.filter((entry) => entry.text !== WAIT_TEXT);
}

function fakeClaude() {
  return {
    calls: [],
    resets: [],
    aborts: [],
    models: new Map(),
    async run(request) {
      this.calls.push(request);
      return '自然語言回覆';
    },
    reset(chatKey) {
      this.resets.push(chatKey);
    },
    abort(chatKey) {
      this.aborts.push(chatKey);
    },
    model(chatKey) {
      return this.models.get(chatKey) ?? 'test-model';
    },
    setModel(chatKey, model) {
      this.models.set(chatKey, model);
    },
  };
}

async function makeHost() {
  const transport = fakeTransport();
  const claude = fakeClaude();
  const host = await createRouterHost(
    config,
    transport,
    claude,
    () => {},
  );
  const timer = globalThis[Symbol.for('lobster.accounting.recurringTimer')];
  if (timer) clearInterval(timer);
  return { host, transport, claude };
}

let harness;
beforeEach(async () => {
  harness = await makeHost();
});

test('routes /help through the concise help', async () => {
  await harness.host.handleMessage(message('/help'));
  const sent = replies(harness.transport);
  assert.equal(sent.length, 1);
  assert.match(sent[0].text, /📄 單據/);
  assert.match(sent[0].text, /報價 ABC Co\./);
  assert.match(sent[0].text, /配單 7 <發票號>/);
  assert.match(
    sent[0].text,
    /自動出單 新增 每月 1號 09:00/,
  );
  assert.doesNotMatch(sent[0].text, /會計公司 設管理員 98765432/);
  assert.equal(harness.claude.calls.length, 0);
});

test('/help detail shows the full command list', async () => {
  await harness.host.handleMessage(message('/help detail'));
  const sent = replies(harness.transport);
  assert.equal(sent.length, 1);
  assert.match(sent[0].text, /👤 你嘅 role:/);
  assert.match(sent[0].text, /會計公司 設管理員 98765432/);
  assert.match(sent[0].text, /群組 綁定 "AA Co\."/);
  assert.match(sent[0].text, /提醒/);
  assert.match(sent[0].text, /\/commands/);
});

test('routes /myid through the router', async () => {
  await harness.host.handleMessage(message('/myid'));
  const sent = replies(harness.transport);
  assert.equal(sent.length, 1);
  assert.match(sent[0].text, /Sender ID|Chat|Account/i);
  assert.match(sent[0].text, /Sender phone: 15550009007/);
  assert.doesNotMatch(sent[0].text, /\+15550009007/);
});

test('host /new resets the Claude session', async () => {
  await harness.host.handleMessage(message('/new', OWNER));
  const sent = replies(harness.transport);
  assert.equal(sent.length, 1);
  assert.match(sent[0].text, /已開新對話/);
  assert.equal(harness.claude.resets.length, 1);
});

test('host /model reads and writes the per-chat model', async () => {
  await harness.host.handleMessage(message('/model', OWNER));
  let sent = replies(harness.transport);
  assert.match(sent[0].text, /test-model/);
  await harness.host.handleMessage(message('/model deepseek-flash', OWNER));
  sent = replies(harness.transport);
  assert.match(sent[1].text, /已切換 model/);
  assert.equal(
    harness.claude.model(`dm:${accessLib.normalizePhone(OWNER)}`),
    'deepseek-flash',
  );
});

test('blocked senders get no reply', async () => {
  const blocked = accessLib.loadAccess(accessFile, OWNER);
  blocked.blocklist = ['15550009008'];
  accessLib.saveAccess(accessFile, blocked);
  await harness.host.handleMessage(message('/help', '+15550009008'));
  assert.equal(harness.transport.sent.length, 0);
  const restored = accessLib.loadAccess(accessFile, OWNER);
  restored.blocklist = [];
  accessLib.saveAccess(accessFile, restored);
});

test('invalid document commands get the standard guidance reply', async () => {
  for (const text of [
    '/quote',
    'quote',
    '/invoice',
    'invoice',
    '/receipt',
    'receipt',
  ]) {
    const before = harness.transport.sent.length;
    await harness.host.handleMessage(message(text));
    const sent = harness.transport.sent.slice(before);
    assert.equal(sent.length, 1, text);
    assert.equal(
      sent[0].text,
      '未符合要求，請了解再輸入。',
      text,
    );
  }
});

test('falls back to Claude for an allowed but unhandled command', async () => {
  await harness.host.handleMessage(message('/acc foo'));
  assert.equal(harness.claude.calls.length, 1);
  assert.equal(harness.claude.calls[0].text, '/acc foo');
  const sent = replies(harness.transport);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].text, '自然語言回覆');
});

test('group session keys expose the group JID to the router', async () => {
  const groupId = '120363000000000000@g.us';
  await harness.host.handleMessage({
    id: 'group-msg-1',
    chatId: groupId,
    senderId: '15550009007@s.whatsapp.net',
    senderPhone: '15550009007',
    isGroup: true,
    text: '/help',
    media: [],
    timestampMs: Date.now(),
  });
  const sent = replies(harness.transport);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].target, groupId);
});

test('/說明 routes through the Chinese help command', async () => {
  await harness.host.handleMessage(message('/說明'));
  const sent = replies(harness.transport);
  assert.equal(sent.length, 1);
  assert.match(sent[0].text, /📄 單據/);
  assert.match(sent[0].text, /報價 ABC Co\./);
});

test('/說明 全部 shows the full Chinese command list', async () => {
  await harness.host.handleMessage(message('/說明 全部'));
  const sent = replies(harness.transport);
  assert.equal(sent.length, 1);
  assert.match(sent[0].text, /會計公司 設管理員 98765432/);
  assert.match(sent[0].text, /群組 綁定 "AA Co\."/);
});

test('/我的資料 routes to myid', async () => {
  await harness.host.handleMessage(message('/我的資料'));
  const sent = replies(harness.transport);
  assert.equal(sent.length, 1);
  assert.match(sent[0].text, /Sender ID|Chat|Account/i);
  assert.match(sent[0].text, /Sender phone: 15550009007/);
});
