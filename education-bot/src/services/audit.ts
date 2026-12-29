import type { Db } from '../db/connection.ts';
import { isValidISODate, nowISO } from '../lib/dates.ts';
import { newId } from '../lib/ids.ts';

export type AuditInput = {
  actorUserId?: string | null;
  action: string;
  entityType?: string | null;
  entityId?: string | null;
  before?: unknown;
  after?: unknown;
};

/**
 * Append-only company audit log. Call this inside the same transaction as the
 * change it describes.
 */
export function auditCompany(db: Db, input: AuditInput): void {
  db.prepare(
    `INSERT INTO audit_log
       (id, actor_user_id, action, entity_type, entity_id,
        before_json, after_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    newId('aud'),
    input.actorUserId ?? null,
    input.action,
    input.entityType ?? null,
    input.entityId ?? null,
    input.before === undefined ? null : JSON.stringify(input.before),
    input.after === undefined ? null : JSON.stringify(input.after),
    nowISO(),
  );
}

export type AuditLogRow = {
  id: string;
  actor_user_id: string | null;
  action: string;
  entity_type: string | null;
  entity_id: string | null;
  before_json: string | null;
  after_json: string | null;
  created_at: string;
};

export type AuditListInput = {
  from?: string;
  to?: string;
  action?: string;
  entityType?: string;
  entityId?: string;
  limit?: number;
};

export function listAuditLog(
  db: Db,
  input: AuditListInput = {},
): AuditLogRow[] {
  if (input.from && !isValidISODate(input.from)) {
    throw new Error(`Invalid audit from date: ${input.from}`);
  }
  if (input.to && !isValidISODate(input.to)) {
    throw new Error(`Invalid audit to date: ${input.to}`);
  }
  const limit = input.limit ?? 500;
  if (!Number.isInteger(limit) || limit <= 0 || limit > 5000) {
    throw new Error('Audit limit must be between 1 and 5000.');
  }

  const clauses: string[] = [];
  const params: Array<string | number> = [];
  if (input.from) {
    clauses.push('substr(created_at, 1, 10) >= ?');
    params.push(input.from);
  }
  if (input.to) {
    clauses.push('substr(created_at, 1, 10) <= ?');
    params.push(input.to);
  }
  if (input.action) {
    clauses.push('action LIKE ?');
    params.push(`${input.action}%`);
  }
  if (input.entityType) {
    clauses.push('entity_type = ?');
    params.push(input.entityType);
  }
  if (input.entityId) {
    clauses.push('entity_id = ?');
    params.push(input.entityId);
  }
  params.push(limit);

  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  return db
    .prepare(
      `SELECT * FROM audit_log
       ${where}
       ORDER BY created_at DESC, id DESC
       LIMIT ?`,
    )
    .all(...params) as AuditLogRow[];
}

function csvValue(value: unknown): string {
  const text = value === null || value === undefined ? '' : String(value);
  return /[",\n\r]/.test(text)
    ? `"${text.replaceAll('"', '""')}"`
    : text;
}

export function auditLogToCsv(rows: AuditLogRow[]): string {
  const header = [
    'created_at',
    'action',
    'entity_type',
    'entity_id',
    'actor_user_id',
    'before_json',
    'after_json',
  ];
  const lines = [header.join(',')];
  for (const row of rows) {
    lines.push(
      [
        row.created_at,
        row.action,
        row.entity_type,
        row.entity_id,
        row.actor_user_id,
        row.before_json,
        row.after_json,
      ]
        .map(csvValue)
        .join(','),
    );
  }
  return `${lines.join('\n')}\n`;
}
