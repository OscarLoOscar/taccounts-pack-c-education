export type ReceiptExtraction = {
  document_type: string;
  company_name: string | null;
  quote_number: string | null;
  invoice_number: string | null;
  amount_cents: number;
  currency: string;
  payment_date: string;
  payer: string | null;
  payee: string | null;
  bank_reference: string | null;
  confidence: number;
  warnings: string[];
  page_count?: number;
  multi_document?: boolean;
  expiry_date?: string;
  br_number?: string | null;
};

export type ReceiptPageOcr = {
  pageNo: number;
  extraction: ReceiptExtraction;
  visionText: string;
  tesseractText: string;
  confidence: number;
  warnings: string[];
};

export type ReceiptOcrResult = {
  extraction: ReceiptExtraction;
  visionText: string;
  tesseractText: string;
  model: string;
  pages?: ReceiptPageOcr[];
  pageCount?: number;
};

export type ReceiptOcr = (
  imagePath: string,
) => Promise<ReceiptOcrResult>;
