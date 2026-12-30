-- AlterTable
ALTER TABLE "courses" ADD COLUMN     "maxLeavePerTerm" INTEGER;

-- CreateTable
CREATE TABLE "parent_access_tokens" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "guardianId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "label" TEXT,
    "expiresAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "lastUsedAt" TIMESTAMP(3),
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "parent_access_tokens_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tutor_access_tokens" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "tutorId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "label" TEXT,
    "expiresAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "lastUsedAt" TIMESTAMP(3),
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "tutor_access_tokens_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "parent_access_tokens_tokenHash_key" ON "parent_access_tokens"("tokenHash");

-- CreateIndex
CREATE INDEX "parent_access_tokens_companyId_guardianId_idx" ON "parent_access_tokens"("companyId", "guardianId");

-- CreateIndex
CREATE UNIQUE INDEX "tutor_access_tokens_tokenHash_key" ON "tutor_access_tokens"("tokenHash");

-- CreateIndex
CREATE INDEX "tutor_access_tokens_companyId_tutorId_idx" ON "tutor_access_tokens"("companyId", "tutorId");

-- AddForeignKey
ALTER TABLE "parent_access_tokens" ADD CONSTRAINT "parent_access_tokens_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "parent_access_tokens" ADD CONSTRAINT "parent_access_tokens_guardianId_fkey" FOREIGN KEY ("guardianId") REFERENCES "guardians"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tutor_access_tokens" ADD CONSTRAINT "tutor_access_tokens_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tutor_access_tokens" ADD CONSTRAINT "tutor_access_tokens_tutorId_fkey" FOREIGN KEY ("tutorId") REFERENCES "tutors"("id") ON DELETE CASCADE ON UPDATE CASCADE;
