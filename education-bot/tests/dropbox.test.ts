import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  decryptBuffer,
  decryptString,
  encryptBuffer,
  encryptString,
  generateSecretKey,
} from '../src/lib/crypto.ts';
import { restoreBackup } from '../src/dropbox/sync.ts';
import { upsertEnvValue } from '../src/lib/env-file.ts';
import {
  DropboxClient,
  DropboxError,
  type FetchLike,
} from '../src/dropbox/client.ts';
import {
  companyRoot,
  normalizeDropboxPath,
  quotationPath,
  resolveCompanyDropboxPath,
  sanitizeFilename,
} from '../src/dropbox/paths.ts';

test('encrypts and decrypts strings and backup buffers', () => {
  const key = generateSecretKey();
  const secret = 'dropbox-refresh-token-value';
  const encrypted = encryptString(secret, key);
  assert.notEqual(encrypted, secret);
  assert.equal(decryptString(encrypted, key), secret);

  const buffer = Buffer.from('SQLite backup bytes');
  const encryptedBuffer = encryptBuffer(buffer, key);
  assert.notEqual(encryptedBuffer.toString('utf8'), buffer.toString('utf8'));
  assert.deepEqual(decryptBuffer(encryptedBuffer, key), buffer);

  const otherKey = generateSecretKey();
  assert.throws(() => decryptString(encrypted, otherKey));
});

test('upserts env values without touching other lines', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'lobster-env-'));
  const file = path.join(directory, '.env');
  try {
    fs.writeFileSync(file, 'A=1\nDROPBOX_APP_KEY=keep-me\n');
    upsertEnvValue(file, 'DROPBOX_REDIRECT_URI', 'http://127.0.0.1:53682/cb');
    upsertEnvValue(file, 'DROPBOX_APP_KEY', 'new-key');
    const text = fs.readFileSync(file, 'utf8');
    assert.ok(text.includes('DROPBOX_APP_KEY=new-key'));
    assert.ok(text.includes('DROPBOX_REDIRECT_URI=http://127.0.0.1:53682/cb'));
    assert.ok(text.includes('A=1'));
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('normalises Dropbox paths and rejects traversal', () => {
  assert.equal(
    normalizeDropboxPath('//companies//TEST01/'),
    '/companies/TEST01',
  );
  assert.equal(companyRoot('/', 'TEST01'), '/companies/TEST01');
  assert.equal(
    companyRoot('/Apps/LobsterAccounting-Test', 'TEST01'),
    '/Apps/LobsterAccounting-Test/companies/TEST01',
  );
  assert.equal(
    quotationPath(
      '/companies/TEST01',
      '202611230103',
      'TEST01-202611230103.pdf',
    ),
    '/companies/TEST01/quotations/202611230103/TEST01-202611230103.pdf',
  );
  assert.equal(
    resolveCompanyDropboxPath('/companies/TEST01', 'quotations'),
    '/companies/TEST01/quotations',
  );
  assert.equal(
    resolveCompanyDropboxPath(
      '/companies/TEST01',
      '/companies/TEST01/inbox',
    ),
    '/companies/TEST01/inbox',
  );
  assert.equal(
    resolveCompanyDropboxPath('/companies/TEST01', '/inbox'),
    '/companies/TEST01/inbox',
  );
  assert.equal(
    resolveCompanyDropboxPath('/', '/companies/TEST01'),
    '/companies/TEST01',
  );
  assert.throws(() => normalizeDropboxPath('/companies/../secret'));
  assert.throws(() => sanitizeFilename(''));
});

function jsonResponse(
  body: unknown,
  status = 200,
  headers: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

test('uploads bytes with the correct Dropbox API arguments', async () => {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const fetchImpl: FetchLike = async (input, init) => {
    calls.push({ url: String(input), init });
    return jsonResponse({
      name: 'test.pdf',
      path_display: '/companies/TEST01/quotations/202611230103/test.pdf',
      path_lower: '/companies/test01/quotations/202611230103/test.pdf',
      id: 'id:test',
      rev: 'rev:test',
      size: 3,
      '.tag': 'file',
    });
  };
  const client = new DropboxClient({
    appKey: 'app-key',
    appSecret: 'app-secret',
    accessToken: 'access-token',
    fetchImpl,
  });

  const result = await client.uploadFile(
    '/companies/TEST01/quotations/202611230103/test.pdf',
    Buffer.from('pdf'),
    { mode: 'overwrite', ensureParent: false },
  );

  assert.equal(result.rev, 'rev:test');
  assert.equal(calls.length, 1);
  assert.ok(calls[0]?.url.endsWith('/2/files/upload'));
  const headers = calls[0]?.init?.headers as Record<string, string>;
  assert.equal(headers.authorization, 'Bearer access-token');
  assert.equal(headers['content-type'], 'application/octet-stream');
  const arg = JSON.parse(headers['dropbox-api-arg'] ?? '{}') as {
    path: string;
    mode: string;
    autorename: boolean;
  };
  assert.equal(
    arg.path,
    '/companies/TEST01/quotations/202611230103/test.pdf',
  );
  assert.equal(arg.mode, 'overwrite');
  assert.equal(arg.autorename, false);
  assert.equal(
    Buffer.from(calls[0]?.init?.body as Uint8Array).toString('utf8'),
    'pdf',
  );
});

test('refreshes an access token from a refresh token', async () => {
  const calls: string[] = [];
  const fetchImpl: FetchLike = async (input) => {
    const url = String(input);
    calls.push(url);
    if (url.includes('/oauth2/token')) {
      return jsonResponse({
        access_token: 'fresh-access-token',
        expires_in: 14400,
        token_type: 'bearer',
      });
    }
    if (url.endsWith('/2/users/get_current_account')) {
      return jsonResponse({
        account_id: 'dbid:test',
        name: { display_name: 'Test User' },
        email: 'test@example.com',
      });
    }
    return jsonResponse({ error_summary: 'unexpected' }, 500);
  };

  const client = new DropboxClient({
    appKey: 'app-key',
    appSecret: 'app-secret',
    refreshToken: 'refresh-token',
    fetchImpl,
  });
  const account = await client.getCurrentAccount();
  assert.equal(account.account_id, 'dbid:test');
  assert.equal(account.email, 'test@example.com');
  assert.equal(calls[0], 'https://api.dropboxapi.com/oauth2/token');
});

test('refreshes without a client secret for PKCE apps', async () => {
  let tokenBody = '';
  const fetchImpl: FetchLike = async (input, init) => {
    const url = String(input);
    if (url.includes('/oauth2/token')) {
      tokenBody = String(init?.body ?? '');
      return jsonResponse({
        access_token: 'pkce-access-token',
        expires_in: 14400,
      });
    }
    return jsonResponse({
      account_id: 'dbid:pkce',
      name: { display_name: 'PKCE User' },
      email: 'pkce@example.com',
    });
  };

  const client = new DropboxClient({
    appKey: 'client-id',
    refreshToken: 'refresh-token',
    fetchImpl,
  });
  const account = await client.getCurrentAccount();
  assert.equal(account.account_id, 'dbid:pkce');
  assert.ok(tokenBody.includes('client_id=client-id'));
  assert.ok(!tokenBody.includes('client_secret'));
});

test('restores an encrypted SQLite backup and verifies integrity', async () => {
  const directory = fs.mkdtempSync(
    path.join(os.tmpdir(), 'lobster-restore-'),
  );
  try {
    const source = path.join(directory, 'source.db');
    const sourceDb = new DatabaseSync(source);
    sourceDb.exec(
      "CREATE TABLE t (x TEXT); INSERT INTO t VALUES ('ok');",
    );
    sourceDb.close();

    const key = generateSecretKey();
    const encrypted = encryptBuffer(
      fs.readFileSync(source),
      key,
    );
    const fakeClient = {
      downloadFile: async () => encrypted,
    } as unknown as Pick<DropboxClient, 'downloadFile'>;

    const outputPath = path.join(directory, 'restored.db');
    const restored = await restoreBackup({
      client: fakeClient,
      remotePath: '/backups/TEST01/test.db.enc',
      outputPath,
      secretKey: key,
    });
    assert.equal(restored.sizeBytes, fs.statSync(source).size);

    const restoredDb = new DatabaseSync(outputPath);
    const row = restoredDb.prepare('SELECT x FROM t').get() as {
      x: string;
    };
    restoredDb.close();
    assert.equal(row.x, 'ok');

    await assert.rejects(() =>
      restoreBackup({
        client: fakeClient,
        remotePath: '/backups/TEST01/test.db.enc',
        outputPath: path.join(directory, 'bad.db'),
        secretKey: generateSecretKey(),
      }),
    );
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('surfaces Dropbox 409 errors with a useful summary', async () => {
  const fetchImpl: FetchLike = async () =>
    jsonResponse(
      { error_summary: 'path/not_found/...' },
      409,
    );
  const client = new DropboxClient({
    appKey: 'app-key',
    appSecret: 'app-secret',
    accessToken: 'access-token',
    fetchImpl,
  });

  await assert.rejects(
    () => client.getMetadata('/companies/TEST01/missing'),
    (error: unknown) =>
      error instanceof DropboxError &&
      error.status === 409 &&
      error.summary.includes('path/not_found'),
  );
});

test('retries a 429 response', async () => {
  let attempts = 0;
  const fetchImpl: FetchLike = async () => {
    attempts += 1;
    if (attempts === 1) {
      return jsonResponse(
        { error_summary: 'too_many_requests/...' },
        429,
        { 'retry-after': '0' },
      );
    }
    return jsonResponse({
      '.tag': 'folder',
      name: 'TEST01',
      path_display: '/companies/TEST01',
    });
  };
  const client = new DropboxClient({
    appKey: 'app-key',
    appSecret: 'app-secret',
    accessToken: 'access-token',
    fetchImpl,
    retryBaseMs: 1,
  });

  const metadata = await client.getMetadata('/companies/TEST01');
  assert.equal(metadata.name, 'TEST01');
  assert.equal(attempts, 2);
});
