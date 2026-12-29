import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../src/db/connection.ts';
import { initializeProject } from '../src/db/seed.ts';
import { companyDbPath, getProjectPaths } from '../src/lib/paths.ts';
import { listUploadHistory } from '../src/services/upload-intake.ts';

function setup() {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), 'lobster-upload-history-'),
  );
  const paths = getProjectPaths(root);
  initializeProject(paths);
  const db = openDatabase(companyDbPath(root, 'TEST01'));
  return {
    db,
    cleanup: () => {
      db.close();
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}

function addBatch(
  db: ReturnType<typeof openDatabase>,
  input: {
    id: string;
    groupJid: string;
    status: string;
    createdAt: string;
    filedAt?: string | null;
    items: Array<{
      id: string;
      seq: number;
      status: string;
      fileType?: string;
      amountCents?: number;
      reference?: string;
      dropboxPath?: string;
    }>;
  },
) {
  db.prepare(
    `INSERT INTO upload_batches
       (id, group_jid, account_id, uploader_external_id, status,
        source_message_ids, created_at, updated_at, filed_at)
     VALUES (?, ?, 'test01', 'tester', ?, '[]', ?, ?, ?)`,
  ).run(
    input.id,
    input.groupJid,
    input.status,
    input.createdAt,
    input.createdAt,
    input.filedAt ?? null,
  );
  for (const item of input.items) {
    db.prepare(
      `INSERT INTO upload_items
         (id, batch_id, sequence_no, group_jid, account_id,
          source_message_id, uploader_external_id, sha256, status,
          file_type, extraction_json, original_filename, dropbox_path,
          filed_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'test01', ?, 'tester', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      item.id,
      input.id,
      item.seq,
      input.groupJid,
      `${input.id}:${item.seq}`,
      `${input.id}-sha-${item.seq}`,
      item.status,
      item.fileType ?? 'receipt',
      JSON.stringify({
        amount_cents: item.amountCents ?? null,
        bank_reference: item.reference ?? null,
      }),
      `${item.id}.jpg`,
      item.dropboxPath ?? null,
      item.status === 'filed' ? input.filedAt ?? input.createdAt : null,
      input.createdAt,
      input.createdAt,
    );
  }
}

test('lists filed batches for one group, with folders and item detail', () => {
  const context = setup();
  try {
    addBatch(context.db, {
      id: 'ub_a',
      groupJid: '120363000000000001@g.us',
      status: 'filed',
      createdAt: '2026-11-26T07:00:00.000Z',
      filedAt: '2026-11-26T08:00:00.000Z',
      items: [
        {
          id: 'it_a1',
          seq: 1,
          status: 'filed',
          amountCents: 263_500,
          reference: 'FPS-1',
          dropboxPath:
            '/companies/TEST01/receipts/2026/11/a/receipt-1.pdf',
        },
        {
          id: 'it_a2',
          seq: 2,
          status: 'filed',
          amountCents: 100_000,
          reference: 'FPS-2',
          dropboxPath:
            '/companies/TEST01/receipts/2026/11/a/receipt-2.pdf',
        },
      ],
    });
    addBatch(context.db, {
      id: 'ub_b',
      groupJid: '120363000000000001@g.us',
      status: 'partially_filed',
      createdAt: '2026-11-27T07:00:00.000Z',
      items: [
        {
          id: 'it_b1',
          seq: 1,
          status: 'filed',
          amountCents: 500_000,
          dropboxPath:
            '/companies/TEST01/receipts/2026/11/b/receipt-1.pdf',
        },
      ],
    });
    addBatch(context.db, {
      id: 'ub_c',
      groupJid: '120363000000000002@g.us',
      status: 'filed',
      createdAt: '2026-11-28T07:00:00.000Z',
      filedAt: '2026-11-28T08:00:00.000Z',
      items: [
        {
          id: 'it_c1',
          seq: 1,
          status: 'filed',
          dropboxPath:
            '/companies/TEST01/receipts/2026/11/c/receipt-1.pdf',
        },
      ],
    });
    addBatch(context.db, {
      id: 'ub_d',
      groupJid: '120363000000000001@g.us',
      status: 'skipped',
      createdAt: '2026-11-29T07:00:00.000Z',
      items: [
        {
          id: 'it_d1',
          seq: 1,
          status: 'skipped',
        },
      ],
    });

    const batches = listUploadHistory(context.db, {
      groupJid: '120363000000000001@g.us',
    });
    assert.deepEqual(
      batches.map((batch) => batch.id).sort(),
      ['ub_a', 'ub_b'],
    );
    const a = batches.find((batch) => batch.id === 'ub_a')!;
    assert.equal(a.status, 'filed');
    assert.equal(a.itemCount, 2);
    assert.equal(a.filedCount, 2);
    assert.deepEqual(a.folders, [
      '/companies/TEST01/receipts/2026/11/a',
    ]);
    assert.equal(a.items, undefined);

    const detail = listUploadHistory(context.db, {
      groupJid: '120363000000000001@g.us',
      batchId: 'ub_a',
      includeItems: true,
    });
    assert.equal(detail.length, 1);
    assert.equal(detail[0]!.items?.length, 2);
    assert.equal(detail[0]!.items?.[0]!.amountCents, 263_500);
    assert.equal(detail[0]!.items?.[0]!.reference, 'FPS-1');

    const filedOnly = listUploadHistory(context.db, {
      groupJid: '120363000000000001@g.us',
      statuses: ['filed'],
    });
    assert.deepEqual(
      filedOnly.map((batch) => batch.id),
      ['ub_a'],
    );

    const november = listUploadHistory(context.db, {
      groupJid: '120363000000000001@g.us',
      month: '2026-11',
    });
    assert.deepEqual(
      november.map((batch) => batch.id).sort(),
      ['ub_a', 'ub_b'],
    );
  } finally {
    context.cleanup();
  }
});

test('company-wide history contains every group', () => {
  const context = setup();
  try {
    addBatch(context.db, {
      id: 'ub_a',
      groupJid: 'g1',
      status: 'filed',
      createdAt: '2026-11-26T07:00:00.000Z',
      items: [],
    });
    addBatch(context.db, {
      id: 'ub_c',
      groupJid: 'g2',
      status: 'filed',
      createdAt: '2026-11-28T07:00:00.000Z',
      items: [],
    });
    const batches = listUploadHistory(context.db, {
      statuses: ['filed'],
    });
    assert.deepEqual(
      batches.map((batch) => batch.id).sort(),
      ['ub_a', 'ub_c'],
    );
  } finally {
    context.cleanup();
  }
});
