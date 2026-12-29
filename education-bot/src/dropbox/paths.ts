import path from 'node:path';
import { assertCompanyCode } from '../lib/paths.ts';

/**
 * Dropbox API paths are absolute and use forward slashes.
 * For an App Folder app the API root is "/" (the app folder itself).
 * For a Full Dropbox app the root can be "/Apps/LobsterAccounting-Test".
 */
export function normalizeDropboxPath(input: string): string {
  let value = input.trim();
  if (!value) {
    value = '/';
  }
  value = value.replaceAll('\\', '/');
  if (!value.startsWith('/')) {
    value = `/${value}`;
  }
  const parts: string[] = [];
  for (const part of value.split('/')) {
    if (!part || part === '.') {
      continue;
    }
    if (part === '..') {
      throw new Error('Dropbox path cannot contain "..".');
    }
    parts.push(part);
  }
  return `/${parts.join('/')}`;
}

export function joinDropboxPath(root: string, ...parts: string[]): string {
  const normalizedRoot = normalizeDropboxPath(root);
  const suffix = parts
    .map((part) => part.replace(/^\/+|\/+$/g, ''))
    .filter(Boolean)
    .join('/');
  if (!suffix) {
    return normalizedRoot;
  }
  return normalizeDropboxPath(
    normalizedRoot === '/' ? `/${suffix}` : `${normalizedRoot}/${suffix}`,
  );
}

export function sanitizeFilename(filename: string): string {
  const base = path.basename(filename).trim();
  if (
    !base ||
    base === '.' ||
    base === '..' ||
    base.includes('/') ||
    base.includes('\\') ||
    base.includes('\0')
  ) {
    throw new Error(`Invalid filename: ${filename}`);
  }
  return base;
}

export function companyRoot(testRoot: string, companyCode: string): string {
  return joinDropboxPath(
    testRoot,
    'companies',
    assertCompanyCode(companyCode),
  );
}

export function quotationPath(
  root: string,
  quoteNumber: string,
  filename: string,
): string {
  return joinDropboxPath(
    root,
    'quotations',
    quoteNumber,
    sanitizeFilename(filename),
  );
}

export function invoicePath(
  root: string,
  invoiceNumber: string,
  filename: string,
): string {
  return joinDropboxPath(
    root,
    'invoices',
    invoiceNumber,
    sanitizeFilename(filename),
  );
}

export function receiptPath(
  root: string,
  receiptNumber: string,
  filename: string,
): string {
  return joinDropboxPath(
    root,
    'receipts',
    receiptNumber,
    sanitizeFilename(filename),
  );
}

export function billPath(
  root: string,
  billNumber: string,
  filename: string,
): string {
  return joinDropboxPath(
    root,
    'bills',
    billNumber,
    sanitizeFilename(filename),
  );
}

export function creditNotePath(
  root: string,
  creditNoteNumber: string,
  filename: string,
): string {
  return joinDropboxPath(
    root,
    'credit-notes',
    creditNoteNumber,
    sanitizeFilename(filename),
  );
}

export function inboxPath(root: string, filename?: string): string {
  return filename
    ? joinDropboxPath(root, 'inbox', sanitizeFilename(filename))
    : joinDropboxPath(root, 'inbox');
}

export function backupPath(
  testRoot: string,
  companyCode: string,
  filename: string,
): string {
  return joinDropboxPath(
    testRoot,
    'backups',
    assertCompanyCode(companyCode),
    sanitizeFilename(filename),
  );
}

export function parentDropboxPath(filePath: string): string {
  const normalized = normalizeDropboxPath(filePath);
  const parts = normalized.split('/').filter(Boolean);
  parts.pop();
  return parts.length ? `/${parts.join('/')}` : '/';
}

/**
 * Accept either a path relative to the company root or an absolute path that
 * is already inside the company root.
 */
export function resolveCompanyDropboxPath(
  companyRootPath: string,
  input: string,
): string {
  const root = normalizeDropboxPath(companyRootPath);
  const normalized = normalizeDropboxPath(input);
  if (
    root === '/' ||
    normalized === root ||
    normalized.startsWith(`${root}/`)
  ) {
    return normalized;
  }
  return joinDropboxPath(root, input);
}
