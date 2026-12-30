-- AlterTable
ALTER TABLE "tuition_receipts" ADD COLUMN     "sourceContent" BYTEA,
ADD COLUMN     "sourceMimeType" TEXT;
