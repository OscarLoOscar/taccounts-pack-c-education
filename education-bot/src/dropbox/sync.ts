import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { Db } from '../db/connection.ts';
import {
  decryptBuffer,
  encryptBuffer,
  sha256Hex,
} from '../lib/crypto.ts';
import type { CompanyRow } from '../repositories/platform-repo.ts';
import { auditCompany } from '../services/audit.ts';
import {
  DropboxError,
  type DropboxClient,
  type DropboxMetadata,
} from './client.ts';
import {
  backupPath,
  billPath,
  creditNotePath,
  inboxPath,
  invoicePath,
  joinDropboxPath,
  quotationPath,
  receiptPath,
} from './paths.ts';

type DocumentRow = {
  id: string;
  doc_type: string;
  entity_type: string | null;
  entity_id: string | null;
  original_filename: string | null;
  sha256: string;
  dropbox_path: string | null;
  dropbox_rev: string | null;
};

type EntityDocument = {
  number: string;
  pdfPath: string;
};

export type DocumentSyncResult = {
  uploaded: number;
  skipped: number;
  errors: Array<{ documentId: string; error: string }>;
};

function findEntityDocument(
  db: Db,
  document: DocumentRow,
): EntityDocument | undefined {
  if (!document.entity_type || !document.entity_id) {
    return undefined;
  }
  const entityId = document.entity_id;

  if (document.entity_type === 'quotation') {
    const row = db
      .prepare('SELECT number, pdf_path FROM quotations WHERE id = ?')
      .get(document.entity_id) as
      | { number: string; pdf_path: string | null }
      | undefined;
    return row?.pdf_path
      ? { number: row.number, pdfPath: row.pdf_path }
      : undefined;
  }

  if (document.entity_type === 'invoice') {
    const row = db
      .prepare('SELECT number, pdf_path FROM invoices WHERE id = ?')
      .get(document.entity_id) as
      | { number: string; pdf_path: string | null }
      | undefined;
    return row?.pdf_path
      ? { number: row.number, pdfPath: row.pdf_path }
      : undefined;
  }

  if (document.entity_type === 'payment') {
    const row = db
      .prepare('SELECT number, pdf_path FROM payments WHERE id = ?')
      .get(entityId) as
      | { number: string | null; pdf_path: string | null }
      | undefined;
    return row?.pdf_path
      ? { number: row.number ?? entityId, pdfPath: row.pdf_path }
      : undefined;
  }

  if (document.entity_type === 'bill') {
    const row = db
      .prepare('SELECT number, pdf_path FROM bills WHERE id = ?')
      .get(entityId) as
      | { number: string; pdf_path: string | null }
      | undefined;
    return row?.pdf_path
      ? { number: row.number, pdfPath: row.pdf_path }
      : undefined;
  }

  if (document.entity_type === 'credit_note') {
    const row = db
      .prepare('SELECT number, pdf_path FROM credit_notes WHERE id = ?')
      .get(entityId) as
      | { number: string; pdf_path: string | null }
      | undefined;
    return row?.pdf_path
      ? { number: row.number, pdfPath: row.pdf_path }
      : undefined;
  }

  return undefined;
}

function remotePathFor(
  rootPath: string,
  document: DocumentRow,
  entity: EntityDocument,
  localPath: string,
): string {
  const filename = path.basename(localPath);
  if (document.entity_type === 'quotation') {
    return quotationPath(rootPath, entity.number, filename);
  }
  if (document.entity_type === 'invoice') {
    return invoicePath(rootPath, entity.number, filename);
  }
  if (document.entity_type === 'payment') {
    return receiptPath(rootPath, entity.number, filename);
  }
  if (document.entity_type === 'bill') {
    return billPath(rootPath, entity.number, filename);
  }
  if (document.entity_type === 'credit_note') {
    return creditNotePath(rootPath, entity.number, filename);
  }
  throw new Error(`Unsupported document entity: ${document.entity_type}`);
}

export async function syncDocuments(input: {
  db: Db;
  projectRoot: string;
  company: CompanyRow;
  client: DropboxClient;
  rootPath: string;
}): Promise<DocumentSyncResult> {
  const documents = input.db
    .prepare(
      `SELECT * FROM documents
       WHERE dropbox_path IS NULL
       ORDER BY created_at`,
    )
    .all() as DocumentRow[];

  const result: DocumentSyncResult = {
    uploaded: 0,
    skipped: 0,
    errors: [],
  };

  for (const document of documents) {
    try {
      const entity = findEntityDocument(input.db, document);
      if (!entity) {
        result.skipped += 1;
        continue;
      }

      const localPath = path.isAbsolute(entity.pdfPath)
        ? entity.pdfPath
        : path.join(input.projectRoot, entity.pdfPath);
      if (!fs.existsSync(localPath)) {
        result.skipped += 1;
        continue;
      }

      const remotePath = remotePathFor(
        input.rootPath,
        document,
        entity,
        localPath,
      );
      const bytes = fs.readFileSync(localPath);
      const uploaded = await input.client.uploadFile(remotePath, bytes, {
        mode: 'overwrite',
        autorename: false,
      });

      input.db
        .prepare(
          `UPDATE documents
           SET dropbox_path = ?, dropbox_rev = ?
           WHERE id = ?`,
        )
        .run(
          uploaded.path_display ?? remotePath,
          uploaded.rev,
          document.id,
        );

      auditCompany(input.db, {
        action: 'document.dropbox-sync',
        entityType: 'document',
        entityId: document.id,
        after: {
          remote_path: uploaded.path_display ?? remotePath,
          rev: uploaded.rev,
          size: uploaded.size,
        },
      });
      result.uploaded += 1;
    } catch (error) {
      result.errors.push({
        documentId: document.id,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  return result;
}

function timestampForFilename(): string {
  return new Date()
    .toISOString()
    .replaceAll(':', '-')
    .replaceAll('.', '-');
}

export async function backupCompanyDatabase(input: {
  db: Db;
  company: CompanyRow;
  client: DropboxClient;
  testRoot: string;
  secretKey: string;
  localBackupDir?: string;
}): Promise<{
  remotePath: string;
  localPath?: string;
  sizeBytes: number;
  sha256: string;
}> {
  const filename = `${timestampForFilename()}.db.enc`;
  const tempDb = path.join(
    os.tmpdir(),
    `lobster-${input.company.code}-${timestampForFilename()}.db`,
  );

  try {
    fs.rmSync(tempDb, { force: true });
    const escaped = tempDb.replaceAll("'", "''");
    input.db.exec(`VACUUM INTO '${escaped}'`);

    const plaintext = fs.readFileSync(tempDb);
    const encrypted = encryptBuffer(plaintext, input.secretKey);

    let localPath: string | undefined;
    if (input.localBackupDir) {
      fs.mkdirSync(input.localBackupDir, { recursive: true });
      localPath = path.join(input.localBackupDir, filename);
      fs.writeFileSync(localPath, encrypted, { mode: 0o600 });
      fs.chmodSync(localPath, 0o600);
    }

    const remotePath = backupPath(
      input.testRoot,
      input.company.code,
      filename,
    );
    const uploaded = await input.client.uploadFile(remotePath, encrypted, {
      mode: 'add',
      autorename: false,
    });

    return {
      remotePath: uploaded.path_display ?? remotePath,
      localPath,
      sizeBytes: encrypted.byteLength,
      sha256: sha256Hex(encrypted),
    };
  } finally {
    for (const suffix of ['', '-wal', '-shm']) {
      fs.rmSync(`${tempDb}${suffix}`, { force: true });
    }
  }
}


export async function backupPlatformDatabase(input: {
  db: Db;
  client: DropboxClient;
  serviceBaseRoot: string;
  secretKey: string;
  localBackupDir?: string;
}): Promise<{
  remotePath: string;
  localPath?: string;
  sizeBytes: number;
  sha256: string;
}> {
  const filename = `${timestampForFilename()}.db.enc`;
  const tempDb = path.join(
    os.tmpdir(),
    `lobster-platform-${timestampForFilename()}.db`,
  );

  try {
    fs.rmSync(tempDb, { force: true });
    const escaped = tempDb.replaceAll("'", "''");
    input.db.exec(`VACUUM INTO '${escaped}'`);

    const plaintext = fs.readFileSync(tempDb);
    const encrypted = encryptBuffer(plaintext, input.secretKey);

    let localPath: string | undefined;
    if (input.localBackupDir) {
      fs.mkdirSync(input.localBackupDir, { recursive: true });
      localPath = path.join(input.localBackupDir, filename);
      fs.writeFileSync(localPath, encrypted, { mode: 0o600 });
      fs.chmodSync(localPath, 0o600);
    }

    const remotePath = joinDropboxPath(
      input.serviceBaseRoot,
      'backups',
      'platform',
      filename,
    );
    const uploaded = await input.client.uploadFile(remotePath, encrypted, {
      mode: 'add',
      autorename: false,
    });

    return {
      remotePath: uploaded.path_display ?? remotePath,
      localPath,
      sizeBytes: encrypted.byteLength,
      sha256: sha256Hex(encrypted),
    };
  } finally {
    for (const suffix of ['', '-wal', '-shm']) {
      fs.rmSync(`${tempDb}${suffix}`, { force: true });
    }
  }
}

export async function listPlatformBackups(input: {
  client: Pick<DropboxClient, 'listFolder'>;
  serviceBaseRoot: string;
}): Promise<DropboxMetadata[]> {
  const folder = joinDropboxPath(
    input.serviceBaseRoot,
    'backups',
    'platform',
  );
  try {
    return await input.client.listFolder(folder);
  } catch (error) {
    if (error instanceof DropboxError && error.status === 409) {
      return [];
    }
    throw error;
  }
}

export async function testDropboxConnection(input: {
  client: DropboxClient;
  rootPath: string;
}): Promise<DropboxMetadata> {
  const remotePath = inboxPath(
    input.rootPath,
    `dropbox-test-${Date.now()}.txt`,
  );
  const bytes = Buffer.from(
    `Lobster Accounting Dropbox test ${new Date().toISOString()}\n`,
    'utf8',
  );
  const uploaded = await input.client.uploadFile(remotePath, bytes, {
    mode: 'add',
    autorename: false,
  });
  await input.client.delete(uploaded.path_lower ?? remotePath);
  return uploaded;
}

export async function listBackups(input: {
  client: Pick<DropboxClient, 'listFolder'>;
  testRoot: string;
  companyCode: string;
}): Promise<DropboxMetadata[]> {
  const folder = joinDropboxPath(
    input.testRoot,
    'backups',
    input.companyCode,
  );
  try {
    return await input.client.listFolder(folder);
  } catch (error) {
    if (error instanceof DropboxError && error.status === 409) {
      return [];
    }
    throw error;
  }
}

export async function restoreBackup(input: {
  client: Pick<DropboxClient, 'downloadFile'>;
  remotePath: string;
  outputPath: string;
  secretKey: string;
}): Promise<{
  outputPath: string;
  sizeBytes: number;
  sha256: string;
}> {
  const encrypted = await input.client.downloadFile(input.remotePath);
  const plaintext = decryptBuffer(encrypted, input.secretKey);

  fs.mkdirSync(path.dirname(input.outputPath), {
    recursive: true,
  });
  fs.writeFileSync(input.outputPath, plaintext, { mode: 0o600 });
  fs.chmodSync(input.outputPath, 0o600);

  const db = new DatabaseSync(input.outputPath);
  try {
    const row = db
      .prepare('PRAGMA integrity_check')
      .get() as { integrity_check: string };
    if (row.integrity_check !== 'ok') {
      throw new Error(
        `Restored database failed integrity_check: ${row.integrity_check}`,
      );
    }
  } finally {
    db.close();
  }

  return {
    outputPath: input.outputPath,
    sizeBytes: plaintext.byteLength,
    sha256: sha256Hex(plaintext),
  };
}
