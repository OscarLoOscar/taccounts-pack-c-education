-- CreateEnum
CREATE TYPE "NotificationKind" AS ENUM ('TUITION_ISSUED', 'TUITION_OVERDUE', 'RECEIPT_CONFIRMED', 'CLASS_REMINDER', 'GENERAL');

-- CreateEnum
CREATE TYPE "NotificationRecipientType" AS ENUM ('STUDENT', 'GUARDIAN', 'STAFF');

-- CreateEnum
CREATE TYPE "NotificationStatus" AS ENUM ('QUEUED', 'SENT', 'FAILED', 'SKIPPED');

-- CreateEnum
CREATE TYPE "BookingStatus" AS ENUM ('PENDING', 'CONFIRMED', 'CANCELLED', 'COMPLETED');

-- CreateEnum
CREATE TYPE "MembershipTier" AS ENUM ('BASIC', 'SILVER', 'GOLD');

-- CreateTable
CREATE TABLE "notifications" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "kind" "NotificationKind" NOT NULL DEFAULT 'GENERAL',
    "recipientType" "NotificationRecipientType" NOT NULL,
    "recipientName" TEXT,
    "recipientEmail" TEXT,
    "recipientPhone" TEXT,
    "studentId" TEXT,
    "guardianId" TEXT,
    "enrollmentId" TEXT,
    "tuitionInvoiceId" TEXT,
    "subject" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "status" "NotificationStatus" NOT NULL DEFAULT 'QUEUED',
    "sentAt" TIMESTAMP(3),
    "error" TEXT,
    "meta" JSONB,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "notifications_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "course_bookings" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "bookingNo" TEXT NOT NULL,
    "studentName" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "email" TEXT,
    "courseId" TEXT,
    "preferredDate" DATE,
    "preferredTime" TEXT,
    "status" "BookingStatus" NOT NULL DEFAULT 'PENDING',
    "source" TEXT NOT NULL DEFAULT 'STAFF',
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "course_bookings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "memberships" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "studentId" TEXT NOT NULL,
    "memberNo" TEXT NOT NULL,
    "tier" "MembershipTier" NOT NULL DEFAULT 'BASIC',
    "points" INTEGER NOT NULL DEFAULT 0,
    "joinedAt" DATE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" DATE,
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "memberships_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "notifications_companyId_status_idx" ON "notifications"("companyId", "status");

-- CreateIndex
CREATE INDEX "notifications_companyId_createdAt_idx" ON "notifications"("companyId", "createdAt");

-- CreateIndex
CREATE INDEX "notifications_companyId_kind_idx" ON "notifications"("companyId", "kind");

-- CreateIndex
CREATE INDEX "notifications_companyId_tuitionInvoiceId_idx" ON "notifications"("companyId", "tuitionInvoiceId");

-- CreateIndex
CREATE INDEX "course_bookings_companyId_status_idx" ON "course_bookings"("companyId", "status");

-- CreateIndex
CREATE INDEX "course_bookings_companyId_createdAt_idx" ON "course_bookings"("companyId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "course_bookings_companyId_bookingNo_key" ON "course_bookings"("companyId", "bookingNo");

-- CreateIndex
CREATE UNIQUE INDEX "memberships_studentId_key" ON "memberships"("studentId");

-- CreateIndex
CREATE INDEX "memberships_companyId_idx" ON "memberships"("companyId");

-- CreateIndex
CREATE UNIQUE INDEX "memberships_companyId_memberNo_key" ON "memberships"("companyId", "memberNo");

-- AddForeignKey
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "course_bookings" ADD CONSTRAINT "course_bookings_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "course_bookings" ADD CONSTRAINT "course_bookings_courseId_fkey" FOREIGN KEY ("courseId") REFERENCES "courses"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "memberships" ADD CONSTRAINT "memberships_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "memberships" ADD CONSTRAINT "memberships_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "students"("id") ON DELETE CASCADE ON UPDATE CASCADE;
