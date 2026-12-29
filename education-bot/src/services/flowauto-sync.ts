import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import type { Db } from '../db/connection.ts';
import { withTransaction } from '../db/connection.ts';
import { nowISO } from '../lib/dates.ts';
import { newId } from '../lib/ids.ts';
import { sha256Hex } from '../lib/crypto.ts';
import { auditCompany } from './audit.ts';
import { getIntegrationConfig, getIntegrationConfigRow, secretKey } from './flowauto-config.ts';
import { decryptString } from '../lib/crypto.ts';
import {
  createFlowautoClient,
  FlowautoApiError,
  verifyFlowautoWebhookSignature,
  type FlowautoAccount,
} from './flowauto-client.ts';

const PROJECT_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
);
const execFileAsync = promisify(execFile);

export type JournalDetailLike = {
  id: string;
  entry_no: string;
  entry_date: string;
  memo: string | null;
  source_type: string;
  source_id: string | null;
  status: string;
  lines: Array<{
    account_code: string;
    party_id: string | null;
    party_name?: string | null;
    description: string | null;
    debit_cents: number;
    credit_cents: number;
  }>;
};

export type OutboxRow = {
  id: string;
  event_type: string;
  source_id: string;
  entity_type: string;
  entity_id: string;
  payload_json: string;
  status: 'pending' | 'pending_approval' | 'synced' | 'failed' | 'skipped';
  attempts: number;
  last_error: string | null;
  remote_id: string | null;
  created_at: string;
  updated_at: string;
};

export function centsToDecimal(cents: number): string {
  if (!Number.isSafeInteger(cents) || cents < 0) {
    throw new Error(`Invalid cents: ${cents}`);
  }
  const whole = Math.floor(cents / 100);
  const frac = String(cents % 100).padStart(2, '0');
  return `${whole}.${frac}`;
}

function sourceEntryIdForLocal(localEntryId: string): string {
  return `claudecode:${localEntryId}`;
}

function resolveSourceNumber(
  db: Db,
  sourceType: string,
  sourceId: string | null,
): string | null {
  if (!sourceId) return null;
  const queries: Record<string, string> = {
    invoice: 'SELECT number FROM invoices WHERE id = ?',
    bill: 'SELECT number FROM bills WHERE id = ?',
    credit_note: 'SELECT number FROM credit_notes WHERE id = ?',
    payment: 'SELECT number FROM payments WHERE id = ?',
  };
  const sql = queries[sourceType];
  if (!sql) return null;
  try {
    const row = db.prepare(sql).get(sourceId) as
      | { number?: string | null }
      | undefined;
    return row?.number ?? null;
  } catch {
    return null;
  }
}

function resolvePartyForEntry(
  db: Db,
  lines: JournalDetailLike['lines'],
): { partyExternalId?: string; partyName?: string; partyType?: string } {
  for (const line of lines) {
    if (!line.party_id) continue;
    const party = db
      .prepare('SELECT id, name, type FROM parties WHERE id = ?')
      .get(line.party_id) as
      | { id: string; name: string; type: string }
      | undefined;
    if (party) {
      return {
        partyExternalId: party.id,
        partyName: party.name,
        partyType: party.type,
      };
    }
  }
  return {};
}

/** Build the flowauto import payload for one local journal entry. */
export function buildJournalSyncPayload(
  db: Db,
  detail: JournalDetailLike,
): Record<string, unknown> {
  const party = resolvePartyForEntry(db, detail.lines);
  const sourceNumber = resolveSourceNumber(
    db,
    detail.source_type,
    detail.source_id,
  );
  return {
    sourceEntryId: sourceEntryIdForLocal(detail.id),
    entryDate: detail.entry_date,
    description: (detail.memo ?? detail.source_type).slice(0, 200),
    sourceType: detail.source_type,
    ...(sourceNumber ? { sourceNumber } : {}),
    ...party,
    lines: detail.lines.map((line) => ({
      sourceAccountCode: line.account_code,
      debit: centsToDecimal(line.debit_cents),
      credit: centsToDecimal(line.credit_cents),
      ...(line.description
        ? { description: line.description.slice(0, 200) }
        : {}),
    })),
  };
}

/**
 * Queue a journal entry for flowauto sync. Called inside insertJournalEntry's
 * transaction. Idempotent on (event_type, source_id).
 */
export function enqueueJournalSync(db: Db, detail: JournalDetailLike): void {
  const now = nowISO();
  if (detail.source_type === 'reversal' && detail.source_id) {
    const sourceId = sourceEntryIdForLocal(detail.id);
    db.prepare(
      `INSERT OR IGNORE INTO sync_outbox
         (id, event_type, source_id, entity_type, entity_id, payload_json,
          status, attempts, created_at, updated_at)
       VALUES (?, 'journal.reversal', ?, 'journal_entry', ?, ?, 'pending', 0, ?, ?)`,
    ).run(
      newId('obx'),
      sourceId,
      detail.id,
      JSON.stringify({
        originalSourceEntryId: sourceEntryIdForLocal(detail.source_id),
        reversalLocalEntryId: detail.id,
        reversalEntryNo: detail.entry_no,
        memo: detail.memo,
      }),
      now,
      now,
    );
    return;
  }
  const sourceId = sourceEntryIdForLocal(detail.id);
  const payload = buildJournalSyncPayload(db, detail);
  db.prepare(
    `INSERT OR IGNORE INTO sync_outbox
       (id, event_type, source_id, entity_type, entity_id, payload_json,
        status, attempts, created_at, updated_at)
     VALUES (?, 'journal.entry', ?, 'journal_entry', ?, ?, 'pending', 0, ?, ?)`,
  ).run(
    newId('obx'),
    sourceId,
    detail.id,
    JSON.stringify(payload),
    now,
    now,
  );
}

export function enqueueDocumentSync(
  db: Db,
  input: {
    filePath: string;
    documentType: string;
    documentNo?: string | null;
    sourceId?: string | null;
    partyExternalId?: string | null;
    entrySourceId?: string | null;
  },
): OutboxRow {
  const resolved = path.resolve(input.filePath);
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
    throw new Error(`File not found: ${resolved}`);
  }
  const data = fs.readFileSync(resolved);
  const hash = sha256Hex(data);
  const sourceId = input.sourceId || `doc:${hash}`;
  const now = nowISO();
  db.prepare(
    `INSERT OR IGNORE INTO sync_outbox
       (id, event_type, source_id, entity_type, entity_id, payload_json,
        status, attempts, created_at, updated_at)
     VALUES (?, 'document.upload', ?, 'document', ?, ?, 'pending', 0, ?, ?)`,
  ).run(
    newId('obx'),
    `document:${sourceId}`,
    hash,
    JSON.stringify({
      filePath: resolved,
      fileName: path.basename(resolved),
      documentType: input.documentType,
      documentNo: input.documentNo ?? null,
      sourceId,
      partyExternalId: input.partyExternalId ?? null,
      entrySourceId: input.entrySourceId ?? null,
    }),
    now,
    now,
  );
  return db
    .prepare(
      `SELECT * FROM sync_outbox WHERE event_type = 'document.upload' AND source_id = ?`,
    )
    .get(`document:${sourceId}`) as OutboxRow;
}

export function listOutbox(db: Db, limit = 50): OutboxRow[] {
  return db
    .prepare(
      `SELECT * FROM sync_outbox ORDER BY created_at DESC, id DESC LIMIT ?`,
    )
    .all(limit) as OutboxRow[];
}

export function outboxStats(db: Db): Record<string, number> {
  const rows = db
    .prepare('SELECT status, COUNT(*) AS n FROM sync_outbox GROUP BY status')
    .all() as Array<{ status: string; n: number }>;
  const stats: Record<string, number> = {
    pending: 0,
    pending_approval: 0,
    synced: 0,
    failed: 0,
    skipped: 0,
  };
  for (const row of rows) stats[row.status] = row.n;
  return stats;
}

function updateOutbox(
  db: Db,
  id: string,
  patch: {
    status?: OutboxRow['status'];
    attempts?: number;
    last_error?: string | null;
    remote_id?: string | null;
  },
): void {
  const current = db
    .prepare('SELECT * FROM sync_outbox WHERE id = ?')
    .get(id) as OutboxRow | undefined;
  if (!current) return;
  db.prepare(
    `UPDATE sync_outbox SET status = ?, attempts = ?, last_error = ?,
       remote_id = ?, updated_at = ? WHERE id = ?`,
  ).run(
    patch.status ?? current.status,
    patch.attempts ?? current.attempts,
    patch.last_error !== undefined ? patch.last_error : current.last_error,
    patch.remote_id !== undefined ? patch.remote_id : current.remote_id,
    nowISO(),
    id,
  );
}

function upsertSyncLink(
  db: Db,
  input: {
    entityType: string;
    localId: string;
    remoteId?: string | null;
    remoteEntryNo?: number | null;
    remoteHash?: string | null;
    status?: string | null;
  },
): void {
  db.prepare(
    `INSERT INTO sync_links
       (entity_type, local_id, remote_id, remote_entry_no, remote_hash,
        status, synced_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(entity_type, local_id) DO UPDATE SET
       remote_id = excluded.remote_id,
       remote_entry_no = excluded.remote_entry_no,
       remote_hash = excluded.remote_hash,
       status = excluded.status,
       synced_at = excluded.synced_at,
       updated_at = excluded.updated_at`,
  ).run(
    input.entityType,
    input.localId,
    input.remoteId ?? null,
    input.remoteEntryNo ?? null,
    input.remoteHash ?? null,
    input.status ?? null,
    nowISO(),
    nowISO(),
  );
}

export function describeFlowautoError(error: unknown): string {
  if (error instanceof FlowautoApiError) {
    return `${error.code}: ${error.message}`;
  }
  return error instanceof Error ? error.message : String(error);
}

export type ProcessSummary = {
  processed: number;
  synced: number;
  pendingApproval: number;
  failed: number;
  errors: Array<{ outboxId: string; sourceId: string; error: string }>;
};

export async function processOutbox(input: {
  platformDb: Db;
  companyDb: Db;
  companyId: string;
  limit?: number;
  retryFailed?: boolean;
  fetchImpl?: typeof fetch;
  externalActor?: string;
}): Promise<ProcessSummary> {
  const config = getIntegrationConfig(input.platformDb, input.companyId);
  if (!config) {
    throw new Error(
      'Flowauto integration is not configured or disabled for this company.',
    );
  }
  const client = createFlowautoClient(config, { fetchImpl: input.fetchImpl });
  const limit = Math.max(1, Math.min(input.limit ?? 25, 200));
  const statuses = input.retryFailed ? `('pending','failed')` : `('pending')`;
  const rows = input.companyDb
    .prepare(
      `SELECT * FROM sync_outbox WHERE status IN ${statuses}
       ORDER BY CASE event_type
                  WHEN 'journal.entry' THEN 0
                  WHEN 'journal.reversal' THEN 1
                  WHEN 'document.upload' THEN 2
                  ELSE 3
                END, created_at ASC, id ASC
       LIMIT ?`,
    )
    .all(limit) as OutboxRow[];
  const summary: ProcessSummary = {
    processed: 0,
    synced: 0,
    pendingApproval: 0,
    failed: 0,
    errors: [],
  };

  for (const row of rows) {
    summary.processed += 1;
    const attempts = row.attempts + 1;
    try {
      const payload = JSON.parse(row.payload_json) as Record<string, unknown>;
      if (row.event_type === 'journal.entry') {
        const result = await client.importJournal(payload);
        const entry = result.entry;
        if (entry.status === 'PENDING_APPROVAL') {
          updateOutbox(input.companyDb, row.id, {
            status: 'pending_approval',
            attempts,
            remote_id: entry.pendingId ?? null,
            last_error: null,
          });
          upsertSyncLink(input.companyDb, {
            entityType: 'journal',
            localId: row.entity_id,
            remoteId: entry.pendingId ?? null,
            status: 'pending_approval',
          });
          summary.pendingApproval += 1;
        } else {
          updateOutbox(input.companyDb, row.id, {
            status: 'synced',
            attempts,
            remote_id: entry.entryId ?? null,
            last_error: null,
          });
          upsertSyncLink(input.companyDb, {
            entityType: 'journal',
            localId: row.entity_id,
            remoteId: entry.entryId ?? null,
            remoteEntryNo: entry.entryNo ?? null,
            remoteHash: entry.hash ?? null,
            status: 'synced',
          });
          summary.synced += 1;
        }
      } else if (row.event_type === 'journal.reversal') {
        const originalSourceEntryId = String(payload.originalSourceEntryId ?? '');
        const result = await client.voidJournal(originalSourceEntryId);
        updateOutbox(input.companyDb, row.id, {
          status: 'synced',
          attempts,
          remote_id: result.entryId ?? null,
          last_error: null,
        });
        upsertSyncLink(input.companyDb, {
          entityType: 'journal_reversal',
          localId: row.entity_id,
          remoteId: result.entryId ?? null,
          remoteEntryNo: result.entryNo ?? null,
          status: 'synced',
        });
        summary.synced += 1;
      } else if (row.event_type === 'document.upload') {
        const filePath = String(payload.filePath ?? '');
        if (!filePath || !fs.existsSync(filePath)) {
          throw new FlowautoApiError(0, 'FILE_MISSING', `Local file missing: ${filePath}`);
        }
        const buf = fs.readFileSync(filePath);
        const parts: Array<{
          name: string;
          value?: string;
          fileName?: string;
          contentType?: string;
          data?: Buffer;
        }> = [
          {
            name: 'file',
            fileName: path.basename(filePath),
            contentType: 'application/octet-stream',
            data: buf,
          },
          { name: 'documentType', value: String(payload.documentType ?? 'other') },
        ];
        if (payload.documentNo) parts.push({ name: 'documentNo', value: String(payload.documentNo) });
        if (payload.sourceId) parts.push({ name: 'sourceId', value: String(payload.sourceId) });
        if (payload.partyExternalId) {
          parts.push({ name: 'partyExternalId', value: String(payload.partyExternalId) });
        }
        if (payload.entrySourceId) {
          parts.push({ name: 'entrySourceId', value: String(payload.entrySourceId) });
        }
        const result = await client.uploadDocument(parts);
        const docId = String((result.document as { id?: string } | undefined)?.id ?? '');
        updateOutbox(input.companyDb, row.id, {
          status: 'synced',
          attempts,
          remote_id: docId || null,
          last_error: null,
        });
        upsertSyncLink(input.companyDb, {
          entityType: 'document',
          localId: row.entity_id,
          remoteId: docId || null,
          status: 'synced',
        });
        summary.synced += 1;
      } else {
        updateOutbox(input.companyDb, row.id, {
          status: 'skipped',
          attempts,
          last_error: `Unknown event_type: ${row.event_type}`,
        });
      }
    } catch (error) {
      const message = describeFlowautoError(error);
      updateOutbox(input.companyDb, row.id, {
        status: 'failed',
        attempts,
        last_error: message,
      });
      summary.failed += 1;
      summary.errors.push({
        outboxId: row.id,
        sourceId: row.source_id,
        error: message,
      });
    }
  }
  return summary;
}

export type SyncVerifyReport = {
  ok: boolean;
  local: {
    postedEntries: number;
    totalDebitCents: number;
    outboxSynced: number;
    outboxPending: number;
    outboxFailed: number;
  };
  remote: { entries: number; totalDebitCents: number };
  differences: string[];
};

export async function verifySync(input: {
  platformDb: Db;
  companyDb: Db;
  companyId: string;
  fetchImpl?: typeof fetch;
}): Promise<SyncVerifyReport> {
  const config = getIntegrationConfig(input.platformDb, input.companyId);
  if (!config) {
    throw new Error('Flowauto integration is not configured.');
  }
  const client = createFlowautoClient(config, { fetchImpl: input.fetchImpl });
  const localRow = input.companyDb
    .prepare(
      `SELECT COUNT(DISTINCT je.id) AS n, COALESCE(SUM(jl.debit_cents), 0) AS d
       FROM journal_entries je
       LEFT JOIN journal_lines jl ON jl.entry_id = je.id
       WHERE je.status = 'posted'`,
    )
    .get() as { n: number; d: number };
  const stats = outboxStats(input.companyDb);
  const remote = await client.listJournalEntries();
  const remotePosted = remote.entries.filter((e) => e.status === 'POSTED');
  let remoteDebitCents = 0;
  for (const e of remotePosted) {
    for (const l of e.lines ?? []) {
      remoteDebitCents += Math.round(Number(l.debit) * 100);
    }
  }
  const differences: string[] = [];
  if (localRow.n !== remotePosted.length) {
    differences.push(
      `entry count: local ${localRow.n} vs remote ${remotePosted.length}`,
    );
  }
  if (localRow.d !== remoteDebitCents) {
    differences.push(
      `total debit cents: local ${localRow.d} vs remote ${remoteDebitCents}`,
    );
  }
  if ((stats.failed ?? 0) > 0) differences.push(`outbox has ${stats.failed} failed event(s)`);
  return {
    ok: differences.length === 0,
    local: {
      postedEntries: localRow.n,
      totalDebitCents: localRow.d,
      outboxSynced: stats.synced ?? 0,
      outboxPending: (stats.pending ?? 0) + (stats.pending_approval ?? 0),
      outboxFailed: stats.failed ?? 0,
    },
    remote: { entries: remotePosted.length, totalDebitCents: remoteDebitCents },
    differences,
  };
}

/** Queue all posted journal entries in a date range that are not yet in outbox. */
export function backfillJournalOutbox(
  db: Db,
  input: { from?: string; to?: string } = {},
): { queued: number; scanned: number } {
  const clauses = ["je.status = 'posted'"];
  const params: string[] = [];
  if (input.from) {
    clauses.push('je.entry_date >= ?');
    params.push(input.from);
  }
  if (input.to) {
    clauses.push('je.entry_date <= ?');
    params.push(input.to);
  }
  const rows = db
    .prepare(
      `SELECT je.id FROM journal_entries je
       WHERE ${clauses.join(' AND ')}
       ORDER BY je.entry_date ASC, je.entry_no ASC`,
    )
    .all(...params) as Array<{ id: string }>;
  let queued = 0;
  withTransaction(db, () => {
    for (const row of rows) {
      const detail = loadEntryDetail(db, row.id);
      if (!detail) continue;
      const before = db
        .prepare('SELECT 1 FROM sync_outbox WHERE entity_type = ? AND entity_id = ? LIMIT 1')
        .get('journal_entry', detail.id);
      if (before) continue;
      enqueueJournalSync(db, detail);
      queued += 1;
    }
  });
  return { queued, scanned: rows.length };
}

export function loadEntryDetail(
  db: Db,
  entryId: string,
): JournalDetailLike | null {
  const entry = db
    .prepare('SELECT * FROM journal_entries WHERE id = ?')
    .get(entryId) as
    | Omit<JournalDetailLike, 'lines'>
    | undefined;
  if (!entry) return null;
  const lines = db
    .prepare(
      `SELECT a.code AS account_code, jl.party_id, p.name AS party_name,
              jl.description, jl.debit_cents, jl.credit_cents
       FROM journal_lines jl
       JOIN accounts a ON a.id = jl.account_id
       LEFT JOIN parties p ON p.id = jl.party_id
       WHERE jl.entry_id = ?
       ORDER BY jl.rowid`,
    )
    .all(entryId) as Array<{
    account_code: string;
    party_id: string | null;
    party_name: string | null;
    description: string | null;
    debit_cents: number;
    credit_cents: number;
  }>;
  return { ...entry, lines };
}

export type FlowautoWebhookEvent = {
  id: string;
  type: string;
  entity?: string;
  entityId?: string | null;
  companyId?: string;
  createdAt?: string;
  data?: Record<string, unknown>;
};

export function formatFlowautoEventMessage(
  event: FlowautoWebhookEvent,
): string {
  const d = event.data ?? {};
  switch (event.type) {
    case 'journal.approved':
      return `✅ 已批核入帳：分錄 #${d.entryNo ?? '-'}${d.sourceNumber ? `（${d.sourceNumber}）` : ''}`;
    case 'journal.rejected':
      return `❌ 入帳被拒絕：${d.sourceEntryId ?? '-'}${d.note ? `\n原因：${d.note}` : ''}`;
    case 'journal.pending_approval':
      return `⏳ 有待批核分錄：${d.sourceNumber ?? d.sourceEntryId ?? '-'}`;
    case 'journal.posted':
      return `📒 已入帳：分錄 #${d.entryNo ?? '-'}${d.sourceNumber ? `（${d.sourceNumber}）` : ''}`;
    case 'journal.voided':
      return `↩️ 已作廢分錄 #${d.entryNo ?? '-'}`;
    case 'period.locked':
      return `🔒 期間 ${d.period ?? '-'} 已結帳鎖定`;
    case 'period.unlocked':
      return `🔓 期間 ${d.period ?? '-'} 已解鎖`;
    case 'subscription.changed':
      return `💳 訂閱狀態：${d.subscriptionStatus ?? '-'}`;
    case 'document.uploaded':
      return `📎 文件已上載：${d.documentNo ?? d.fileName ?? '-'}`;
    case 'user.frozen':
    case 'user.unfrozen':
      return `👤 用戶狀態更新：${event.type}`;
    default:
      return `🔔 ${event.type}`;
  }
}

async function defaultNotify(
  accountId: string,
  target: string,
  text: string,
): Promise<void> {
  const wa = path.join(PROJECT_ROOT, 'bin', 'wa');
  await execFileAsync(wa, [
    'message',
    'send',
    '--channel',
    'whatsapp',
    '--account',
    accountId,
    '--target',
    target,
    '--message',
    text,
  ]);
}

export async function processFlowautoWebhook(input: {
  platformDb: Db;
  companyDb: Db;
  companyId: string;
  headers: Record<string, string | string[] | undefined>;
  rawBody: string;
  notify?: (accountId: string, target: string, text: string) => Promise<void>;
  nowSeconds?: number;
}): Promise<{
  ok: boolean;
  duplicate?: boolean;
  event?: FlowautoWebhookEvent;
  notified?: boolean;
}> {
  const row = getIntegrationConfigRow(input.platformDb, input.companyId);
  if (!row) throw new Error('Flowauto integration config not found');
  const secret = decryptString(row.secret_encrypted, secretKey());
  const header = (name: string): string => {
    const v = input.headers[name] ?? input.headers[name.toLowerCase()];
    return Array.isArray(v) ? (v[0] ?? '') : (v ?? '');
  };
  const valid = verifyFlowautoWebhookSignature({
    secret,
    timestamp: header('x-taccount-timestamp'),
    signature: header('x-taccount-signature'),
    body: input.rawBody,
    nowSeconds: input.nowSeconds,
  });
  if (!valid) throw new Error('Invalid webhook signature');
  let event: FlowautoWebhookEvent;
  try {
    event = JSON.parse(input.rawBody) as FlowautoWebhookEvent;
  } catch {
    throw new Error('Invalid webhook JSON');
  }
  if (!event.id || !event.type) throw new Error('Webhook event missing id/type');
  const existing = input.companyDb
    .prepare('SELECT event_id FROM webhook_events WHERE event_id = ?')
    .get(event.id);
  if (existing) return { ok: true, duplicate: true, event };

  input.companyDb
    .prepare(
      `INSERT OR IGNORE INTO webhook_events (event_id, event_type, payload_json, received_at)
       VALUES (?, ?, ?, ?)`,
    )
    .run(event.id, event.type, input.rawBody, nowISO());

  const data = event.data ?? {};
  if (event.type === 'journal.approved') {
    const sourceEntryId = String(data.sourceEntryId ?? '');
    if (sourceEntryId) {
      input.companyDb
        .prepare(
          `UPDATE sync_outbox SET status = 'synced', last_error = NULL,
             remote_id = ?, updated_at = ?
           WHERE event_type = 'journal.entry' AND source_id = ?`,
        )
        .run(
          String(data.entryId ?? '') || null,
          nowISO(),
          sourceEntryId,
        );
      const localId = sourceEntryId.replace(/^claudecode:/, '');
      upsertSyncLink(input.companyDb, {
        entityType: 'journal',
        localId,
        remoteId: String(data.entryId ?? '') || null,
        remoteEntryNo:
          typeof data.entryNo === 'number' ? data.entryNo : null,
        remoteHash: typeof data.hash === 'string' ? data.hash : null,
        status: 'synced',
      });
    }
  } else if (event.type === 'journal.rejected') {
    const sourceEntryId = String(data.sourceEntryId ?? '');
    if (sourceEntryId) {
      input.companyDb
        .prepare(
          `UPDATE sync_outbox SET status = 'failed', last_error = ?, updated_at = ?
           WHERE event_type = 'journal.entry' AND source_id = ?`,
        )
        .run(
          `REJECTED: ${String(data.note ?? 'rejected by reviewer')}`,
          nowISO(),
          sourceEntryId,
        );
    }
  }

  let notified = false;
  if (row.notify_target) {
    const text = formatFlowautoEventMessage(event);
    try {
      const notify = input.notify ?? defaultNotify;
      await notify(row.notify_account || 'test01', row.notify_target, text);
      notified = true;
    } catch {
      notified = false;
    }
  }
  auditCompany(input.companyDb, {
    action: 'flowauto.webhook',
    entityType: 'webhook_event',
    entityId: event.id,
    after: { type: event.type, notified },
  });
  return { ok: true, event, notified };
}

export type ApprovalSyncSummary = {
  pending: number;
  approved: number;
  rejected: number;
  updated: number;
};

/** Pull approval statuses from flowauto and reconcile local outbox/links. */
export async function syncApprovalStatuses(input: {
  platformDb: Db;
  companyDb: Db;
  companyId: string;
  fetchImpl?: typeof fetch;
}): Promise<ApprovalSyncSummary> {
  const config = getIntegrationConfig(input.platformDb, input.companyId);
  if (!config) throw new Error('Flowauto integration is not configured.');
  const client = createFlowautoClient(config, { fetchImpl: input.fetchImpl });
  const [approvalsRes, entriesRes] = await Promise.all([
    client.listApprovals(''),
    client.listJournalEntries().catch(() => ({ entries: [] })),
  ]);
  const entryById = new Map(
    (entriesRes.entries ?? []).map((e) => [e.id, e]),
  );
  const summary: ApprovalSyncSummary = {
    pending: 0,
    approved: 0,
    rejected: 0,
    updated: 0,
  };
  for (const raw of approvalsRes.approvals ?? []) {
    const a = raw as {
      id: string;
      sourceEntryId?: string;
      status?: string;
      postedEntryId?: string | null;
      reviewNote?: string | null;
    };
    const status = String(a.status ?? 'PENDING');
    if (status === 'PENDING') summary.pending += 1;
    else if (status === 'APPROVED') summary.approved += 1;
    else if (status === 'REJECTED') summary.rejected += 1;
    if (!a.sourceEntryId) continue;
    if (status === 'PENDING') {
      const res = input.companyDb
        .prepare(
          `UPDATE sync_outbox SET status = 'pending_approval', remote_id = ?, updated_at = ?
           WHERE event_type = 'journal.entry' AND source_id = ?`,
        )
        .run(a.id, nowISO(), a.sourceEntryId);
      if (res.changes > 0) summary.updated += 1;
    } else if (status === 'APPROVED') {
      const remote = a.postedEntryId ? entryById.get(a.postedEntryId) : undefined;
      const res = input.companyDb
        .prepare(
          `UPDATE sync_outbox SET status = 'synced', remote_id = COALESCE(?, remote_id),
             last_error = NULL, updated_at = ?
           WHERE event_type = 'journal.entry' AND source_id = ?`,
        )
        .run(a.postedEntryId ?? null, nowISO(), a.sourceEntryId);
      if (res.changes > 0) summary.updated += 1;
      const localId = a.sourceEntryId.replace(/^claudecode:/, '');
      upsertSyncLink(input.companyDb, {
        entityType: 'journal',
        localId,
        remoteId: a.postedEntryId ?? remote?.id ?? null,
        remoteEntryNo: remote?.entryNo ?? null,
        remoteHash: remote?.hash ?? null,
        status: 'synced',
      });
    } else if (status === 'REJECTED') {
      const res = input.companyDb
        .prepare(
          `UPDATE sync_outbox SET status = 'failed', last_error = ?, updated_at = ?
           WHERE event_type = 'journal.entry' AND source_id = ?`,
        )
        .run(
          `REJECTED: ${a.reviewNote ?? 'rejected by reviewer'}`,
          nowISO(),
          a.sourceEntryId,
        );
      if (res.changes > 0) summary.updated += 1;
    }
  }
  return summary;
}

export function matchMemberByPhone(
  members: Array<{
    phone?: string | null;
    email?: string | null;
    name?: string | null;
    role?: string;
    isFrozen?: boolean;
  }>,
  phone: string,
): (typeof members)[number] | null {
  const digits = phone.replace(/\D/g, '');
  if (!digits) return null;
  return (
    members.find((m) => {
      const p = String(m.phone ?? '').replace(/\D/g, '');
      if (!p) return false;
      return p === digits || p.endsWith(digits) || digits.endsWith(p);
    }) ?? null
  );
}

export async function fetchFlowautoMembers(
  platformDb: Db,
  companyId: string,
): Promise<Array<Record<string, unknown>>> {
  const config = getIntegrationConfig(platformDb, companyId);
  if (!config) throw new Error('Flowauto integration not configured');
  const client = createFlowautoClient(config);
  const status = await client.getCompanyStatus();
  return status.members ?? [];
}

export async function fetchFlowautoAccounts(
  platformDb: Db,
  companyId: string,
): Promise<FlowautoAccount[]> {
  const config = getIntegrationConfig(platformDb, companyId);
  if (!config) throw new Error('Flowauto integration not configured');
  const client = createFlowautoClient(config);
  const res = await client.listAccounts();
  return res.accounts ?? [];
}
