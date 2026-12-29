import type { Db } from '../db/connection.ts';
import {
  addDays,
  assertISODate,
  daysBetween,
  nowISO,
  todayISO,
} from '../lib/dates.ts';
import { newId } from '../lib/ids.ts';
import { auditCompany } from './audit.ts';

export const DEFAULT_REMIND_DAYS = [30, 14, 7];

export type RenewalRow = {
  id: string;
  upload_item_id: string | null;
  document_id: string | null;
  document_type: string;
  reference_no: string | null;
  entity_name: string | null;
  expiry_date: string;
  remind_days: string;
  target_group_jid: string | null;
  account_id: string | null;
  status: string;
  last_reminded_for: string;
  created_at: string;
  updated_at: string;
};

export type RenewalInput = {
  uploadItemId?: string | null;
  documentId?: string | null;
  documentType?: string;
  referenceNo?: string | null;
  entityName?: string | null;
  expiryDate: string;
  remindDays?: number[];
  targetGroupJid?: string | null;
  accountId?: string | null;
};

export function parseRemindDays(
  value: string | number[] | null | undefined,
): number[] {
  const raw = Array.isArray(value)
    ? value
    : String(value ?? '')
        .split(',')
        .map((item) => item.trim())
        .filter((item) => item !== '')
        .map((item) => Number(item));
  const days = [
    ...new Set(
      raw.filter(
        (day) =>
          Number.isInteger(day) && day >= 0 && day <= 3650,
      ),
    ),
  ].sort((a, b) => b - a);
  return days.length ? days : [...DEFAULT_REMIND_DAYS];
}

function loadRenewal(db: Db, id: string): RenewalRow {
  const row = db
    .prepare('SELECT * FROM renewals WHERE id = ?')
    .get(id) as RenewalRow | undefined;
  if (!row) throw new Error(`Renewal not found: ${id}`);
  return row;
}

export function getRenewal(db: Db, id: string): RenewalRow | null {
  const row = db
    .prepare('SELECT * FROM renewals WHERE id = ?')
    .get(id) as RenewalRow | undefined;
  return row ?? null;
}

export function createRenewal(
  db: Db,
  input: RenewalInput,
): { renewal: RenewalRow; created: boolean } {
  const expiryDate = assertISODate(input.expiryDate);
  if (input.uploadItemId) {
    const existing = db
      .prepare(
        'SELECT * FROM renewals WHERE upload_item_id = ?',
      )
      .get(input.uploadItemId) as RenewalRow | undefined;
    if (existing) {
      return { renewal: existing, created: false };
    }
  }
  const id = newId('ren');
  const now = nowISO();
  db.prepare(
    `INSERT INTO renewals
       (id, upload_item_id, document_id, document_type, reference_no,
        entity_name, expiry_date, remind_days, target_group_jid,
        account_id, status, last_reminded_for, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', '', ?, ?)`,
  ).run(
    id,
    input.uploadItemId ?? null,
    input.documentId ?? null,
    input.documentType ?? 'br',
    input.referenceNo ?? null,
    input.entityName ?? null,
    expiryDate,
    parseRemindDays(input.remindDays).join(','),
    input.targetGroupJid ?? null,
    input.accountId ?? null,
    now,
    now,
  );
  auditCompany(db, {
    action: 'renewal.create',
    entityType: 'renewal',
    entityId: id,
    after: {
      document_type: input.documentType ?? 'br',
      reference_no: input.referenceNo ?? null,
      entity_name: input.entityName ?? null,
      expiry_date: expiryDate,
      upload_item_id: input.uploadItemId ?? null,
    },
  });
  return { renewal: loadRenewal(db, id), created: true };
}

export function listRenewals(
  db: Db,
  options: { status?: string } = {},
): RenewalRow[] {
  const status = options.status ?? 'active';
  if (status === 'all') {
    return db
      .prepare('SELECT * FROM renewals ORDER BY expiry_date, created_at')
      .all() as RenewalRow[];
  }
  return db
    .prepare(
      'SELECT * FROM renewals WHERE status = ? ORDER BY expiry_date, created_at',
    )
    .all(status) as RenewalRow[];
}

export function setRenewalStatus(
  db: Db,
  id: string,
  status: 'done' | 'cancelled',
): RenewalRow {
  const before = loadRenewal(db, id);
  const now = nowISO();
  db.prepare(
    'UPDATE renewals SET status = ?, updated_at = ? WHERE id = ?',
  ).run(status, now, id);
  auditCompany(db, {
    action: status === 'done' ? 'renewal.done' : 'renewal.cancel',
    entityType: 'renewal',
    entityId: id,
    before: { status: before.status },
    after: { status },
  });
  return loadRenewal(db, id);
}

export function markRenewalReminded(
  db: Db,
  id: string,
  checkpoints: number[],
): RenewalRow {
  const renewal = loadRenewal(db, id);
  const sent = new Set(
    renewal.last_reminded_for
      .split(',')
      .map((value) => value.trim())
      .filter((value) => value !== '')
      .map((value) => Number(value))
      .filter((value) => Number.isInteger(value)),
  );
  for (const checkpoint of parseRemindDays(checkpoints)) {
    sent.add(checkpoint);
  }
  db.prepare(
    'UPDATE renewals SET last_reminded_for = ?, updated_at = ? WHERE id = ?',
  ).run([...sent].sort((a, b) => a - b).join(','), nowISO(), id);
  return loadRenewal(db, id);
}

export type DueRenewal = {
  renewal: RenewalRow;
  daysUntil: number;
  checkpoint: number;
  pendingCheckpoints: number[];
};

/**
 * Return active renewals where at least one reminder checkpoint has been
 * reached and not yet sent. When the machine was offline on an earlier
 * checkpoint, the most urgent pending checkpoint is returned and all reached
 * checkpoints are listed so the caller can mark them in one go.
 */
export function dueRenewals(
  db: Db,
  options: { asOf?: string; includeOverdue?: boolean } = {},
): DueRenewal[] {
  const asOf = assertISODate(options.asOf ?? todayISO());
  const rows = db
    .prepare(
      `SELECT * FROM renewals
       WHERE status = 'active'
       ORDER BY expiry_date, created_at`,
    )
    .all() as RenewalRow[];
  const due: DueRenewal[] = [];
  for (const renewal of rows) {
    const daysUntil = daysBetween(asOf, renewal.expiry_date);
    if (daysUntil < 0 && !options.includeOverdue) continue;
    const sent = new Set(
      renewal.last_reminded_for
        .split(',')
        .map((value) => value.trim())
        .filter((value) => value !== '')
        .map((value) => Number(value))
        .filter((value) => Number.isInteger(value)),
    );
    const pendingCheckpoints = parseRemindDays(
      renewal.remind_days,
    ).filter(
      (checkpoint) =>
        !sent.has(checkpoint) && daysUntil <= checkpoint,
    );
    if (!pendingCheckpoints.length) continue;
    due.push({
      renewal,
      daysUntil,
      checkpoint: Math.min(...pendingCheckpoints),
      pendingCheckpoints,
    });
  }
  return due;
}

export function reminderDates(
  renewal: RenewalRow,
): Array<{ days: number; date: string }> {
  return parseRemindDays(renewal.remind_days).map((days) => ({
    days,
    date: addDays(renewal.expiry_date, -days),
  }));
}
