-- AlterTable
ALTER TABLE "course_classes" ADD COLUMN "kind" TEXT NOT NULL DEFAULT 'regular';

-- AlterTable
ALTER TABLE "class_schedules" ADD COLUMN "room" TEXT;

-- CreateTable
CREATE TABLE "class_lesson_topics" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "classId" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "topic" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "class_lesson_topics_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "class_lesson_topics_classId_date_key" ON "class_lesson_topics"("classId", "date");

-- CreateIndex
CREATE INDEX "class_lesson_topics_companyId_date_idx" ON "class_lesson_topics"("companyId", "date");

-- AddForeignKey
ALTER TABLE "class_lesson_topics" ADD CONSTRAINT "class_lesson_topics_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "class_lesson_topics" ADD CONSTRAINT "class_lesson_topics_classId_fkey" FOREIGN KEY ("classId") REFERENCES "course_classes"("id") ON DELETE CASCADE ON UPDATE CASCADE;
