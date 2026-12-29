import fs from 'node:fs';
import path from 'node:path';
import type { Db } from '../db/connection.ts';
import { withTransaction } from '../db/connection.ts';
import { sha256Hex } from '../lib/crypto.ts';
import { isValidISODate, nowISO, todayISO } from '../lib/dates.ts';
import { newId } from '../lib/ids.ts';
import { parseHKDToCents } from '../lib/money.ts';
import { ocrReceiptWithModels } from '../ocr/ollama.ts';
import type { ReceiptExtraction, ReceiptOcr } from '../ocr/types.ts';
import { renderReceiptPdf, type PdfArtifact, type PdfContext } from '../pdf/documents.ts';
import { auditCompany } from './audit.ts';
import { recordPayment } from './payments.ts';
import {
  getTuitionInvoiceById,
  listTuitionInvoices,
  syncTuitionInvoiceStatus,
  type TuitionInvoiceDetail,
} from './tuition.ts';

export type TuitionReceiptStatus =
  | 'pending'
  | 'needs_review'
  | 'confirmed'
  | 'rejected';

export type TuitionReceiptRow = {
  id: string;
  student_id: string | null;
  guardian_id: string | null;
  tuition_invoice_id: string | null;
  invoice_number: string | null;
  amount_cents: number;
  payment_date: string | null;
  payer_name: string | null;
  bank_ref: string | null;
  source_filename: string | null;
  source_sha256: string | null;
  extracted_json: string | null;
  match_method: string;
  match_confidence: number;
  status: TuitionReceiptStatus;
  payment_id: string | null;
  pdf_path: string | null;
  created_at: string;
  confirmed_at: string | null;
};

export type TuitionReceiptCandidate = {
  tuitionInvoiceId: string;
  invoiceNumber: string | null;
  studentId: string;
  studentName: string;
  guardianName: string | null;
  partyName: string;
  totalCents: number;
  balanceCents: number;
  score: number;
  reasons: string[];
};

export type TuitionReceiptDetail = TuitionReceiptRow & {
  student_name: string | null;
  student_no: string | null;
  guardian_name: string | null;
  guardian_whatsapp: string | null;
  payment_number: string | null;
  invoice_party_name: string | null;
};

export type TuitionReceiptExtraction = {
  amount_cents: number;
  payment_date: string;
  payer: string | null;
  bank_reference: string | null;
  invoice_number: string | null;
  student_name: string | null;
  raw_text?: string | null;
  warnings: string[];
};

export type TuitionReceiptMatch = {
  method:
    | 'invoice_number'
    | 'name_amount'
    | 'amount'
    | 'name'
    | 'fuzzy'
    | 'manual'
    | 'none';
  confidence: number;
  tuitionInvoiceId: string | null;
  candidates: TuitionReceiptCandidate[];
};

function normalizeName(value: unknown): string {
  return String(value ?? '')
    .toLowerCase()
    .replace(/[\s.,()\-_/\\'"`·]/g, '');
}

function namesMatch(payer: string | null, names: Array<string | null>): boolean {
  const target = normalizeName(payer);
  if (target.length < 2) return false;
  for (const name of names) {
    const candidate = normalizeName(name);
    if (candidate.length < 2) continue;
    if (target === candidate) return true;
    if (target.includes(candidate) || candidate.includes(target)) return true;
  }
  return false;
}

function normalizeExtractedAmount(
  input: Record<string, unknown>,
): number {
  if (typeof input.amount_cents === 'number' && Number.isFinite(input.amount_cents)) {
    return Math.round(input.amount_cents);
  }
  const raw = input.amount ?? input.amount_hkd ?? input.total;
  if (raw === null || raw === undefined || raw === '') return 0;
  try {
    return parseHKDToCents(raw as string | number);
  } catch {
    return 0;
  }
}

function normalizeExtractedDate(value: unknown): string {
  const text = String(value ?? '').trim();
  if (isValidISODate(text)) return text;
  const dmy = text.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})$/);
  if (dmy) {
    const iso = `${dmy[3]}-${String(Number(dmy[2])).padStart(2, '0')}-${String(Number(dmy[1])).padStart(2, '0')}`;
    if (isValidISODate(iso)) return iso;
  }
  return todayISO();
}

export function normalizeTuitionReceiptExtraction(
  raw: Record<string, unknown>,
): TuitionReceiptExtraction {
  const source =
    raw.extraction && typeof raw.extraction === 'object'
      ? (raw.extraction as Record<string, unknown>)
      : raw;
  const warnings = Array.isArray(source.warnings)
    ? (source.warnings as unknown[]).map((item) => String(item))
    : [];
  const amountCents = normalizeExtractedAmount(source);
  if (amountCents <= 0) {
    warnings.push('amount_missing');
  }
  return {
    amount_cents: amountCents,
    payment_date: normalizeExtractedDate(source.payment_date ?? source.date),
    payer:
      (source.payer as string | null | undefined) ??
      (source.student_name as string | null | undefined) ??
      null,
    bank_reference:
      (source.bank_reference as string | null | undefined) ??
      (source.reference as string | null | undefined) ??
      null,
    invoice_number:
      (source.invoice_number as string | null | undefined) ??
      (source.tuition_invoice_number as string | null | undefined) ??
      null,
    student_name:
      (source.student_name as string | null | undefined) ?? null,
    raw_text:
      (source.raw_text as string | null | undefined) ??
      (raw.visionText as string | null | undefined) ??
      null,
    warnings,
  };
}

function scoreCandidate(
  extraction: TuitionReceiptExtraction,
  invoice: TuitionInvoiceDetail,
): TuitionReceiptCandidate {
  const reasons: string[] = [];
  let score = 0;
  const amount = extraction.amount_cents;
  const balance = invoice.balance_cents;

  const payerNames = [extraction.payer, extraction.student_name].filter(
    (value): value is string => Boolean(value && String(value).trim()),
  );
  const candidateNames = [
    invoice.student_name,
    invoice.guardian_name,
    invoice.party_name,
  ];
  const anyNameMatches = payerNames.some((payer) =>
    namesMatch(payer, candidateNames),
  );
  if (anyNameMatches) {
    score += 0.45;
    reasons.push('name_match');
  }

  if (amount > 0) {
    if (amount === balance) {
      score += 0.45;
      reasons.push('amount_matches_balance');
    } else if (amount === invoice.total_cents) {
      score += 0.35;
      reasons.push('amount_matches_total');
    } else if (amount < balance) {
      score += 0.2;
      reasons.push('amount_partial');
    } else {
      reasons.push('amount_exceeds_balance');
    }
  }

  if (invoice.invoice_number && extraction.raw_text) {
    if (extraction.raw_text.toUpperCase().includes(invoice.invoice_number.toUpperCase())) {
      score += 0.1;
      reasons.push('raw_text_reference');
    }
  }

  return {
    tuitionInvoiceId: invoice.id,
    invoiceNumber: invoice.invoice_number,
    studentId: invoice.student_id,
    studentName: invoice.student_name,
    guardianName: invoice.guardian_name,
    partyName: invoice.party_name,
    totalCents: invoice.total_cents,
    balanceCents: balance,
    score: Math.min(1, Math.round(score * 100) / 100),
    reasons,
  };
}

/**
 * Match an OCR extraction to an open tuition invoice by amount / name /
 * reference. Returns the candidate list and the chosen invoice when the
 * evidence is strong and unambiguous.
 */
export function matchTuitionReceipt(
  db: Db,
  extraction: TuitionReceiptExtraction,
  invoiceNumberOverride?: string | null,
): TuitionReceiptMatch {
  const open = listTuitionInvoices(db, {}).filter(
    (invoice) =>
      (invoice.status === 'issued' || invoice.status === 'partial') &&
      invoice.invoice_id !== null &&
      invoice.invoice_number !== null &&
      invoice.balance_cents > 0,
  );

  const override = String(
    invoiceNumberOverride ?? extraction.invoice_number ?? '',
  )
    .trim()
    .toUpperCase();
  if (override) {
    const exact = open.find(
      (invoice) =>
        (invoice.invoice_number ?? '').toUpperCase() === override ||
        invoice.id.toUpperCase() === override,
    );
    if (exact) {
      return {
        method: 'invoice_number',
        confidence: 1,
        tuitionInvoiceId: exact.id,
        candidates: [scoreCandidate(extraction, exact)],
      };
    }
    return {
      method: 'none',
      confidence: 0,
      tuitionInvoiceId: null,
      candidates: [],
    };
  }

  const candidates = open
    .map((invoice) => scoreCandidate(extraction, invoice))
    .sort((a, b) => b.score - a.score);
  if (!candidates.length) {
    return { method: 'none', confidence: 0, tuitionInvoiceId: null, candidates };
  }
  const best = candidates[0]!;
  const second = candidates[1];
  const unambiguous = !second || best.score - second.score >= 0.1;

  if (best.score >= 0.8 && unambiguous) {
    const method: TuitionReceiptMatch['method'] = best.reasons.includes(
      'name_match',
    )
      ? 'name_amount'
      : 'amount';
    return {
      method,
      confidence: best.score,
      tuitionInvoiceId: best.tuitionInvoiceId,
      candidates,
    };
  }
  if (best.score >= 0.45) {
    const method: TuitionReceiptMatch['method'] = best.reasons.includes(
      'name_match',
    )
      ? 'name'
      : 'fuzzy';
    return {
      method,
      confidence: best.score,
      tuitionInvoiceId: null,
      candidates,
    };
  }
  return {
    method: 'none',
    confidence: best.score,
    tuitionInvoiceId: null,
    candidates,
  };
}

const TUITION_RECEIPT_SELECT = `
  SELECT tr.*,
         s.name AS student_name,
         s.student_no AS student_no,
         g.name AS guardian_name,
         g.whatsapp_phone AS guardian_whatsapp,
         p.number AS payment_number,
         ip.name AS invoice_party_name
  FROM tuition_receipts tr
  LEFT JOIN students s ON s.id = tr.student_id
  LEFT JOIN guardians g ON g.id = tr.guardian_id
  LEFT JOIN payments p ON p.id = tr.payment_id
  LEFT JOIN tuition_invoices ti ON ti.id = tr.tuition_invoice_id
  LEFT JOIN enrollments e ON e.id = ti.enrollment_id
  LEFT JOIN parties ip ON ip.id = e.party_id
`;

export function getTuitionReceipt(
  db: Db,
  receiptId: string,
): TuitionReceiptDetail {
  const row = db
    .prepare(`${TUITION_RECEIPT_SELECT} WHERE tr.id = ? LIMIT 1`)
    .get(receiptId) as TuitionReceiptDetail | undefined;
  if (!row) throw new Error(`Tuition receipt not found: ${receiptId}`);
  return row;
}

export function listTuitionReceipts(
  db: Db,
  options: { status?: string; limit?: number } = {},
): TuitionReceiptDetail[] {
  const limit = Math.min(Math.max(options.limit ?? 50, 1), 500);
  return db
    .prepare(
      `${TUITION_RECEIPT_SELECT}
       WHERE (? IS NULL OR tr.status = ?)
       ORDER BY tr.created_at DESC
       LIMIT ?`,
    )
    .all(
      options.status ?? null,
      options.status ?? null,
      limit,
    ) as TuitionReceiptDetail[];
}

export type IngestTuitionReceiptInput = {
  db: Db;
  imagePath?: string;
  ocr?: ReceiptOcr;
  ocrJson?: Record<string, unknown>;
  extraction?: TuitionReceiptExtraction;
  invoiceNumberOverride?: string | null;
  actorUserId?: string | null;
};

export type IngestTuitionReceiptResult = {
  duplicate: boolean;
  receipt: TuitionReceiptDetail;
  match: TuitionReceiptMatch;
  message: string;
};

/**
 * Ingest a parent payment screenshot / receipt image:
 * OCR → normalise → match to student / tuition invoice → pending record.
 */
export async function ingestTuitionReceipt(
  input: IngestTuitionReceiptInput,
): Promise<IngestTuitionReceiptResult> {
  const { db } = input;
  let sourcePath: string | null = null;
  let sourceFilename: string | null = null;
  let sourceSha: string | null = null;
  let extracted: Record<string, unknown> | null = null;

  if (input.imagePath) {
    sourcePath = path.resolve(input.imagePath);
    if (!fs.existsSync(sourcePath)) {
      throw new Error(`Receipt image not found: ${sourcePath}`);
    }
    const extension = path.extname(sourcePath).toLowerCase();
    if (!['.jpg', '.jpeg', '.png', '.webp', '.pdf'].includes(extension)) {
      throw new Error(
        `Unsupported receipt file type: ${extension || '(none)'}`,
      );
    }
    sourceFilename = path.basename(sourcePath);
    const bytes = fs.readFileSync(sourcePath);
    sourceSha = sha256Hex(bytes);
    const existing = db
      .prepare(
        `SELECT id FROM tuition_receipts
         WHERE source_sha256 = ? AND status <> 'rejected'
         ORDER BY created_at DESC LIMIT 1`,
      )
      .get(sourceSha) as { id: string } | undefined;
    if (existing) {
      const receipt = getTuitionReceipt(db, existing.id);
      return {
        duplicate: true,
        receipt,
        match: {
          method: (receipt.match_method as TuitionReceiptMatch['method']) ?? 'none',
          confidence: receipt.match_confidence,
          tuitionInvoiceId: receipt.tuition_invoice_id,
          candidates: [],
        },
        message: 'This receipt image was already ingested (same SHA-256).',
      };
    }
    if (input.ocrJson) {
      extracted = input.ocrJson;
    } else if (input.ocr) {
      const result = await input.ocr(sourcePath);
      extracted = {
        extraction: result.extraction,
        visionText: result.visionText,
      };
    } else {
      const result = await ocrReceiptWithModels(sourcePath);
      extracted = {
        extraction: result.extraction,
        visionText: result.visionText,
      };
    }
  } else if (input.ocrJson) {
    extracted = input.ocrJson;
    sourceFilename = 'manual.json';
  } else if (input.extraction) {
    extracted = { extraction: input.extraction };
    sourceFilename = 'manual';
  } else {
    throw new Error('Provide an image path, OCR JSON, or extraction.');
  }

  const extraction = input.extraction
    ? input.extraction
    : normalizeTuitionReceiptExtraction(extracted ?? {});
  const match = matchTuitionReceipt(
    db,
    extraction,
    input.invoiceNumberOverride,
  );

  let matchedInvoice: TuitionInvoiceDetail | null = null;
  if (match.tuitionInvoiceId) {
    matchedInvoice = getTuitionInvoiceById(db, match.tuitionInvoiceId);
  }
  const status: TuitionReceiptStatus =
    matchedInvoice !== null && match.confidence >= 0.8
      ? 'pending'
      : 'needs_review';

  const receiptId = newId('tinr');
  const candidates = match.candidates.slice(0, 5);
  db.prepare(
    `INSERT INTO tuition_receipts
       (id, student_id, guardian_id, tuition_invoice_id, invoice_number,
        amount_cents, payment_date, payer_name, bank_ref, source_filename,
        source_sha256, extracted_json, match_method, match_confidence,
        status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    receiptId,
    matchedInvoice?.student_id ?? null,
    null,
    matchedInvoice?.id ?? null,
    matchedInvoice?.invoice_number ?? extraction.invoice_number ?? null,
    extraction.amount_cents,
    extraction.payment_date,
    extraction.payer,
    extraction.bank_reference,
    sourceFilename,
    sourceSha,
    JSON.stringify({
      ...extraction,
      candidates,
      source_path: sourcePath,
      ingested_at: nowISO(),
    }),
    match.method,
    match.confidence,
    status,
    nowISO(),
  );
  auditCompany(db, {
    actorUserId: input.actorUserId,
    action: 'education.receipt.ingest',
    entityType: 'tuition_receipt',
    entityId: receiptId,
    after: {
      status,
      match_method: match.method,
      confidence: match.confidence,
      invoice_number: matchedInvoice?.invoice_number ?? null,
      amount_cents: extraction.amount_cents,
      source: sourceFilename,
      sha256: sourceSha,
    },
  });

  const receipt = getTuitionReceipt(db, receiptId);
  const message =
    status === 'pending'
      ? `Matched to ${matchedInvoice?.invoice_number} — confirm to post receipt.`
      : match.method === 'none'
        ? 'No matching tuition invoice found. Needs review.'
        : 'Possible match — needs review before posting.';
  return { duplicate: false, receipt, match, message };
}

/** Manually attach an invoice reference to a needs_review receipt. */
export function attachTuitionReceiptInvoice(
  db: Db,
  input: {
    receiptId: string;
    invoiceRef: string;
    actorUserId?: string | null;
  },
): TuitionReceiptDetail {
  const receipt = getTuitionReceipt(db, input.receiptId);
  if (receipt.status === 'confirmed') {
    throw new Error('This receipt is already confirmed.');
  }
  if (receipt.status === 'rejected') {
    throw new Error('This receipt was rejected.');
  }
  const open = listTuitionInvoices(db, {}).filter(
    (invoice) =>
      invoice.invoice_number &&
      invoice.invoice_number.toUpperCase() === input.invoiceRef.trim().toUpperCase(),
  );
  const invoice =
    open[0] ??
    (() => {
      try {
        const byId = getTuitionInvoiceById(db, input.invoiceRef.trim());
        return byId ?? null;
      } catch {
        return null;
      }
    })();
  if (!invoice || !invoice.invoice_number) {
    throw new Error(`Tuition invoice not found: ${input.invoiceRef}`);
  }
  db.prepare(
    `UPDATE tuition_receipts
     SET tuition_invoice_id = ?, invoice_number = ?, student_id = ?,
         match_method = 'manual', match_confidence = 1,
         status = 'pending'
     WHERE id = ?`,
  ).run(
    invoice.id,
    invoice.invoice_number,
    invoice.student_id,
    receipt.id,
  );
  auditCompany(db, {
    actorUserId: input.actorUserId,
    action: 'education.receipt.attach',
    entityType: 'tuition_receipt',
    entityId: receipt.id,
    before: { invoice_number: receipt.invoice_number, status: receipt.status },
    after: { invoice_number: invoice.invoice_number, status: 'pending' },
  });
  return getTuitionReceipt(db, receipt.id);
}

export type ConfirmTuitionReceiptResult = {
  receipt: TuitionReceiptDetail;
  paymentId: string;
  paymentNumber: string | null;
  invoiceNumber: string;
  tuitionInvoiceId: string;
  receiptPdfPath?: string;
  pdfError?: string;
};

/**
 * Confirm a pending tuition receipt: post the receipt payment through the
 * Core payment service (Dr Bank / Cr AR, balanced), update the tuition
 * invoice status, optionally generate the receipt PDF, and audit.
 */
export async function confirmTuitionReceipt(input: {
  db: Db;
  receiptId: string;
  actorUserId?: string | null;
  pdfContext?: PdfContext;
}): Promise<ConfirmTuitionReceiptResult> {
  const { db } = input;
  const receipt = getTuitionReceipt(db, input.receiptId);
  if (receipt.status === 'rejected') {
    throw new Error('This tuition receipt was rejected.');
  }
  if (receipt.status === 'confirmed' && receipt.payment_id) {
    const payment = db
      .prepare('SELECT number FROM payments WHERE id = ?')
      .get(receipt.payment_id) as { number: string | null } | undefined;
    return {
      receipt,
      paymentId: receipt.payment_id,
      paymentNumber: payment?.number ?? null,
      invoiceNumber: receipt.invoice_number ?? '',
      tuitionInvoiceId: receipt.tuition_invoice_id ?? '',
      receiptPdfPath: receipt.pdf_path ?? undefined,
    };
  }
  if (!receipt.tuition_invoice_id) {
    throw new Error(
      'Tuition receipt has no matched invoice; attach an invoice before confirming.',
    );
  }
  const tuition = getTuitionInvoiceById(db, receipt.tuition_invoice_id);
  if (!tuition || !tuition.invoice_number) {
    throw new Error('Matched tuition invoice not found.');
  }
  if (receipt.amount_cents <= 0) {
    throw new Error('Receipt amount must be greater than zero.');
  }
  if (receipt.amount_cents > tuition.balance_cents) {
    throw new Error(
      `Receipt amount (${receipt.amount_cents}) exceeds invoice ${tuition.invoice_number} balance (${tuition.balance_cents}).`,
    );
  }
  const paymentDate = isValidISODate(receipt.payment_date ?? '')
    ? (receipt.payment_date as string)
    : todayISO();

  // Core payment service: posts Dr bank / Cr AR with allocations.
  const payment = recordPayment(db, {
    direction: 'in',
    partyName: tuition.party_name,
    paymentDate,
    amountCents: receipt.amount_cents,
    method: 'bank',
    bankRef: receipt.bank_ref ?? undefined,
    allocations: [
      {
        invoiceNumber: tuition.invoice_number,
        amountCents: receipt.amount_cents,
      },
    ],
    actorUserId: input.actorUserId,
  });

  withTransaction(db, () => {
    db.prepare(
      `UPDATE tuition_receipts
       SET status = 'confirmed', payment_id = ?, confirmed_at = ?
       WHERE id = ?`,
    ).run(payment.payment.id, nowISO(), receipt.id);
    syncTuitionInvoiceStatus(db, tuition.id);
    auditCompany(db, {
      actorUserId: input.actorUserId,
      action: 'education.receipt.confirm',
      entityType: 'tuition_receipt',
      entityId: receipt.id,
      before: { status: receipt.status },
      after: {
        status: 'confirmed',
        payment_id: payment.payment.id,
        payment_number: payment.payment.number,
        invoice_number: tuition.invoice_number,
        amount_cents: receipt.amount_cents,
        journal_entry: payment.journal?.entry_no ?? null,
      },
    });
  });

  let receiptPdfPath: string | undefined;
  let pdfError: string | undefined;
  if (input.pdfContext) {
    try {
      const artifact: PdfArtifact = await renderReceiptPdf(
        input.pdfContext,
        payment.payment.id,
      );
      receiptPdfPath = artifact.pdfPath;
      const relative = path.relative(input.pdfContext.root, artifact.pdfPath);
      const storedPath = relative.startsWith('..')
        ? artifact.pdfPath
        : relative;
      db.prepare('UPDATE tuition_receipts SET pdf_path = ? WHERE id = ?').run(
        storedPath,
        receipt.id,
      );
    } catch (error) {
      pdfError = error instanceof Error ? error.message : String(error);
    }
  }

  return {
    receipt: getTuitionReceipt(db, receipt.id),
    paymentId: payment.payment.id,
    paymentNumber: payment.payment.number,
    invoiceNumber: tuition.invoice_number,
    tuitionInvoiceId: tuition.id,
    receiptPdfPath,
    pdfError,
  };
}

export function rejectTuitionReceipt(
  db: Db,
  input: { receiptId: string; actorUserId?: string | null; reason?: string },
): TuitionReceiptDetail {
  const receipt = getTuitionReceipt(db, input.receiptId);
  if (receipt.status === 'confirmed') {
    throw new Error('A confirmed receipt cannot be rejected.');
  }
  db.prepare(
    "UPDATE tuition_receipts SET status = 'rejected' WHERE id = ?",
  ).run(receipt.id);
  auditCompany(db, {
    actorUserId: input.actorUserId,
    action: 'education.receipt.reject',
    entityType: 'tuition_receipt',
    entityId: receipt.id,
    before: { status: receipt.status },
    after: { status: 'rejected', reason: input.reason ?? null },
  });
  return getTuitionReceipt(db, receipt.id);
}

export function receiptExtractionToJson(
  extraction: ReceiptExtraction,
): Record<string, unknown> {
  return { extraction };
}
