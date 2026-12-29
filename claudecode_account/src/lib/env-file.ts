import fs from 'node:fs';
import { generateSecretKey } from './crypto.ts';

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Add or replace one KEY=VALUE line without touching any other line.
 * The file is kept at 0600 because it contains secrets.
 */
export function upsertEnvValue(
  filePath: string,
  key: string,
  value: string,
): void {
  let text = fs.existsSync(filePath)
    ? fs.readFileSync(filePath, 'utf8')
    : '';
  const line = `${key}=${value}`;
  const pattern = new RegExp(`^${escapeRegExp(key)}=.*$`, 'm');
  if (pattern.test(text)) {
    text = text.replace(pattern, line);
  } else {
    text += `${text && !text.endsWith('\n') ? '\n' : ''}${line}\n`;
  }
  fs.writeFileSync(filePath, text, { mode: 0o600 });
  fs.chmodSync(filePath, 0o600);
}

export function getOrCreateSecretKey(envPath: string): string {
  const existing = process.env.LOBSTER_SECRET_KEY?.trim();
  if (existing) {
    return existing;
  }
  const key = generateSecretKey();
  upsertEnvValue(envPath, 'LOBSTER_SECRET_KEY', key);
  process.env.LOBSTER_SECRET_KEY = key;
  return key;
}
