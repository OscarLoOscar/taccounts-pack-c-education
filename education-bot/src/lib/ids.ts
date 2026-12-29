import { randomUUID } from 'node:crypto';

export function newId(prefix: string): string {
  const clean = prefix.trim().toLowerCase().replace(/[^a-z0-9_]/g, '');
  if (!clean) {
    throw new Error('ID prefix is required.');
  }
  return `${clean}_${randomUUID()}`;
}
