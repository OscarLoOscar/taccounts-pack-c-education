import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const PROJECT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
);
const ACC = path.join(PROJECT, 'bin', 'acc');
const clientId =
  process.env.DROPBOX_CLIENT_ID || process.env.DROPBOX_APP_KEY;
const refreshToken = process.env.DROPBOX_REFRESH_TOKEN;

if (!clientId || !refreshToken) {
  const message =
    'DROPBOX_CLIENT_ID (or DROPBOX_APP_KEY) and DROPBOX_REFRESH_TOKEN are not configured.';
  if (process.env.CI_REQUIRE_DROPBOX === '1') {
    console.error(`FAIL: ${message}`);
    process.exit(1);
  }
  console.log(`SKIP: ${message}`);
  process.exit(0);
}

const code = `QA${Date.now()
  .toString(36)
  .slice(-6)
  .toUpperCase()}`;
const root = fs.mkdtempSync(
  path.join(os.tmpdir(), 'lobster-dropbox-confirm-'),
);
const env = {
  ...process.env,
  LOBSTER_HOME: root,
  DROPBOX_SERVICE_COMPANY: code,
  DROPBOX_TEST_ROOT: '/',
};

process.env.LOBSTER_HOME = root;
process.env.DROPBOX_SERVICE_COMPANY = code;
process.env.DROPBOX_TEST_ROOT = '/';

let platformDb;
let companyDb;
let service;

function acc(args, allowFail = false) {
  try {
    return execFileSync(ACC, args, {
      env,
      encoding: 'utf8',
      stdio: 'pipe',
      timeout: 120_000,
    });
  } catch (error) {
    if (allowFail) {
      return `FAIL:${error.status ?? '?'}:${
        String(error.stderr ?? error.message).slice(0, 300)
      }`;
    }
    throw new Error(
      String(error.stderr ?? error.message).slice(0, 1000),
    );
  }
}

function accJson(args) {
  return JSON.parse(acc(args));
}

try {
  acc(['init']);
  acc([
    'company',
    'create',
    '--code',
    code,
    '--name',
    'CI Dropbox Confirm',
    '--fiscal-year-start',
    '2026-01-01',
  ]);
  acc([
    'company',
    'number',
    'set',
    '--code',
    code,
    '--number',
    '901',
  ]);
  acc(['dropbox', 'connect', '--company', code, '--json']);

  const { paths } = await import(
    `file://${PROJECT}/src/config.ts`
  );
  const { openDatabase } = await import(
    `file://${PROJECT}/src/db/connection.ts`
  );
  const { companyDbPath } = await import(
    `file://${PROJECT}/src/lib/paths.ts`
  );
  const { getCompanyByCode } = await import(
    `file://${PROJECT}/src/repositories/platform-repo.ts`
  );
  const { intakeUpload } = await import(
    `file://${PROJECT}/src/services/upload-intake.ts`
  );
  const { createServiceDropboxClient } = await import(
    `file://${PROJECT}/src/dropbox/connection.ts`
  );

  platformDb = openDatabase(paths.platformDb);
  const company = getCompanyByCode(platformDb, code);
  if (!company) throw new Error(`Test company missing: ${code}`);
  companyDb = openDatabase(companyDbPath(paths.root, code));
  service = createServiceDropboxClient(platformDb);

  const expiry = new Date(Date.now() + 365 * 86_400_000)
    .toISOString()
    .slice(0, 10);
  const intake = await intakeUpload({
    db: companyDb,
    paths,
    company,
    groupJid: '120363999999999999@g.us',
    accountId: 'test01',
    uploaderExternalId: '15550000001',
    uploaderPhone: '+15550000001',
    sourceMessageId: `ci-dropbox-${Date.now()}`,
    imagePath: path.join(PROJECT, 'samples/phase3/receipt.pdf'),
    originalFilename: 'CI-BR-Confirm.pdf',
    ocr: async () => ({
      extraction: {
        document_type: 'business_registration',
        company_name: 'CI Dropbox Confirm Ltd',
        quote_number: null,
        invoice_number: null,
        amount_cents: 0,
        currency: 'HKD',
        payment_date: '',
        payer: null,
        payee: null,
        bank_reference: null,
        expiry_date: expiry,
        br_number: 'CI12345678',
        confidence: 0.99,
        warnings: [],
      },
      visionText: 'CI fake BR OCR',
      tesseractText: '',
      model: 'fake',
    }),
  });

  acc([
    'upload',
    'file',
    '--company',
    code,
    '--batch-id',
    intake.batchId,
    '--items',
    'all',
    '--type',
    'other',
    '--actor',
    'ci',
    '--json',
  ]);
  const confirmed = accJson([
    'upload',
    'confirm',
    '--company',
    code,
    '--batch-id',
    intake.batchId,
    '--items',
    'all',
    '--actor',
    'ci',
    '--json',
  ]);
  const item = confirmed.confirmed?.[0];
  if (!item?.dropboxPath) {
    throw new Error('Confirm did not return a Dropbox path.');
  }
  if (!item.renewal?.id) {
    throw new Error('Confirm did not create a BR renewal.');
  }

  const row = companyDb
    .prepare(
      'SELECT status, dropbox_path FROM upload_items WHERE id = ?',
    )
    .get(item.id);
  if (row?.status !== 'filed' || row.dropbox_path !== item.dropboxPath) {
    throw new Error('upload_items was not marked filed correctly.');
  }
  const renewal = companyDb
    .prepare('SELECT status, expiry_date FROM renewals WHERE id = ?')
    .get(item.renewal.id);
  if (renewal?.status !== 'active' || renewal.expiry_date !== expiry) {
    throw new Error('Renewal row was not created correctly.');
  }

  const bytes = await service.client.downloadFile(item.dropboxPath);
  if (!bytes.byteLength) {
    throw new Error('Downloaded Dropbox file is empty.');
  }

  console.log(
    JSON.stringify(
      {
        ok: true,
        company: code,
        dropboxPath: item.dropboxPath,
        renewalId: item.renewal.id,
        bytes: bytes.byteLength,
      },
      null,
      2,
    ),
  );
} catch (error) {
  console.error(
    `Dropbox confirm smoke failed: ${
      error instanceof Error ? error.message : String(error)
    }`,
  );
  process.exitCode = 1;
} finally {
  try {
    if (service) {
      for (const target of [
        `/companies/${code}`,
        `/backups/${code}`,
      ]) {
        try {
          await service.client.delete(target);
        } catch {
          // Already absent or not created.
        }
      }
      try {
        await service.client.listFolder(`/companies/${code}`);
        console.error(`Cleanup warning: ${code} still exists.`);
      } catch {
        // Expected path/not_found after cleanup.
      }
    }
  } finally {
    companyDb?.close();
    platformDb?.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
}
