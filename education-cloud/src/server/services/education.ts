/**
 * Pack C — 教育／課程管理服務（TAccount_J）
 *
 * 主檔：Student / Guardian / StudentGuardian / Tutor / Course / CourseClass / ClassSchedule
 * 報讀：Enrollment（per_lesson / monthly / per_term；percent / fixed 折扣）
 * 學費單：TuitionInvoice → 重用 createTradeDocument + issueTradeDocument
 *         （發票經 postEntry()：Dr 1120 應收帳款 / Cr 收入科目）
 * 收據核對：TuitionReceipt（OCR 文字 → 配對學費單 → 待確認 → 確認）
 *         → 建立 RECEIPT TradeDocument + issueTradeDocument（Dr 銀行 / Cr 1120）
 * 課堂：AttendanceRecord / MakeupLesson
 *
 * 鐵律：所有表含 companyId；正式分錄一律經 postEntry()；關鍵操作寫 audit_log。
 */
import { createHash } from "node:crypto";
import { Prisma } from "@/generated/prisma/client";
import type { EducationDiscountType, EducationPlanType } from "@/generated/prisma/client";
import { prisma } from "@/server/db";
import { renderParentStatementHtml, renderTimetableHtml } from "@/server/pdf/education";
import { renderHtmlToPdf } from "@/server/pdf/render";
import {
  createTradeDocument,
  issueTradeDocument,
  TradeDocumentError,
} from "@/server/services/trade-documents";

export type EducationErrorCode =
  | "VALIDATION"
  | "NOT_FOUND"
  | "CONFLICT"
  | "INVALID_STATUS";

export class EducationError extends Error {
  code: EducationErrorCode;
  constructor(code: EducationErrorCode, message: string) {
    super(message);
    this.name = "EducationError";
    this.code = code;
  }
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const PERIOD_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const AMOUNT_RE = /^\d{1,13}(\.\d{1,2})?$/;
const DECIMAL_ZERO = new Prisma.Decimal(0);

function parseDate(value: string, field: string): Date {
  if (!DATE_RE.test(value)) {
    throw new EducationError("VALIDATION", `${field} 格式應為 YYYY-MM-DD`);
  }
  const date = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
    throw new EducationError("VALIDATION", `${field} 不是有效日期`);
  }
  return date;
}

function formatDate(value: Date | null | undefined): string | null {
  return value ? value.toISOString().slice(0, 10) : null;
}

type AmountInput = string | number | Prisma.Decimal;

function parseAmount(value: AmountInput, field: string): Prisma.Decimal {
  if (value instanceof Prisma.Decimal) return value;
  const text = typeof value === "number" ? value.toFixed(2) : String(value).trim();
  if (!AMOUNT_RE.test(text)) {
    throw new EducationError("VALIDATION", `${field} 必須為非負金額（最多 2 位小數）`);
  }
  return new Prisma.Decimal(text);
}

function assertPositiveInt(value: number | null | undefined, field: string): number | null {
  if (value === null || value === undefined) return null;
  if (!Number.isInteger(value) || value <= 0) {
    throw new EducationError("VALIDATION", `${field} 必須為正整數`);
  }
  return value;
}

// ============================================================
// fee plan (pure)
// ============================================================

export type EducationFeePlanInput = {
  planType: EducationPlanType;
  fee: AmountInput;
  lessonsPerPeriod?: number | null;
  discountType?: EducationDiscountType;
  discountValue?: AmountInput;
};

export type EducationFeePlanResult = {
  quantity: number;
  subtotal: string;
  discount: string;
  netFee: string;
};

/**
 * Fee plan math (same rules as claudecode_account):
 *  - PER_LESSON: fee is the per-lesson rate × lessonsPerPeriod (default 1)
 *  - MONTHLY / PER_TERM: fee is the per-period fee
 *  - discount: PERCENT (1-100) or FIXED amount; never exceeds subtotal
 */
export function computeEducationFee(input: EducationFeePlanInput): EducationFeePlanResult {
  const fee = parseAmount(input.fee, "fee");
  const quantity =
    input.planType === "PER_LESSON"
      ? (assertPositiveInt(input.lessonsPerPeriod, "lessonsPerPeriod") ?? 1)
      : 1;
  const subtotal = fee.mul(quantity);
  const discountType = input.discountType ?? "NONE";
  const discountValue = parseAmount(input.discountValue ?? 0, "discountValue");
  let discount = DECIMAL_ZERO;
  if (discountType === "PERCENT") {
    if (discountValue.lt(1) || discountValue.gt(100)) {
      throw new EducationError("VALIDATION", "百分比折扣必須介乎 1 至 100");
    }
    discount = subtotal.mul(discountValue).div(100).toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);
  } else if (discountType === "FIXED") {
    if (discountValue.gt(subtotal)) {
      throw new EducationError("VALIDATION", "固定折扣不可大於小計");
    }
    discount = discountValue;
  }
  const netFee = subtotal.minus(discount);
  return {
    quantity,
    subtotal: subtotal.toFixed(2),
    discount: discount.toFixed(2),
    netFee: netFee.toFixed(2),
  };
}

// ============================================================
// helpers
// ============================================================

async function nextSequenceCode(
  companyId: string,
  kind: "student" | "tutor" | "course" | "class",
  prefix: string,
  width: number,
): Promise<string> {
  const pattern = `${prefix}-`;
  let existing: string[] = [];
  if (kind === "student") {
    existing = (
      await prisma.student.findMany({
        where: { companyId, studentNo: { startsWith: pattern } },
        select: { studentNo: true },
      })
    ).map((r) => r.studentNo);
  } else if (kind === "tutor") {
    existing = (
      await prisma.tutor.findMany({
        where: { companyId, tutorNo: { startsWith: pattern } },
        select: { tutorNo: true },
      })
    ).map((r) => r.tutorNo);
  } else if (kind === "course") {
    existing = (
      await prisma.course.findMany({
        where: { companyId, code: { startsWith: pattern } },
        select: { code: true },
      })
    ).map((r) => r.code);
  } else {
    existing = (
      await prisma.courseClass.findMany({
        where: { companyId, code: { startsWith: pattern } },
        select: { code: true },
      })
    ).map((r) => r.code);
  }
  let max = 0;
  for (const code of existing) {
    const n = Number(code.slice(pattern.length));
    if (Number.isInteger(n) && n > max) max = n;
  }
  return `${prefix}-${String(max + 1).padStart(width, "0")}`;
}

async function nextEnrollmentNo(companyId: string, startDate: Date): Promise<string> {
  const dateKey = startDate.toISOString().slice(0, 10).replace(/-/g, "");
  const prefix = `ENR-${dateKey}-`;
  const rows = await prisma.enrollment.findMany({
    where: { companyId, enrollmentNo: { startsWith: prefix } },
    select: { enrollmentNo: true },
  });
  let max = 0;
  for (const row of rows) {
    const n = Number(row.enrollmentNo.slice(prefix.length));
    if (Number.isInteger(n) && n > max) max = n;
  }
  return `${prefix}${String(max + 1).padStart(2, "0")}`;
}

async function ensureGuardianParty(input: {
  companyId: string;
  guardian: { id: string; name: string; whatsappPhone: string | null; phone: string | null; email: string | null; partyId: string | null };
}) {
  if (input.guardian.partyId) {
    const existing = await prisma.party.findFirst({
      where: { id: input.guardian.partyId, companyId: input.companyId },
    });
    if (existing) return existing;
  }
  const externalId = `edu-guardian:${input.guardian.id}`;
  const phone = input.guardian.whatsappPhone ?? input.guardian.phone;
  const party = await prisma.party.upsert({
    where: { companyId_externalId: { companyId: input.companyId, externalId } },
    update: {
      name: input.guardian.name,
      ...(phone ? { phone } : {}),
      ...(input.guardian.email ? { email: input.guardian.email } : {}),
    },
    create: {
      companyId: input.companyId,
      externalId,
      name: input.guardian.name,
      type: "customer",
      phone,
      email: input.guardian.email,
    },
  });
  await prisma.guardian.update({
    where: { id: input.guardian.id },
    data: { partyId: party.id },
  });
  return party;
}

function mapTradeError(error: unknown): never {
  if (error instanceof EducationError) throw error;
  if (error instanceof TradeDocumentError) {
    if (error.code === "NOT_FOUND") throw new EducationError("NOT_FOUND", error.message);
    if (error.code === "CONFLICT") throw new EducationError("CONFLICT", error.message);
    if (error.code === "VALIDATION" || error.code === "ACCOUNT_NOT_FOUND") {
      throw new EducationError("VALIDATION", error.message);
    }
    throw new EducationError("INVALID_STATUS", error.message);
  }
  throw error;
}

// ============================================================
// students / guardians / tutors
// ============================================================

export type CreateStudentInput = {
  companyId: string;
  userId: string;
  name: string;
  nameEn?: string | null;
  dateOfBirth?: string | null;
  school?: string | null;
  phone?: string | null;
  email?: string | null;
  notes?: string | null;
  guardian?: {
    name: string;
    phone?: string | null;
    whatsappPhone?: string | null;
    email?: string | null;
    relationship?: string | null;
  } | null;
  ip?: string | null;
};

export async function createStudent(input: CreateStudentInput) {
  const name = input.name.trim();
  if (!name) throw new EducationError("VALIDATION", "學生姓名必填");
  const dob = input.dateOfBirth ? parseDate(input.dateOfBirth, "dateOfBirth") : null;
  const student = await prisma.$transaction(async (tx) => {
    const studentNo = await nextSequenceCode(input.companyId, "student", "STU", 4);
    const created = await tx.student.create({
      data: {
        companyId: input.companyId,
        studentNo,
        name,
        nameEn: input.nameEn?.trim() || null,
        dateOfBirth: dob,
        school: input.school?.trim() || null,
        phone: input.phone?.trim() || null,
        email: input.email?.trim() || null,
        notes: input.notes ?? null,
      },
    });
    if (input.guardian?.name?.trim()) {
      const whatsapp = input.guardian.whatsappPhone?.trim() || input.guardian.phone?.trim() || null;
      const guardian = await tx.guardian.create({
        data: {
          companyId: input.companyId,
          name: input.guardian.name.trim(),
          phone: input.guardian.phone?.trim() || null,
          whatsappPhone: whatsapp,
          email: input.guardian.email?.trim() || null,
          relationship: input.guardian.relationship?.trim() || null,
        },
      });
      const externalId = `edu-guardian:${guardian.id}`;
      const party = await tx.party.upsert({
        where: { companyId_externalId: { companyId: input.companyId, externalId } },
        update: { name: guardian.name, ...(whatsapp ? { phone: whatsapp } : {}) },
        create: {
          companyId: input.companyId,
          externalId,
          name: guardian.name,
          type: "customer",
          phone: whatsapp,
          email: guardian.email,
        },
      });
      await tx.guardian.update({ where: { id: guardian.id }, data: { partyId: party.id } });
      await tx.studentGuardian.create({
        data: {
          companyId: input.companyId,
          studentId: created.id,
          guardianId: guardian.id,
          relationship: input.guardian.relationship?.trim() || null,
          isPrimary: true,
        },
      });
    }
    await tx.auditLog.create({
      data: {
        companyId: input.companyId,
        userId: input.userId,
        action: "EDUCATION_STUDENT_CREATE",
        entity: "Student",
        entityId: created.id,
        details: { studentNo, name, hasGuardian: Boolean(input.guardian?.name) },
        ip: input.ip ?? null,
      },
    });
    return created;
  });
  return getStudent(input.companyId, student.id);
}

export async function getStudent(companyId: string, id: string) {
  const student = await prisma.student.findFirst({
    where: { id, companyId },
    include: {
      guardians: { include: { guardian: { include: { party: true } } } },
      enrollments: {
        include: { course: true, courseClass: true, party: true },
        orderBy: { createdAt: "desc" },
      },
    },
  });
  if (!student) throw new EducationError("NOT_FOUND", "找不到學生");
  return student;
}

export async function listStudents(companyId: string, options: { status?: string } = {}) {
  return prisma.student.findMany({
    where: { companyId, ...(options.status ? { status: options.status } : {}) },
    include: {
      guardians: {
        where: { isPrimary: true },
        include: { guardian: true },
      },
    },
    orderBy: { studentNo: "asc" },
  });
}

async function resolveStudent(companyId: string, ref: string) {
  const text = ref.trim();
  if (!text) throw new EducationError("VALIDATION", "缺少學生編號");
  const student = await prisma.student.findFirst({
    where: {
      companyId,
      OR: [{ id: text }, { studentNo: text }, { name: text }],
    },
  });
  if (!student) throw new EducationError("NOT_FOUND", `找不到學生：${ref}`);
  return student;
}

export async function createTutor(input: {
  companyId: string;
  userId: string;
  name: string;
  phone?: string | null;
  email?: string | null;
  speciality?: string | null;
}) {
  const name = input.name.trim();
  if (!name) throw new EducationError("VALIDATION", "導師姓名必填");
  const tutorNo = await nextSequenceCode(input.companyId, "tutor", "TUT", 3);
  const sortOrder = await nextSortOrder(prisma, "tutor", { companyId: input.companyId });
  const tutor = await prisma.tutor.create({
    data: {
      companyId: input.companyId,
      tutorNo,
      name,
      phone: input.phone?.trim() || null,
      email: input.email?.trim() || null,
      speciality: input.speciality?.trim() || null,
      sortOrder,
    },
  });
  await prisma.auditLog.create({
    data: {
      companyId: input.companyId,
      userId: input.userId,
      action: "EDUCATION_TUTOR_CREATE",
      entity: "Tutor",
      entityId: tutor.id,
      details: { tutorNo, name },
    },
  });
  return tutor;
}

export async function listTutors(companyId: string) {
  return prisma.tutor.findMany({
    where: { companyId },
    include: { _count: { select: { classes: true } } },
    orderBy: [{ sortOrder: "asc" }, { tutorNo: "asc" }],
  });
}

// ============================================================
// courses / classes
// ============================================================

export type CreateCourseInput = {
  companyId: string;
  userId: string;
  name: string;
  code?: string | null;
  description?: string | null;
  subject?: string | null;
  planType?: EducationPlanType;
  fee: string | number;
  lessonsPerTerm?: number | null;
  termName?: string | null;
  discountType?: EducationDiscountType;
  discountValue?: string | number;
  revenueAccountCode?: string | null;
  ip?: string | null;
};

export async function createCourse(input: CreateCourseInput) {
  const name = input.name.trim();
  if (!name) throw new EducationError("VALIDATION", "課程名稱必填");
  const planType = input.planType ?? "MONTHLY";
  if (!["PER_LESSON", "MONTHLY", "PER_TERM"].includes(planType)) {
    throw new EducationError("VALIDATION", `不支援收費計劃：${planType}`);
  }
  const fee = parseAmount(input.fee, "fee");
  const discountType = input.discountType ?? "NONE";
  if (!["NONE", "PERCENT", "FIXED"].includes(discountType)) {
    throw new EducationError("VALIDATION", `不支援折扣類型：${discountType}`);
  }
  const discountValue = parseAmount(input.discountValue ?? 0, "discountValue");
  if (discountType === "PERCENT" && (discountValue.lt(1) || discountValue.gt(100))) {
    throw new EducationError("VALIDATION", "百分比折扣必須介乎 1 至 100");
  }
  const revenueAccountCode = input.revenueAccountCode ?? "4101";
  if (!/^\d{4}$/.test(revenueAccountCode)) {
    throw new EducationError("VALIDATION", "revenueAccountCode 必須為 4 位數字");
  }
  const code =
    input.code?.trim().toUpperCase() ||
    (await nextSequenceCode(input.companyId, "course", "CRS", 3));
  const existing = await prisma.course.findUnique({
    where: { companyId_code: { companyId: input.companyId, code } },
  });
  if (existing) throw new EducationError("CONFLICT", `課程編號已存在：${code}`);
  const course = await prisma.course.create({
    data: {
      companyId: input.companyId,
      code,
      name,
      description: input.description ?? null,
      subject: input.subject ?? null,
      planType,
      fee,
      lessonsPerTerm: assertPositiveInt(input.lessonsPerTerm, "lessonsPerTerm"),
      termName: input.termName?.trim() || null,
      defaultDiscountType: discountType,
      defaultDiscountValue: discountValue,
      revenueAccountCode,
      sortOrder: await nextSortOrder(prisma, "course", { companyId: input.companyId }),
    },
  });
  await prisma.auditLog.create({
    data: {
      companyId: input.companyId,
      userId: input.userId,
      action: "EDUCATION_COURSE_CREATE",
      entity: "Course",
      entityId: course.id,
      details: { code, name, planType, fee: fee.toFixed(2) },
      ip: input.ip ?? null,
    },
  });
  return course;
}

export async function listCourses(companyId: string) {
  return prisma.course.findMany({
    where: { companyId },
    include: { _count: { select: { classes: true, enrollments: true } } },
    orderBy: [{ sortOrder: "asc" }, { code: "asc" }],
  });
}

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

export async function createCourseClass(input: {
  companyId: string;
  userId: string;
  courseId?: string | null;
  courseCode?: string | null;
  name: string;
  code?: string | null;
  tutorId?: string | null;
  tutorNo?: string | null;
  room?: string | null;
  capacity?: number | null;
  startDate?: string | null;
  endDate?: string | null;
  schedules?: Array<{ weekday: number; startTime: string; endTime: string }>;
  ip?: string | null;
}) {
  const name = input.name.trim();
  if (!name) throw new EducationError("VALIDATION", "班別名稱必填");
  const course = input.courseId
    ? await prisma.course.findFirst({ where: { id: input.courseId, companyId: input.companyId } })
    : input.courseCode
      ? await prisma.course.findUnique({
          where: { companyId_code: { companyId: input.companyId, code: input.courseCode.toUpperCase() } },
        })
      : null;
  if (!course) throw new EducationError("NOT_FOUND", "找不到課程");
  let tutorId = input.tutorId ?? null;
  if (!tutorId && input.tutorNo) {
    const tutor = await prisma.tutor.findFirst({
      where: { companyId: input.companyId, tutorNo: input.tutorNo },
      select: { id: true },
    });
    if (!tutor) throw new EducationError("NOT_FOUND", `找不到導師：${input.tutorNo}`);
    tutorId = tutor.id;
  }
  const startDate = input.startDate ? parseDate(input.startDate, "startDate") : null;
  const endDate = input.endDate ? parseDate(input.endDate, "endDate") : null;
  if (startDate && endDate && endDate < startDate) {
    throw new EducationError("VALIDATION", "班別結束日期不可早於開始日期");
  }
  const schedules = input.schedules ?? [];
  for (const schedule of schedules) {
    if (!Number.isInteger(schedule.weekday) || schedule.weekday < 0 || schedule.weekday > 6) {
      throw new EducationError("VALIDATION", "weekday 必須為 0-6");
    }
    if (!TIME_RE.test(schedule.startTime) || !TIME_RE.test(schedule.endTime)) {
      throw new EducationError("VALIDATION", "時間格式必須為 HH:MM");
    }
    if (schedule.endTime <= schedule.startTime) {
      throw new EducationError("VALIDATION", "結束時間必須遲於開始時間");
    }
  }
  const code =
    input.code?.trim().toUpperCase() ||
    (await nextSequenceCode(input.companyId, "class", "CLS", 3));
  const existing = await prisma.courseClass.findUnique({
    where: { companyId_code: { companyId: input.companyId, code } },
  });
  if (existing) throw new EducationError("CONFLICT", `班別編號已存在：${code}`);
  const created = await prisma.courseClass.create({
    data: {
      companyId: input.companyId,
      courseId: course.id,
      code,
      name,
      tutorId,
      room: input.room?.trim() || null,
      capacity: assertPositiveInt(input.capacity, "capacity"),
      startDate,
      endDate,
      sortOrder: await nextSortOrder(prisma, "courseClass", {
        companyId: input.companyId,
        courseId: course.id,
      }),
      schedules: {
        create: schedules.map((s) => ({
          companyId: input.companyId,
          weekday: s.weekday,
          startTime: s.startTime,
          endTime: s.endTime,
        })),
      },
    },
    include: { schedules: true, course: true, tutor: true },
  });
  await prisma.auditLog.create({
    data: {
      companyId: input.companyId,
      userId: input.userId,
      action: "EDUCATION_CLASS_CREATE",
      entity: "CourseClass",
      entityId: created.id,
      details: { code, name, course: course.code, schedules: schedules.length },
      ip: input.ip ?? null,
    },
  });
  return created;
}

export async function listClasses(companyId: string, options: { courseId?: string } = {}) {
  return prisma.courseClass.findMany({
    where: { companyId, ...(options.courseId ? { courseId: options.courseId } : {}) },
    include: {
      course: true,
      tutor: true,
      schedules: { orderBy: [{ weekday: "asc" }, { startTime: "asc" }] },
      _count: { select: { enrollments: true } },
    },
    orderBy: [{ sortOrder: "asc" }, { code: "asc" }],
  });
}

// ============================================================
// 班別時間表（ClassSchedule）：拖拉改時間／新增／刪除
// ============================================================

type ScheduleSlotInput = {
  weekday: number;
  startTime: string;
  endTime: string;
};

function assertScheduleSlot(slot: ScheduleSlotInput): void {
  if (!Number.isInteger(slot.weekday) || slot.weekday < 0 || slot.weekday > 6) {
    throw new EducationError("VALIDATION", "星期必須為 0-6（0＝星期日）");
  }
  if (!TIME_RE.test(slot.startTime) || !TIME_RE.test(slot.endTime)) {
    throw new EducationError("VALIDATION", "時間格式必須為 HH:MM");
  }
  if (slot.endTime <= slot.startTime) {
    throw new EducationError("VALIDATION", "結束時間必須遲過開始時間");
  }
}

const WEEKDAY_TEXT = ["星期日", "星期一", "星期二", "星期三", "星期四", "星期五", "星期六"];

/** 檢查同班別／同導師同時段有冇重疊（HH:MM 零填充字串可直接比較） */
async function assertNoScheduleOverlap(
  tx: Prisma.TransactionClient,
  args: {
    companyId: string;
    classId: string;
    tutorId: string | null;
    tutorName: string | null;
    weekday: number;
    startTime: string;
    endTime: string;
    excludeScheduleId?: string;
  },
): Promise<void> {
  const hits = await tx.classSchedule.findMany({
    where: {
      companyId: args.companyId,
      weekday: args.weekday,
      startTime: { lt: args.endTime },
      endTime: { gt: args.startTime },
      ...(args.excludeScheduleId ? { id: { not: args.excludeScheduleId } } : {}),
      OR: [
        { classId: args.classId },
        ...(args.tutorId ? [{ courseClass: { tutorId: args.tutorId } }] : []),
      ],
    },
    include: { courseClass: { select: { id: true, name: true } } },
  });
  const messages: string[] = [];
  const sameClass = hits.find((h) => h.classId === args.classId);
  if (sameClass) {
    messages.push(
      `班別「${sameClass.courseClass.name}」${WEEKDAY_TEXT[sameClass.weekday]} ${sameClass.startTime}–${sameClass.endTime} 已經有堂`,
    );
  }
  const tutorHits = hits.filter((h) => h.classId !== args.classId);
  if (tutorHits.length > 0) {
    const hit = tutorHits[0];
    messages.push(
      `導師 ${args.tutorName ?? ""} ${WEEKDAY_TEXT[hit.weekday]} ${hit.startTime}–${hit.endTime} 已經有堂（${hit.courseClass.name}）`,
    );
  }
  if (messages.length > 0) {
    throw new EducationError("CONFLICT", `時間撞咗：${messages.join("；")}`);
  }
}

export async function updateClassSchedule(input: {
  companyId: string;
  userId: string;
  scheduleId: string;
  weekday: number;
  startTime: string;
  endTime: string;
  ip?: string | null;
}) {
  assertScheduleSlot(input);
  return prisma.$transaction(async (tx) => {
    const existing = await tx.classSchedule.findFirst({
      where: { id: input.scheduleId, companyId: input.companyId },
      include: {
        courseClass: {
          select: { id: true, name: true, code: true, tutorId: true, tutor: { select: { name: true } } },
        },
      },
    });
    if (!existing) throw new EducationError("NOT_FOUND", "找不到課堂時間");
    await assertNoScheduleOverlap(tx, {
      companyId: input.companyId,
      classId: existing.classId,
      tutorId: existing.courseClass.tutorId,
      tutorName: existing.courseClass.tutor?.name ?? null,
      weekday: input.weekday,
      startTime: input.startTime,
      endTime: input.endTime,
      excludeScheduleId: existing.id,
    });
    const updated = await tx.classSchedule.update({
      where: { id: existing.id },
      data: { weekday: input.weekday, startTime: input.startTime, endTime: input.endTime },
    });
    await tx.auditLog.create({
      data: {
        companyId: input.companyId,
        userId: input.userId,
        action: "EDUCATION_SCHEDULE_UPDATE",
        entity: "ClassSchedule",
        entityId: updated.id,
        details: {
          classId: existing.classId,
          className: existing.courseClass.name,
          from: {
            weekday: existing.weekday,
            startTime: existing.startTime,
            endTime: existing.endTime,
          },
          to: { weekday: input.weekday, startTime: input.startTime, endTime: input.endTime },
        },
        ip: input.ip ?? null,
      },
    });
    return updated;
  });
}

export async function createClassSchedule(input: {
  companyId: string;
  userId: string;
  classId: string;
  weekday: number;
  startTime: string;
  endTime: string;
  ip?: string | null;
}) {
  assertScheduleSlot(input);
  return prisma.$transaction(async (tx) => {
    const cls = await tx.courseClass.findFirst({
      where: { id: input.classId, companyId: input.companyId },
      select: { id: true, name: true, code: true, tutorId: true, tutor: { select: { name: true } } },
    });
    if (!cls) throw new EducationError("NOT_FOUND", "找不到班別");
    await assertNoScheduleOverlap(tx, {
      companyId: input.companyId,
      classId: cls.id,
      tutorId: cls.tutorId,
      tutorName: cls.tutor?.name ?? null,
      weekday: input.weekday,
      startTime: input.startTime,
      endTime: input.endTime,
    });
    const created = await tx.classSchedule.create({
      data: {
        companyId: input.companyId,
        classId: cls.id,
        weekday: input.weekday,
        startTime: input.startTime,
        endTime: input.endTime,
      },
    });
    await tx.auditLog.create({
      data: {
        companyId: input.companyId,
        userId: input.userId,
        action: "EDUCATION_SCHEDULE_CREATE",
        entity: "ClassSchedule",
        entityId: created.id,
        details: {
          classId: cls.id,
          className: cls.name,
          weekday: input.weekday,
          startTime: input.startTime,
          endTime: input.endTime,
        },
        ip: input.ip ?? null,
      },
    });
    return created;
  });
}

export async function deleteClassSchedule(input: {
  companyId: string;
  userId: string;
  scheduleId: string;
  ip?: string | null;
}) {
  return prisma.$transaction(async (tx) => {
    const existing = await tx.classSchedule.findFirst({
      where: { id: input.scheduleId, companyId: input.companyId },
      include: { courseClass: { select: { id: true, name: true } } },
    });
    if (!existing) throw new EducationError("NOT_FOUND", "找不到課堂時間");
    await tx.classSchedule.delete({ where: { id: existing.id } });
    await tx.auditLog.create({
      data: {
        companyId: input.companyId,
        userId: input.userId,
        action: "EDUCATION_SCHEDULE_DELETE",
        entity: "ClassSchedule",
        entityId: existing.id,
        details: {
          classId: existing.classId,
          className: existing.courseClass.name,
          weekday: existing.weekday,
          startTime: existing.startTime,
          endTime: existing.endTime,
        },
        ip: input.ip ?? null,
      },
    });
    return { id: existing.id };
  });
}

// ============================================================
// 課程導師排位（配搭表）：指派導師 + 拖拉排序
// ============================================================

async function nextSortOrder(
  client: Pick<typeof prisma, "course" | "tutor" | "courseClass">,
  model: "course" | "tutor" | "courseClass",
  where: { companyId: string; courseId?: string },
): Promise<number> {
  const delegate = client[model] as unknown as {
    findFirst: (args: unknown) => Promise<{ sortOrder: number } | null>;
  };
  const last = await delegate.findFirst({
    where,
    orderBy: { sortOrder: "desc" },
    select: { sortOrder: true },
  });
  return (last?.sortOrder ?? 0) + 1;
}

function assertOrderIds(ids: string[]) {
  if (ids.length === 0) throw new EducationError("VALIDATION", "排序清單不可為空");
  if (ids.length > 2000) throw new EducationError("VALIDATION", "排序清單過長");
  if (new Set(ids).size !== ids.length) throw new EducationError("VALIDATION", "排序清單有重複項目");
}

export async function assignTutorToClass(input: {
  companyId: string;
  userId: string;
  classId: string;
  tutorId: string | null;
  ip?: string | null;
}) {
  const cls = await prisma.courseClass.findFirst({
    where: { id: input.classId, companyId: input.companyId },
    select: { id: true, code: true, name: true, tutorId: true },
  });
  if (!cls) throw new EducationError("NOT_FOUND", "找不到班別");
  if (input.tutorId) {
    const tutor = await prisma.tutor.findFirst({
      where: { id: input.tutorId, companyId: input.companyId },
      select: { id: true, name: true },
    });
    if (!tutor) throw new EducationError("NOT_FOUND", "找不到導師");
  }
  return prisma.$transaction(async (tx) => {
    const updated = await tx.courseClass.update({
      where: { id: cls.id },
      data: { tutorId: input.tutorId },
      include: { tutor: true, course: true, schedules: true },
    });
    await tx.auditLog.create({
      data: {
        companyId: input.companyId,
        userId: input.userId,
        action: "EDUCATION_CLASS_ASSIGN_TUTOR",
        entity: "CourseClass",
        entityId: cls.id,
        details: {
          code: cls.code,
          name: cls.name,
          fromTutorId: cls.tutorId,
          toTutorId: input.tutorId,
        },
        ip: input.ip ?? null,
      },
    });
    return updated;
  });
}

export async function assignTutorToCourse(input: {
  companyId: string;
  userId: string;
  courseId: string;
  tutorId: string | null;
  ip?: string | null;
}) {
  const course = await prisma.course.findFirst({
    where: { id: input.courseId, companyId: input.companyId },
    select: { id: true, code: true, name: true },
  });
  if (!course) throw new EducationError("NOT_FOUND", "找不到課程");
  if (input.tutorId) {
    const tutor = await prisma.tutor.findFirst({
      where: { id: input.tutorId, companyId: input.companyId },
      select: { id: true },
    });
    if (!tutor) throw new EducationError("NOT_FOUND", "找不到導師");
  }
  return prisma.$transaction(async (tx) => {
    const result = await tx.courseClass.updateMany({
      where: { companyId: input.companyId, courseId: course.id },
      data: { tutorId: input.tutorId },
    });
    await tx.auditLog.create({
      data: {
        companyId: input.companyId,
        userId: input.userId,
        action: "EDUCATION_COURSE_ASSIGN_TUTOR",
        entity: "Course",
        entityId: course.id,
        details: { code: course.code, name: course.name, tutorId: input.tutorId, classes: result.count },
        ip: input.ip ?? null,
      },
    });
    return { courseId: course.id, tutorId: input.tutorId, updatedClasses: result.count };
  });
}

export async function reorderCourses(input: {
  companyId: string;
  userId: string;
  ids: string[];
  ip?: string | null;
}) {
  assertOrderIds(input.ids);
  return prisma.$transaction(async (tx) => {
    const owned = await tx.course.findMany({
      where: { companyId: input.companyId, id: { in: input.ids } },
      select: { id: true },
    });
    if (owned.length !== input.ids.length) {
      throw new EducationError("NOT_FOUND", "排序清單包含不屬於此公司的課程");
    }
    for (let i = 0; i < input.ids.length; i += 1) {
      await tx.course.update({
        where: { id: input.ids[i] },
        data: { sortOrder: i },
      });
    }
    await tx.auditLog.create({
      data: {
        companyId: input.companyId,
        userId: input.userId,
        action: "EDUCATION_COURSE_REORDER",
        entity: "Course",
        entityId: input.ids[0],
        details: { ids: input.ids },
        ip: input.ip ?? null,
      },
    });
    return { ids: input.ids };
  });
}

export async function reorderTutors(input: {
  companyId: string;
  userId: string;
  ids: string[];
  ip?: string | null;
}) {
  assertOrderIds(input.ids);
  return prisma.$transaction(async (tx) => {
    const owned = await tx.tutor.findMany({
      where: { companyId: input.companyId, id: { in: input.ids } },
      select: { id: true },
    });
    if (owned.length !== input.ids.length) {
      throw new EducationError("NOT_FOUND", "排序清單包含不屬於此公司的導師");
    }
    for (let i = 0; i < input.ids.length; i += 1) {
      await tx.tutor.update({
        where: { id: input.ids[i] },
        data: { sortOrder: i },
      });
    }
    await tx.auditLog.create({
      data: {
        companyId: input.companyId,
        userId: input.userId,
        action: "EDUCATION_TUTOR_REORDER",
        entity: "Tutor",
        entityId: input.ids[0],
        details: { ids: input.ids },
        ip: input.ip ?? null,
      },
    });
    return { ids: input.ids };
  });
}

export async function reorderClasses(input: {
  companyId: string;
  userId: string;
  courseId: string;
  ids: string[];
  ip?: string | null;
}) {
  assertOrderIds(input.ids);
  return prisma.$transaction(async (tx) => {
    const course = await tx.course.findFirst({
      where: { id: input.courseId, companyId: input.companyId },
      select: { id: true },
    });
    if (!course) throw new EducationError("NOT_FOUND", "找不到課程");
    const owned = await tx.courseClass.findMany({
      where: { companyId: input.companyId, courseId: course.id, id: { in: input.ids } },
      select: { id: true },
    });
    if (owned.length !== input.ids.length) {
      throw new EducationError("NOT_FOUND", "排序清單包含不屬於此課程的班別");
    }
    for (let i = 0; i < input.ids.length; i += 1) {
      await tx.courseClass.update({
        where: { id: input.ids[i] },
        data: { sortOrder: i },
      });
    }
    await tx.auditLog.create({
      data: {
        companyId: input.companyId,
        userId: input.userId,
        action: "EDUCATION_CLASS_REORDER",
        entity: "CourseClass",
        entityId: input.ids[0],
        details: { courseId: course.id, ids: input.ids },
        ip: input.ip ?? null,
      },
    });
    return { courseId: course.id, ids: input.ids };
  });
}

// ============================================================
// enrollment
// ============================================================

export type EnrollStudentInput = {
  companyId: string;
  userId: string;
  studentId?: string | null;
  studentRef?: string | null;
  courseId?: string | null;
  courseCode?: string | null;
  classId?: string | null;
  classCode?: string | null;
  guardianId?: string | null;
  planType?: EducationPlanType;
  fee?: string | number;
  discountType?: EducationDiscountType;
  discountValue?: string | number;
  lessonsPerPeriod?: number | null;
  termName?: string | null;
  billingDay?: number;
  startDate: string;
  endDate?: string | null;
  ip?: string | null;
};

export async function enrollStudent(input: EnrollStudentInput) {
  const student = input.studentId
    ? await prisma.student.findFirst({ where: { id: input.studentId, companyId: input.companyId } })
    : input.studentRef
      ? await resolveStudent(input.companyId, input.studentRef)
      : null;
  if (!student) throw new EducationError("NOT_FOUND", "找不到學生");
  const course = input.courseId
    ? await prisma.course.findFirst({ where: { id: input.courseId, companyId: input.companyId } })
    : input.courseCode
      ? await prisma.course.findUnique({
          where: { companyId_code: { companyId: input.companyId, code: input.courseCode.toUpperCase() } },
        })
      : null;
  if (!course) throw new EducationError("NOT_FOUND", "找不到課程");
  const courseClass = input.classId
    ? await prisma.courseClass.findFirst({ where: { id: input.classId, companyId: input.companyId } })
    : input.classCode
      ? await prisma.courseClass.findUnique({
          where: { companyId_code: { companyId: input.companyId, code: input.classCode.toUpperCase() } },
        })
      : null;
  if ((input.classId || input.classCode) && !courseClass) {
    throw new EducationError("NOT_FOUND", "找不到班別");
  }
  if (courseClass && courseClass.courseId !== course.id) {
    throw new EducationError("VALIDATION", "班別不屬於所選課程");
  }
  const startDate = parseDate(input.startDate, "startDate");
  const endDate = input.endDate ? parseDate(input.endDate, "endDate") : null;
  if (endDate && endDate < startDate) {
    throw new EducationError("VALIDATION", "報讀結束日期不可早於開始日期");
  }
  const billingDay = input.billingDay ?? 1;
  if (!Number.isInteger(billingDay) || billingDay < 1 || billingDay > 28) {
    throw new EducationError("VALIDATION", "billingDay 必須介乎 1 至 28");
  }
  const planType = input.planType ?? course.planType;
  const usingCourseDefault = planType === course.planType;
  const fee = input.fee !== undefined ? parseAmount(input.fee, "fee") : course.fee;
  const discountType =
    input.discountType ?? (usingCourseDefault ? course.defaultDiscountType : "NONE");
  const discountValue =
    input.discountValue !== undefined
      ? parseAmount(input.discountValue, "discountValue")
      : usingCourseDefault
        ? course.defaultDiscountValue
        : DECIMAL_ZERO;
  const lessonsPerPeriod =
    input.lessonsPerPeriod !== undefined
      ? input.lessonsPerPeriod
      : planType === "PER_LESSON"
        ? (course.lessonsPerTerm ?? null)
        : null;
  const feePlan = computeEducationFee({
    planType,
    fee,
    lessonsPerPeriod,
    discountType,
    discountValue,
  });

  // Billing party: explicit guardian → primary guardian → student party.
  let guardian =
    input.guardianId
      ? await prisma.guardian.findFirst({
          where: { id: input.guardianId, companyId: input.companyId },
        })
      : null;
  if (!guardian) {
    const link = await prisma.studentGuardian.findFirst({
      where: { studentId: student.id, companyId: input.companyId },
      include: { guardian: true },
      orderBy: [{ isPrimary: "desc" }, { createdAt: "asc" }],
    });
    guardian = link?.guardian ?? null;
  }
  let party;
  if (guardian) {
    party = await ensureGuardianParty({
      companyId: input.companyId,
      guardian: {
        id: guardian.id,
        name: guardian.name,
        whatsappPhone: guardian.whatsappPhone,
        phone: guardian.phone,
        email: guardian.email,
        partyId: guardian.partyId,
      },
    });
  } else {
    const externalId = `edu-student:${student.id}`;
    party = await prisma.party.upsert({
      where: { companyId_externalId: { companyId: input.companyId, externalId } },
      update: { name: student.name },
      create: {
        companyId: input.companyId,
        externalId,
        name: student.name,
        type: "customer",
        phone: student.phone,
        email: student.email,
      },
    });
  }

  const enrollmentNo = await nextEnrollmentNo(input.companyId, startDate);
  const enrollment = await prisma.enrollment.create({
    data: {
      companyId: input.companyId,
      enrollmentNo,
      studentId: student.id,
      courseId: course.id,
      classId: courseClass?.id ?? null,
      guardianId: guardian?.id ?? null,
      partyId: party.id,
      planType,
      fee,
      discountType,
      discountValue,
      netFee: new Prisma.Decimal(feePlan.netFee),
      lessonsPerPeriod,
      termName: input.termName?.trim() || course.termName || null,
      billingDay,
      startDate,
      endDate,
    },
    include: { student: true, course: true, courseClass: true, guardian: true, party: true },
  });
  await prisma.auditLog.create({
    data: {
      companyId: input.companyId,
      userId: input.userId,
      action: "EDUCATION_ENROLL",
      entity: "Enrollment",
      entityId: enrollment.id,
      details: {
        enrollmentNo,
        student: student.studentNo,
        course: course.code,
        planType,
        fee: fee.toFixed(2),
        netFee: feePlan.netFee,
        partyId: party.id,
      },
      ip: input.ip ?? null,
    },
  });
  return enrollment;
}

export async function listEnrollments(
  companyId: string,
  options: { status?: string; studentId?: string } = {},
) {
  return prisma.enrollment.findMany({
    where: {
      companyId,
      ...(options.status ? { status: options.status as never } : {}),
      ...(options.studentId ? { studentId: options.studentId } : {}),
    },
    include: { student: true, course: true, courseClass: true, guardian: true, party: true },
    orderBy: { enrollmentNo: "desc" },
  });
}

// ============================================================
// tuition invoices
// ============================================================

const TUITION_INCLUDE = {
  student: true,
  enrollment: { include: { course: true, courseClass: true, party: true, guardian: true } },
  tradeDocument: { include: { lines: true, party: true } },
} as const;

function formatTuitionInvoice(
  row: Prisma.TuitionInvoiceGetPayload<{ include: typeof TUITION_INCLUDE }>,
) {
  const doc = row.tradeDocument;
  const overdueStatus =
    doc?.status === "VOID"
      ? "VOID"
      : doc?.status === "PAID"
        ? "PAID"
        : row.status === "PARTIAL"
          ? "PARTIAL"
          : "ISSUED";
  return {
    id: row.id,
    enrollmentId: row.enrollmentId,
    enrollmentNo: row.enrollment.enrollmentNo,
    studentId: row.studentId,
    studentNo: row.student.studentNo,
    studentName: row.student.name,
    courseName: row.enrollment.course.name,
    className: row.enrollment.courseClass?.name ?? null,
    guardianName: row.enrollment.guardian?.name ?? null,
    partyId: row.enrollment.partyId,
    partyName: row.enrollment.party.name,
    period: row.period,
    issueDate: formatDate(row.issueDate),
    dueDate: formatDate(row.dueDate),
    subtotal: row.subtotal.toFixed(2),
    discount: row.discount.toFixed(2),
    total: row.total.toFixed(2),
    status: overdueStatus,
    tradeDocumentId: row.tradeDocumentId,
    docNo: doc?.docNo ?? null,
    docStatus: doc?.status ?? null,
    pdfPath: doc?.pdfPath ?? null,
    pdfSha256: doc?.pdfSha256 ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

export type GenerateTuitionInvoiceInput = {
  companyId: string;
  userId: string;
  enrollmentId?: string | null;
  enrollmentNo?: string | null;
  period: string;
  issueDate?: string;
  dueDate?: string | null;
  ip?: string | null;
};

export async function generateTuitionInvoice(input: GenerateTuitionInvoiceInput) {
  const period = input.period.trim();
  if (!period) throw new EducationError("VALIDATION", "period 必填");
  const enrollment = input.enrollmentId
    ? await prisma.enrollment.findFirst({
        where: { id: input.enrollmentId, companyId: input.companyId },
        include: { student: true, course: true, courseClass: true, party: true, guardian: true },
      })
    : input.enrollmentNo
      ? await prisma.enrollment.findUnique({
          where: { companyId_enrollmentNo: { companyId: input.companyId, enrollmentNo: input.enrollmentNo } },
          include: { student: true, course: true, courseClass: true, party: true, guardian: true },
        })
      : null;
  if (!enrollment) throw new EducationError("NOT_FOUND", "找不到報讀紀錄");
  if (enrollment.status !== "ACTIVE") {
    throw new EducationError("INVALID_STATUS", `報讀狀態唔係 active（${enrollment.status}）`);
  }
  if (enrollment.planType !== "PER_TERM" && !PERIOD_RE.test(period)) {
    throw new EducationError("VALIDATION", "period 格式應為 YYYY-MM");
  }
  const existing = await prisma.tuitionInvoice.findUnique({
    where: { enrollmentId_period: { enrollmentId: enrollment.id, period } },
    include: TUITION_INCLUDE,
  });
  if (existing) {
    return { created: false, tuitionInvoice: formatTuitionInvoice(existing) };
  }
  const feePlan = computeEducationFee({
    planType: enrollment.planType,
    fee: enrollment.fee,
    lessonsPerPeriod: enrollment.lessonsPerPeriod,
    discountType: enrollment.discountType,
    discountValue: enrollment.discountValue,
  });
  if (new Prisma.Decimal(feePlan.netFee).lte(0)) {
    throw new EducationError("VALIDATION", "學費總額必須大於 0");
  }
  const issueDate = input.issueDate ?? new Date().toISOString().slice(0, 10);
  parseDate(issueDate, "issueDate");
  const dueDate = input.dueDate ?? null;
  if (dueDate) parseDate(dueDate, "dueDate");
  const periodLabel =
    enrollment.planType === "PER_LESSON"
      ? `${period}（${feePlan.quantity} 堂）`
      : enrollment.planType === "PER_TERM"
        ? `${period} 學期`
        : `${period} 月費`;
  const notes = [
    `學費單｜${enrollment.student.name}（${enrollment.student.studentNo}）`,
    `課程：${enrollment.course.name}${enrollment.courseClass ? `（${enrollment.courseClass.name}）` : ""}`,
    `期別：${periodLabel}`,
  ].join("\n");

  try {
    const doc = await createTradeDocument({
      companyId: input.companyId,
      userId: input.userId,
      docType: "INVOICE",
      partyId: enrollment.partyId,
      issueDate,
      dueDate,
      discount: feePlan.discount,
      lines: [
        {
          description: `${enrollment.course.name}${enrollment.courseClass ? ` · ${enrollment.courseClass.name}` : ""} 學費（${periodLabel}）`,
          qty: feePlan.quantity,
          unitPrice: enrollment.fee.toFixed(2),
          amount: feePlan.subtotal,
        },
      ],
      notes,
      revenueAccountCode: enrollment.course.revenueAccountCode,
      sourceSystem: "education",
      sourceId: `tuition:${enrollment.id}:${period}`,
      ip: input.ip ?? null,
    });
    const issued = await issueTradeDocument({
      companyId: input.companyId,
      userId: input.userId,
      documentId: doc.id,
      ip: input.ip ?? null,
    });
    const created = await prisma.tuitionInvoice.create({
      data: {
        companyId: input.companyId,
        enrollmentId: enrollment.id,
        studentId: enrollment.studentId,
        period,
        tradeDocumentId: issued.document.id,
        issueDate: parseDate(issueDate, "issueDate"),
        dueDate: dueDate ? parseDate(dueDate, "dueDate") : null,
        subtotal: new Prisma.Decimal(feePlan.subtotal),
        discount: new Prisma.Decimal(feePlan.discount),
        total: issued.document.total,
        status: "ISSUED",
      },
      include: TUITION_INCLUDE,
    });
    await prisma.auditLog.create({
      data: {
        companyId: input.companyId,
        userId: input.userId,
        action: "EDUCATION_TUITION_INVOICE",
        entity: "TuitionInvoice",
        entityId: created.id,
        details: {
          enrollmentNo: enrollment.enrollmentNo,
          period,
          docNo: issued.document.docNo,
          total: issued.document.total.toFixed(2),
          journalEntryId: issued.journalEntryId,
          journalEntryNo: issued.journalEntryNo,
          pdfSha256: issued.sha256,
        },
        ip: input.ip ?? null,
      },
    });
    return { created: true, tuitionInvoice: formatTuitionInvoice(created) };
  } catch (error) {
    mapTradeError(error);
  }
}

export async function listTuitionInvoices(
  companyId: string,
  options: { period?: string; status?: string; studentId?: string } = {},
) {
  const rows = await prisma.tuitionInvoice.findMany({
    where: {
      companyId,
      ...(options.period ? { period: options.period } : {}),
      ...(options.studentId ? { studentId: options.studentId } : {}),
    },
    include: TUITION_INCLUDE,
    orderBy: [{ period: "desc" }, { createdAt: "desc" }],
  });
  const mapped = rows.map(formatTuitionInvoice);
  return options.status ? mapped.filter((row) => row.status === options.status) : mapped;
}

// ============================================================
// tuition receipts (OCR → match → pending → confirm)
// ============================================================

export type CreateTuitionReceiptInput = {
  companyId: string;
  userId: string;
  invoiceDocNo?: string | null;
  amount: string | number;
  paymentDate?: string | null;
  payerName?: string | null;
  studentName?: string | null;
  bankRef?: string | null;
  rawText?: string | null;
  sourceFilename?: string | null;
  sourceSha256?: string | null;
  extractedJson?: unknown;
  ip?: string | null;
};

type OpenTuitionRow = Prisma.TuitionInvoiceGetPayload<{ include: typeof TUITION_INCLUDE }>;

function normalizeName(value: unknown): string {
  return String(value ?? "")
    .toLowerCase()
    .replace(/[\s.,()\-_/\\'"`·]/g, "");
}

function namesMatch(payer: string, names: Array<string | null | undefined>): boolean {
  const target = normalizeName(payer);
  if (target.length < 2) return false;
  return names.some((name) => {
    const candidate = normalizeName(name);
    if (candidate.length < 2) return false;
    return target === candidate || target.includes(candidate) || candidate.includes(target);
  });
}

async function openTuitionInvoices(companyId: string): Promise<OpenTuitionRow[]> {
  const rows = await prisma.tuitionInvoice.findMany({
    where: {
      companyId,
      status: { in: ["ISSUED", "PARTIAL"] },
      tradeDocument: { status: { in: ["ISSUED", "ACCEPTED"] } },
    },
    include: TUITION_INCLUDE,
    orderBy: { createdAt: "asc" },
  });
  return rows;
}

function scoreTuitionMatch(
  input: { amount: Prisma.Decimal; payerName: string | null; studentName: string | null; rawText: string | null },
  invoice: OpenTuitionRow,
) {
  const reasons: string[] = [];
  let score = 0;
  const amount = input.amount;
  const total = invoice.total;
  const payerNames = [input.payerName, input.studentName].filter(
    (value): value is string => Boolean(value && value.trim()),
  );
  if (
    payerNames.some((payer) =>
      namesMatch(payer, [
        invoice.student.name,
        invoice.enrollment.guardian?.name,
        invoice.enrollment.party.name,
      ]),
    )
  ) {
    score += 0.45;
    reasons.push("name_match");
  }
  if (amount.gt(0)) {
    if (amount.eq(total)) {
      score += 0.45;
      reasons.push("amount_matches_total");
    } else if (amount.lt(total)) {
      score += 0.2;
      reasons.push("amount_partial");
    } else {
      reasons.push("amount_exceeds_total");
    }
  }
  if (input.rawText && invoice.tradeDocument?.docNo) {
    if (input.rawText.toUpperCase().includes(invoice.tradeDocument.docNo.toUpperCase())) {
      score += 0.1;
      reasons.push("raw_text_reference");
    }
  }
  return { invoice, score: Math.min(1, Math.round(score * 100) / 100), reasons };
}

function formatReceipt(
  row: Prisma.TuitionReceiptGetPayload<{
    include: { student: true; guardian: true; tuitionInvoice: { include: typeof TUITION_INCLUDE }; tradeDocument: true };
  }>,
) {
  return {
    id: row.id,
    status: row.status,
    studentId: row.studentId,
    studentName: row.student?.name ?? row.tuitionInvoice?.student.name ?? null,
    guardianName: row.guardian?.name ?? null,
    tuitionInvoiceId: row.tuitionInvoiceId,
    invoiceDocNo: row.invoiceDocNo ?? row.tuitionInvoice?.tradeDocument?.docNo ?? null,
    amount: row.amount.toFixed(2),
    paymentDate: formatDate(row.paymentDate),
    payerName: row.payerName,
    bankRef: row.bankRef,
    matchMethod: row.matchMethod,
    matchConfidence: row.matchConfidence,
    sourceFilename: row.sourceFilename,
    tradeDocumentId: row.tradeDocumentId,
    receiptDocNo: row.tradeDocument?.docNo ?? null,
    journalEntryId: row.tradeDocument?.journalEntryId ?? null,
    pdfPath: row.tradeDocument?.pdfPath ?? null,
    confirmedAt: row.confirmedAt ? row.confirmedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
  };
}

const RECEIPT_INCLUDE = {
  student: true,
  guardian: true,
  tuitionInvoice: { include: TUITION_INCLUDE },
  tradeDocument: true,
} as const;

export async function createTuitionReceipt(input: CreateTuitionReceiptInput) {
  const amount = parseAmount(input.amount, "amount");
  if (input.sourceSha256) {
    const duplicate = await prisma.tuitionReceipt.findFirst({
      where: { companyId: input.companyId, sourceSha256: input.sourceSha256, status: { not: "REJECTED" } },
      include: RECEIPT_INCLUDE,
      orderBy: { createdAt: "desc" },
    });
    if (duplicate) {
      return { duplicate: true, receipt: formatReceipt(duplicate) };
    }
  }
  const paymentDate = input.paymentDate
    ? parseDate(input.paymentDate, "paymentDate")
    : new Date(new Date().toISOString().slice(0, 10) + "T00:00:00.000Z");
  const open = await openTuitionInvoices(input.companyId);
  let matched: OpenTuitionRow | null = null;
  let method = "none";
  let confidence = 0;
  const docNoRef = input.invoiceDocNo?.trim().toUpperCase();
  if (docNoRef) {
    matched =
      open.find((invoice) => (invoice.tradeDocument?.docNo ?? "").toUpperCase() === docNoRef) ?? null;
    if (matched) {
      method = "invoice_number";
      confidence = 1;
    }
  } else {
    const scored = open
      .map((invoice) =>
        scoreTuitionMatch(
          {
            amount,
            payerName: input.payerName ?? null,
            studentName: input.studentName ?? null,
            rawText: input.rawText ?? null,
          },
          invoice,
        ),
      )
      .sort((a, b) => b.score - a.score);
    const best = scored[0];
    const second = scored[1];
    if (best && best.score >= 0.8 && (!second || best.score - second.score >= 0.1)) {
      matched = best.invoice;
      method = best.reasons.includes("name_match") ? "name_amount" : "amount";
      confidence = best.score;
    } else if (best && best.score >= 0.45) {
      method = best.reasons.includes("name_match") ? "name" : "fuzzy";
      confidence = best.score;
    }
  }
  const status =
    matched && (method === "invoice_number" || confidence >= 0.8) ? "PENDING" : "NEEDS_REVIEW";
  const created = await prisma.tuitionReceipt.create({
    data: {
      companyId: input.companyId,
      studentId: matched?.studentId ?? null,
      guardianId: matched?.enrollment.guardianId ?? null,
      tuitionInvoiceId: matched?.id ?? null,
      invoiceDocNo: matched?.tradeDocument?.docNo ?? input.invoiceDocNo ?? null,
      amount,
      paymentDate,
      payerName: input.payerName ?? null,
      bankRef: input.bankRef ?? null,
      sourceFilename: input.sourceFilename ?? null,
      sourceSha256: input.sourceSha256 ?? null,
      extractedJson: (input.extractedJson ?? null) as Prisma.InputJsonValue,
      matchMethod: method,
      matchConfidence: confidence,
      status: status as never,
    },
    include: RECEIPT_INCLUDE,
  });
  await prisma.auditLog.create({
    data: {
      companyId: input.companyId,
      userId: input.userId,
      action: "EDUCATION_TUITION_RECEIPT",
      entity: "TuitionReceipt",
      entityId: created.id,
      details: {
        status,
        matchMethod: method,
        confidence,
        invoiceDocNo: matched?.tradeDocument?.docNo ?? null,
        amount: amount.toFixed(2),
        source: input.sourceFilename ?? null,
      },
      ip: input.ip ?? null,
    },
  });
  return { duplicate: false, receipt: formatReceipt(created) };
}

export async function listTuitionReceipts(
  companyId: string,
  options: { status?: string } = {},
) {
  const rows = await prisma.tuitionReceipt.findMany({
    where: { companyId, ...(options.status ? { status: options.status as never } : {}) },
    include: RECEIPT_INCLUDE,
    orderBy: { createdAt: "desc" },
  });
  return rows.map(formatReceipt);
}

export async function attachTuitionReceiptInvoice(input: {
  companyId: string;
  userId: string;
  receiptId: string;
  invoiceDocNo: string;
  ip?: string | null;
}) {
  const receipt = await prisma.tuitionReceipt.findFirst({
    where: { id: input.receiptId, companyId: input.companyId },
  });
  if (!receipt) throw new EducationError("NOT_FOUND", "找不到收據");
  if (receipt.status === "CONFIRMED" || receipt.status === "REJECTED") {
    throw new EducationError("INVALID_STATUS", "收據已確認或已拒絕");
  }
  const invoice = await prisma.tuitionInvoice.findFirst({
    where: { companyId: input.companyId, tradeDocument: { docNo: input.invoiceDocNo.trim() } },
    include: TUITION_INCLUDE,
  });
  if (!invoice || !invoice.tradeDocument) {
    throw new EducationError("NOT_FOUND", `找不到學費單：${input.invoiceDocNo}`);
  }
  const updated = await prisma.tuitionReceipt.update({
    where: { id: receipt.id },
    data: {
      tuitionInvoiceId: invoice.id,
      invoiceDocNo: invoice.tradeDocument.docNo,
      studentId: invoice.studentId,
      guardianId: invoice.enrollment.guardianId,
      matchMethod: "manual",
      matchConfidence: 1,
      status: "PENDING",
    },
    include: RECEIPT_INCLUDE,
  });
  await prisma.auditLog.create({
    data: {
      companyId: input.companyId,
      userId: input.userId,
      action: "EDUCATION_TUITION_RECEIPT_ATTACH",
      entity: "TuitionReceipt",
      entityId: receipt.id,
      details: { invoiceDocNo: invoice.tradeDocument.docNo },
      ip: input.ip ?? null,
    },
  });
  return formatReceipt(updated);
}

export async function confirmTuitionReceipt(input: {
  companyId: string;
  userId: string;
  receiptId: string;
  bankAccountCode?: "1101" | "1102";
  ip?: string | null;
}) {
  const receipt = await prisma.tuitionReceipt.findFirst({
    where: { id: input.receiptId, companyId: input.companyId },
    include: RECEIPT_INCLUDE,
  });
  if (!receipt) throw new EducationError("NOT_FOUND", "找不到收據");
  if (receipt.status === "REJECTED") {
    throw new EducationError("INVALID_STATUS", "收據已被拒絕");
  }
  if (receipt.status === "CONFIRMED") {
    return { alreadyConfirmed: true, receipt: formatReceipt(receipt) };
  }
  if (!receipt.tuitionInvoice || !receipt.tuitionInvoice.tradeDocument) {
    throw new EducationError("VALIDATION", "收據未配對學費單，請先配對");
  }
  const invoice = receipt.tuitionInvoice;
  const doc = invoice.tradeDocument!;
  if (doc.status === "VOID") {
    throw new EducationError("INVALID_STATUS", "學費單已作廢");
  }
  if (doc.status === "PAID" || invoice.status === "PAID") {
    throw new EducationError("INVALID_STATUS", "學費單已付清");
  }
  if (receipt.amount.lte(0)) {
    throw new EducationError("VALIDATION", "收據金額必須大於 0");
  }
  if (receipt.amount.gt(invoice.total)) {
    throw new EducationError("VALIDATION", "收據金額超過學費單總額");
  }
  const paymentDate = receipt.paymentDate ?? new Date();
  const issueDate = paymentDate.toISOString().slice(0, 10);
  try {
    const receiptDoc = await createTradeDocument({
      companyId: input.companyId,
      userId: input.userId,
      docType: "RECEIPT",
      partyId: doc.partyId,
      issueDate,
      lines: [
        {
          description: `學費收據（沖銷 ${doc.docNo}）`,
          qty: 1,
          unitPrice: receipt.amount.toFixed(2),
          amount: receipt.amount.toFixed(2),
        },
      ],
      notes: `學費收據 ${doc.docNo}${receipt.payerName ? ` · ${receipt.payerName}` : ""}${receipt.bankRef ? ` · ${receipt.bankRef}` : ""}`,
      sourceSystem: "education",
      sourceId: `tuition-receipt:${receipt.id}`,
      ip: input.ip ?? null,
    });
    const issued = await issueTradeDocument({
      companyId: input.companyId,
      userId: input.userId,
      documentId: receiptDoc.id,
      bankAccountCode: input.bankAccountCode ?? "1102",
      applyToDocumentId: doc.id,
      ip: input.ip ?? null,
    });
    const paidInFull = receipt.amount.gte(invoice.total) || issued.document.status === "PAID";
    const updated = await prisma.$transaction(async (tx) => {
      await tx.tuitionInvoice.update({
        where: { id: invoice.id },
        data: { status: paidInFull ? "PAID" : "PARTIAL" },
      });
      const row = await tx.tuitionReceipt.update({
        where: { id: receipt.id },
        data: {
          status: "CONFIRMED",
          tradeDocumentId: issued.document.id,
          confirmedAt: new Date(),
        },
        include: RECEIPT_INCLUDE,
      });
      await tx.auditLog.create({
        data: {
          companyId: input.companyId,
          userId: input.userId,
          action: "EDUCATION_TUITION_RECEIPT_CONFIRM",
          entity: "TuitionReceipt",
          entityId: receipt.id,
          details: {
            invoiceDocNo: doc.docNo,
            receiptDocNo: issued.document.docNo,
            amount: receipt.amount.toFixed(2),
            journalEntryId: issued.journalEntryId,
            journalEntryNo: issued.journalEntryNo,
            pdfSha256: issued.sha256,
          },
          ip: input.ip ?? null,
        },
      });
      return row;
    });
    return {
      alreadyConfirmed: false,
      receipt: formatReceipt(updated),
      journalEntryId: issued.journalEntryId,
      journalEntryNo: issued.journalEntryNo,
    };
  } catch (error) {
    mapTradeError(error);
  }
}

export async function rejectTuitionReceipt(input: {
  companyId: string;
  userId: string;
  receiptId: string;
  reason?: string | null;
  ip?: string | null;
}) {
  const receipt = await prisma.tuitionReceipt.findFirst({
    where: { id: input.receiptId, companyId: input.companyId },
  });
  if (!receipt) throw new EducationError("NOT_FOUND", "找不到收據");
  if (receipt.status === "CONFIRMED") {
    throw new EducationError("INVALID_STATUS", "已確認收據不可拒絕");
  }
  const updated = await prisma.tuitionReceipt.update({
    where: { id: receipt.id },
    data: { status: "REJECTED" },
    include: RECEIPT_INCLUDE,
  });
  await prisma.auditLog.create({
    data: {
      companyId: input.companyId,
      userId: input.userId,
      action: "EDUCATION_TUITION_RECEIPT_REJECT",
      entity: "TuitionReceipt",
      entityId: receipt.id,
      details: { reason: input.reason ?? null },
      ip: input.ip ?? null,
    },
  });
  return formatReceipt(updated);
}

// ============================================================
// classroom: attendance / make-up
// ============================================================

const ATTENDANCE_STATUSES = ["PRESENT", "ABSENT", "LATE", "LEAVE", "MAKEUP"] as const;

export async function recordAttendance(input: {
  companyId: string;
  userId: string;
  enrollmentId?: string | null;
  enrollmentNo?: string | null;
  sessionDate: string;
  status: string;
  remark?: string | null;
  ip?: string | null;
}) {
  const status = input.status.toUpperCase();
  if (!(ATTENDANCE_STATUSES as readonly string[]).includes(status)) {
    throw new EducationError("VALIDATION", "status 必須為 PRESENT/ABSENT/LATE/LEAVE/MAKEUP");
  }
  const enrollment = input.enrollmentId
    ? await prisma.enrollment.findFirst({
        where: { id: input.enrollmentId, companyId: input.companyId },
      })
    : input.enrollmentNo
      ? await prisma.enrollment.findUnique({
          where: { companyId_enrollmentNo: { companyId: input.companyId, enrollmentNo: input.enrollmentNo } },
        })
      : null;
  if (!enrollment) throw new EducationError("NOT_FOUND", "找不到報讀紀錄");
  const sessionDate = parseDate(input.sessionDate, "sessionDate");
  const row = await prisma.attendanceRecord.upsert({
    where: { enrollmentId_sessionDate: { enrollmentId: enrollment.id, sessionDate } },
    update: { status: status as never, remark: input.remark ?? null, recordedBy: input.userId },
    create: {
      companyId: input.companyId,
      classId: enrollment.classId,
      enrollmentId: enrollment.id,
      studentId: enrollment.studentId,
      sessionDate,
      status: status as never,
      remark: input.remark ?? null,
      recordedBy: input.userId,
    },
    include: { student: true, enrollment: true },
  });
  await prisma.auditLog.create({
    data: {
      companyId: input.companyId,
      userId: input.userId,
      action: "EDUCATION_ATTENDANCE_RECORD",
      entity: "AttendanceRecord",
      entityId: row.id,
      details: {
        enrollmentNo: enrollment.enrollmentNo,
        sessionDate: input.sessionDate,
        status,
      },
      ip: input.ip ?? null,
    },
  });
  return row;
}

export async function listAttendance(
  companyId: string,
  options: { enrollmentId?: string; sessionDate?: string; studentId?: string } = {},
) {
  return prisma.attendanceRecord.findMany({
    where: {
      companyId,
      ...(options.enrollmentId ? { enrollmentId: options.enrollmentId } : {}),
      ...(options.studentId ? { studentId: options.studentId } : {}),
      ...(options.sessionDate ? { sessionDate: parseDate(options.sessionDate, "sessionDate") } : {}),
    },
    include: { student: true, enrollment: { include: { course: true, courseClass: true } } },
    orderBy: { sessionDate: "desc" },
  });
}

export async function scheduleMakeup(input: {
  companyId: string;
  userId: string;
  enrollmentId?: string | null;
  enrollmentNo?: string | null;
  originalDate?: string | null;
  makeupDate: string;
  classId?: string | null;
  remark?: string | null;
}) {
  const enrollment = input.enrollmentId
    ? await prisma.enrollment.findFirst({
        where: { id: input.enrollmentId, companyId: input.companyId },
      })
    : input.enrollmentNo
      ? await prisma.enrollment.findUnique({
          where: { companyId_enrollmentNo: { companyId: input.companyId, enrollmentNo: input.enrollmentNo } },
        })
      : null;
  if (!enrollment) throw new EducationError("NOT_FOUND", "找不到報讀紀錄");
  const makeupDate = parseDate(input.makeupDate, "makeupDate");
  const originalDate = input.originalDate ? parseDate(input.originalDate, "originalDate") : null;
  const row = await prisma.makeupLesson.create({
    data: {
      companyId: input.companyId,
      enrollmentId: enrollment.id,
      studentId: enrollment.studentId,
      originalDate,
      makeupDate,
      classId: input.classId ?? enrollment.classId,
      remark: input.remark ?? null,
    },
    include: { student: true, enrollment: true },
  });
  await prisma.auditLog.create({
    data: {
      companyId: input.companyId,
      userId: input.userId,
      action: "EDUCATION_MAKEUP_SCHEDULE",
      entity: "MakeupLesson",
      entityId: row.id,
      details: {
        enrollmentNo: enrollment.enrollmentNo,
        originalDate: input.originalDate ?? null,
        makeupDate: input.makeupDate,
      },
    },
  });
  return row;
}

export async function updateMakeupStatus(input: {
  companyId: string;
  userId: string;
  makeupId: string;
  status: "completed" | "cancelled";
  recordAttendance?: boolean;
}) {
  const makeup = await prisma.makeupLesson.findFirst({
    where: { id: input.makeupId, companyId: input.companyId },
  });
  if (!makeup) throw new EducationError("NOT_FOUND", "找不到補堂紀錄");
  if (makeup.status !== "scheduled") {
    throw new EducationError("INVALID_STATUS", `補堂狀態唔係 scheduled（${makeup.status}）`);
  }
  const updated = await prisma.makeupLesson.update({
    where: { id: makeup.id },
    data: { status: input.status },
  });
  if (input.status === "completed" && input.recordAttendance) {
    await recordAttendance({
      companyId: input.companyId,
      userId: input.userId,
      enrollmentId: makeup.enrollmentId,
      sessionDate: makeup.makeupDate.toISOString().slice(0, 10),
      status: "MAKEUP",
      remark: `補堂（原堂 ${formatDate(makeup.originalDate) ?? "-"}）`,
    });
  }
  await prisma.auditLog.create({
    data: {
      companyId: input.companyId,
      userId: input.userId,
      action: "EDUCATION_MAKEUP_UPDATE",
      entity: "MakeupLesson",
      entityId: makeup.id,
      details: { before: makeup.status, after: input.status },
    },
  });
  return updated;
}

export async function listMakeups(companyId: string, options: { enrollmentId?: string } = {}) {
  return prisma.makeupLesson.findMany({
    where: { companyId, ...(options.enrollmentId ? { enrollmentId: options.enrollmentId } : {}) },
    include: { student: true, enrollment: true },
    orderBy: { makeupDate: "desc" },
  });
}

// ============================================================
// parent statement view (for PDF)
// ============================================================

export async function buildParentStatementView(input: {
  companyId: string;
  partyId: string;
  period: string;
}) {
  const period = input.period;
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(period)) {
    throw new EducationError("VALIDATION", "period 格式應為 YYYY-MM");
  }
  const [y, m] = period.split("-").map(Number);
  const monthStart = new Date(Date.UTC(y, m - 1, 1));
  const monthEndExclusive = new Date(Date.UTC(y, m, 1));
  const party = await prisma.party.findFirst({ where: { id: input.partyId, companyId: input.companyId } });
  if (!party) throw new EducationError("NOT_FOUND", "找不到家長／付款人");
  const [invoices, enrollments, attendance] = await Promise.all([
    prisma.tuitionInvoice.findMany({
      where: {
        companyId: input.companyId,
        enrollment: { partyId: input.partyId },
        OR: [{ period }, { issueDate: { gte: monthStart, lt: monthEndExclusive } }],
      },
      include: TUITION_INCLUDE,
      orderBy: { issueDate: "asc" },
    }),
    prisma.enrollment.findMany({
      where: { companyId: input.companyId, partyId: input.partyId },
      include: { student: true, course: true, courseClass: true },
      orderBy: { enrollmentNo: "asc" },
    }),
    prisma.attendanceRecord.findMany({
      where: {
        companyId: input.companyId,
        sessionDate: { gte: monthStart, lt: monthEndExclusive },
        enrollment: { partyId: input.partyId },
      },
      include: { student: true },
    }),
  ]);
  const studentMap = new Map<
    string,
    {
      studentId: string;
      studentNo: string;
      studentName: string;
      courses: string[];
      present: number;
      absent: number;
      late: number;
      leave: number;
      makeup: number;
    }
  >();
  for (const enrollment of enrollments) {
    const current =
      studentMap.get(enrollment.studentId) ??
      {
        studentId: enrollment.studentId,
        studentNo: enrollment.student.studentNo,
        studentName: enrollment.student.name,
        courses: [],
        present: 0,
        absent: 0,
        late: 0,
        leave: 0,
        makeup: 0,
      };
    if (!current.courses.includes(enrollment.course.name)) current.courses.push(enrollment.course.name);
    studentMap.set(enrollment.studentId, current);
  }
  for (const record of attendance) {
    const current = studentMap.get(record.studentId);
    if (!current) continue;
    if (record.status === "PRESENT") current.present += 1;
    else if (record.status === "ABSENT") current.absent += 1;
    else if (record.status === "LATE") current.late += 1;
    else if (record.status === "LEAVE") current.leave += 1;
    else if (record.status === "MAKEUP") current.makeup += 1;
  }
  const tuitionInvoices = invoices.map((row) => {
    const formatted = formatTuitionInvoice(row);
    return {
      docNo: formatted.docNo ?? "-",
      period: formatted.period,
      studentName: formatted.studentName,
      courseName: formatted.courseName,
      issueDate: formatted.issueDate ?? "-",
      dueDate: formatted.dueDate ?? "-",
      total: formatted.total,
      status: formatted.status,
    };
  });
  return {
    party: { name: party.name, brNumber: party.brNumber, address: party.address, phone: party.phone, email: party.email },
    students: [...studentMap.values()],
    tuitionInvoices,
  };
}

// ============================================================
// timetable data (for PDF)
// ============================================================

export async function buildTimetableData(companyId: string, options: { classId?: string } = {}) {
  const classes = await prisma.courseClass.findMany({
    where: { companyId, ...(options.classId ? { id: options.classId } : {}) },
    include: {
      course: true,
      tutor: true,
      schedules: { orderBy: [{ weekday: "asc" }, { startTime: "asc" }] },
      _count: { select: { enrollments: true } },
    },
    orderBy: { code: "asc" },
  });
  const weekdayLabels = ["日", "一", "二", "三", "四", "五", "六"];
  return classes.map((klass) => ({
    classCode: klass.code,
    className: klass.name,
    courseName: klass.course.name,
    tutorName: klass.tutor?.name ?? null,
    room: klass.room,
    enrolled: klass._count.enrollments,
    schedule: klass.schedules.length
      ? klass.schedules
          .map((s) => `星期${weekdayLabels[s.weekday] ?? s.weekday} ${s.startTime}-${s.endTime}`)
          .join("；")
      : "未設定時間表",
    startDate: formatDate(klass.startDate) ?? "-",
    endDate: formatDate(klass.endDate) ?? "-",
  }));
}

// ============================================================
// parties (for parent statement / trade document UI)
// ============================================================

export async function listParties(companyId: string) {
  return prisma.party.findMany({
    where: { companyId },
    select: { id: true, name: true, phone: true, email: true, externalId: true },
    orderBy: { name: "asc" },
  });
}

// ============================================================
// PDF: parent statement / timetable
// ============================================================

function sha256Hex(buffer: Buffer): string {
  return createHash("sha256").update(buffer).digest("hex");
}

function generatedAtStamp(): string {
  return new Date().toISOString().replace("T", " ").slice(0, 19) + " UTC";
}

/** 家長月結對帳單 PDF（buildParentStatementView → renderParentStatementHtml → PDF） */
export async function generateParentStatementPdf(input: {
  companyId: string;
  partyId: string;
  period: string;
}) {
  const view = await buildParentStatementView(input);
  const company = await prisma.company.findUniqueOrThrow({
    where: { id: input.companyId },
    select: { name: true, code: true },
  });
  const html = renderParentStatementHtml({
    period: input.period,
    party: view.party,
    company,
    students: view.students,
    tuitionInvoices: view.tuitionInvoices,
    generatedAt: generatedAtStamp(),
  });
  const buffer = await renderHtmlToPdf(html);
  const safeName =
    view.party.name.replace(/[^\p{L}\p{N}_-]+/gu, "_").slice(0, 40) || "parent";
  return {
    filename: `${company.code}-parent-statement-${input.period}-${safeName}.pdf`,
    buffer,
    sha256: sha256Hex(buffer),
    sizeBytes: buffer.length,
  };
}

/** 班別時間表 PDF（buildTimetableData → renderTimetableHtml → PDF） */
export async function generateTimetablePdf(input: {
  companyId: string;
  classId?: string | null;
  title?: string | null;
}) {
  const entries = await buildTimetableData(
    input.companyId,
    input.classId ? { classId: input.classId } : {},
  );
  const company = await prisma.company.findUniqueOrThrow({
    where: { id: input.companyId },
    select: { name: true, code: true },
  });
  const title = input.title?.trim() || `${company.name} 班別時間表`;
  const html = renderTimetableHtml({
    title,
    company,
    entries,
    generatedAt: generatedAtStamp(),
  });
  const buffer = await renderHtmlToPdf(html);
  return {
    filename: `${company.code}-timetable.pdf`,
    buffer,
    sha256: sha256Hex(buffer),
    sizeBytes: buffer.length,
  };
}
