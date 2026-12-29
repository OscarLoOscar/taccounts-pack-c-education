import fs from 'node:fs';
import path from 'node:path';
import {
  OLLAMA_BASE_URL,
  TEXT_MODEL,
  VISION_MODEL,
} from '../config.ts';
import {
  normalizeDate,
  normalizeExtraction,
  parseJsonLoose,
} from './extract.ts';
import { tesseractOcr } from './tesseract.ts';
import { rasterizePdfPages } from './pdf-raster.ts';
import { extractDocumentText } from './document-text.ts';
import type {
  ReceiptExtraction,
  ReceiptOcrResult,
  ReceiptPageOcr,
} from './types.ts';

type GenerateOptions = {
  model: string;
  prompt: string;
  images?: string[];
  timeoutMs?: number;
};

async function generate(options: GenerateOptions): Promise<string> {
  const response = await fetch(`${OLLAMA_BASE_URL}/api/generate`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      model: options.model,
      prompt: options.prompt,
      images: options.images,
      stream: false,
      format: 'json',
      options: {
        temperature: 0,
        num_predict: 2048,
      },
    }),
    signal: AbortSignal.timeout(options.timeoutMs ?? 180_000),
  });

  if (!response.ok) {
    const text = await response.text();
    throw new Error(
      `${options.model} OCR request failed (${response.status}): ${text.slice(0, 300)}`,
    );
  }

  const data = (await response.json()) as { response?: string };
  return data.response ?? '';
}

const RECEIPT_PROMPT = `You are reading a Hong Kong bank transfer receipt, FPS screenshot, or payment proof.
Return ONLY one JSON object with these fields:
{
  "document_type": "bank_transfer_receipt",
  "company_name": string|null,
  "quote_number": string|null,
  "invoice_number": string|null,
  "amount": number|null,
  "currency": "HKD",
  "payment_date": "YYYY-MM-DD"|null,
  "payer": string|null,
  "payee": string|null,
  "bank_reference": string|null,
  "confidence": number,
  "warnings": string[]
}
Rules:
- quote_number is 15 digits (YYYYMMDDNNNCCVV) or legacy 12 digits. Use null if absent.
- invoice_number is like INV-YYYYMMDD-NNN-## or legacy INV-YYYYMMDD-##. Use null if absent.
- amount is the HKD amount as a number, without commas or currency symbols.
- payment_date must be YYYY-MM-DD.
- confidence is 0.0 to 1.0.
- If a field is unclear, use null and add a warning.
- Do not invent values.`;

const STRUCTURE_PROMPT = `You are normalizing OCR from a Hong Kong bank transfer receipt.
Return ONLY one JSON object with these fields:
{
  "document_type": "bank_transfer_receipt",
  "company_name": string|null,
  "quote_number": string|null,
  "invoice_number": string|null,
  "amount": number|null,
  "currency": "HKD",
  "payment_date": "YYYY-MM-DD"|null,
  "payer": string|null,
  "payee": string|null,
  "bank_reference": string|null,
  "confidence": number,
  "warnings": string[]
}
Rules:
- Use the OCR text. Do not invent values.
- quote_number is 15 digits (YYYYMMDDNNNCCVV) or legacy 12 digits.
- invoice_number is INV-YYYYMMDD-NNN-## or legacy INV-YYYYMMDD-##.
- amount is HKD, no commas.
- If the vision OCR and Tesseract text disagree, lower confidence and add a warning.
- confidence 0.0 to 1.0.`;

const DOCUMENT_STRUCTURE_PROMPT = `You are normalizing text extracted from a Hong Kong business document.
The document may be an invoice, supplier bill, receipt, statement, quotation, or another business document.
Return ONLY one JSON object with these fields:
{
  "document_type": string|null,
  "company_name": string|null,
  "quote_number": string|null,
  "invoice_number": string|null,
  "amount": number|null,
  "currency": "HKD",
  "payment_date": "YYYY-MM-DD"|null,
  "payer": string|null,
  "payee": string|null,
  "bank_reference": string|null,
  "expiry_date": "YYYY-MM-DD"|null,
  "br_number": string|null,
  "confidence": number,
  "warnings": string[]
}
Rules:
- amount is the total amount in HKD. It may appear without a currency symbol, and may be labelled Total, Amount Due, Grand Total, 總額, 金額, 應付, or 合計. Do not confuse quantities, unit prices, dates, or reference numbers with the total amount.
- If the document is not a financial document (for example a timetable or notice), set amount to null, invoice_number to null, payment_date to null, confidence at most 0.3, and add a warning.
- If this is a Hong Kong Business Registration Certificate, set document_type to "business_registration" and expiry_date to the "Valid until"/"有效至"/"屆滿日期" date. br_number is the 8-digit business registration number (branch suffix such as 12345678-000 is allowed).
- expiry_date is only for documents with an expiry date; otherwise null.
- quote_number is 15 digits (YYYYMMDDNNNCCVV) or legacy 12 digits.
- invoice_number is like INV-YYYYMMDD-NNN-## or legacy INV-YYYYMMDD-##.
- payment_date must be YYYY-MM-DD; use the payment date if shown, otherwise the document date. Use null if no date is present.
- Do not invent values.`;

async function structureDocumentText(text: string): Promise<string> {
  const prompt = `${DOCUMENT_STRUCTURE_PROMPT}

DOCUMENT TEXT:
${text.slice(0, 12_000)}`;
  return generate({
    model: TEXT_MODEL,
    prompt,
    timeoutMs: 180_000,
  });
}

const RENEWAL_KEYWORDS =
  /商業登記|business\s*registration|certificate\s+of\s+business\s+registration|有效至|屆滿|valid\s+until|expiry|expires?\s+on|\bBRN\b/i;

const RENEWAL_STRUCTURE_PROMPT = `You are reading a Hong Kong Business Registration Certificate (商業登記證).
Return ONLY one JSON object:
{
  "is_business_registration": boolean,
  "company_name": string|null,
  "br_number": string|null,
  "expiry_date": "YYYY-MM-DD"|null,
  "confidence": number,
  "warnings": string[]
}
Rules:
- expiry_date is the "Valid until" / "有效至" / "屆滿日期" date on the certificate.
- br_number is the 8-digit business registration number; a branch suffix like 12345678-000 is allowed.
- If this is not a business registration certificate, set is_business_registration to false and expiry_date to null.
- Do not invent values.`;

type RenewalStructured = {
  is_business_registration?: boolean;
  company_name?: string | null;
  br_number?: string | number | null;
  expiry_date?: string | null;
  confidence?: number | string;
  warnings?: string[];
};

async function structureRenewalText(text: string): Promise<string> {
  return generate({
    model: TEXT_MODEL,
    prompt: `${RENEWAL_STRUCTURE_PROMPT}

DOCUMENT TEXT:
${text.slice(0, 12_000)}`,
    timeoutMs: 180_000,
  });
}

export async function applyRenewalDetection(
  extraction: ReceiptExtraction,
  text: string,
): Promise<void> {
  if (extraction.expiry_date) return;
  if (!text || !RENEWAL_KEYWORDS.test(text)) return;
  try {
    const raw = parseJsonLoose(
      await structureRenewalText(text),
    ) as RenewalStructured;
    if (!raw?.is_business_registration) return;
    const expiry = normalizeDate(raw.expiry_date ?? null);
    if (!expiry) {
      extraction.warnings.push(
        'Business registration detected but the expiry date was not found.',
      );
      return;
    }
    extraction.document_type = 'business_registration';
    extraction.expiry_date = expiry;
    const brNumber = raw.br_number;
    if (brNumber !== null && brNumber !== undefined) {
      const value = String(brNumber).trim();
      if (value) extraction.br_number = value;
    }
    if (raw.company_name && !extraction.company_name) {
      extraction.company_name =
        String(raw.company_name).trim() || null;
    }
    const confidence = Number(raw.confidence);
    if (Number.isFinite(confidence)) {
      extraction.confidence = Math.max(
        extraction.confidence,
        Math.min(1, Math.max(0, confidence)),
      );
    }
    if (Array.isArray(raw.warnings)) {
      for (const warning of raw.warnings) {
        if (typeof warning === 'string' && warning.trim()) {
          extraction.warnings.push(warning.trim());
        }
      }
    }
  } catch {
    // Renewal detection is best-effort; keep the normal OCR result.
  }
}

async function visionExtract(imagePath: string): Promise<string> {
  const base64 = fs.readFileSync(imagePath).toString('base64');
  return generate({
    model: VISION_MODEL,
    prompt: RECEIPT_PROMPT,
    images: [base64],
    timeoutMs: 180_000,
  });
}

async function structureWithGptOss(input: {
  visionText: string;
  tesseractText: string;
}): Promise<string> {
  const prompt = `${STRUCTURE_PROMPT}

VISION OCR:
${input.visionText.slice(0, 8000)}

TESSERACT OCR:
${input.tesseractText.slice(0, 8000)}`;

  return generate({
    model: TEXT_MODEL,
    prompt,
    timeoutMs: 180_000,
  });
}

async function ocrReceiptPage(
  imagePath: string,
  pageNo: number,
): Promise<ReceiptPageOcr> {
  const visionText = await visionExtract(imagePath);
  let tesseractText = '';
  const warnings: string[] = [];
  try {
    tesseractText = await tesseractOcr(imagePath);
  } catch (error) {
    warnings.push(
      `Tesseract OCR failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  let structuredRaw: unknown = {};
  try {
    structuredRaw = parseJsonLoose(
      await structureWithGptOss({ visionText, tesseractText }),
    );
  } catch (error) {
    warnings.push(
      `gpt-oss structuring failed: ${error instanceof Error ? error.message : String(error)}`,
    );
    try {
      structuredRaw = parseJsonLoose(visionText);
    } catch {
      structuredRaw = {};
      warnings.push('Vision OCR did not return valid JSON.');
    }
  }

  const extraction = normalizeExtraction(structuredRaw, {
    visionText,
    tesseractText,
  });
  extraction.warnings.push(...warnings);
  return {
    pageNo,
    extraction,
    visionText,
    tesseractText,
    confidence: extraction.confidence,
    warnings: extraction.warnings,
  };
}

function uniqueNonNull(
  values: Array<string | null>,
): string[] {
  return [
    ...new Set(
      values
        .map((value) => value?.trim())
        .filter((value): value is string => Boolean(value)),
    ),
  ];
}

export function mergePageResults(
  pages: ReceiptPageOcr[],
  pageCount: number,
  renderedPages: number,
): ReceiptExtraction {
  if (pages.length === 1) {
    const warnings = [...pages[0]!.extraction.warnings];
    if (pageCount > renderedPages) {
      warnings.push(
        `PDF has ${pageCount} pages; only ${renderedPages} pages were OCR'd.`,
      );
    }
    return {
      ...pages[0]!.extraction,
      warnings,
      page_count: pageCount,
      multi_document: pageCount > renderedPages,
    };
  }

  const warnings: string[] = [];
  if (pageCount > renderedPages) {
    warnings.push(
      `PDF has ${pageCount} pages; only ${renderedPages} pages were OCR'd.`,
    );
  }
  const invoiceValues = uniqueNonNull(
    pages.map((page) => page.extraction.invoice_number),
  );
  const quoteValues = uniqueNonNull(
    pages.map((page) => page.extraction.quote_number),
  );
  const referenceValues = uniqueNonNull(
    pages.map((page) => page.extraction.bank_reference),
  );
  const amountValues = [
    ...new Set(
      pages
        .map((page) => page.extraction.amount_cents)
        .filter((amount) => amount > 0),
    ),
  ];
  const multiDocument =
    invoiceValues.length > 1 ||
    quoteValues.length > 1 ||
    referenceValues.length > 1 ||
    (amountValues.length > 1 &&
      invoiceValues.length === 0 &&
      quoteValues.length === 0);

  for (const page of pages) {
    for (const warning of page.warnings) {
      warnings.push(`Page ${page.pageNo}: ${warning}`);
    }
  }
  warnings.push(
    `Multi-page PDF: ${renderedPages}/${pageCount} pages OCR'd.`,
  );
  if (multiDocument) {
    warnings.push(
      'Multi-document PDF detected; split it into separate files before confirming.',
    );
  }

  const amountPages = [...pages]
    .reverse()
    .filter((page) => page.extraction.amount_cents > 0);
  const base = amountPages[0] ?? pages[pages.length - 1]!;
  const confidence = Math.min(
    ...pages.map((page) => page.confidence),
  );
  const extraction: ReceiptExtraction = {
    ...base.extraction,
    invoice_number:
      invoiceValues.length === 1 ? invoiceValues[0]! : null,
    quote_number:
      quoteValues.length === 1 ? quoteValues[0]! : null,
    bank_reference:
      referenceValues.length === 1
        ? referenceValues[0]!
        : null,
    amount_cents: base.extraction.amount_cents,
    confidence: multiDocument ? Math.min(confidence, 0.5) : confidence,
    warnings,
    page_count: pageCount,
    multi_document:
      multiDocument || pageCount > renderedPages,
  };
  if (
    amountValues.length > 1 &&
    !extraction.warnings.some((warning) =>
      warning.includes('Amount differs between pages'),
    )
  ) {
    extraction.warnings.push(
      'Amount differs between pages; review the final total.',
    );
  }
  return extraction;
}

export async function ocrReceiptWithModels(
  imagePath: string,
): Promise<ReceiptOcrResult> {
  const extension = path.extname(imagePath).toLowerCase();
  const isPdf = extension === '.pdf';
  const rasterized = isPdf
    ? await rasterizePdfPages(imagePath)
    : null;
  const inputs =
    rasterized?.pages ??
    [{ pageNo: 1, imagePath }];
  const pageCount = rasterized?.pageCount ?? 1;
  const renderedPages = rasterized?.renderedPages ?? 1;

  try {
    const pages: ReceiptPageOcr[] = [];
    for (const input of inputs) {
      pages.push(
        await ocrReceiptPage(input.imagePath, input.pageNo),
      );
    }
    const extraction = mergePageResults(
      pages,
      pageCount,
      renderedPages,
    );
    const visionText = pages
      .map((page) => `--- PAGE ${page.pageNo} ---\n${page.visionText}`)
      .join('\n\n');
    const tesseractText = pages
      .map(
        (page) =>
          `--- PAGE ${page.pageNo} ---\n${page.tesseractText}`,
      )
      .join('\n\n');
    await applyRenewalDetection(
      extraction,
      `${visionText}\n${tesseractText}`,
    );
    return {
      extraction,
      visionText,
      tesseractText,
      model: `${VISION_MODEL} + ${TEXT_MODEL}`,
      pages,
      pageCount,
    };
  } finally {
    rasterized?.cleanup();
  }
}

/**
 * Extract and structure text from Word / Excel / text documents.
 * Returns null when the document has no extractable text, so callers can
 * fall back to archive-only filing instead of failing the upload.
 */
export async function ocrDocumentWithModels(
  filePath: string,
): Promise<ReceiptOcrResult | null> {
  const document = await extractDocumentText(filePath);
  if (!document || !document.text.trim()) return null;
  const visionText = document.text.slice(0, 20_000);
  let structuredRaw: unknown = {};
  try {
    structuredRaw = parseJsonLoose(
      await structureDocumentText(visionText),
    );
  } catch {
    return null;
  }
  const extraction = normalizeExtraction(
    structuredRaw,
    { visionText, tesseractText: '' },
    { defaultDate: false },
  );
  await applyRenewalDetection(extraction, visionText);
  return {
    extraction,
    visionText,
    tesseractText: '',
    model: `${TEXT_MODEL} (text:${document.source})`,
    pages: [
      {
        pageNo: 1,
        extraction,
        visionText,
        tesseractText: '',
        confidence: extraction.confidence,
        warnings: extraction.warnings,
      },
    ],
    pageCount: 1,
  };
}
