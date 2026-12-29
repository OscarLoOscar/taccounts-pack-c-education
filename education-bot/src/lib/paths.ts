import path from 'node:path';
import { fileURLToPath } from 'node:url';

export type ProjectPaths = {
  root: string;
  platformDir: string;
  platformDb: string;
  companiesDir: string;
  dataDir: string;
  inboxDir: string;
  templatesDir: string;
  backupsDir: string;
};

const COMPANY_CODE_RE = /^[A-Z0-9]{2,8}$/;

export function assertCompanyCode(code: string): string {
  const normalized = code.trim().toUpperCase();
  if (!COMPANY_CODE_RE.test(normalized)) {
    throw new Error(
      'Company code must be 2-8 uppercase letters/digits (for example TEST01).',
    );
  }
  return normalized;
}

const DEFAULT_PROJECT_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
);

export function getProjectPaths(
  root = process.env.LOBSTER_HOME ?? DEFAULT_PROJECT_ROOT,
): ProjectPaths {
  const resolved = path.resolve(root);
  return {
    root: resolved,
    platformDir: path.join(resolved, 'platform'),
    platformDb: path.join(resolved, 'platform', 'platform.db'),
    companiesDir: path.join(resolved, 'companies'),
    dataDir: path.join(resolved, 'data'),
    inboxDir: path.join(resolved, 'data', 'inbox'),
    templatesDir: path.join(resolved, 'templates'),
    backupsDir: path.join(resolved, 'backups'),
  };
}

export function companyDir(root: string, code: string): string {
  return path.join(root, 'companies', assertCompanyCode(code));
}

export function companyDbPath(root: string, code: string): string {
  return path.join(companyDir(root, code), 'accounting.db');
}
