import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHmac } from 'node:crypto';
import { openDatabase } from '../src/db/connection.ts';
import { initializeProject } from '../src/db/seed.ts';
import { companyDbPath, getProjectPaths } from '../src/lib/paths.ts';
import { getCompanyByCode } from '../src/repositories/platform-repo.ts';
import { generateSecretKey } from '../src/lib/crypto.ts';
import { postJournal } from '../src/services/journal.ts';
import {
  getIntegrationConfig,
  saveIntegrationConfig,
  publicIntegrationConfig,
  getIntegrationConfigRow,
} from '../src/services/flowauto-config.ts';
import {
  flowautoSigningPayload,
  signFlowautoRequest,
  verifyFlowautoWebhookSignature,
  buildMultipartBody,
} from '../src/services/flowauto-client.ts';
import {
  enqueueDocumentSync,
  processOutbox,
  processFlowautoWebhook,
  outboxStats,
  listOutbox,
  verifySync,
  buildJournalSyncPayload,
  loadEntryDetail,
  backfillJournalOutbox,
} from '../src/services/flowauto-sync.ts';

function setup() {
  process.env.LOBSTER_SECRET_KEY = generateSecretKey();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lobster-flowauto-'));
  const paths = getProjectPaths(root);
  initializeProject(paths);
  const platformDb = openDatabase(paths.platformDb);
  const company = getCompanyByCode(platformDb, 'TEST01');
  assert.ok(company);
  const companyDb = openDatabase(companyDbPath(root, 'TEST01'));
  const cleanup = () => {
    companyDb.close();
    platformDb.close();
    fs.rmSync(root, { recursive: true, force: true });
  };
  return { root, company, platformDb, companyDb, cleanup };
}

function saveTestConfig(ctx: ReturnType<typeof setup>, extra: Record<string, unknown> = {}) {
  return saveIntegrationConfig(ctx.platformDb, {
    companyId: ctx.company.id,
    baseUrl: 'https://flowauto.example',
    keyId: 'tacc_test',
    secret: 'super-secret-key',
    externalCompanyCode: 'TEST01',
    webhookUrl: 'https://bridge.example/webhooks/flowauto',
    notifyTarget: '+85290000000',
    ...extra,
  });
}

test('integration config encrypts secret and roundtrips', () => {
  const ctx = setup();
  try {
    const saved = saveTestConfig(ctx);
    assert.equal(saved.key_id, 'tacc_test');
    assert.ok(!('secret' in saved));
    assert.equal((saved as unknown as Record<string, unknown>).secret_encrypted, undefined);
    const row = getIntegrationConfigRow(ctx.platformDb, ctx.company.id);
    assert.ok(row);
    assert.ok(row.secret_encrypted.startsWith('v1:'));
    assert.ok(!row.secret_encrypted.includes('super-secret-key'));
    const cfg = getIntegrationConfig(ctx.platformDb, ctx.company.id);
    assert.equal(cfg?.secret, 'super-secret-key');
    const pub = publicIntegrationConfig(row);
    assert.equal(pub.base_url, 'https://flowauto.example');
  } finally {
    ctx.cleanup();
  }
});

test('request signing and webhook verification use expected HMAC payloads', () => {
  const parts = {
    method: 'post',
    path: '/api/integration/v1/journal/entries',
    timestamp: '1700000000',
    bodyHash: 'abc',
  };
  assert.equal(
    flowautoSigningPayload(parts),
    '1700000000\nPOST\n/api/integration/v1/journal/entries\nabc',
  );
  const sig = signFlowautoRequest('secret', parts);
  assert.equal(sig, signFlowautoRequest('secret', parts));
  const body = '{"id":"e1","type":"journal.approved","data":{"entryNo":1}}';
  const ts = '1700000000';
  const webhookSig = createHmac('sha256', 'secret').update(`${ts}.${body}`).digest('hex');
  assert.equal(
    verifyFlowautoWebhookSignature({
      secret: 'secret',
      timestamp: ts,
      body,
      signature: webhookSig,
      nowSeconds: 1700000100,
    }),
    true,
  );
  assert.equal(
    verifyFlowautoWebhookSignature({
      secret: 'secret',
      timestamp: ts,
      body,
      signature: webhookSig,
      nowSeconds: 1700000400,
    }),
    false,
  );
});

test('posting a journal queues an outbox event with mapped payload', () => {
  const ctx = setup();
  try {
    const entry = postJournal(ctx.companyDb, {
      entryDate: '2026-12-01',
      memo: 'Cash sale',
      sourceType: 'manual',
      lines: [
        { accountCode: '1010', debitCents: 150000, description: 'Bank' },
        { accountCode: '4000', creditCents: 150000, description: 'Sale' },
      ],
    });
    const rows = listOutbox(ctx.companyDb);
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.event_type, 'journal.entry');
    assert.equal(rows[0]!.source_id, `claudecode:${entry.id}`);
    const payload = JSON.parse(rows[0]!.payload_json) as Record<string, unknown>;
    assert.equal(payload.sourceEntryId, `claudecode:${entry.id}`);
    assert.equal(payload.entryDate, '2026-12-01');
    assert.equal((payload.lines as Array<{ sourceAccountCode: string; debit: string }>)[0]!.sourceAccountCode, '1010');
    assert.equal((payload.lines as Array<{ debit: string }>)[0]!.debit, '1500.00');
    assert.equal((payload.lines as Array<{ credit: string }>)[1]!.credit, '1500.00');
  } finally {
    ctx.cleanup();
  }
});

test('processOutbox pushes journal and marks synced with remote link', async () => {
  const ctx = setup();
  try {
    saveTestConfig(ctx);
    const entry = postJournal(ctx.companyDb, {
      entryDate: '2026-12-02',
      memo: 'Service income',
      sourceType: 'manual',
      lines: [
        { accountCode: '1010', debitCents: 50000 },
        { accountCode: '4100', creditCents: 50000 },
      ],
    });
    const calls: Array<{ url: string; body: string }> = [];
    const fakeFetch = (async (url: string | URL, init?: RequestInit) => {
      calls.push({ url: String(url), body: Buffer.from(init?.body as Uint8Array).toString('utf8') });
      return new Response(
        JSON.stringify({
          entry: {
            status: 'POSTED',
            duplicate: false,
            entryId: 'remote_je_1',
            entryNo: 1,
            hash: 'hash1',
            prevHash: 'genesis',
            sourceEntryId: `claudecode:${entry.id}`,
          },
          duplicate: false,
        }),
        { status: 201, headers: { 'content-type': 'application/json' } },
      );
    }) as unknown as typeof fetch;
    const summary = await processOutbox({
      platformDb: ctx.platformDb,
      companyDb: ctx.companyDb,
      companyId: ctx.company.id,
      fetchImpl: fakeFetch,
    });
    assert.equal(summary.synced, 1);
    assert.equal(summary.failed, 0);
    assert.equal(calls.length, 1);
    assert.ok(calls[0]!.url.endsWith('/api/integration/v1/journal/entries'));
    const stats = outboxStats(ctx.companyDb);
    assert.equal(stats.synced, 1);
    const link = ctx.companyDb
      .prepare("SELECT * FROM sync_links WHERE entity_type = 'journal' AND local_id = ?")
      .get(entry.id) as { remote_id: string; remote_entry_no: number; remote_hash: string };
    assert.equal(link.remote_id, 'remote_je_1');
    assert.equal(link.remote_entry_no, 1);
    assert.equal(link.remote_hash, 'hash1');
  } finally {
    ctx.cleanup();
  }
});

test('processOutbox records PERIOD_CLOSED failure without losing payload', async () => {
  const ctx = setup();
  try {
    saveTestConfig(ctx);
    postJournal(ctx.companyDb, {
      entryDate: '2026-12-03',
      memo: 'Closed period test',
      sourceType: 'manual',
      lines: [
        { accountCode: '1010', debitCents: 100 },
        { accountCode: '4000', creditCents: 100 },
      ],
    });
    const fakeFetch = (async () =>
      new Response(
        JSON.stringify({ error: { code: 'PERIOD_CLOSED', message: '期間 2026-12 已結帳鎖定' } }),
        { status: 409, headers: { 'content-type': 'application/json' } },
      )) as unknown as typeof fetch;
    const summary = await processOutbox({
      platformDb: ctx.platformDb,
      companyDb: ctx.companyDb,
      companyId: ctx.company.id,
      fetchImpl: fakeFetch,
    });
    assert.equal(summary.failed, 1);
    const row = ctx.companyDb.prepare('SELECT status, last_error FROM sync_outbox').get() as {
      status: string;
      last_error: string;
    };
    assert.equal(row.status, 'failed');
    assert.match(row.last_error, /PERIOD_CLOSED/);
  } finally {
    ctx.cleanup();
  }
});

test('document upload is queued and pushed as multipart', async () => {
  const ctx = setup();
  try {
    saveTestConfig(ctx);
    const file = path.join(ctx.root, 'invoice-001.pdf');
    fs.writeFileSync(file, Buffer.from('%PDF-1.4 fake'));
    const row = enqueueDocumentSync(ctx.companyDb, {
      filePath: file,
      documentType: 'invoice',
      documentNo: 'INV-001',
      partyExternalId: 'party-1',
    });
    assert.equal(row.event_type, 'document.upload');
    let uploadBody = '';
    const fakeFetch = (async (url: string | URL, init?: RequestInit) => {
      if (String(url).endsWith('/documents')) {
        uploadBody = Buffer.from(init?.body as Uint8Array).toString('utf8');
      }
      return new Response(
        JSON.stringify({ document: { id: 'doc_remote_1' }, duplicate: false }),
        { status: 201, headers: { 'content-type': 'application/json' } },
      );
    }) as unknown as typeof fetch;
    const summary = await processOutbox({
      platformDb: ctx.platformDb,
      companyDb: ctx.companyDb,
      companyId: ctx.company.id,
      fetchImpl: fakeFetch,
    });
    assert.equal(summary.synced, 1);
    assert.match(uploadBody, /name="documentType"/);
    assert.match(uploadBody, /INV-001/);
    assert.match(uploadBody, /%PDF-1.4 fake/);
  } finally {
    ctx.cleanup();
  }
});

test('webhook verifies signature, updates pending approval and notifies', async () => {
  const ctx = setup();
  try {
    const config = saveTestConfig(ctx);
    void config;
    const entry = postJournal(ctx.companyDb, {
      entryDate: '2026-12-04',
      memo: 'Approval test',
      sourceType: 'manual',
      lines: [
        { accountCode: '1010', debitCents: 200 },
        { accountCode: '4000', creditCents: 200 },
      ],
    });
    const sourceEntryId = `claudecode:${entry.id}`;
    ctx.companyDb
      .prepare("UPDATE sync_outbox SET status = 'pending_approval', remote_id = 'pend_1'")
      .run();
    const event = {
      id: 'evt_1',
      type: 'journal.approved',
      companyId: 'remote_company',
      data: { sourceEntryId, entryId: 'remote_1', entryNo: 2, hash: 'h2' },
    };
    const rawBody = JSON.stringify(event);
    const ts = String(Math.floor(Date.now() / 1000));
    const sig = createHmac('sha256', 'super-secret-key')
      .update(`${ts}.${rawBody}`)
      .digest('hex');
    const sent: Array<{ account: string; target: string; text: string }> = [];
    const result = await processFlowautoWebhook({
      platformDb: ctx.platformDb,
      companyDb: ctx.companyDb,
      companyId: ctx.company.id,
      headers: {
        'x-taccount-timestamp': ts,
        'x-taccount-signature': sig,
      },
      rawBody,
      notify: async (account, target, text) => {
        sent.push({ account, target, text });
      },
    });
    assert.equal(result.ok, true);
    assert.equal(result.notified, true);
    assert.equal(sent.length, 1);
    assert.match(sent[0]!.text, /已批核入帳/);
    assert.equal(outboxStats(ctx.companyDb).synced, 1);
    const link = ctx.companyDb
      .prepare("SELECT * FROM sync_links WHERE entity_type = 'journal' AND local_id = ?")
      .get(entry.id) as { remote_id: string; status: string };
    assert.equal(link.remote_id, 'remote_1');
    assert.equal(link.status, 'synced');
    // Duplicate webhook is idempotent
    const dup = await processFlowautoWebhook({
      platformDb: ctx.platformDb,
      companyDb: ctx.companyDb,
      companyId: ctx.company.id,
      headers: { 'x-taccount-timestamp': ts, 'x-taccount-signature': sig },
      rawBody,
      notify: async () => {
        throw new Error('should not notify');
      },
    });
    assert.equal(dup.duplicate, true);
    // Invalid signature rejected
    await assert.rejects(
      processFlowautoWebhook({
        platformDb: ctx.platformDb,
        companyDb: ctx.companyDb,
        companyId: ctx.company.id,
        headers: { 'x-taccount-timestamp': ts, 'x-taccount-signature': '00' },
        rawBody,
      }),
      /Invalid webhook signature/,
    );
  } finally {
    ctx.cleanup();
  }
});

test('verifySync compares local and remote totals', async () => {
  const ctx = setup();
  try {
    saveTestConfig(ctx);
    postJournal(ctx.companyDb, {
      entryDate: '2026-12-05',
      memo: 'Verify test',
      sourceType: 'manual',
      lines: [
        { accountCode: '1010', debitCents: 300 },
        { accountCode: '4000', creditCents: 300 },
      ],
    });
    const fakeFetch = (async () =>
      new Response(
        JSON.stringify({
          entries: [
            {
              id: 'r1',
              entryNo: 1,
              hash: 'h',
              sourceEntryId: 'x',
              status: 'POSTED',
              lines: [{ debit: '3.00', credit: '0' }],
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )) as unknown as typeof fetch;
    const report = await verifySync({
      platformDb: ctx.platformDb,
      companyDb: ctx.companyDb,
      companyId: ctx.company.id,
      fetchImpl: fakeFetch,
    });
    assert.equal(report.ok, true);
    assert.equal(report.local.postedEntries, 1);
    assert.equal(report.remote.totalDebitCents, 300);
  } finally {
    ctx.cleanup();
  }
});

test('multipart builder and payload helpers are deterministic', () => {
  const mp = buildMultipartBody(
    [
      { name: 'documentType', value: 'invoice' },
      { name: 'file', fileName: 'a.pdf', data: Buffer.from('abc') },
    ],
    'BOUNDARY',
  );
  assert.match(mp.contentType, /boundary=BOUNDARY/);
  assert.match(mp.body.toString('utf8'), /Content-Disposition: form-data; name="documentType"/);
  assert.match(mp.body.toString('utf8'), /filename="a.pdf"/);
  const ctx = setup();
  try {
    const entry = postJournal(ctx.companyDb, {
      entryDate: '2026-12-06',
      memo: 'Helper test',
      sourceType: 'manual',
      lines: [
        { accountCode: '1010', debitCents: 100 },
        { accountCode: '4000', creditCents: 100 },
      ],
    });
    const detail = loadEntryDetail(ctx.companyDb, entry.id);
    assert.ok(detail);
    const payload = buildJournalSyncPayload(ctx.companyDb, detail!);
    assert.equal(payload.sourceEntryId, `claudecode:${entry.id}`);
  } finally {
    ctx.cleanup();
  }
});

test('reversal entry queues journal.reversal and calls void endpoint after original', async () => {
  const ctx = setup();
  try {
    saveTestConfig(ctx);
    const original = postJournal(ctx.companyDb, {
      entryDate: '2026-12-07',
      memo: 'Original entry',
      sourceType: 'manual',
      lines: [
        { accountCode: '1010', debitCents: 1000 },
        { accountCode: '4000', creditCents: 1000 },
      ],
    });
    const { reverseJournal } = await import('../src/services/journal.ts');
    const reversal = reverseJournal(ctx.companyDb, original.id, 'mistake');
    const types = (
      ctx.companyDb.prepare('SELECT event_type FROM sync_outbox ORDER BY rowid').all() as Array<{ event_type: string }>
    ).map((r) => r.event_type);
    assert.deepEqual(types, ['journal.entry', 'journal.reversal']);
    const paths: string[] = [];
    const fakeFetch = (async (url: string | URL) => {
      const u = String(url);
      paths.push(u.replace('https://flowauto.example', ''));
      if (u.endsWith('/journal/entries')) {
        return new Response(
          JSON.stringify({
            entry: {
              status: 'POSTED', duplicate: false, entryId: 'remote_original', entryNo: 1,
              hash: 'h1', prevHash: 'g', sourceEntryId: `claudecode:${original.id}`,
            },
            duplicate: false,
          }),
          { status: 201, headers: { 'content-type': 'application/json' } },
        );
      }
      if (u.endsWith('/journal/entries/void')) {
        return new Response(
          JSON.stringify({ ok: true, alreadyVoid: false, entryId: 'remote_original', entryNo: 1 }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response('{}', { status: 404 });
    }) as unknown as typeof fetch;
    const summary = await processOutbox({
      platformDb: ctx.platformDb,
      companyDb: ctx.companyDb,
      companyId: ctx.company.id,
      fetchImpl: fakeFetch,
    });
    assert.equal(summary.synced, 2);
    assert.equal(summary.failed, 0);
    assert.deepEqual(paths, ['/api/integration/v1/journal/entries', '/api/integration/v1/journal/entries/void']);
    const link = ctx.companyDb
      .prepare("SELECT * FROM sync_links WHERE entity_type = 'journal_reversal' AND local_id = ?")
      .get(reversal.id) as { remote_id: string; status: string };
    assert.equal(link.remote_id, 'remote_original');
  } finally {
    ctx.cleanup();
  }
});

test('backfill queues missing posted entries and is idempotent', () => {
  const ctx = setup();
  try {
    postJournal(ctx.companyDb, {
      entryDate: '2026-11-10',
      memo: 'Old entry 1',
      sourceType: 'manual',
      lines: [
        { accountCode: '1010', debitCents: 100 },
        { accountCode: '4000', creditCents: 100 },
      ],
    });
    postJournal(ctx.companyDb, {
      entryDate: '2026-11-11',
      memo: 'Old entry 2',
      sourceType: 'manual',
      lines: [
        { accountCode: '1010', debitCents: 200 },
        { accountCode: '4000', creditCents: 200 },
      ],
    });
    ctx.companyDb.prepare('DELETE FROM sync_outbox').run();
    const first = backfillJournalOutbox(ctx.companyDb, { from: '2026-11-01', to: '2026-11-30' });
    assert.equal(first.queued, 2);
    assert.equal(outboxStats(ctx.companyDb).pending, 2);
    const second = backfillJournalOutbox(ctx.companyDb, { from: '2026-11-01', to: '2026-11-30' });
    assert.equal(second.queued, 0);
    const outside = backfillJournalOutbox(ctx.companyDb, { from: '2026-12-01' });
    assert.equal(outside.queued, 0);
  } finally {
    ctx.cleanup();
  }
});

test('syncApprovalStatuses reconciles pending outbox with remote approvals', async () => {
  const ctx = setup();
  try {
    saveTestConfig(ctx);
    const entry = postJournal(ctx.companyDb, {
      entryDate: '2026-12-08',
      memo: 'Approval sync',
      sourceType: 'manual',
      lines: [
        { accountCode: '1010', debitCents: 400 },
        { accountCode: '4000', creditCents: 400 },
      ],
    });
    const sourceEntryId = `claudecode:${entry.id}`;
    ctx.companyDb
      .prepare("UPDATE sync_outbox SET status = 'pending_approval', remote_id = 'pend_x'")
      .run();
    const fakeFetch = (async (url: string | URL) => {
      const u = String(url);
      if (u.includes('/approvals')) {
        return new Response(
          JSON.stringify({
            approvals: [
              { id: 'pend_x', sourceEntryId, status: 'APPROVED', postedEntryId: 'remote_9' },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (u.includes('/journal/entries')) {
        return new Response(
          JSON.stringify({
            entries: [
              { id: 'remote_9', entryNo: 9, hash: 'h9', sourceEntryId, status: 'POSTED', lines: [] },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response('{}', { status: 404 });
    }) as unknown as typeof fetch;
    const { syncApprovalStatuses } = await import('../src/services/flowauto-sync.ts');
    const summary = await syncApprovalStatuses({
      platformDb: ctx.platformDb,
      companyDb: ctx.companyDb,
      companyId: ctx.company.id,
      fetchImpl: fakeFetch,
    });
    assert.equal(summary.approved, 1);
    assert.equal(summary.updated, 1);
    assert.equal(outboxStats(ctx.companyDb).synced, 1);
    const link = ctx.companyDb
      .prepare("SELECT * FROM sync_links WHERE entity_type = 'journal' AND local_id = ?")
      .get(entry.id) as { remote_id: string; remote_entry_no: number; status: string };
    assert.equal(link.remote_id, 'remote_9');
    assert.equal(link.remote_entry_no, 9);
    assert.equal(link.status, 'synced');
  } finally {
    ctx.cleanup();
  }
});

test('matchMemberByPhone handles country code and rejects unknown numbers', async () => {
  const { matchMemberByPhone } = await import('../src/services/flowauto-sync.ts');
  const members = [
    { phone: '+85291234567', email: 'a@example.com', role: 'ACCOUNTANT', isFrozen: false },
    { phone: null, email: 'b@example.com', role: 'ADMIN', isFrozen: false },
  ];
  assert.equal(matchMemberByPhone(members, '91234567')?.email, 'a@example.com');
  assert.equal(matchMemberByPhone(members, '+852 9123 4567')?.role, 'ACCOUNTANT');
  assert.equal(matchMemberByPhone(members, '99999999'), null);
  assert.equal(matchMemberByPhone(members, ''), null);
});
