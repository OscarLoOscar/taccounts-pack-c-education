-- CreateEnum
CREATE TYPE "TradeDocType" AS ENUM ('QUOTE', 'INVOICE', 'RECEIPT', 'STATEMENT');

-- CreateEnum
CREATE TYPE "TradeDocStatus" AS ENUM ('DRAFT', 'ISSUED', 'ACCEPTED', 'PAID', 'VOID');

-- AlterTable
ALTER TABLE "parties" ADD COLUMN     "address" TEXT,
ADD COLUMN     "brNumber" TEXT,
ADD COLUMN     "email" TEXT,
ADD COLUMN     "phone" TEXT;

-- CreateTable
CREATE TABLE "trade_documents" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "docType" "TradeDocType" NOT NULL,
    "docNo" TEXT NOT NULL,
    "partyId" TEXT NOT NULL,
    "issueDate" DATE NOT NULL,
    "dueDate" DATE,
    "currency" TEXT NOT NULL DEFAULT 'HKD',
    "subtotal" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "discount" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "total" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "notes" TEXT,
    "terms" TEXT,
    "status" "TradeDocStatus" NOT NULL DEFAULT 'DRAFT',
    "revenueAccountCode" TEXT DEFAULT '4101',
    "sourceSystem" TEXT,
    "sourceId" TEXT,
    "journalEntryId" TEXT,
    "pdfSha256" TEXT,
    "pdfPath" TEXT,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "trade_documents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "trade_document_lines" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "documentId" TEXT NOT NULL,
    "lineNo" INTEGER NOT NULL,
    "description" TEXT NOT NULL,
    "qty" DECIMAL(18,3) NOT NULL,
    "unit" TEXT,
    "unitPrice" DECIMAL(18,2) NOT NULL,
    "amount" DECIMAL(18,2) NOT NULL,

    CONSTRAINT "trade_document_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "installment_items" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "documentId" TEXT NOT NULL,
    "seq" INTEGER NOT NULL,
    "dueDate" DATE NOT NULL,
    "amount" DECIMAL(18,2) NOT NULL,
    "paidAt" TIMESTAMP(3),
    "journalEntryId" TEXT,

    CONSTRAINT "installment_items_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "trade_documents_companyId_docType_issueDate_idx" ON "trade_documents"("companyId", "docType", "issueDate");

-- CreateIndex
CREATE INDEX "trade_documents_companyId_partyId_idx" ON "trade_documents"("companyId", "partyId");

-- CreateIndex
CREATE INDEX "trade_documents_companyId_status_idx" ON "trade_documents"("companyId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "trade_documents_companyId_docType_docNo_key" ON "trade_documents"("companyId", "docType", "docNo");

-- CreateIndex
CREATE INDEX "trade_document_lines_companyId_idx" ON "trade_document_lines"("companyId");

-- CreateIndex
CREATE UNIQUE INDEX "trade_document_lines_documentId_lineNo_key" ON "trade_document_lines"("documentId", "lineNo");

-- CreateIndex
CREATE INDEX "installment_items_companyId_idx" ON "installment_items"("companyId");

-- CreateIndex
CREATE UNIQUE INDEX "installment_items_documentId_seq_key" ON "installment_items"("documentId", "seq");

-- AddForeignKey
ALTER TABLE "trade_documents" ADD CONSTRAINT "trade_documents_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trade_documents" ADD CONSTRAINT "trade_documents_partyId_fkey" FOREIGN KEY ("partyId") REFERENCES "parties"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trade_documents" ADD CONSTRAINT "trade_documents_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trade_document_lines" ADD CONSTRAINT "trade_document_lines_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trade_document_lines" ADD CONSTRAINT "trade_document_lines_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "trade_documents"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "installment_items" ADD CONSTRAINT "installment_items_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "installment_items" ADD CONSTRAINT "installment_items_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "trade_documents"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- 新標準科目：1801 無形資產、6202 廣告費。
-- 為現有公司補上（新公司由 STANDARD_CHART seed 建立）；id 以 md5 產生 cuid 風格值。
INSERT INTO "accounts" ("id", "companyId", "code", "name", "type", "normal", "isActive", "createdAt")
SELECT
    'acc_' || md5(c."id" || ':1801'),
    c."id",
    '1801',
    '無形資產',
    'ASSET'::"AccountType",
    'DEBIT'::"DebitCredit",
    true,
    CURRENT_TIMESTAMP
FROM "companies" c
ON CONFLICT ("companyId", "code") DO NOTHING;

INSERT INTO "accounts" ("id", "companyId", "code", "name", "type", "normal", "isActive", "createdAt")
SELECT
    'acc_' || md5(c."id" || ':6202'),
    c."id",
    '6202',
    '廣告費',
    'EXPENSE'::"AccountType",
    'DEBIT'::"DebitCredit",
    true,
    CURRENT_TIMESTAMP
FROM "companies" c
ON CONFLICT ("companyId", "code") DO NOTHING;
