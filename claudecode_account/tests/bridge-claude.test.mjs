import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createClaudeRunner } from '../src/bridge/claude.ts';

function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lobster-claude-'));
  const log = path.join(root, 'args.log');
  const bin = path.join(root, 'fake-claude');
  fs.writeFileSync(
    bin,
    `#!/usr/bin/env node
const fs = require('node:fs');
fs.appendFileSync(process.env.FAKE_CLAUDE_LOG, JSON.stringify(process.argv.slice(2)) + '\\n');
process.stdout.write(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'OK response' }) + '\\n');
`,
    { mode: 0o755 },
  );
  const agentPrompt = path.join(root, 'AGENT_PROMPT.md');
  fs.writeFileSync(agentPrompt, 'test prompt');
  const sessions = path.join(root, 'sessions.json');
  const runner = createClaudeRunner({
    bin,
    projectRoot: root,
    agentPromptFile: agentPrompt,
    sessionsFile: sessions,
    model: null,
    maxBudgetUsd: 1,
    timeoutMs: 10_000,
    logger: () => {},
  });
  return { root, log, runner, sessions };
}

function recorded(log) {
  return fs
    .readFileSync(log, 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
}

test('Claude runner starts a session then resumes it', async () => {
  const { log, runner } = setup();
  process.env.FAKE_CLAUDE_LOG = log;
  const first = await runner.run({
    chatKey: 'dm:15550009007',
    text: 'hello',
    sender: '15550009007',
    isGroup: false,
  });
  assert.equal(first, 'OK response');
  const second = await runner.run({
    chatKey: 'dm:15550009007',
    text: 'again',
    sender: '15550009007',
    isGroup: false,
  });
  assert.equal(second, 'OK response');

  const calls = recorded(log);
  assert.equal(calls.length, 2);
  const firstId = calls[0][calls[0].indexOf('--session-id') + 1];
  assert.match(firstId, /^[0-9a-f-]{36}$/);
  assert.equal(calls[0].includes('--resume'), false);
  const secondId = calls[1][calls[1].indexOf('--resume') + 1];
  assert.equal(secondId, firstId);
  assert.equal(calls[1].includes('--session-id'), false);
  assert.ok(calls[0].includes('--append-system-prompt-file'));
  assert.ok(calls[0].includes('--allowedTools'));
  assert.ok(calls[0].includes('--max-budget-usd'));
});

test('Claude runner reset starts a new session', async () => {
  const { log, runner } = setup();
  process.env.FAKE_CLAUDE_LOG = log;
  await runner.run({
    chatKey: 'dm:1',
    text: 'one',
    sender: '1',
    isGroup: false,
  });
  runner.reset('dm:1');
  await runner.run({
    chatKey: 'dm:1',
    text: 'two',
    sender: '1',
    isGroup: false,
  });
  const calls = recorded(log);
  const firstId = calls[0][calls[0].indexOf('--session-id') + 1];
  const secondId = calls[1][calls[1].indexOf('--session-id') + 1];
  assert.notEqual(secondId, firstId);
});

test('Claude runner passes a per-chat model override', async () => {
  const { log, runner } = setup();
  process.env.FAKE_CLAUDE_LOG = log;
  runner.setModel('dm:1', 'deepseek-flash');
  await runner.run({
    chatKey: 'dm:1',
    text: 'one',
    sender: '1',
    isGroup: false,
  });
  const calls = recorded(log);
  assert.equal(calls[0][calls[0].indexOf('--model') + 1], 'deepseek-flash');
});
