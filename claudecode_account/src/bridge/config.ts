import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export type BridgeConfig = {
  projectRoot: string;
  bridgeHome: string;
  stateDir: string;
  inboundMediaDir: string;
  outboundMediaDir: string;
  stagedMediaDir: string;
  workspaceDir: string;
  whatsappAuthDir: string;
  legacyStateDir: string;
  legacyWorkspaceDir: string;
  legacyAuthDir: string;
  accountId: string;
  defaultCompany: string;
  ownerPhone: string;
  port: number;
  controlToken: string;
  claudeBin: string;
  claudeEnabled: boolean;
  claudeModel: string | null;
  claudeMaxBudgetUsd: number;
  claudeTimeoutMs: number;
  agentPromptFile: string;
  sessionsFile: string;
  logFile: string;
};

const PROJECT_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
);

function positiveInt(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function ensureDir(directory: string): void {
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  try {
    fs.chmodSync(directory, 0o700);
  } catch {
    // Best-effort permissions.
  }
}

export function readOrCreateToken(file: string): string {
  try {
    const existing = fs.readFileSync(file, 'utf8').trim();
    if (existing) return existing;
  } catch {
    // Create a new token below.
  }
  const token = crypto.randomBytes(32).toString('hex');
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, `${token}\n`, { mode: 0o600 });
  return token;
}

export function loadBridgeConfig(
  env: NodeJS.ProcessEnv = process.env,
): BridgeConfig {
  const bridgeHome =
    env.LOBSTER_BRIDGE_HOME ?? path.join(os.homedir(), '.claudecode-accounting');
  const accountId = env.LOBSTER_WA_ACCOUNT ?? 'test01';
  const stateDir = env.LOBSTER_STATE_DIR ?? path.join(bridgeHome, 'accounting');
  const inboundMediaDir =
    env.LOBSTER_INBOUND_MEDIA_DIR ?? path.join(bridgeHome, 'media', 'inbound');
  const outboundMediaDir =
    env.LOBSTER_OUTBOUND_MEDIA_DIR ??
    path.join(bridgeHome, 'media', 'outbound');
  const stagedMediaDir =
    env.LOBSTER_STAGED_MEDIA_DIR ?? path.join(bridgeHome, 'media', 'staged');
  const workspaceDir =
    env.LOBSTER_WORKSPACE_DIR ??
    path.join(bridgeHome, `workspace-${accountId}`);
  const whatsappAuthDir =
    env.LOBSTER_WA_AUTH_DIR ?? path.join(bridgeHome, 'whatsapp', accountId);

  for (const directory of [
    bridgeHome,
    stateDir,
    inboundMediaDir,
    outboundMediaDir,
    stagedMediaDir,
    workspaceDir,
    whatsappAuthDir,
    path.join(bridgeHome, 'logs'),
  ]) {
    ensureDir(directory);
  }

  const token =
    env.WA_BRIDGE_TOKEN ??
    readOrCreateToken(path.join(bridgeHome, 'bridge-token'));
  const projectRoot = env.LOBSTER_PROJECT_ROOT ?? PROJECT_ROOT;
  const maxBudget = Number(env.LOBSTER_CLAUDE_MAX_BUDGET_USD ?? '1');

  return {
    projectRoot,
    bridgeHome,
    stateDir,
    inboundMediaDir,
    outboundMediaDir,
    stagedMediaDir,
    workspaceDir,
    whatsappAuthDir,
    legacyStateDir: path.join(os.homedir(), '.openclaw', 'accounting'),
    legacyWorkspaceDir: path.join(
      os.homedir(),
      '.openclaw',
      `workspace-${accountId}`,
    ),
    legacyAuthDir: path.join(
      os.homedir(),
      '.openclaw',
      'credentials',
      'whatsapp',
      accountId,
    ),
    accountId,
    defaultCompany: env.LOBSTER_DEFAULT_COMPANY ?? 'TEST01',
    ownerPhone: env.LOBSTER_OWNER_PHONE ?? '+15550009009',
    port: positiveInt(env.WA_BRIDGE_PORT, 18790),
    controlToken: token,
    claudeBin: env.LOBSTER_CLAUDE_BIN ?? 'claude',
    claudeEnabled: env.LOBSTER_CLAUDE_ENABLED !== '0',
    claudeModel: env.LOBSTER_CLAUDE_MODEL?.trim() || null,
    claudeMaxBudgetUsd:
      Number.isFinite(maxBudget) && maxBudget > 0 ? maxBudget : 1,
    claudeTimeoutMs: positiveInt(env.LOBSTER_CLAUDE_TIMEOUT_MS, 300_000),
    agentPromptFile: path.join(projectRoot, 'bridge', 'AGENT_PROMPT.md'),
    sessionsFile: path.join(stateDir, 'claude-sessions.json'),
    logFile: path.join(bridgeHome, 'logs', 'bridge.log'),
  };
}

export function applyRouterEnv(config: BridgeConfig): void {
  process.env.LOBSTER_PROJECT_ROOT = config.projectRoot;
  process.env.LOBSTER_BRIDGE_HOME = config.bridgeHome;
  process.env.LOBSTER_STATE_DIR = config.stateDir;
  process.env.LOBSTER_INBOUND_MEDIA_DIR = config.inboundMediaDir;
  process.env.LOBSTER_OUTBOUND_MEDIA_DIR = config.outboundMediaDir;
  process.env.LOBSTER_WORKSPACE_DIR = config.workspaceDir;
  process.env.LOBSTER_WA_AUTH_DIR = config.whatsappAuthDir;
  process.env.LOBSTER_WA_ACCOUNT = config.accountId;
  process.env.LOBSTER_DEFAULT_COMPANY = config.defaultCompany;
  process.env.LOBSTER_OWNER_PHONE = config.ownerPhone;
  process.env.LOBSTER_ACC = path.join(config.projectRoot, 'bin', 'acc');
  process.env.LOBSTER_WA_CLI = path.join(config.projectRoot, 'bin', 'wa');
  process.env.WA_BRIDGE_PORT = String(config.port);
  process.env.WA_BRIDGE_TOKEN = config.controlToken;
}
