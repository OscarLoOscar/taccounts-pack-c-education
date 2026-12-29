import fs from 'node:fs';
import path from 'node:path';
import type { Db } from '../db/connection.ts';
import { sha256Hex } from '../lib/crypto.ts';
import {
  isValidISODate,
  nowISO,
  todayISO,
} from '../lib/dates.ts';
import { newId } from '../lib/ids.ts';
import type { ProjectPaths } from '../lib/paths.ts';
import {
  hammingDistanceHex,
  perceptualHash,
} from '../lib/phash.ts';
import type { DropboxClient } from '../dropbox/client.ts';
import { joinDropboxPath, sanitizeFilename } from '../dropbox/paths.ts';
import { serviceDocumentPath } from '../dropbox/service-upload.ts';
import { renderReceiptPdf } from '../pdf/documents.ts';
import type {
  ReceiptExtraction,
  ReceiptOcr,
  ReceiptOcrResult,
} from '../ocr/types.ts';
import {
  ocrDocumentWithModels,
  ocrReceiptWithModels,
} from '../ocr/ollama.ts';
import type { CompanyRow } from '../repositories/platform-repo.ts';
import { auditCompany } from './audit.ts';
import {
  getInvoiceByNumber,
  getInvoiceByQuoteNumber,
  issueInvoice,
} from './invoices.ts';
import { resolveParty } from './parties.ts';
import { recordPayment } from './payments.ts';
import { createRenewal } from './renewals.ts';
import {
  getQuoteByNumber,
  type QuoteDetail,
} from './quotes.ts';

export type UploadFileType =
  | 'receipt'
  | 'invoice'
  | 'quotation'
  | 'bill'
  | 'statement'
  | 'other';

export type UploadBatchRow = {
  id: string;
  batch_no: string | null;
  group_jid: string;
  account_id: string;
  uploader_external_id: string;
  uploader_phone: string | null;
  status: string;
  source_message_ids: string;
  created_at: string;
  updated_at: string;
  expires_at: string | null;
  filed_by: string | null;
  filed_at: string | null;
};

export type UploadItemRow = {
  id: string;
  batch_id: string;
  sequence_no: number;
  group_jid: string;
  account_id: string;
  source_message_id: string;
  source_media_id: string | null;
  uploader_external_id: string;
  uploader_phone: string | null;
  original_filename: string | null;
  mime_type: string | null;
  size_bytes: number | null;
  local_path: string | null;
  sha256: string;
  phash: string | null;
  ocr_fingerprint: string | null;
  document_id: string | null;
  receipt_ingest_id: string | null;
  payment_id: string | null;
  file_type: UploadFileType | null;
  status: string;
  confidence: number | null;
  extraction_json: string | null;
  raw_text: string | null;
  ocr_model: string | null;
  dropbox_path: string | null;
  duplicate_of: string | null;
  filed_by: string | null;
  filed_at: string | null;
  created_at: string;
  updated_at: string;
};

const MAX_BATCH_AGE_MS = 10 * 60 * 1000;
const ACTIONABLE_BATCH_AGE_MS = 24 * 60 * 60 * 1000;

const FOLDER_BY_TYPE: Record<UploadFileType, string> = {
  receipt: 'receipts',
  invoice: 'invoices',
  quotation: 'quotations',
  bill: 'bills',
  statement: 'statements',
  other: 'other',
};

function mimeFor(filename: string): string {
  const ext = path.extname(filename).toLowerCase();
  if (ext === '.pdf') return 'application/pdf';
  if (ext === '.png') return 'image/png';
  if (ext === '.webp') return 'image/webp';
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.gif') return 'image/gif';
  if (ext === '.csv') return 'text/csv';
  if (ext === '.doc') return 'application/msword';
  if (ext === '.docx') {
    return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  }
  if (ext === '.xls') return 'application/vnd.ms-excel';
  if (ext === '.xlsx') {
    return 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  }
  if (ext === '.zip') return 'application/zip';
  if (ext === '.txt') return 'text/plain';
  if (ext === '.json') return 'application/json';
  if (ext === '.html') return 'text/html';
  return 'application/octet-stream';
}

const OCR_EXTENSIONS = new Set([
  '.jpg',
  '.jpeg',
  '.png',
  '.webp',
  '.pdf',
]);


class UploadConfirmError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

function isBusinessRegistration(
  extraction: ReceiptExtraction | null,
): extraction is ReceiptExtraction & { expiry_date: string } {
  if (!extraction?.expiry_date) return false;
  const type = String(extraction.document_type ?? '');
  const hasBrNumber =
    typeof extraction.br_number === 'string' &&
    extraction.br_number.trim() !== '';
  return (
    hasBrNumber ||
    /business[\s_-]*registration|^br$/i.test(type)
  );
}

function classifyConfirmError(error: unknown): {
  code: string;
  message: string;
} {
  if (error instanceof UploadConfirmError) {
    return { code: error.code, message: error.message };
  }
  const message =
    error instanceof Error ? error.message : String(error);
  if (/no matching invoice/i.test(message)) {
    return { code: 'no_invoice', message };
  }
  if (/multi-document/i.test(message)) {
    return { code: 'multi_document', message };
  }
  if (/valid amount|amount/i.test(message)) {
    return { code: 'amount', message };
  }
  if (/run \/file first/i.test(message)) {
    return { code: 'not_ready', message };
  }
  if (/local file is missing/i.test(message)) {
    return { code: 'missing_file', message };
  }
  return { code: 'unknown', message };
}

function fingerprint(extraction: ReceiptExtraction): string {
  const normalized = [
    extraction.bank_reference ?? '',
    extraction.payment_date ?? '',
    extraction.amount_cents ?? 0,
    extraction.payer ?? '',
    extraction.payee ?? '',
  ]
    .map((value) => String(value).trim().toLowerCase())
    .join('|');
  return sha256Hex(normalized);
}

function loadExtraction(row: UploadItemRow): ReceiptExtraction {
  if (!row.extraction_json) {
    throw new Error(`Upload ${row.id} has no OCR extraction.`);
  }
  return JSON.parse(row.extraction_json) as ReceiptExtraction;
}

function loadBatch(db: Db, batchId: string): UploadBatchRow {
  const row = db
    .prepare(
      `SELECT * FROM upload_batches
       WHERE id = ? OR UPPER(batch_no) = UPPER(?)
       LIMIT 1`,
    )
    .get(batchId, batchId) as UploadBatchRow | undefined;
  if (!row) {
    throw new Error(`Upload batch not found: ${batchId}`);
  }
  return row;
}

function formatBatchNo(sequence: number): string {
  const block = Math.floor((sequence - 1) / 9999);
  const within = ((sequence - 1) % 9999) + 1;
  const first = 65 + Math.floor(block / 26);
  const second = 65 + (block % 26);
  return `${String.fromCharCode(first)}${String.fromCharCode(
    second,
  )}${String(within).padStart(4, '0')}`;
}

function nextBatchNo(db: Db): string {
  const row = db
    .prepare('SELECT COUNT(*) AS n FROM upload_batches')
    .get() as { n: number };
  let sequence = row.n + 1;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const candidate = formatBatchNo(sequence);
    const exists = db
      .prepare(
        'SELECT 1 FROM upload_batches WHERE batch_no = ?',
      )
      .get(candidate);
    if (!exists) return candidate;
    sequence += 1;
  }
  throw new Error('Unable to allocate an upload batch number.');
}

function listItems(db: Db, batchId: string): UploadItemRow[] {
  return db
    .prepare(
      'SELECT * FROM upload_items WHERE batch_id = ? ORDER BY sequence_no',
    )
    .all(batchId) as UploadItemRow[];
}

export function latestOpenBatch(
  db: Db,
  input: {
    groupJid: string;
    accountId: string;
    uploaderExternalId?: string;
    includePartiallyFiled?: boolean;
  },
): UploadBatchRow | undefined {
  const cutoff = new Date(
    Date.now() -
      (input.includePartiallyFiled
        ? ACTIONABLE_BATCH_AGE_MS
        : MAX_BATCH_AGE_MS),
  ).toISOString();
  return db
    .prepare(
      `SELECT * FROM upload_batches
       WHERE group_jid = ? AND account_id = ?
         AND status IN (${
           input.includePartiallyFiled
             ? "'open', 'awaiting_review', 'partially_filed'"
             : "'open', 'awaiting_review'"
         })
         AND created_at >= ?
         ${input.uploaderExternalId ? 'AND uploader_external_id = ?' : ''}
       ORDER BY created_at DESC LIMIT 1`,
    )
    .get(
      input.groupJid,
      input.accountId,
      cutoff,
      ...(input.uploaderExternalId
        ? [input.uploaderExternalId]
        : []),
    ) as UploadBatchRow | undefined;
}

export type UploadHistoryItem = {
  id: string;
  sequenceNo: number;
  fileType: UploadFileType | null;
  status: string;
  amountCents: number | null;
  reference: string | null;
  originalFilename: string | null;
  dropboxPath: string | null;
  filedAt: string | null;
};

export type UploadHistoryBatch = {
  id: string;
  batchNo: string | null;
  groupJid: string;
  status: string;
  createdAt: string;
  updatedAt: string;
  filedAt: string | null;
  filedBy: string | null;
  itemCount: number;
  filedCount: number;
  folders: string[];
  items?: UploadHistoryItem[];
};

const UPLOAD_HISTORY_STATUSES = new Set([
  'open',
  'awaiting_review',
  'partially_filed',
  'filed',
  'skipped',
  'expired',
]);

function historyItems(
  db: Db,
  batchId: string,
): UploadHistoryItem[] {
  const rows = db
    .prepare(
      `SELECT id, sequence_no, file_type, status, extraction_json,
              original_filename, dropbox_path, filed_at
       FROM upload_items
       WHERE batch_id = ?
       ORDER BY sequence_no`,
    )
    .all(batchId) as Array<{
    id: string;
    sequence_no: number;
    file_type: UploadFileType | null;
    status: string;
    extraction_json: string | null;
    original_filename: string | null;
    dropbox_path: string | null;
    filed_at: string | null;
  }>;
  return rows.map((row) => {
    let amountCents: number | null = null;
    let reference: string | null = null;
    if (row.extraction_json) {
      try {
        const extraction = JSON.parse(row.extraction_json) as {
          amount_cents?: number | null;
          bank_reference?: string | null;
          reference?: string | null;
        };
        amountCents =
          typeof extraction.amount_cents === 'number'
            ? extraction.amount_cents
            : null;
        reference =
          extraction.bank_reference ??
          extraction.reference ??
          null;
      } catch {
        // Ignore malformed historical OCR JSON.
      }
    }
    return {
      id: row.id,
      sequenceNo: row.sequence_no,
      fileType: row.file_type,
      status: row.status,
      amountCents,
      reference,
      originalFilename: row.original_filename,
      dropboxPath: row.dropbox_path,
      filedAt: row.filed_at,
    };
  });
}

export function listUploadHistory(
  db: Db,
  input: {
    groupJid?: string | null;
    statuses?: string[];
    month?: string | null;
    batchId?: string | null;
    limit?: number;
    includeItems?: boolean;
  } = {},
): UploadHistoryBatch[] {
  const groupJid = String(input.groupJid ?? '').trim();
  const batchId = String(input.batchId ?? '').trim();
  const month = String(input.month ?? '').trim();
  if (month && !/^\d{4}-\d{2}$/.test(month)) {
    throw new Error('Month must be YYYY-MM.');
  }
  const statuses = (
    input.statuses?.length
      ? input.statuses
      : ['filed', 'partially_filed']
  ).map((status) => String(status).toLowerCase());
  for (const status of statuses) {
    if (!UPLOAD_HISTORY_STATUSES.has(status)) {
      throw new Error(`Unsupported upload status: ${status}`);
    }
  }
  const limit = Math.min(
    50,
    Math.max(1, Number(input.limit ?? 10) || 10),
  );

  const clauses: string[] = [];
  const params: Array<string | number> = [];
  if (groupJid) {
    clauses.push('group_jid = ?');
    params.push(groupJid);
  }
  if (batchId) {
    clauses.push(
      '(id = ? OR UPPER(batch_no) = UPPER(?))',
    );
    params.push(batchId, batchId);
  } else {
    clauses.push(
      `status IN (${statuses.map(() => '?').join(', ')})`,
    );
    params.push(...statuses);
    if (month) {
      clauses.push(
        "substr(COALESCE(filed_at, created_at), 1, 7) = ?",
      );
      params.push(month);
    }
    params.push(limit);
  }
  const sql = `SELECT * FROM upload_batches
    ${clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''}
    ORDER BY COALESCE(filed_at, updated_at, created_at) DESC
    ${batchId ? '' : 'LIMIT ?'}`;
  const batches = db.prepare(sql).all(...params) as UploadBatchRow[];

  return batches.map((batch) => {
    const items = historyItems(db, batch.id);
    const folders = [
      ...new Set(
        items
          .map((item) =>
            item.dropboxPath
              ? path.posix.dirname(item.dropboxPath)
              : '',
          )
          .filter(Boolean),
      ),
    ];
    return {
      id: batch.id,
      batchNo: batch.batch_no,
      groupJid: batch.group_jid,
      status: batch.status,
      createdAt: batch.created_at,
      updatedAt: batch.updated_at,
      filedAt: batch.filed_at,
      filedBy: batch.filed_by,
      itemCount: items.length,
      filedCount: items.filter((item) => item.status === 'filed')
        .length,
      folders,
      ...(input.includeItems || batchId ? { items } : {}),
    };
  });
}

function findOrCreateBatch(
  db: Db,
  input: {
    groupJid: string;
    accountId: string;
    uploaderExternalId: string;
    uploaderPhone?: string | null;
    sourceMessageId: string;
  },
): UploadBatchRow {
  const existing = latestOpenBatch(db, input);
  if (existing) {
    let ids: string[] = [];
    try {
      ids = JSON.parse(existing.source_message_ids);
    } catch {
      ids = [];
    }
    if (!ids.includes(input.sourceMessageId)) ids.push(input.sourceMessageId);
    db.prepare(
      `UPDATE upload_batches
       SET source_message_ids = ?, status = 'awaiting_review', updated_at = ?
       WHERE id = ?`,
    ).run(JSON.stringify(ids), nowISO(), existing.id);
    return { ...existing, source_message_ids: JSON.stringify(ids) };
  }
  const id = newId('ub');
  const now = nowISO();
  db.prepare(
    `INSERT INTO upload_batches
       (id, batch_no, group_jid, account_id, uploader_external_id,
        uploader_phone, status, source_message_ids, created_at,
        updated_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, 'awaiting_review', ?, ?, ?, ?)`,
  ).run(
    id,
    nextBatchNo(db),
    input.groupJid,
    input.accountId,
    input.uploaderExternalId,
    input.uploaderPhone ?? null,
    JSON.stringify([input.sourceMessageId]),
    now,
    now,
    new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
  );
  return loadBatch(db, id);
}

function insertDocument(
  db: Db,
  input: {
    itemId: string;
    filename: string;
    mimeType: string;
    sizeBytes: number;
    sha256: string;
    ocrJsonPath: string | null;
    ocrModel: string | null;
  },
): string {
  const id = newId('doc');
  db.prepare(
    `INSERT INTO documents
       (id, doc_type, entity_type, entity_id, original_filename,
        mime_type, size_bytes, sha256, dropbox_path, dropbox_rev,
        ocr_json_path, ocr_model, uploaded_by, created_at)
     VALUES (?, 'upload_intake', 'upload_item', ?, ?, ?, ?, ?, NULL, NULL,
             ?, ?, NULL, ?)`,
  ).run(
    id,
    input.itemId,
    input.filename,
    input.mimeType,
    input.sizeBytes,
    input.sha256,
    input.ocrJsonPath,
    input.ocrModel,
    nowISO(),
  );
  return id;
}

export type UploadIntakeResult = {
  batchId: string;
  itemId: string;
  sequenceNo: number;
  status: string;
  duplicateOf: string | null;
  possibleDuplicateOf: string | null;
  extraction: ReceiptExtraction | null;
};

export async function intakeUpload(input: {
  db: Db;
  paths: ProjectPaths;
  company: CompanyRow;
  groupJid: string;
  accountId: string;
  uploaderExternalId: string;
  uploaderPhone?: string | null;
  sourceMessageId: string;
  imagePath: string;
  originalFilename?: string;
  ocr?: ReceiptOcr;
  documentOcr?: (filePath: string) => Promise<ReceiptOcrResult | null>;
}): Promise<UploadIntakeResult> {
  const existing = input.db
    .prepare(
      `SELECT * FROM upload_items
       WHERE account_id = ? AND source_message_id = ?`,
    )
    .get(input.accountId, input.sourceMessageId) as
    | UploadItemRow
    | undefined;
  if (existing) {
    return {
      batchId: existing.batch_id,
      itemId: existing.id,
      sequenceNo: existing.sequence_no,
      status: existing.status,
      duplicateOf: existing.duplicate_of,
      possibleDuplicateOf: null,
      extraction: existing.extraction_json
        ? loadExtraction(existing)
        : null,
    };
  }

  const sourcePath = path.resolve(input.imagePath);
  if (!fs.existsSync(sourcePath)) {
    throw new Error(`Upload image not found: ${sourcePath}`);
  }
  const bytes = fs.readFileSync(sourcePath);
  const sha256 = sha256Hex(bytes);
  const sourceFilename = path.basename(sourcePath);
  const originalFilename = String(
    input.originalFilename ?? '',
  ).trim();
  const filename = originalFilename || sourceFilename;
  const extension = (
    path.extname(filename) || path.extname(sourceFilename)
  ).toLowerCase();
  const mimeType = mimeFor(`upload${extension}`);
  const phash = await perceptualHash(sourcePath);
  const batch = findOrCreateBatch(input.db, input);
  const nextSeq =
    (
      input.db
        .prepare(
          'SELECT COALESCE(MAX(sequence_no), 0) AS n FROM upload_items WHERE batch_id = ?',
        )
        .get(batch.id) as { n: number }
    ).n + 1;
  const itemId = newId('upl');
  const inboxDir = path.join(
    input.paths.inboxDir,
    input.company.code,
  );
  fs.mkdirSync(inboxDir, { recursive: true });
  const localPath = path.join(
    inboxDir,
    `${sha256.slice(0, 8)}-${sanitizeFilename(filename)}`,
  );
  if (!fs.existsSync(localPath)) {
    fs.copyFileSync(sourcePath, localPath);
  }

  const exact = input.db
    .prepare(
      `SELECT id, status, dropbox_path FROM upload_items
       WHERE sha256 = ? AND status <> 'failed'
       ORDER BY created_at DESC LIMIT 1`,
    )
    .get(sha256) as
    | { id: string; status: string; dropbox_path: string | null }
    | undefined;

  const now = nowISO();
  if (exact) {
    input.db
      .prepare(
        `INSERT INTO upload_items
           (id, batch_id, sequence_no, group_jid, account_id,
            source_message_id, uploader_external_id, uploader_phone,
            original_filename, mime_type, size_bytes, local_path,
            sha256, phash, document_id, file_type, status,
            duplicate_of, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL,
                 NULL, 'duplicate', ?, ?, ?)`,
      )
      .run(
        itemId,
        batch.id,
        nextSeq,
        input.groupJid,
        input.accountId,
        input.sourceMessageId,
        input.uploaderExternalId,
        input.uploaderPhone ?? null,
        filename,
        mimeType,
        bytes.byteLength,
        localPath,
        sha256,
        phash,
        exact.id,
        now,
        now,
      );
    return {
      batchId: batch.id,
      itemId,
      sequenceNo: nextSeq,
      status: 'duplicate',
      duplicateOf: exact.id,
      possibleDuplicateOf: null,
      extraction: null,
    };
  }

  let ocrResult: ReceiptOcrResult | null = null;
  if (OCR_EXTENSIONS.has(extension)) {
    ocrResult = await (input.ocr ?? ocrReceiptWithModels)(localPath);
  } else {
    try {
      ocrResult = await (input.documentOcr ?? ocrDocumentWithModels)(
        localPath,
      );
    } catch {
      ocrResult = null;
    }
  }
  const extraction = ocrResult?.extraction ?? null;
  const ocrFingerprint = extraction ? fingerprint(extraction) : null;
  let ocrJsonPath: string | null = null;
  if (ocrResult) {
    const ocrPath = path.join(
      inboxDir,
      `${sha256.slice(0, 8)}-upload.ocr.json`,
    );
    fs.writeFileSync(ocrPath, JSON.stringify(ocrResult, null, 2));
    ocrJsonPath = path.relative(input.paths.root, ocrPath);
  }
  const documentId = insertDocument(input.db, {
    itemId,
    filename,
    mimeType,
    sizeBytes: bytes.byteLength,
    sha256,
    ocrJsonPath,
    ocrModel: ocrResult?.model ?? null,
  });

  let duplicateOf: string | null = null;
  let possibleDuplicateOf: string | null = null;
  if (ocrFingerprint) {
    const fingerprintMatch = input.db
      .prepare(
        `SELECT id FROM upload_items
         WHERE ocr_fingerprint = ? AND id <> ?
         ORDER BY created_at DESC LIMIT 1`,
      )
      .get(ocrFingerprint, itemId) as { id: string } | undefined;
    if (fingerprintMatch) {
      duplicateOf = fingerprintMatch.id;
    }
  }
  if (!duplicateOf && phash) {
    const recent = input.db
      .prepare(
        `SELECT id, phash FROM upload_items
         WHERE phash IS NOT NULL AND id <> ?
           AND created_at >= ?
         ORDER BY created_at DESC LIMIT 100`,
      )
      .all(
        itemId,
        new Date(Date.now() - 90 * 24 * 60 * 60 * 1000).toISOString(),
      ) as Array<{ id: string; phash: string }>;
    for (const row of recent) {
      const distance = hammingDistanceHex(phash, row.phash);
      if (distance !== null && distance <= 5) {
        possibleDuplicateOf = row.id;
        break;
      }
    }
  }

  const finalExtraction: ReceiptExtraction | null = extraction
    ? possibleDuplicateOf
      ? {
          ...extraction,
          warnings: [
            ...extraction.warnings,
            `Possible duplicate of ${possibleDuplicateOf}`,
          ],
        }
      : extraction
    : null;
  const status = duplicateOf ? 'duplicate' : 'needs_review';
  input.db
    .prepare(
      `INSERT INTO upload_items
         (id, batch_id, sequence_no, group_jid, account_id,
          source_message_id, uploader_external_id, uploader_phone,
          original_filename, mime_type, size_bytes, local_path,
          sha256, phash, ocr_fingerprint, document_id, file_type,
          status, confidence, extraction_json, raw_text, ocr_model,
          duplicate_of, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL,
               ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      itemId,
      batch.id,
      nextSeq,
      input.groupJid,
      input.accountId,
      input.sourceMessageId,
      input.uploaderExternalId,
      input.uploaderPhone ?? null,
      filename,
      mimeType,
      bytes.byteLength,
      localPath,
      sha256,
      phash,
      ocrFingerprint,
      documentId,
      status,
      extraction?.confidence ?? null,
      finalExtraction ? JSON.stringify(finalExtraction) : null,
      ocrResult
        ? `VISION:\n${ocrResult.visionText}\n\nTESSERACT:\n${ocrResult.tesseractText}`
        : null,
      ocrResult?.model ?? null,
      duplicateOf,
      now,
      now,
    );
  auditCompany(input.db, {
    action: 'upload.intake',
    entityType: 'upload_item',
    entityId: itemId,
    after: {
      batch_id: batch.id,
      sha256,
      status,
      duplicate_of: duplicateOf,
      possible_duplicate_of: possibleDuplicateOf,
    },
  });
  return {
    batchId: batch.id,
    itemId,
    sequenceNo: nextSeq,
    status,
    duplicateOf,
    possibleDuplicateOf,
    extraction: finalExtraction,
  };
}

export function getUploadBatchCard(
  db: Db,
  batchId: string,
): {
  batch: UploadBatchRow;
  items: Array<
    UploadItemRow & {
      extraction: ReceiptExtraction | null;
    }
  >;
} {
  const batch = loadBatch(db, batchId);
  const items = listItems(db, batchId).map((row) => ({
    ...row,
    extraction: row.extraction_json
      ? (JSON.parse(row.extraction_json) as ReceiptExtraction)
      : null,
  }));
  return { batch, items };
}

function targetItems(
  db: Db,
  batchId: string,
  targets: string[],
): UploadItemRow[] {
  const items = listItems(db, batchId);
  if (
    targets.length === 1 &&
    targets[0]?.toLowerCase() === 'all'
  ) {
    return items.filter((item) =>
      ['needs_review', 'ready_to_confirm'].includes(item.status),
    );
  }
  const wanted = new Set<string>();
  for (const raw of targets) {
    const value = String(raw).replace(/^#/, '').trim();
    if (/^\d+$/.test(value)) {
      wanted.add(`seq:${Number(value)}`);
    } else {
      wanted.add(`id:${value}`);
    }
  }
  return items.filter(
    (item) =>
      wanted.has(`seq:${item.sequence_no}`) ||
      wanted.has(`id:${item.id}`),
  );
}

export function prepareUploads(input: {
  db: Db;
  batchId: string;
  targets: string[];
  fileType: UploadFileType;
  actor: string;
}): {
  batchId: string;
  prepared: UploadItemRow[];
  skipped: UploadItemRow[];
} {
  if (!Object.hasOwn(FOLDER_BY_TYPE, input.fileType)) {
    throw new Error(`Invalid file type: ${input.fileType}`);
  }
  const batch = loadBatch(input.db, input.batchId);
  if (
    !['open', 'awaiting_review', 'partially_filed'].includes(
      batch.status,
    )
  ) {
    throw new Error(`Batch ${batch.id} is ${batch.status}.`);
  }
  const items = targetItems(
    input.db,
    input.batchId,
    input.targets,
  );
  if (!items.length) {
    throw new Error('No matching upload items.');
  }
  const prepared: UploadItemRow[] = [];
  const skipped: UploadItemRow[] = [];
  const now = nowISO();
  for (const item of items) {
    if (item.status === 'duplicate' || item.status === 'skipped') {
      skipped.push(item);
      continue;
    }
    if (item.status === 'filed') {
      skipped.push(item);
      continue;
    }
    input.db
      .prepare(
        `UPDATE upload_items
         SET file_type = ?, status = 'ready_to_confirm', updated_at = ?
         WHERE id = ?`,
      )
      .run(input.fileType, now, item.id);
    input.db
      .prepare(
        `INSERT INTO upload_events
           (id, upload_id, action, actor_external_id, after_json, created_at)
         VALUES (?, ?, 'file', ?, ?, ?)`,
      )
      .run(
        newId('uev'),
        item.id,
        input.actor,
        JSON.stringify({ file_type: input.fileType }),
        now,
      );
    prepared.push({ ...item, file_type: input.fileType, status: 'ready_to_confirm' });
  }
  input.db
    .prepare(
      `UPDATE upload_batches SET status = 'awaiting_review', updated_at = ?
       WHERE id = ?`,
    )
    .run(now, batch.id);
  return {
    batchId: batch.id,
    prepared,
    skipped,
  };
}

export function skipUploads(input: {
  db: Db;
  batchId: string;
  targets: string[];
  actor: string;
}): {
  batchId: string;
  skipped: UploadItemRow[];
} {
  const batch = loadBatch(input.db, input.batchId);
  const items = targetItems(
    input.db,
    input.batchId,
    input.targets,
  );
  if (!items.length) {
    throw new Error('No matching upload items.');
  }
  const skipped: UploadItemRow[] = [];
  const now = nowISO();
  for (const item of items) {
    if (['filed', 'skipped', 'duplicate'].includes(item.status)) {
      continue;
    }
    input.db
      .prepare(
        `UPDATE upload_items
         SET status = 'skipped', updated_at = ?
         WHERE id = ?`,
      )
      .run(now, item.id);
    input.db
      .prepare(
        `INSERT INTO upload_events
           (id, upload_id, action, actor_external_id, created_at)
         VALUES (?, ?, 'skip', ?, ?)`,
      )
      .run(newId('uev'), item.id, input.actor, now);
    skipped.push({ ...item, status: 'skipped' });
  }
  const all = listItems(input.db, batch.id);
  const allDone = all.every((item) =>
    ['filed', 'skipped', 'duplicate'].includes(item.status),
  );
  input.db
    .prepare(
      `UPDATE upload_batches
       SET status = ?, updated_at = ?
       WHERE id = ?`,
    )
    .run(allDone ? 'skipped' : batch.status, now, batch.id);
  return { batchId: batch.id, skipped };
}


export type UploadItemEdit = {
  amountCents?: number;
  paymentDate?: string;
  payer?: string | null;
  payee?: string | null;
  bankReference?: string | null;
  invoiceNumber?: string | null;
  quoteNumber?: string | null;
  expiryDate?: string;
  documentType?: string;
};

function updateExtractedItem(
  db: Db,
  input: {
    batchId: string;
    sequenceNo: number;
    actor: string;
    action: 'edit' | 'match';
    update: (extraction: ReceiptExtraction) => ReceiptExtraction;
  },
): UploadItemRow {
  const items = targetItems(db, input.batchId, [
    String(input.sequenceNo),
  ]);
  const item = items[0];
  if (!item) {
    throw new Error(`Upload #${input.sequenceNo} not found.`);
  }
  if (['filed', 'skipped', 'duplicate'].includes(item.status)) {
    throw new Error(
      `Upload #${item.sequence_no} is ${item.status}; cannot ${input.action}.`,
    );
  }
  if (!item.extraction_json) {
    throw new Error(
      `Upload #${item.sequence_no} has no OCR extraction.`,
    );
  }
  const current = JSON.parse(
    item.extraction_json,
  ) as ReceiptExtraction;
  const next = input.update({ ...current });
  const now = nowISO();
  db.prepare(
    `UPDATE upload_items
     SET extraction_json = ?, ocr_fingerprint = ?, confidence = ?,
         status = 'needs_review', updated_at = ?
     WHERE id = ?`,
  ).run(
    JSON.stringify(next),
    fingerprint(next),
    next.confidence ?? 1,
    now,
    item.id,
  );
  db.prepare(
    `INSERT INTO upload_events
       (id, upload_id, action, actor_external_id, after_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(
    newId('uev'),
    item.id,
    input.action,
    input.actor,
    JSON.stringify(next),
    now,
  );
  db.prepare(
    `UPDATE upload_batches
     SET status = 'awaiting_review', updated_at = ?
     WHERE id = ?`,
  ).run(now, input.batchId);
  auditCompany(db, {
    action: `upload.${input.action}`,
    entityType: 'upload_item',
    entityId: item.id,
    after: next,
  });
  return {
    ...item,
    extraction_json: JSON.stringify(next),
    ocr_fingerprint: fingerprint(next),
    confidence: next.confidence ?? 1,
    status: 'needs_review',
    updated_at: now,
  };
}

export function editUploadItem(input: {
  db: Db;
  batchId: string;
  sequenceNo: number;
  actor: string;
  edit: UploadItemEdit;
}): UploadItemRow {
  if (
    input.edit.amountCents !== undefined &&
    (!Number.isInteger(input.edit.amountCents) ||
      input.edit.amountCents < 0)
  ) {
    throw new Error('Amount must be a non-negative integer cents value.');
  }
  if (
    input.edit.paymentDate &&
    !isValidISODate(input.edit.paymentDate)
  ) {
    throw new Error('Date must be YYYY-MM-DD.');
  }
  if (
    input.edit.expiryDate &&
    !isValidISODate(input.edit.expiryDate)
  ) {
    throw new Error('Expiry date must be YYYY-MM-DD.');
  }
  return updateExtractedItem(input.db, {
    batchId: input.batchId,
    sequenceNo: input.sequenceNo,
    actor: input.actor,
    action: 'edit',
    update: (extraction) => {
      const next: ReceiptExtraction = {
        ...extraction,
        amount_cents:
          input.edit.amountCents ?? extraction.amount_cents,
        payment_date:
          input.edit.paymentDate ?? extraction.payment_date,
        payer:
          input.edit.payer !== undefined
            ? input.edit.payer
            : extraction.payer,
        payee:
          input.edit.payee !== undefined
            ? input.edit.payee
            : extraction.payee,
        bank_reference:
          input.edit.bankReference !== undefined
            ? input.edit.bankReference
            : extraction.bank_reference,
        invoice_number:
          input.edit.invoiceNumber !== undefined
            ? input.edit.invoiceNumber
            : extraction.invoice_number,
        quote_number:
          input.edit.quoteNumber !== undefined
            ? input.edit.quoteNumber
            : extraction.quote_number,
        expiry_date:
          input.edit.expiryDate ?? extraction.expiry_date,
        document_type:
          input.edit.documentType ??
          (input.edit.expiryDate
            ? 'business_registration'
            : extraction.document_type),
        confidence: 1,
        warnings: ['Manually edited via /edit'],
        multi_document: false,
      };
      return next;
    },
  });
}

export function matchUploadItem(input: {
  db: Db;
  batchId: string;
  sequenceNo: number;
  actor: string;
  invoiceNumber?: string;
  quoteNumber?: string;
}): UploadItemRow {
  const invoiceNumber = input.invoiceNumber?.trim().toUpperCase();
  const quoteNumber = input.quoteNumber?.trim();
  if (!invoiceNumber && !quoteNumber) {
    throw new Error('Provide an invoice or quote number.');
  }
  if (invoiceNumber) {
    getInvoiceByNumber(input.db, invoiceNumber);
  }
  if (quoteNumber) {
    getQuoteByNumber(input.db, quoteNumber);
  }
  return updateExtractedItem(input.db, {
    batchId: input.batchId,
    sequenceNo: input.sequenceNo,
    actor: input.actor,
    action: 'match',
    update: (extraction) => ({
      ...extraction,
      invoice_number: invoiceNumber ?? extraction.invoice_number,
      quote_number: quoteNumber ?? extraction.quote_number,
      confidence: 1,
      warnings: ['Manually matched via /match'],
      multi_document: false,
    }),
  });
}

function monthParts(date: string): { year: string; month: string } {
  const [year, month] = date.split('-');
  return { year: year!, month: month! };
}

function archiveFilename(
  item: UploadItemRow,
  type: UploadFileType,
): string {
  const extraction = item.extraction_json
    ? loadExtraction(item)
    : null;
  const date = extraction?.payment_date || todayISO();
  const amount = extraction?.amount_cents
    ? `HKD${(extraction.amount_cents / 100).toFixed(2)}`
    : 'HKD0.00';
  const reference = (extraction?.bank_reference ?? '')
    .replace(/[^\w.-]+/g, '-')
    .slice(0, 40);
  const ext = path.extname(item.original_filename ?? '') || '.jpg';
  return sanitizeFilename(
    `${date}_${amount}_${reference || type}_${item.sha256.slice(0, 6)}${ext}`,
  );
}

function folderPath(
  root: string,
  company: CompanyRow,
  type: UploadFileType,
  date: string,
  filename: string,
): string {
  const { year, month } = monthParts(date);
  return joinDropboxPath(
    root,
    'companies',
    company.code,
    FOLDER_BY_TYPE[type],
    year,
    month,
    filename,
  );
}

export async function confirmUploads(input: {
  db: Db;
  paths: ProjectPaths;
  company: CompanyRow;
  batchId: string;
  targets: string[];
  actor: string;
  dropboxClient: DropboxClient;
  dropboxRootPath: string;
}): Promise<{
  batchId: string;
  confirmed: Array<{
    id: string;
    sequenceNo: number;
    fileType: UploadFileType;
    paymentNumber?: string;
    receiptPdfPath?: string;
    receiptDropboxPath?: string;
    receiptPdfError?: string;
    dropboxPath: string;
    renewal?: {
      id: string;
      expiryDate: string;
      documentType: string;
    };
  }>;
  failures: Array<{
    id: string;
    sequenceNo: number;
    code: string;
    message: string;
  }>;
  skipped: UploadItemRow[];
}> {
  const batch = loadBatch(input.db, input.batchId);
  const items = targetItems(input.db, input.batchId, input.targets);
  if (!items.length) {
    throw new Error('No matching upload items.');
  }
  const confirmed: Array<{
    id: string;
    sequenceNo: number;
    fileType: UploadFileType;
    paymentNumber?: string;
    receiptPdfPath?: string;
    receiptDropboxPath?: string;
    receiptPdfError?: string;
    dropboxPath: string;
    renewal?: {
      id: string;
      expiryDate: string;
      documentType: string;
    };
  }> = [];
  const failures: Array<{
    id: string;
    sequenceNo: number;
    code: string;
    message: string;
  }> = [];
  const skipped: UploadItemRow[] = [];

  for (const item of items) {
    if (
      item.status === 'filed' ||
      item.status === 'duplicate' ||
      item.status === 'skipped'
    ) {
      skipped.push(item);
      continue;
    }

    let dropboxPath = '';
    let paymentNumber: string | undefined;
    let paymentId: string | undefined;
    let receiptPdfPath: string | undefined;
    let receiptDropboxPath: string | undefined;
    let receiptPdfError: string | undefined;

    try {
      if (item.status !== 'ready_to_confirm' || !item.file_type) {
        throw new UploadConfirmError(
          'not_ready',
          `Upload #${item.sequence_no} is ${item.status}; run /file first.`,
        );
      }
      if (!item.local_path || !fs.existsSync(item.local_path)) {
        throw new UploadConfirmError(
          'missing_file',
          `Upload #${item.sequence_no} local file is missing.`,
        );
      }
      const bytes = fs.readFileSync(item.local_path);
      const extraction = item.extraction_json
        ? loadExtraction(item)
        : null;

      let allocations: Array<{
        invoiceNumber: string;
        amountCents: number;
      }> = [];
      let partyName: string | null = null;
      if (item.file_type === 'receipt') {
        if (!extraction || extraction.amount_cents <= 0) {
          throw new UploadConfirmError(
            'amount',
            `Upload #${item.sequence_no} has no valid amount.`,
          );
        }
        if (extraction.multi_document) {
          throw new UploadConfirmError(
            'multi_document',
            `Upload #${item.sequence_no}: multi-document PDF detected; split it or use /edit before /confirm.`,
          );
        }
        partyName =
          extraction.payer ??
          extraction.company_name ??
          'Unknown payer';
        resolveParty(input.db, partyName, 'customer');

        if (extraction.invoice_number) {
          try {
            const invoice = getInvoiceByNumber(
              input.db,
              extraction.invoice_number,
            );
            const balance =
              invoice.invoice.total_cents -
              invoice.invoice.paid_cents -
              invoice.invoice.credited_cents;
            if (balance > 0) {
              allocations = [
                {
                  invoiceNumber: invoice.invoice.number,
                  amountCents: Math.min(
                    extraction.amount_cents,
                    balance,
                  ),
                },
              ];
            }
          } catch {
            // No invoice; try quote below.
          }
        }
        if (!allocations.length && extraction.quote_number) {
          try {
            const quote = getQuoteByNumber(
              input.db,
              extraction.quote_number,
            );
            const existing = getInvoiceByQuoteNumber(
              input.db,
              quote.quotation.number,
            );
            const invoice =
              existing ??
              (quote.quotation.status === 'accepted'
                ? issueInvoice(input.db, {
                    quoteNumber: quote.quotation.number,
                    issueDate: extraction.payment_date || todayISO(),
                  })
                : undefined);
            if (invoice) {
              const balance =
                invoice.invoice.total_cents -
                invoice.invoice.paid_cents -
                invoice.invoice.credited_cents;
              if (balance > 0) {
                allocations = [
                  {
                    invoiceNumber: invoice.invoice.number,
                    amountCents: Math.min(
                      extraction.amount_cents,
                      balance,
                    ),
                  },
                ];
              }
            }
          } catch {
            // Reported below.
          }
        }
        if (!allocations.length) {
          throw new UploadConfirmError(
            'no_invoice',
            `Upload #${item.sequence_no}: no matching invoice; attach/match it before /confirm.`,
          );
        }
      }

      const date = extraction?.payment_date || todayISO();
      const filename = archiveFilename(item, item.file_type);
      const remotePath = folderPath(
        input.dropboxRootPath,
        input.company,
        item.file_type,
        date,
        filename,
      );
      const uploaded = await input.dropboxClient.uploadFile(
        remotePath,
        bytes,
        { mode: 'overwrite', autorename: false },
      );
      dropboxPath = uploaded.path_display ?? remotePath;

      if (item.file_type === 'receipt') {
        const extractionForPayment = extraction!;
        const payment = recordPayment(input.db, {
          direction: 'in',
          partyName: partyName!,
          paymentDate: date,
          amountCents: extractionForPayment.amount_cents,
          method: 'bank',
          bankRef: extractionForPayment.bank_reference ?? undefined,
          allocations,
          actorUserId: null,
        });
        paymentId = payment.payment.id;
        paymentNumber = payment.payment.number ?? undefined;
        try {
          const pdf = await renderReceiptPdf(
            {
              root: input.paths.root,
              db: input.db,
              company: input.company,
            },
            payment.payment.id,
          );
          receiptPdfPath = pdf.pdfPath;
          try {
            const pdfRemotePath = serviceDocumentPath(
              input.dropboxRootPath,
              input.company.code,
              'receipt',
              paymentNumber ?? payment.payment.id,
              path.basename(receiptPdfPath),
            );
            const pdfUploaded = await input.dropboxClient.uploadFile(
              pdfRemotePath,
              fs.readFileSync(receiptPdfPath),
              { mode: 'overwrite', autorename: false },
            );
            receiptDropboxPath =
              pdfUploaded.path_display ?? pdfRemotePath;
          } catch (error) {
            receiptPdfError =
              `PDF upload failed: ${error instanceof Error ? error.message : String(error)}`;
          }
        } catch (error) {
          receiptPdfError =
            `PDF render failed: ${error instanceof Error ? error.message : String(error)}`;
        }
        input.db
          .prepare(
            `UPDATE upload_items
             SET payment_id = ?, status = 'filed', dropbox_path = ?,
                 filed_by = ?, filed_at = ?, updated_at = ?
             WHERE id = ?`,
          )
          .run(
            payment.payment.id,
            dropboxPath,
            input.actor,
            nowISO(),
            nowISO(),
            item.id,
          );
      } else {
        input.db
          .prepare(
            `UPDATE upload_items
             SET status = 'filed', dropbox_path = ?,
                 filed_by = ?, filed_at = ?, updated_at = ?
             WHERE id = ?`,
          )
          .run(dropboxPath, input.actor, nowISO(), nowISO(), item.id);
      }

      let renewal:
        | {
            id: string;
            expiryDate: string;
            documentType: string;
          }
        | undefined;
      if (isBusinessRegistration(extraction)) {
        const created = createRenewal(input.db, {
          uploadItemId: item.id,
          documentId: item.document_id ?? null,
          documentType: 'br',
          referenceNo: extraction.br_number ?? null,
          entityName:
            extraction.company_name ?? extraction.payer ?? null,
          expiryDate: extraction.expiry_date,
          targetGroupJid: batch.group_jid,
          accountId: batch.account_id,
        });
        renewal = {
          id: created.renewal.id,
          expiryDate: created.renewal.expiry_date,
          documentType: created.renewal.document_type,
        };
      }

      input.db
        .prepare(
          `INSERT INTO upload_events
             (id, upload_id, action, actor_external_id, after_json, created_at)
           VALUES (?, ?, 'confirm', ?, ?, ?)`,
        )
        .run(
          newId('uev'),
          item.id,
          input.actor,
          JSON.stringify({
            dropbox_path: dropboxPath,
            payment_number: paymentNumber,
            receipt_pdf_error: receiptPdfError ?? null,
            renewal_id: renewal?.id ?? null,
          }),
          nowISO(),
        );
      confirmed.push({
        id: item.id,
        sequenceNo: item.sequence_no,
        fileType: item.file_type,
        paymentNumber,
        receiptPdfPath,
        receiptDropboxPath,
        receiptPdfError,
        dropboxPath,
        renewal,
      });
    } catch (error) {
      const classified = classifyConfirmError(error);
      if (paymentNumber) {
        // Payment already posted; keep the item filed to avoid double posting.
        try {
          input.db
            .prepare(
              `UPDATE upload_items
               SET payment_id = ?, status = 'filed', dropbox_path = ?,
                   filed_by = ?, filed_at = ?, updated_at = ?
               WHERE id = ?`,
            )
            .run(
              paymentId ?? null,
              dropboxPath || null,
              input.actor,
              nowISO(),
              nowISO(),
              item.id,
            );
        } catch {
          // Best effort.
        }
        confirmed.push({
          id: item.id,
          sequenceNo: item.sequence_no,
          fileType: item.file_type ?? 'receipt',
          paymentNumber,
          receiptPdfPath,
          receiptDropboxPath,
          receiptPdfError: classified.message,
          dropboxPath,
        });
      } else {
        failures.push({
          id: item.id,
          sequenceNo: item.sequence_no,
          code: classified.code,
          message: classified.message,
        });
        auditCompany(input.db, {
          action: 'upload.confirm_failed',
          entityType: 'upload_item',
          entityId: item.id,
          after: classified,
        });
      }
    }
  }

  const all = listItems(input.db, batch.id);
  const allDone = all.every((item) =>
    ['filed', 'skipped', 'duplicate'].includes(item.status),
  );
  const batchStatus = allDone
    ? 'filed'
    : confirmed.length > 0
      ? 'partially_filed'
      : batch.status;
  input.db
    .prepare(
      `UPDATE upload_batches
       SET status = ?, updated_at = ?
       WHERE id = ?`,
    )
    .run(batchStatus, nowISO(), batch.id);
  return { batchId: batch.id, confirmed, failures, skipped };
}
