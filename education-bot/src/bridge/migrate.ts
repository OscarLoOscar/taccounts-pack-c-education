import fs from 'node:fs';
import path from 'node:path';
import type { BridgeConfig } from './config.ts';

function ensureDir(directory: string): void {
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
}

function copyFileIfMissing(source: string, target: string): boolean {
  if (fs.existsSync(target) || !fs.existsSync(source)) return false;
  ensureDir(path.dirname(target));
  fs.copyFileSync(source, target);
  try {
    fs.chmodSync(target, 0o600);
  } catch {
    // Best effort.
  }
  return true;
}

function copyTreeIfMissing(source: string, target: string): boolean {
  if (fs.existsSync(target) || !fs.existsSync(source)) return false;
  ensureDir(path.dirname(target));
  fs.cpSync(source, target, { recursive: true });
  return true;
}

function copyDirEntriesIfMissing(source: string, target: string): boolean {
  if (!fs.existsSync(source)) return false;
  ensureDir(target);
  let copied = false;
  for (const entry of fs.readdirSync(source)) {
    const from = path.join(source, entry);
    const to = path.join(target, entry);
    if (fs.existsSync(to)) continue;
    fs.cpSync(from, to, { recursive: true });
    copied = true;
  }
  return copied;
}

/**
 * One-time, non-destructive migration from the old OpenClaw layout.
 * Existing files in the new bridge home always win.
 */
export function migrateLegacyState(config: BridgeConfig): string[] {
  const actions: string[] = [];
  ensureDir(config.stateDir);
  for (const file of [
    'access.json',
    'reminders.json',
    'recurring.json',
    'last-receipt.json',
    'pending-invoice.json',
  ]) {
    if (
      copyFileIfMissing(
        path.join(config.legacyStateDir, file),
        path.join(config.stateDir, file),
      )
    ) {
      actions.push(`state:${file}`);
    }
  }

  for (const name of [
    'AGENTS.md',
    'SOUL.md',
    'USER.md',
    'DREAMS.md',
    'IDENTITY.md',
    'memory',
    'skills',
  ]) {
    if (
      copyTreeIfMissing(
        path.join(config.legacyWorkspaceDir, name),
        path.join(config.workspaceDir, name),
      )
    ) {
      actions.push(`workspace:${name}`);
    }
  }

  if (
    !fs.existsSync(path.join(config.whatsappAuthDir, 'creds.json')) &&
    fs.existsSync(path.join(config.legacyAuthDir, 'creds.json'))
  ) {
    if (copyDirEntriesIfMissing(config.legacyAuthDir, config.whatsappAuthDir)) {
      actions.push('whatsapp-auth');
    }
  }
  return actions;
}
