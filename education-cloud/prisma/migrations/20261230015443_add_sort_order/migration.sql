-- AlterTable
ALTER TABLE "course_classes" ADD COLUMN     "sortOrder" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "courses" ADD COLUMN     "sortOrder" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "tutors" ADD COLUMN     "sortOrder" INTEGER NOT NULL DEFAULT 0;
