import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../src/db/connection.ts';
import { initializeProject } from '../src/db/seed.ts';
import { companyDbPath, getProjectPaths } from '../src/lib/paths.ts';
import { getCompanyByCode } from '../src/repositories/platform-repo.ts';
import {
  intakeUpload,
} from '../src/services/upload-intake.ts';
import {
  dropboxTreeMarkdown,
  findDropboxFiles,
  listCompanyDropboxTree,
} from '../src/services/dropbox-tree.ts';
import type {
  DropboxClient,
  DropboxMetadata,
} from '../src/dropbox/client.ts';
import type { ReceiptOcr } from '../src/ocr/types.ts';

function setup() {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), 'lobster-dropbox-tree-'),
  );
  const paths = getProjectPaths(root);
  initializeProject(paths);
  const platformDb = openDatabase(paths.platformDb);
  const company = getCompanyByCode(platformDb, 'TEST01');
  assert.ok(company);
  const db = openDatabase(companyDbPath(root, 'TEST01'));
  return {
    paths,
    platformDb,
    company,
    db,
    cleanup: () => {
      db.close();
      platformDb.close();
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}

function fakeOcr(): ReceiptOcr {
  return async () => ({
    extraction: {
      document_type: 'bank_transfer_receipt',
      company_name: 'Test',
      quote_number: null,
      invoice_number: null,
      amount_cents: 100,
      currency: 'HKD',
      payment_date: '2026-12-04',
      payer: null,
      payee: null,
      bank_reference: null,
      confidence: 0.9,
      warnings: [],
    },
    visionText: '',
    tesseractText: '',
    model: 'fake',
  });
}

function fakeClient(): DropboxClient {
  const entries: Record<string, DropboxMetadata[]> = {
    '/companies/TEST01': [
      {
        '.tag': 'folder',
        name: 'other',
        path_display: '/companies/TEST01/other',
      },
      {
        '.tag': 'file',
        name: 'root.txt',
        path_display: '/companies/TEST01/root.txt',
        size: 5,
      },
    ],
    '/companies/TEST01/other': [
      {
        '.tag': 'folder',
        name: '2026',
        path_display: '/companies/TEST01/other/2026',
      },
    ],
    '/companies/TEST01/other/2026': [
      {
        '.tag': 'file',
        name: 'generated-abc.docx',
        path_display:
          '/companies/TEST01/other/2026/generated-abc.docx',
        size: 10,
      },
    ],
  };
  return {
    listFolder: async (folderPath: string) =>
      entries[folderPath] ?? [],
  } as unknown as DropboxClient;
}

test('builds a Dropbox tree with original upload names', async () => {
  const context = setup();
  try {
    const intake = await intakeUpload({
      db: context.db,
      paths: context.paths,
      company: context.company,
      groupJid: '120363000000000000@g.us',
      accountId: 'test01',
      uploaderExternalId: '67899888',
      sourceMessageId: 'tree-1',
      imagePath: path.resolve('samples/phase3/receipt.pdf'),
      originalFilename: 'AAA.pdf',
      ocr: fakeOcr(),
    });
    context.db
      .prepare(
        `UPDATE upload_items
         SET dropbox_path = ?, status = 'filed'
         WHERE id = ?`,
      )
      .run(
        '/companies/TEST01/other/2026/generated-abc.docx',
        intake.itemId,
      );

    const tree = await listCompanyDropboxTree({
      platformDb: context.platformDb,
      companyDb: context.db,
      company: context.company,
      client: fakeClient(),
      serviceBaseRoot: '/',
    });
    assert.equal(tree.folderCount, 2);
    assert.equal(tree.fileCount, 2);
    const other = tree.tree.folders.find(
      (folder) => folder.name === 'other',
    );
    assert.ok(other);
    const year = other.folders.find(
      (folder) => folder.name === '2026',
    );
    assert.ok(year);
    assert.equal(year.files[0]?.displayName, 'AAA.pdf');
    assert.equal(year.files[0]?.name, 'generated-abc.docx');

    const matches = findDropboxFiles(tree, 'aaa');
    assert.equal(matches.length, 1);
    assert.equal(matches[0]?.exact, true);
    assert.equal(
      matches[0]?.path,
      '/companies/TEST01/other/2026/generated-abc.docx',
    );
    assert.equal(findDropboxFiles(tree, 'abc').length, 1);

    const markdown = dropboxTreeMarkdown(tree);
    assert.match(markdown, /AAA\.pdf/);
    assert.match(markdown, /other\//);
  } finally {
    context.cleanup();
  }
});
