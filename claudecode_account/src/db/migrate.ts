import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Db } from './connection.ts';
import { withTransaction } from './connection.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_ROOT = path.join(HERE, 'migrations');

export type MigrationKind = 'platform' | 'company';

type MigrationRow = { version: string };

/**
 * Apply every pending SQL migration for one database kind.
 * Safe to call repeatedly.
 */
export function runMigrations(db: Db, kind: MigrationKind): string[] {
  db.exec(
    'CREATE TABLE IF NOT EXISTS schema_migrations (version TEXT PRIMARY KEY, applied_at TEXT NOT NULL);',
  );

  const directory = path.join(MIGRATIONS_ROOT, kind);
  if (!fs.existsSync(directory)) {
    throw new Error(`Migration directory not found: ${directory}`);
  }

  const files = fs
    .readdirSync(directory)
    .filter((file) => file.endsWith('.sql'))
    .sort();

  const appliedRows = db
    .prepare('SELECT version FROM schema_migrations')
    .all() as MigrationRow[];
  const applied = new Set(appliedRows.map((row) => row.version));
  const newlyApplied: string[] = [];

  for (const file of files) {
    if (applied.has(file)) {
      continue;
    }

    const sql = fs.readFileSync(path.join(directory, file), 'utf8');
    withTransaction(db, () => {
      db.exec(sql);
      db.prepare(
        'INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)',
      ).run(file, new Date().toISOString());
    });
    newlyApplied.push(file);
  }

  return newlyApplied;
}

export function listPendingMigrations(
  db: Db,
  kind: MigrationKind,
): string[] {
  db.exec(
    'CREATE TABLE IF NOT EXISTS schema_migrations (version TEXT PRIMARY KEY, applied_at TEXT NOT NULL);',
  );
  const directory = path.join(MIGRATIONS_ROOT, kind);
  if (!fs.existsSync(directory)) {
    throw new Error(`Migration directory not found: ${directory}`);
  }
  const files = fs
    .readdirSync(directory)
    .filter((file) => file.endsWith('.sql'))
    .sort();
  const appliedRows = db
    .prepare('SELECT version FROM schema_migrations')
    .all() as MigrationRow[];
  const applied = new Set(appliedRows.map((row) => row.version));
  return files.filter((file) => !applied.has(file));
}
