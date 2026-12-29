import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { migrateLegacyState } from '../src/bridge/migrate.ts';

function config(root) {
  return {
    stateDir: path.join(root, 'new', 'accounting'),
    legacyStateDir: path.join(root, 'old', 'accounting'),
    workspaceDir: path.join(root, 'new', 'workspace-test01'),
    legacyWorkspaceDir: path.join(root, 'old', 'workspace-test01'),
    whatsappAuthDir: path.join(root, 'new', 'whatsapp', 'test01'),
    legacyAuthDir: path.join(root, 'old', 'whatsapp', 'test01'),
  };
}

test('migrates legacy state, workspace, and WhatsApp auth once', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lobster-migrate-'));
  const cfg = config(root);
  fs.mkdirSync(cfg.legacyStateDir, { recursive: true });
  fs.writeFileSync(path.join(cfg.legacyStateDir, 'access.json'), '{"owner":"1"}');
  fs.writeFileSync(path.join(cfg.legacyStateDir, 'receipt-hook.log'), 'skip');
  fs.mkdirSync(path.join(cfg.legacyWorkspaceDir, 'memory'), { recursive: true });
  fs.writeFileSync(path.join(cfg.legacyWorkspaceDir, 'AGENTS.md'), 'agents');
  fs.writeFileSync(path.join(cfg.legacyWorkspaceDir, 'memory', 'day.md'), 'day');
  fs.mkdirSync(cfg.legacyAuthDir, { recursive: true });
  fs.writeFileSync(path.join(cfg.legacyAuthDir, 'creds.json'), '{"me":true}');
  fs.writeFileSync(path.join(cfg.legacyAuthDir, 'lid-mapping-1_reverse.json'), '"852"');

  const actions = migrateLegacyState(cfg);
  assert.ok(actions.includes('state:access.json'));
  assert.ok(actions.includes('workspace:AGENTS.md'));
  assert.ok(actions.includes('workspace:memory'));
  assert.ok(actions.includes('whatsapp-auth'));
  assert.equal(
    fs.readFileSync(path.join(cfg.stateDir, 'access.json'), 'utf8'),
    '{"owner":"1"}',
  );
  assert.equal(fs.existsSync(path.join(cfg.stateDir, 'receipt-hook.log')), false);
  assert.equal(
    fs.readFileSync(path.join(cfg.workspaceDir, 'memory', 'day.md'), 'utf8'),
    'day',
  );
  assert.equal(
    fs.readFileSync(path.join(cfg.whatsappAuthDir, 'creds.json'), 'utf8'),
    '{"me":true}',
  );

  // A second run must not overwrite new state.
  fs.writeFileSync(path.join(cfg.stateDir, 'access.json'), '{"owner":"new"}');
  const again = migrateLegacyState(cfg);
  assert.equal(again.length, 0);
  assert.equal(
    fs.readFileSync(path.join(cfg.stateDir, 'access.json'), 'utf8'),
    '{"owner":"new"}',
  );
});
