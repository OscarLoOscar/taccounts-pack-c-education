-- CreateTable
CREATE TABLE "schedule_exceptions" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "scheduleId" TEXT NOT NULL,
    "originalDate" DATE NOT NULL,
    "newDate" DATE,
    "newStartTime" TEXT,
    "newEndTime" TEXT,
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "schedule_exceptions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "extra_sessions" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "classId" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "startTime" TEXT NOT NULL,
    "endTime" TEXT NOT NULL,
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "extra_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "schedule_exceptions_companyId_originalDate_idx" ON "schedule_exceptions"("companyId", "originalDate");

-- CreateIndex
CREATE INDEX "schedule_exceptions_companyId_newDate_idx" ON "schedule_exceptions"("companyId", "newDate");

-- CreateIndex
CREATE UNIQUE INDEX "schedule_exceptions_scheduleId_originalDate_key" ON "schedule_exceptions"("scheduleId", "originalDate");

-- CreateIndex
CREATE INDEX "extra_sessions_companyId_date_idx" ON "extra_sessions"("companyId", "date");

-- CreateIndex
CREATE INDEX "extra_sessions_classId_date_idx" ON "extra_sessions"("classId", "date");

-- AddForeignKey
ALTER TABLE "schedule_exceptions" ADD CONSTRAINT "schedule_exceptions_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "schedule_exceptions" ADD CONSTRAINT "schedule_exceptions_scheduleId_fkey" FOREIGN KEY ("scheduleId") REFERENCES "class_schedules"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "extra_sessions" ADD CONSTRAINT "extra_sessions_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "extra_sessions" ADD CONSTRAINT "extra_sessions_classId_fkey" FOREIGN KEY ("classId") REFERENCES "course_classes"("id") ON DELETE CASCADE ON UPDATE CASCADE;
