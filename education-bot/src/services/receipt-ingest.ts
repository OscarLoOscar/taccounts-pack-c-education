import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Db } from '../db/connection.ts';
import { withTransaction } from '../db/connection.ts';
import { sha256Hex } from '../lib/crypto.ts';
import { nowISO, todayISO } from '../lib/dates.ts';
import { newId } from '../lib/ids.ts';
import type { ProjectPaths } from '../lib/paths.ts';
import type { CompanyRow } from '../repositories/platform-repo.ts';
import type { DropboxClient } from '../dropbox/client.ts';
import {
  inboxPath,
  joinDropboxPath,
  quotationPath,
} from '../dropbox/paths.ts';
import { syncDocuments } from '../dropbox/sync.ts';
import { renderReceiptPdf } from '../pdf/documents.ts';
import { ocrReceiptWithModels } from '../ocr/ollama.ts';
import type {
  ReceiptExtraction,
  ReceiptOcr,
} from '../ocr/types.ts';
import { auditCompany } from './audit.ts';
import {
  getInvoiceByNumber,
  issueInvoice,
  listInvoices,
} from './invoices.ts';
import {
  createPayment,
  confirmPayment,
  getPayment,
  type PaymentDetail,
} from './payments.ts';
import { getQuoteByNumber } from './quotes.ts';

export type ReceiptMatch = {
  method: 'invoice_number' | 'quote_number' | 'fuzzy' | 'manual' | 'none';
  invoiceNumber?: string;
  quoteNumber?: string;
  partyName?: string;
  confidence: number;
  candidates?: Array<{
    invoiceNumber: string;
    partyName: string;
    balanceCents: number;
    issueDate: string;
    score: number;
  }>;
};

export type ReceiptIngestResult = {
  ingestId: string;
  status: 'pending' | 'needs_review' | 'unmatched' | 'duplicate' | 'confirmed';
  documentId: string;
  inputPath: string;
  extraction: ReceiptExtraction;
  match: ReceiptMatch;
  paymentId?: string;
  paymentNumber?: string;
  dropboxPath?: string;
  needsConfirmation: boolean;
  needsInvoice: boolean;
  message: string;
};

function collectImageFiles(
  directory: string,
  output: Array<{ filePath: string; mtimeMs: number }>,
  depth = 0,
  includeDocuments = false,
): void {
  if (depth > 6) {
    return;
  }
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(directory, { withFileTypes: true });
  } catch {
    return;
  }
  const allowed = includeDocuments
    ? [
        '.jpg',
        '.jpeg',
        '.png',
        '.webp',
        '.pdf',
        '.doc',
        '.docx',
        '.xls',
        '.xlsx',
        '.csv',
        '.txt',
      ]
    : ['.jpg', '.jpeg', '.png', '.webp', '.pdf'];
  for (const entry of entries) {
    const entryPath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      collectImageFiles(entryPath, output, depth + 1, includeDocuments);
      continue;
    }
    if (
      !entry.isFile() ||
      !allowed.includes(path.extname(entry.name).toLowerCase())
    ) {
      continue;
    }
    try {
      const stat = fs.statSync(entryPath);
      output.push({ filePath: entryPath, mtimeMs: stat.mtimeMs });
    } catch {
      // Ignore files that disappear during the scan.
    }
  }
}

/**
 * Find the newest media file (image or PDF) saved by the WhatsApp bridge
 * inbound media store. Used by `acc receipt ingest --latest` so the agent
 * does not need to know the transient media path. The legacy OpenClaw
 * directory is kept as a read-only fallback for cutover.
 */
export function findLatestInboundImage(input?: {
  maxAgeMinutes?: number;
  homeDir?: string;
  nowMs?: number;
  includeDocuments?: boolean;
}): string | undefined {
  const home = input?.homeDir ?? os.homedir();
  const maxAgeMinutes = input?.maxAgeMinutes ?? 10;
  const nowMs = input?.nowMs ?? Date.now();
  const cutoff = nowMs - maxAgeMinutes * 60_000;
  const bridgeHome =
    process.env.LOBSTER_BRIDGE_HOME ??
    path.join(home, '.claudecode-accounting');
  const directories = [
    process.env.LOBSTER_INBOUND_MEDIA_DIR ??
      path.join(bridgeHome, 'media', 'inbound'),
    path.join(home, '.openclaw', 'media', 'inbound'),
  ];
  const files: Array<{ filePath: string; mtimeMs: number }> = [];
  for (const directory of directories) {
    collectImageFiles(
      directory,
      files,
      0,
      input?.includeDocuments === true,
    );
  }
  return files
    .filter((file) => file.mtimeMs >= cutoff)
    .sort((a, b) => b.mtimeMs - a.mtimeMs)[0]?.filePath;
}

export type ReceiptIngestRow = {
  id: string;
  document_id: string;
  payment_id: string | null;
  matched_by: ReceiptMatch['method'];
  quote_id: string | null;
  invoice_id: string | null;
  confidence: number;
  status: ReceiptIngestResult['status'];
  extracted_json: string;
  raw_text: string | null;
  final_dropbox_path: string | null;
  replaced_by: string | null;
  replaced_at: string | null;
  created_at: string;
  confirmed_at: string | null;
};

export type ReceiptIngestDetail = ReceiptIngestRow & {
  document_original_filename: string | null;
  document_dropbox_path: string | null;
  document_sha256: string;
  payment_number: string | null;
};

export type ConfirmReceiptResult = {
  ingestId: string;
  status: 'confirmed';
  paymentId: string;
  paymentNumber: string | null;
  invoiceNumber?: string;
  quoteNumber?: string;
  finalDropboxPath?: string;
  receiptPdfPath?: string;
  warnings: string[];
};

type InvoiceMatch = {
  invoiceId: string;
  invoiceNumber: string;
  partyName: string;
};

type MatchOutcome = {
  match: ReceiptMatch;
  invoice?: InvoiceMatch;
  quoteId?: string;
  quoteNumber?: string;
  needsInvoice: boolean;
  warnings: string[];
};

function emptyExtraction(): ReceiptExtraction {
  return {
    document_type: 'bank_transfer_receipt',
    company_name: null,
    quote_number: null,
    invoice_number: null,
    amount_cents: 0,
    currency: 'HKD',
    payment_date: todayISO(),
    payer: null,
    payee: null,
    bank_reference: null,
    confidence: 0,
    warnings: ['No OCR data available.'],
  };
}

function nameKey(value: string | null | undefined): string {
  return (value ?? '').toLowerCase().replace(/[^a-z0-9一-鿿]/g, '');
}

function mimeFor(filename: string): string {
  const ext = path.extname(filename).toLowerCase();
  if (ext === '.png') return 'image/png';
  if (ext === '.webp') return 'image/webp';
  if (ext === '.pdf') return 'application/pdf';
  return 'image/jpeg';
}

function existingInvoiceForQuote(
  db: Db,
  quoteId: string,
): InvoiceMatch | undefined {
  const row = db
    .prepare(
      `SELECT i.id, i.number, p.name AS party_name
       FROM invoices i
       JOIN parties p ON p.id = i.party_id
       WHERE i.quote_id = ?
         AND i.status IN ('issued', 'partial')
       ORDER BY i.issue_date DESC
       LIMIT 1`,
    )
    .get(quoteId) as
    | { id: string; number: string; party_name: string }
    | undefined;
  return row
    ? {
        invoiceId: row.id,
        invoiceNumber: row.number,
        partyName: row.party_name,
      }
    : undefined;
}

function matchReceipt(
  db: Db,
  extraction: ReceiptExtraction,
  invoiceNumberOverride?: string,
): MatchOutcome {
  const warnings: string[] = [];

  if (invoiceNumberOverride) {
    const invoice = getInvoiceByNumber(db, invoiceNumberOverride);
    return {
      match: {
        method: 'manual',
        invoiceNumber: invoice.invoice.number,
        quoteNumber: undefined,
        partyName: invoice.party.name,
        confidence: 1,
      },
      invoice: {
        invoiceId: invoice.invoice.id,
        invoiceNumber: invoice.invoice.number,
        partyName: invoice.party.name,
      },
      quoteId: invoice.invoice.quote_id ?? undefined,
      needsInvoice: false,
      warnings,
    };
  }

  if (extraction.invoice_number) {
    try {
      const invoice = getInvoiceByNumber(
        db,
        extraction.invoice_number,
      );
      if (
        invoice.invoice.status === 'issued' ||
        invoice.invoice.status === 'partial'
      ) {
        return {
          match: {
            method: 'invoice_number',
            invoiceNumber: invoice.invoice.number,
            partyName: invoice.party.name,
            confidence: 1,
          },
          invoice: {
            invoiceId: invoice.invoice.id,
            invoiceNumber: invoice.invoice.number,
            partyName: invoice.party.name,
          },
          quoteId: invoice.invoice.quote_id ?? undefined,
          needsInvoice: false,
          warnings,
        };
      }
      warnings.push(
        `Invoice ${invoice.invoice.number} is not open for payment (${invoice.invoice.status}).`,
      );
    } catch (error) {
      warnings.push(
        `Invoice ${extraction.invoice_number} not found.`,
      );
    }
  }

  if (extraction.quote_number) {
    try {
      const quote = getQuoteByNumber(db, extraction.quote_number);
      if (quote.quoteCase.status === 'accepted') {
        const existingInvoice = existingInvoiceForQuote(
          db,
          quote.quotation.id,
        );
        if (existingInvoice) {
          return {
            match: {
              method: 'quote_number',
              quoteNumber: quote.quotation.number,
              invoiceNumber: existingInvoice.invoiceNumber,
              partyName: quote.party.name,
              confidence: 0.95,
            },
            invoice: existingInvoice,
            quoteId: quote.quotation.id,
            needsInvoice: false,
            warnings,
          };
        }
        return {
          match: {
            method: 'quote_number',
            quoteNumber: quote.quotation.number,
            partyName: quote.party.name,
            confidence: 0.9,
          },
          quoteId: quote.quotation.id,
          quoteNumber: quote.quotation.number,
          needsInvoice: true,
          warnings: [
            'Quote matched but no invoice exists yet; an invoice will be issued on confirmation.',
          ],
        };
      }
      warnings.push(
        `Quote ${extraction.quote_number} is not accepted (${quote.quoteCase.status}).`,
      );
    } catch {
      warnings.push(
        `Quote ${extraction.quote_number} not found.`,
      );
    }
  }

  const candidates = listInvoices(db)
    .filter(
      (invoice) =>
        (invoice.status === 'issued' || invoice.status === 'partial') &&
        invoice.balance_cents > 0 &&
        invoice.issue_date <= extraction.payment_date,
    )
    .map((invoice) => {
      let score = 0;
      if (
        extraction.amount_cents > 0 &&
        extraction.amount_cents === invoice.balance_cents
      ) {
        score += 0.55;
      } else if (
        extraction.amount_cents > 0 &&
        Math.abs(extraction.amount_cents - invoice.balance_cents) <=
          Math.max(100, Math.round(invoice.balance_cents * 0.01))
      ) {
        score += 0.35;
      }
      const payer = nameKey(extraction.payer);
      const party = nameKey(invoice.party_name);
      if (payer && party && (payer.includes(party) || party.includes(payer))) {
        score += 0.25;
      }
      const issue = new Date(`${invoice.issue_date}T00:00:00.000Z`);
      const payment = new Date(`${extraction.payment_date}T00:00:00.000Z`);
      const days = Math.round(
        (payment.getTime() - issue.getTime()) / 86_400_000,
      );
      if (days >= 0 && days <= 30) {
        score += 0.15;
      }
      return {
        invoiceNumber: invoice.number,
        partyName: invoice.party_name,
        balanceCents: invoice.balance_cents,
        issueDate: invoice.issue_date,
        score,
      };
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, 3);

  if (candidates.length && (candidates[0]?.score ?? 0) >= 0.65) {
    const top = candidates[0]!;
    const invoice = getInvoiceByNumber(db, top.invoiceNumber);
    return {
      match: {
        method: 'fuzzy',
        invoiceNumber: invoice.invoice.number,
        partyName: invoice.party.name,
        confidence: top.score,
        candidates,
      },
      invoice: {
        invoiceId: invoice.invoice.id,
        invoiceNumber: invoice.invoice.number,
        partyName: invoice.party.name,
      },
      quoteId: invoice.invoice.quote_id ?? undefined,
      needsInvoice: false,
      warnings,
    };
  }

  return {
    match: {
      method: 'none',
      confidence: 0,
      candidates,
    },
    needsInvoice: false,
    warnings: [
      ...warnings,
      'No matching invoice or quote. File left in INBOX for review.',
    ],
  };
}

function insertDocument(
  db: Db,
  input: {
    originalFilename: string;
    sizeBytes: number;
    sha256: string;
    mimeType: string;
    ocrJsonPath: string;
    ocrModel: string;
    actorUserId?: string | null;
  },
): string {
  const documentId = newId('doc');
  db.prepare(
    `INSERT INTO documents
       (id, doc_type, entity_type, entity_id, original_filename, mime_type,
        size_bytes, sha256, dropbox_path, dropbox_rev, ocr_json_path,
        ocr_model, uploaded_by, created_at)
     VALUES (?, 'receipt_image', NULL, NULL, ?, ?, ?, ?, NULL, NULL, ?,
             ?, ?, ?)`,
  ).run(
    documentId,
    input.originalFilename,
    input.mimeType,
    input.sizeBytes,
    input.sha256,
    input.ocrJsonPath,
    input.ocrModel,
    input.actorUserId ?? null,
    nowISO(),
  );
  return documentId;
}

function insertIngest(
  db: Db,
  input: {
    documentId: string;
    matchedBy: ReceiptMatch['method'];
    quoteId?: string;
    invoiceId?: string;
    confidence: number;
    status: ReceiptIngestResult['status'];
    extraction: ReceiptExtraction;
    rawText: string;
  },
): string {
  const ingestId = newId('rin');
  db.prepare(
    `INSERT INTO receipt_ingests
       (id, document_id, payment_id, matched_by, quote_id, invoice_id,
        confidence, status, extracted_json, raw_text, final_dropbox_path,
        created_at, confirmed_at)
     VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, NULL, ?, NULL)`,
  ).run(
    ingestId,
    input.documentId,
    input.matchedBy,
    input.quoteId ?? null,
    input.invoiceId ?? null,
    input.confidence,
    input.status,
    JSON.stringify(input.extraction),
    input.rawText,
    nowISO(),
  );
  return ingestId;
}

export async function ingestReceipt(input: {
  company: CompanyRow;
  db: Db;
  paths: ProjectPaths;
  imagePath: string;
  ocr?: ReceiptOcr;
  dropboxClient?: DropboxClient;
  dropboxRootPath?: string;
  invoiceNumberOverride?: string;
  actorUserId?: string | null;
}): Promise<ReceiptIngestResult> {
  const sourcePath = path.resolve(input.imagePath);
  if (!fs.existsSync(sourcePath)) {
    throw new Error(`Receipt image not found: ${sourcePath}`);
  }
  const extension = path.extname(sourcePath).toLowerCase();
  if (!['.jpg', '.jpeg', '.png', '.webp', '.pdf'].includes(extension)) {
    throw new Error(
      `Unsupported receipt file type: ${extension || '(none)'}`,
    );
  }

  const bytes = fs.readFileSync(sourcePath);
  const sha256 = sha256Hex(bytes);
  const originalFilename = path.basename(sourcePath);

  const existing = input.db
    .prepare(
      `SELECT d.id AS document_id, d.dropbox_path AS dropbox_path,
              r.id AS ingest_id, r.payment_id, r.extracted_json
       FROM documents d
       LEFT JOIN receipt_ingests r ON r.document_id = d.id
       WHERE d.sha256 = ?
       ORDER BY d.created_at DESC
       LIMIT 1`,
    )
    .get(sha256) as
    | {
        document_id: string;
        dropbox_path: string | null;
        ingest_id: string | null;
        payment_id: string | null;
        extracted_json: string | null;
      }
    | undefined;

  if (existing) {
    let extraction = emptyExtraction();
    if (existing.extracted_json) {
      try {
        extraction = JSON.parse(existing.extracted_json) as ReceiptExtraction;
      } catch {
        // Keep empty extraction.
      }
    }
    const payment = existing.payment_id
      ? getPayment(input.db, existing.payment_id)
      : undefined;
    return {
      ingestId: existing.ingest_id ?? '',
      status: 'duplicate',
      documentId: existing.document_id,
      inputPath: sourcePath,
      extraction,
      match: { method: 'none', confidence: 0 },
      paymentId: existing.payment_id ?? undefined,
      paymentNumber: payment?.payment.number ?? undefined,
      dropboxPath: existing.dropbox_path ?? undefined,
      needsConfirmation: false,
      needsInvoice: false,
      message: 'This receipt image was already ingested (same SHA-256).',
    };
  }

  const inboxDir = path.join(input.paths.inboxDir, input.company.code);
  fs.mkdirSync(inboxDir, { recursive: true });
  const localPath = path.join(
    inboxDir,
    `${sha256.slice(0, 8)}-${originalFilename}`,
  );
  if (!fs.existsSync(localPath)) {
    fs.writeFileSync(localPath, bytes);
  }

  const ocr = input.ocr ?? ocrReceiptWithModels;
  const ocrResult = await ocr(localPath);
  const extraction = ocrResult.extraction;

  const ocrJsonPath = `${localPath.replace(/\.[^.]+$/, '')}.ocr.json`;
  fs.writeFileSync(
    ocrJsonPath,
    JSON.stringify(
      {
        extraction,
        visionText: ocrResult.visionText,
        tesseractText: ocrResult.tesseractText,
        model: ocrResult.model,
        pages: ocrResult.pages,
        pageCount: ocrResult.pageCount,
        ingestedAt: nowISO(),
      },
      null,
      2,
    ),
    'utf8',
  );

  const match = matchReceipt(
    input.db,
    extraction,
    input.invoiceNumberOverride,
  );

  let status: ReceiptIngestResult['status'] = 'pending';
  const reviewWarnings = [...extraction.warnings, ...match.warnings];
  if (
    extraction.confidence < 0.5 ||
    extraction.amount_cents <= 0 ||
    match.match.method === 'none' ||
    (match.invoice &&
      extraction.amount_cents >
        (getInvoiceByNumber(input.db, match.invoice.invoiceNumber).invoice
          .total_cents -
          getInvoiceByNumber(input.db, match.invoice.invoiceNumber).invoice
            .paid_cents))
  ) {
    status = 'needs_review';
  }

  const confidence = Math.min(
    extraction.confidence,
    match.match.confidence || extraction.confidence,
  );

  const documentId = insertDocument(input.db, {
    originalFilename,
    sizeBytes: bytes.byteLength,
    sha256,
    mimeType: mimeFor(originalFilename),
    ocrJsonPath: path.relative(input.paths.root, ocrJsonPath),
    ocrModel: ocrResult.model,
    actorUserId: input.actorUserId,
  });

  const ingestId = insertIngest(input.db, {
    documentId,
    matchedBy: match.match.method,
    quoteId: match.quoteId,
    invoiceId: match.invoice?.invoiceId,
    confidence,
    status,
    extraction,
    rawText: `VISION:\n${ocrResult.visionText}\n\nTESSERACT:\n${ocrResult.tesseractText}`,
  });

  const replaced: Array<{ id: string; payment_id: string | null }> = [];
  const collectReplaced = (
    column: 'quote_id' | 'invoice_id',
    value: string,
  ) => {
    const rows = input.db
      .prepare(
        `SELECT id, payment_id FROM receipt_ingests
         WHERE id <> ?
           AND replaced_by IS NULL
           AND status IN ('needs_review', 'pending')
           AND ${column} = ?`,
      )
      .all(ingestId, value) as Array<{
      id: string;
      payment_id: string | null;
    }>;
    for (const row of rows) {
      if (!replaced.some((item) => item.id === row.id)) {
        replaced.push(row);
      }
    }
  };
  if (match.quoteId) {
    collectReplaced('quote_id', match.quoteId);
  }
  if (match.invoice?.invoiceId) {
    collectReplaced('invoice_id', match.invoice.invoiceId);
  }
  if (replaced.length) {
    const replacedAt = nowISO();
    for (const row of replaced) {
      input.db
        .prepare(
          `UPDATE receipt_ingests
           SET replaced_by = ?, replaced_at = ?
           WHERE id = ?`,
        )
        .run(ingestId, replacedAt, row.id);
      if (row.payment_id) {
        input.db
          .prepare(
            `UPDATE payments SET status = 'void'
             WHERE id = ? AND status = 'pending'`,
          )
          .run(row.payment_id);
      }
    }
    auditCompany(input.db, {
      actorUserId: input.actorUserId,
      action: 'receipt.replace',
      entityType: 'receipt_ingest',
      entityId: ingestId,
      after: {
        replaced_ingest_ids: replaced.map((row) => row.id),
      },
    });
  }

  let dropboxPath: string | undefined;
  if (input.dropboxClient && input.dropboxRootPath) {
    const remotePath = inboxPath(
      input.dropboxRootPath,
      `${sha256.slice(0, 8)}-${originalFilename}`,
    );
    try {
      const uploaded = await input.dropboxClient.uploadFile(
        remotePath,
        bytes,
        { mode: 'add', autorename: false },
      );
      dropboxPath = uploaded.path_display ?? remotePath;
      input.db
        .prepare(
          `UPDATE documents
           SET dropbox_path = ?, dropbox_rev = ?
           WHERE id = ?`,
        )
        .run(dropboxPath, uploaded.rev, documentId);
    } catch (error) {
      reviewWarnings.push(
        `Dropbox upload failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  let payment: PaymentDetail | undefined;
  let needsInvoice = match.needsInvoice;

  if (status === 'pending' && match.invoice) {
    try {
      payment = createPayment(input.db, {
        direction: 'in',
        partyName: match.invoice.partyName,
        paymentDate: extraction.payment_date,
        amountCents: extraction.amount_cents,
        method: 'bank',
        bankRef: extraction.bank_reference ?? undefined,
        allocations: [
          {
            invoiceNumber: match.invoice.invoiceNumber,
            amountCents: extraction.amount_cents,
          },
        ],
        actorUserId: input.actorUserId,
      });
      input.db
        .prepare(
          'UPDATE receipt_ingests SET payment_id = ? WHERE id = ?',
        )
        .run(payment.payment.id, ingestId);
    } catch (error) {
      status = 'needs_review';
      reviewWarnings.push(
        `Could not create pending payment: ${error instanceof Error ? error.message : String(error)}`,
      );
      input.db
        .prepare('UPDATE receipt_ingests SET status = ? WHERE id = ?')
        .run('needs_review', ingestId);
    }
  }

  if (needsInvoice) {
    status = 'pending';
  }

  auditCompany(input.db, {
    actorUserId: input.actorUserId,
    action: 'receipt.ingest',
    entityType: 'receipt_ingest',
    entityId: ingestId,
    after: {
      document_id: documentId,
      status,
      matched_by: match.match.method,
      invoice_number: match.invoice?.invoiceNumber ?? null,
      quote_id: match.quoteId ?? null,
      amount_cents: extraction.amount_cents,
    },
  });

  const messageParts = [
    status === 'pending'
      ? needsInvoice
        ? 'Receipt matched a quote; confirmation will issue an invoice and record the payment.'
        : 'Receipt matched an invoice; confirm to post the payment.'
      : 'Receipt needs review; no payment was posted.',
    reviewWarnings.length ? `Warnings: ${reviewWarnings.join(' ')}` : '',
  ];

  return {
    ingestId,
    status,
    documentId,
    inputPath: sourcePath,
    extraction: {
      ...extraction,
      warnings: reviewWarnings,
    },
    match: match.match,
    paymentId: payment?.payment.id,
    paymentNumber: payment?.payment.number ?? undefined,
    dropboxPath,
    needsConfirmation: status === 'pending',
    needsInvoice,
    message: messageParts.filter(Boolean).join(' '),
  };
}

export function getReceiptIngest(
  db: Db,
  ingestId: string,
): ReceiptIngestDetail {
  const row = db
    .prepare(
      `SELECT ri.*, d.original_filename AS document_original_filename,
              d.dropbox_path AS document_dropbox_path,
              d.sha256 AS document_sha256,
              p.number AS payment_number
       FROM receipt_ingests ri
       JOIN documents d ON d.id = ri.document_id
       LEFT JOIN payments p ON p.id = ri.payment_id
       WHERE ri.id = ?`,
    )
    .get(ingestId) as ReceiptIngestDetail | undefined;
  if (!row) {
    throw new Error(`Receipt ingest not found: ${ingestId}`);
  }
  return row;
}

function quoteNumberForIngest(
  db: Db,
  ingest: ReceiptIngestRow,
): string | undefined {
  if (ingest.quote_id) {
    const row = db
      .prepare('SELECT number FROM quotations WHERE id = ?')
      .get(ingest.quote_id) as { number: string } | undefined;
    return row?.number;
  }
  if (ingest.invoice_id) {
    const row = db
      .prepare(
        `SELECT q.number
         FROM invoices i
         JOIN quotations q ON q.id = i.quote_id
         WHERE i.id = ?`,
      )
      .get(ingest.invoice_id) as { number: string } | undefined;
    return row?.number;
  }
  return undefined;
}

export function attachReceiptReference(
  db: Db,
  input: {
    ingestId: string;
    reference: string;
    actorUserId?: string | null;
  },
): ReceiptIngestDetail {
  return withTransaction(db, () => {
    const ingest = getReceiptIngest(db, input.ingestId);
    if (ingest.replaced_by) {
      throw new Error(
        'This receipt ingest was replaced by a newer upload.',
      );
    }
    if (ingest.status === 'confirmed') {
      throw new Error('This receipt ingest is already confirmed.');
    }
    if (ingest.status === 'pending') {
      throw new Error(
        'This receipt ingest is already matched and pending; use /receipt or /ocr.',
      );
    }

    const reference = String(input.reference ?? '').trim().toUpperCase();
    let quoteId: string | null = null;
    let quoteNumber: string | null = null;
    let invoiceId: string | null = null;
    let invoiceNumber: string | null = null;

    if (/^\d{12}$/.test(reference) || /^\d{15}$/.test(reference)) {
      const quote = db
        .prepare('SELECT id, number FROM quotations WHERE number = ?')
        .get(reference) as
        | { id: string; number: string }
        | undefined;
      if (!quote) {
        throw new Error(`Quotation not found: ${reference}`);
      }
      quoteId = quote.id;
      quoteNumber = quote.number;
    } else if (
      /^INV-\d{8}-\d{2}$/.test(reference) ||
      /^INV-\d{8}-\d{3}-\d{2}$/.test(reference)
    ) {
      const invoice = getInvoiceByNumber(db, reference);
      invoiceId = invoice.invoice.id;
      invoiceNumber = invoice.invoice.number;
      quoteId = invoice.invoice.quote_id;
      if (quoteId) {
        const quote = db
          .prepare('SELECT number FROM quotations WHERE id = ?')
          .get(quoteId) as { number: string } | undefined;
        quoteNumber = quote?.number ?? null;
      }
    } else {
      throw new Error(
        'Reference must be a 12/15-digit quote number or INV-YYYYMMDD-[NNN-]NN.',
      );
    }

    const extraction = JSON.parse(ingest.extracted_json || '{}');
    if (quoteNumber) extraction.quote_number = quoteNumber;
    if (invoiceNumber) extraction.invoice_number = invoiceNumber;

    db.prepare(
      `UPDATE receipt_ingests
       SET quote_id = ?, invoice_id = ?, matched_by = 'manual',
           confidence = 1, status = 'needs_review', extracted_json = ?
       WHERE id = ?`,
    ).run(
      quoteId,
      invoiceId,
      JSON.stringify(extraction),
      ingest.id,
    );

    const replaced = db
      .prepare(
        `SELECT id, payment_id FROM receipt_ingests
         WHERE id <> ?
           AND replaced_by IS NULL
           AND status IN ('needs_review', 'pending')
           AND (
             (quote_id IS NOT NULL AND quote_id = ?)
             OR (invoice_id IS NOT NULL AND invoice_id = ?)
           )`,
      )
      .all(ingest.id, quoteId ?? '', invoiceId ?? '') as Array<{
      id: string;
      payment_id: string | null;
    }>;
    if (replaced.length) {
      const replacedAt = nowISO();
      for (const row of replaced) {
        db.prepare(
          `UPDATE receipt_ingests
           SET replaced_by = ?, replaced_at = ?
           WHERE id = ?`,
        ).run(ingest.id, replacedAt, row.id);
        if (row.payment_id) {
          db.prepare(
            `UPDATE payments SET status = 'void'
             WHERE id = ? AND status = 'pending'`,
          ).run(row.payment_id);
        }
      }
    }

    auditCompany(db, {
      actorUserId: input.actorUserId,
      action: 'receipt.attach',
      entityType: 'receipt_ingest',
      entityId: ingest.id,
      after: {
        reference,
        quote_id: quoteId,
        invoice_id: invoiceId,
        replaced_ingest_ids: replaced.map((row) => row.id),
      },
    });

    return getReceiptIngest(db, ingest.id);
  });
}

export async function confirmReceiptIngest(input: {
  company: CompanyRow;
  db: Db;
  paths: ProjectPaths;
  ingestId: string;
  dropboxClient?: DropboxClient;
  dropboxRootPath?: string;
  skipPdf?: boolean;
  actorUserId?: string | null;
}): Promise<ConfirmReceiptResult> {
  const ingest = getReceiptIngest(input.db, input.ingestId);
  if (ingest.replaced_by) {
    throw new Error(
      'This receipt ingest was replaced by a newer upload. Use the newest record.',
    );
  }
  if (ingest.status === 'confirmed') {
    const payment = ingest.payment_id
      ? getPayment(input.db, ingest.payment_id)
      : undefined;
    return {
      ingestId: ingest.id,
      status: 'confirmed',
      paymentId: ingest.payment_id ?? '',
      paymentNumber: payment?.payment.number ?? null,
      finalDropboxPath: ingest.final_dropbox_path ?? undefined,
      warnings: [],
    };
  }

  const extraction = JSON.parse(
    ingest.extracted_json,
  ) as ReceiptExtraction;
  if (extraction.multi_document) {
    throw new Error(
      'Multi-document PDF detected; split it into separate files before confirming this receipt.',
    );
  }
  const warnings: string[] = [];
  let invoiceId = ingest.invoice_id;
  let paymentId = ingest.payment_id;
  let quoteId = ingest.quote_id;

  if (!paymentId && !invoiceId && quoteId) {
    const quote = input.db
      .prepare('SELECT * FROM quotations WHERE id = ?')
      .get(quoteId) as { number: string } | undefined;
    if (!quote) {
      throw new Error('Quote for receipt ingest not found.');
    }
    const invoice = issueInvoice(input.db, {
      quoteNumber: quote.number,
      issueDate: extraction.payment_date,
      actorUserId: input.actorUserId,
    });
    invoiceId = invoice.invoice.id;
    input.db
      .prepare(
        'UPDATE receipt_ingests SET invoice_id = ? WHERE id = ?',
      )
      .run(invoiceId, ingest.id);
  }

  if (!paymentId) {
    if (!invoiceId) {
      throw new Error(
        'Receipt ingest has no matched invoice; cannot confirm.',
      );
    }
    const invoice = getInvoiceByNumber(
      input.db,
      (
        input.db
          .prepare('SELECT number FROM invoices WHERE id = ?')
          .get(invoiceId) as { number: string }
      ).number,
    );
    const payment = createPayment(input.db, {
      direction: 'in',
      partyName: invoice.party.name,
      paymentDate: extraction.payment_date,
      amountCents: extraction.amount_cents,
      method: 'bank',
      bankRef: extraction.bank_reference ?? undefined,
      allocations: [
        {
          invoiceNumber: invoice.invoice.number,
          amountCents: extraction.amount_cents,
        },
      ],
      actorUserId: input.actorUserId,
    });
    paymentId = payment.payment.id;
    input.db
      .prepare(
        'UPDATE receipt_ingests SET payment_id = ? WHERE id = ?',
      )
      .run(paymentId, ingest.id);
  }

  const confirmed = confirmPayment(
    input.db,
    paymentId,
    input.actorUserId,
  );

  let receiptPdfPath: string | undefined;
  if (!input.skipPdf) {
    try {
      const artifact = await renderReceiptPdf(
        {
          root: input.paths.root,
          db: input.db,
          company: input.company,
        },
        confirmed.payment.id,
      );
      receiptPdfPath = artifact.pdfPath;
    } catch (error) {
      warnings.push(
        `Receipt PDF failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  let finalDropboxPath: string | undefined;
  if (
    input.dropboxClient &&
    input.dropboxRootPath &&
    ingest.document_dropbox_path
  ) {
    try {
      const quoteNumber = quoteNumberForIngest(input.db, ingest);
      const ext =
        path.extname(ingest.document_original_filename ?? '') || '.jpg';
      const base = quoteNumber
        ? `${input.company.code}-${quoteNumber}`
        : `${input.company.code}-${confirmed.payment.number ?? confirmed.payment.id}`;
      let filename = `${base}${ext}`;
      let finalPath = quoteNumber
        ? quotationPath(input.dropboxRootPath, quoteNumber, filename)
        : joinDropboxPath(
            input.dropboxRootPath,
            'receipts',
            confirmed.payment.number ?? confirmed.payment.id,
            filename,
          );

      const pathTaken = input.db
        .prepare(
          'SELECT id FROM documents WHERE dropbox_path = ? AND id <> ?',
        )
        .get(finalPath, ingest.document_id) as
        | { id: string }
        | undefined;
      if (pathTaken) {
        filename = `${base}_${confirmed.payment.number ?? confirmed.payment.id}${ext}`;
        finalPath = quoteNumber
          ? quotationPath(input.dropboxRootPath, quoteNumber, filename)
          : joinDropboxPath(
              input.dropboxRootPath,
              'receipts',
              confirmed.payment.number ?? confirmed.payment.id,
              filename,
            );
      }

      if (ingest.document_dropbox_path !== finalPath) {
        const moved = await input.dropboxClient.move(
          ingest.document_dropbox_path,
          finalPath,
        );
        finalDropboxPath = moved.path_display ?? finalPath;
      } else {
        finalDropboxPath = finalPath;
      }

      input.db
        .prepare(
          `UPDATE documents
           SET dropbox_path = ?, entity_type = 'payment', entity_id = ?
           WHERE id = ?`,
        )
        .run(finalDropboxPath, confirmed.payment.id, ingest.document_id);
    } catch (error) {
      warnings.push(
        `Dropbox final rename failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  if (input.dropboxClient && input.dropboxRootPath) {
    try {
      await syncDocuments({
        db: input.db,
        projectRoot: input.paths.root,
        company: input.company,
        client: input.dropboxClient,
        rootPath: input.dropboxRootPath,
      });
    } catch (error) {
      warnings.push(
        `Dropbox PDF sync failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  input.db
    .prepare(
      `UPDATE receipt_ingests
       SET status = 'confirmed', payment_id = ?, final_dropbox_path = ?,
           confirmed_at = ?
       WHERE id = ?`,
    )
    .run(
      confirmed.payment.id,
      finalDropboxPath ?? null,
      nowISO(),
      ingest.id,
    );

  auditCompany(input.db, {
    actorUserId: input.actorUserId,
    action: 'receipt.confirm',
    entityType: 'receipt_ingest',
    entityId: ingest.id,
    after: {
      payment_id: confirmed.payment.id,
      payment_number: confirmed.payment.number,
      final_dropbox_path: finalDropboxPath ?? null,
      invoice_id: invoiceId ?? null,
      quote_id: quoteId ?? null,
      warnings,
    },
  });

  const invoiceNumber = invoiceId
    ? (
        input.db
          .prepare('SELECT number FROM invoices WHERE id = ?')
          .get(invoiceId) as { number: string } | undefined
      )?.number
    : undefined;

  return {
    ingestId: ingest.id,
    status: 'confirmed',
    paymentId: confirmed.payment.id,
    paymentNumber: confirmed.payment.number,
    invoiceNumber,
    quoteNumber: quoteNumberForIngest(input.db, ingest),
    finalDropboxPath,
    receiptPdfPath,
    warnings,
  };
}
