-- DropIndex
DROP INDEX "tuition_invoices_enrollmentId_period_key";

-- CreateIndex
CREATE INDEX "tuition_invoices_enrollmentId_period_idx" ON "tuition_invoices"("enrollmentId", "period");
