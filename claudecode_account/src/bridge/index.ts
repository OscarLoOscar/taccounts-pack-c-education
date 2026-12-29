import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { applyRouterEnv, loadBridgeConfig } from './config.ts';
import { createBaileysTransport } from './baileys.ts';
import { createClaudeRunner } from './claude.ts';
import { createControlServer } from './control-server.ts';
import { createRouterHost } from './host.ts';
import { migrateLegacyState } from './migrate.ts';
import type { Logger } from './transport.ts';

function ensureDir(directory: string): void {
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
}

function openClawGatewayRunning(): boolean {
  try {
    execFileSync('/usr/bin/pgrep', ['-f', 'openclaw.*gateway --port'], {
      stdio: 'ignore',
    });
    return true;
  } catch {
    return false;
  }
}

function createLogger(file: string): Logger {
  ensureDir(path.dirname(file));
  return (line: string) => {
    const stamped = `[${new Date().toISOString()}] ${line}`;
    try {
      fs.appendFileSync(file, `${stamped}\n`, { mode: 0o600 });
    } catch {
      // Logging must never crash the bridge.
    }
    // eslint-disable-next-line no-console
    console.log(stamped);
  };
}

async function main(): Promise<void> {
  const config = loadBridgeConfig();
  applyRouterEnv(config);
  const logger = createLogger(config.logFile);
  if (
    openClawGatewayRunning() &&
    process.env.LOBSTER_ALLOW_PARALLEL !== '1'
  ) {
    logger(
      'refusing to start: an OpenClaw gateway is still running and owns the WhatsApp session. Stop it first (scripts/cutover-openclaw-to-bridge.sh --yes) or set LOBSTER_ALLOW_PARALLEL=1 for a separate account.',
    );
    process.exit(1);
  }
  const migrated = migrateLegacyState(config);
  if (migrated.length) {
    logger(`migrated legacy state: ${migrated.join(', ')}`);
  }
  logger(
    `bridge starting account=${config.accountId} home=${config.bridgeHome} port=${config.port} claude=${config.claudeEnabled}`,
  );
  if (config.claudeEnabled && !fs.existsSync(config.agentPromptFile)) {
    logger(`warning: agent prompt missing at ${config.agentPromptFile}`);
  }

  const transport = createBaileysTransport({
    authDir: config.whatsappAuthDir,
    inboundMediaDir: config.inboundMediaDir,
    accountId: config.accountId,
    logger,
  });
  const claude = createClaudeRunner({
    bin: config.claudeBin,
    projectRoot: config.projectRoot,
    agentPromptFile: config.agentPromptFile,
    sessionsFile: config.sessionsFile,
    model: config.claudeModel,
    maxBudgetUsd: config.claudeMaxBudgetUsd,
    timeoutMs: config.claudeTimeoutMs,
    logger,
  });
  const host = await createRouterHost(config, transport, claude, logger);
  transport.onMessage((message) => {
    void host.handleMessage(message);
  });

  const control = createControlServer(
    {
      port: config.port,
      token: config.controlToken,
      outboundMediaDir: config.outboundMediaDir,
    },
    transport,
    logger,
  );
  await control.start();
  await transport.start();

  const shutdown = async (signal: string) => {
    logger(`bridge stopping signal=${signal}`);
    await control.stop();
    await transport.stop();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('unhandledRejection', (reason) => {
    logger(
      `unhandled rejection: ${
        reason instanceof Error ? reason.stack ?? reason.message : String(reason)
      }`,
    );
  });
  logger('bridge ready. Scan the QR code above if this is the first run.');
}

main().catch((error) => {
  // eslint-disable-next-line no-console
  console.error(error);
  process.exit(1);
});
