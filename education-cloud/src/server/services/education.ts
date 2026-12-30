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
  voidTradeDocument,
  TradeDocumentError,
} from "@/server/services/trade-documents";
import { getStripe } from "@/server/stripe";

export type EducationErrorCode =
  | "VALIDATION"
  | "NOT_FOUND"
  | "CONFLICT"
  | "INVALID_STATUS"
  | "FORBIDDEN";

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
    if (error.code === "FORBIDDEN") throw new EducationError("FORBIDDEN", error.message);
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

export const STUDENT_STATUSES = ["active", "inactive", "graduated"] as const;
export const ACTIVE_INACTIVE_STATUSES = ["active", "inactive"] as const;

function assertStatus(
  value: string | null | undefined,
  allowed: readonly string[],
  field: string,
): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (!allowed.includes(value)) {
    throw new EducationError("VALIDATION", `${field} 只可以係：${allowed.join(" / ")}`);
  }
  return value;
}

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
  status?: string | null;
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
  const status = assertStatus(input.status ?? undefined, STUDENT_STATUSES, "status") ?? "active";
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
        status,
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
        include: { guardian: true },
        orderBy: [{ isPrimary: "desc" }, { createdAt: "asc" }],
      },
    },
    orderBy: { studentNo: "asc" },
  });
}

export type UpdateStudentInput = {
  companyId: string;
  userId: string;
  id: string;
  name?: string;
  nameEn?: string | null;
  dateOfBirth?: string | null;
  school?: string | null;
  phone?: string | null;
  email?: string | null;
  notes?: string | null;
  status?: string;
  ip?: string | null;
};

export async function updateStudent(input: UpdateStudentInput) {
  const existing = await prisma.student.findFirst({
    where: { id: input.id, companyId: input.companyId },
  });
  if (!existing) throw new EducationError("NOT_FOUND", "找不到學生");
  const data: Prisma.StudentUpdateInput = {};
  if (input.name !== undefined) {
    const name = input.name.trim();
    if (!name) throw new EducationError("VALIDATION", "學生姓名必填");
    data.name = name;
  }
  if (input.nameEn !== undefined) data.nameEn = input.nameEn?.trim() || null;
  if (input.dateOfBirth !== undefined) {
    data.dateOfBirth = input.dateOfBirth ? parseDate(input.dateOfBirth, "dateOfBirth") : null;
  }
  if (input.school !== undefined) data.school = input.school?.trim() || null;
  if (input.phone !== undefined) data.phone = input.phone?.trim() || null;
  if (input.email !== undefined) data.email = input.email?.trim() || null;
  if (input.notes !== undefined) data.notes = input.notes ?? null;
  if (input.status !== undefined) {
    data.status = assertStatus(input.status, STUDENT_STATUSES, "status");
  }
  const updated = await prisma.$transaction(async (tx) => {
    const row = await tx.student.update({ where: { id: existing.id }, data });
    await tx.auditLog.create({
      data: {
        companyId: input.companyId,
        userId: input.userId,
        action: "EDUCATION_STUDENT_UPDATE",
        entity: "Student",
        entityId: row.id,
        details: {
          studentNo: row.studentNo,
          from: {
            name: existing.name,
            nameEn: existing.nameEn,
            dateOfBirth: formatDate(existing.dateOfBirth),
            status: existing.status,
          },
          to: {
            name: row.name,
            nameEn: row.nameEn,
            dateOfBirth: formatDate(row.dateOfBirth),
            status: row.status,
          },
        },
        ip: input.ip ?? null,
      },
    });
    return row;
  });
  return updated;
}

export async function deleteStudent(input: {
  companyId: string;
  userId: string;
  id: string;
  ip?: string | null;
}) {
  const existing = await prisma.student.findFirst({
    where: { id: input.id, companyId: input.companyId },
    include: { _count: { select: { enrollments: true } } },
  });
  if (!existing) throw new EducationError("NOT_FOUND", "找不到學生");
  if (existing._count.enrollments > 0) {
    throw new EducationError(
      "CONFLICT",
      `唔可以刪除：仲有 ${existing._count.enrollments} 條報讀紀錄，請先刪除報讀紀錄或將學生狀態設為 inactive`,
    );
  }
  await prisma.$transaction(async (tx) => {
    await tx.student.delete({ where: { id: existing.id } });
    await tx.auditLog.create({
      data: {
        companyId: input.companyId,
        userId: input.userId,
        action: "EDUCATION_STUDENT_DELETE",
        entity: "Student",
        entityId: existing.id,
        details: { studentNo: existing.studentNo, name: existing.name },
        ip: input.ip ?? null,
      },
    });
  });
  return { id: existing.id };
}

// ---------- guardians ----------

export async function listGuardians(companyId: string) {
  return prisma.guardian.findMany({
    where: { companyId },
    include: {
      students: {
        include: { student: { select: { id: true, studentNo: true, name: true } } },
      },
    },
    orderBy: [{ name: "asc" }, { createdAt: "asc" }],
  });
}

export type CreateGuardianInput = {
  companyId: string;
  userId: string;
  name: string;
  phone?: string | null;
  whatsappPhone?: string | null;
  email?: string | null;
  relationship?: string | null;
  notes?: string | null;
  studentId?: string | null;
  isPrimary?: boolean;
  ip?: string | null;
};

export async function createGuardian(input: CreateGuardianInput) {
  const name = input.name.trim();
  if (!name) throw new EducationError("VALIDATION", "家長姓名必填");
  const whatsapp = input.whatsappPhone?.trim() || input.phone?.trim() || null;
  const guardian = await prisma.$transaction(async (tx) => {
    if (input.studentId) {
      const student = await tx.student.findFirst({
        where: { id: input.studentId, companyId: input.companyId },
        select: { id: true },
      });
      if (!student) throw new EducationError("NOT_FOUND", "找不到學生");
    }
    const created = await tx.guardian.create({
      data: {
        companyId: input.companyId,
        name,
        phone: input.phone?.trim() || null,
        whatsappPhone: whatsapp,
        email: input.email?.trim() || null,
        relationship: input.relationship?.trim() || null,
        notes: input.notes?.trim() || null,
      },
    });
    const externalId = `edu-guardian:${created.id}`;
    const party = await tx.party.upsert({
      where: { companyId_externalId: { companyId: input.companyId, externalId } },
      update: { name: created.name, ...(whatsapp ? { phone: whatsapp } : {}) },
      create: {
        companyId: input.companyId,
        externalId,
        name: created.name,
        type: "customer",
        phone: whatsapp,
        email: created.email,
      },
    });
    const withParty = await tx.guardian.update({
      where: { id: created.id },
      data: { partyId: party.id },
    });
    if (input.studentId) {
      if (input.isPrimary) {
        await tx.studentGuardian.updateMany({
          where: { studentId: input.studentId, companyId: input.companyId },
          data: { isPrimary: false },
        });
      }
      await tx.studentGuardian.create({
        data: {
          companyId: input.companyId,
          studentId: input.studentId,
          guardianId: created.id,
          relationship: created.relationship,
          isPrimary: input.isPrimary === true,
        },
      });
    }
    await tx.auditLog.create({
      data: {
        companyId: input.companyId,
        userId: input.userId,
        action: "EDUCATION_GUARDIAN_CREATE",
        entity: "Guardian",
        entityId: created.id,
        details: { name, studentId: input.studentId ?? null, isPrimary: input.isPrimary === true },
        ip: input.ip ?? null,
      },
    });
    return withParty;
  });
  return guardian;
}

export async function updateGuardian(input: {
  companyId: string;
  userId: string;
  id: string;
  name?: string;
  phone?: string | null;
  whatsappPhone?: string | null;
  email?: string | null;
  relationship?: string | null;
  notes?: string | null;
  ip?: string | null;
}) {
  const existing = await prisma.guardian.findFirst({
    where: { id: input.id, companyId: input.companyId },
  });
  if (!existing) throw new EducationError("NOT_FOUND", "找不到家長");
  const data: Prisma.GuardianUpdateInput = {};
  if (input.name !== undefined) {
    const name = input.name.trim();
    if (!name) throw new EducationError("VALIDATION", "家長姓名必填");
    data.name = name;
  }
  if (input.phone !== undefined) data.phone = input.phone?.trim() || null;
  if (input.whatsappPhone !== undefined) data.whatsappPhone = input.whatsappPhone?.trim() || null;
  if (input.email !== undefined) data.email = input.email?.trim() || null;
  if (input.relationship !== undefined) data.relationship = input.relationship?.trim() || null;
  if (input.notes !== undefined) data.notes = input.notes?.trim() || null;
  return prisma.$transaction(async (tx) => {
    const updated = await tx.guardian.update({ where: { id: existing.id }, data });
    if (existing.partyId) {
      const phone = updated.whatsappPhone ?? updated.phone;
      await tx.party.update({
        where: { id: existing.partyId },
        data: {
          name: updated.name,
          ...(phone !== null ? { phone } : {}),
          ...(updated.email !== null ? { email: updated.email } : {}),
        },
      });
    }
    await tx.auditLog.create({
      data: {
        companyId: input.companyId,
        userId: input.userId,
        action: "EDUCATION_GUARDIAN_UPDATE",
        entity: "Guardian",
        entityId: updated.id,
        details: {
          from: { name: existing.name, phone: existing.phone, whatsappPhone: existing.whatsappPhone },
          to: { name: updated.name, phone: updated.phone, whatsappPhone: updated.whatsappPhone },
        },
        ip: input.ip ?? null,
      },
    });
    return updated;
  });
}

export async function linkGuardianToStudent(input: {
  companyId: string;
  userId: string;
  studentId: string;
  guardianId: string;
  relationship?: string | null;
  isPrimary?: boolean;
  ip?: string | null;
}) {
  const [student, guardian] = await Promise.all([
    prisma.student.findFirst({ where: { id: input.studentId, companyId: input.companyId }, select: { id: true } }),
    prisma.guardian.findFirst({ where: { id: input.guardianId, companyId: input.companyId } }),
  ]);
  if (!student) throw new EducationError("NOT_FOUND", "找不到學生");
  if (!guardian) throw new EducationError("NOT_FOUND", "找不到家長");
  const existing = await prisma.studentGuardian.findUnique({
    where: { studentId_guardianId: { studentId: student.id, guardianId: guardian.id } },
  });
  if (existing) throw new EducationError("CONFLICT", "呢位家長已經連結咗呢位學生");
  return prisma.$transaction(async (tx) => {
    if (input.isPrimary) {
      await tx.studentGuardian.updateMany({
        where: { studentId: student.id, companyId: input.companyId },
        data: { isPrimary: false },
      });
    }
    const link = await tx.studentGuardian.create({
      data: {
        companyId: input.companyId,
        studentId: student.id,
        guardianId: guardian.id,
        relationship: input.relationship?.trim() || guardian.relationship || null,
        isPrimary: input.isPrimary === true,
      },
      include: { guardian: true },
    });
    await tx.auditLog.create({
      data: {
        companyId: input.companyId,
        userId: input.userId,
        action: "EDUCATION_GUARDIAN_LINK",
        entity: "StudentGuardian",
        entityId: link.id,
        details: { studentId: student.id, guardianId: guardian.id, isPrimary: link.isPrimary },
        ip: input.ip ?? null,
      },
    });
    return link;
  });
}

export async function unlinkGuardianFromStudent(input: {
  companyId: string;
  userId: string;
  studentId: string;
  guardianId: string;
  ip?: string | null;
}) {
  const link = await prisma.studentGuardian.findUnique({
    where: { studentId_guardianId: { studentId: input.studentId, guardianId: input.guardianId } },
    include: { guardian: { select: { name: true } }, student: { select: { name: true } } },
  });
  if (!link || link.companyId !== input.companyId) {
    throw new EducationError("NOT_FOUND", "找不到家長連結");
  }
  await prisma.$transaction(async (tx) => {
    await tx.studentGuardian.delete({ where: { id: link.id } });
    await tx.auditLog.create({
      data: {
        companyId: input.companyId,
        userId: input.userId,
        action: "EDUCATION_GUARDIAN_UNLINK",
        entity: "StudentGuardian",
        entityId: link.id,
        details: { studentId: link.studentId, guardianId: link.guardianId, guardian: link.guardian.name },
        ip: input.ip ?? null,
      },
    });
  });
  return { id: link.id };
}

export async function setPrimaryGuardian(input: {
  companyId: string;
  userId: string;
  studentId: string;
  guardianId: string;
  ip?: string | null;
}) {
  const link = await prisma.studentGuardian.findUnique({
    where: { studentId_guardianId: { studentId: input.studentId, guardianId: input.guardianId } },
  });
  if (!link || link.companyId !== input.companyId) {
    throw new EducationError("NOT_FOUND", "找不到家長連結");
  }
  await prisma.$transaction(async (tx) => {
    await tx.studentGuardian.updateMany({
      where: { studentId: input.studentId, companyId: input.companyId },
      data: { isPrimary: false },
    });
    await tx.studentGuardian.update({ where: { id: link.id }, data: { isPrimary: true } });
    await tx.auditLog.create({
      data: {
        companyId: input.companyId,
        userId: input.userId,
        action: "EDUCATION_GUARDIAN_SET_PRIMARY",
        entity: "StudentGuardian",
        entityId: link.id,
        details: { studentId: input.studentId, guardianId: input.guardianId },
        ip: input.ip ?? null,
      },
    });
  });
  return { id: link.id, isPrimary: true };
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

export async function updateTutor(input: {
  companyId: string;
  userId: string;
  id: string;
  name?: string;
  phone?: string | null;
  email?: string | null;
  speciality?: string | null;
  status?: string;
  ip?: string | null;
}) {
  const existing = await prisma.tutor.findFirst({
    where: { id: input.id, companyId: input.companyId },
  });
  if (!existing) throw new EducationError("NOT_FOUND", "找不到導師");
  const data: Prisma.TutorUpdateInput = {};
  if (input.name !== undefined) {
    const name = input.name.trim();
    if (!name) throw new EducationError("VALIDATION", "導師姓名必填");
    data.name = name;
  }
  if (input.phone !== undefined) data.phone = input.phone?.trim() || null;
  if (input.email !== undefined) data.email = input.email?.trim() || null;
  if (input.speciality !== undefined) data.speciality = input.speciality?.trim() || null;
  if (input.status !== undefined) {
    data.status = assertStatus(input.status, ACTIVE_INACTIVE_STATUSES, "status");
  }
  return prisma.$transaction(async (tx) => {
    const updated = await tx.tutor.update({ where: { id: existing.id }, data });
    await tx.auditLog.create({
      data: {
        companyId: input.companyId,
        userId: input.userId,
        action: "EDUCATION_TUTOR_UPDATE",
        entity: "Tutor",
        entityId: updated.id,
        details: {
          tutorNo: updated.tutorNo,
          from: { name: existing.name, speciality: existing.speciality, status: existing.status },
          to: { name: updated.name, speciality: updated.speciality, status: updated.status },
        },
        ip: input.ip ?? null,
      },
    });
    return updated;
  });
}

export async function deleteTutor(input: {
  companyId: string;
  userId: string;
  id: string;
  ip?: string | null;
}) {
  const existing = await prisma.tutor.findFirst({
    where: { id: input.id, companyId: input.companyId },
    include: { _count: { select: { classes: true } } },
  });
  if (!existing) throw new EducationError("NOT_FOUND", "找不到導師");
  if (existing._count.classes > 0) {
    throw new EducationError(
      "CONFLICT",
      `唔可以刪除：仲有 ${existing._count.classes} 個班別指派咗俾呢位導師，請先改派導師`,
    );
  }
  await prisma.$transaction(async (tx) => {
    await tx.tutor.delete({ where: { id: existing.id } });
    await tx.auditLog.create({
      data: {
        companyId: input.companyId,
        userId: input.userId,
        action: "EDUCATION_TUTOR_DELETE",
        entity: "Tutor",
        entityId: existing.id,
        details: { tutorNo: existing.tutorNo, name: existing.name },
        ip: input.ip ?? null,
      },
    });
  });
  return { id: existing.id };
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

export type UpdateCourseInput = {
  companyId: string;
  userId: string;
  id: string;
  name?: string;
  code?: string | null;
  description?: string | null;
  subject?: string | null;
  planType?: EducationPlanType;
  fee?: string | number;
  lessonsPerTerm?: number | null;
  termName?: string | null;
  discountType?: EducationDiscountType;
  discountValue?: string | number;
  revenueAccountCode?: string | null;
  status?: string;
  ip?: string | null;
};

export async function updateCourse(input: UpdateCourseInput) {
  const existing = await prisma.course.findFirst({
    where: { id: input.id, companyId: input.companyId },
  });
  if (!existing) throw new EducationError("NOT_FOUND", "找不到課程");
  const data: Prisma.CourseUpdateInput = {};
  if (input.name !== undefined) {
    const name = input.name.trim();
    if (!name) throw new EducationError("VALIDATION", "課程名稱必填");
    data.name = name;
  }
  if (input.code !== undefined) {
    const code = input.code?.trim().toUpperCase();
    if (code && code !== existing.code) {
      const clash = await prisma.course.findUnique({
        where: { companyId_code: { companyId: input.companyId, code } },
      });
      if (clash) throw new EducationError("CONFLICT", `課程編號已存在：${code}`);
      data.code = code;
    }
  }
  if (input.description !== undefined) data.description = input.description?.trim() || null;
  if (input.subject !== undefined) data.subject = input.subject?.trim() || null;
  if (input.planType !== undefined) {
    if (!["PER_LESSON", "MONTHLY", "PER_TERM"].includes(input.planType)) {
      throw new EducationError("VALIDATION", `不支援收費計劃：${input.planType}`);
    }
    data.planType = input.planType;
  }
  if (input.fee !== undefined) data.fee = parseAmount(input.fee, "fee");
  if (input.lessonsPerTerm !== undefined) {
    data.lessonsPerTerm = assertPositiveInt(input.lessonsPerTerm, "lessonsPerTerm");
  }
  if (input.termName !== undefined) data.termName = input.termName?.trim() || null;
  if (input.discountType !== undefined) {
    if (!["NONE", "PERCENT", "FIXED"].includes(input.discountType)) {
      throw new EducationError("VALIDATION", `不支援折扣類型：${input.discountType}`);
    }
    data.defaultDiscountType = input.discountType;
  }
  const discountType = input.discountType ?? existing.defaultDiscountType;
  if (input.discountValue !== undefined) {
    const discountValue = parseAmount(input.discountValue, "discountValue");
    if (discountType === "PERCENT" && (discountValue.lt(1) || discountValue.gt(100))) {
      throw new EducationError("VALIDATION", "百分比折扣必須介乎 1 至 100");
    }
    data.defaultDiscountValue = discountValue;
  } else if (discountType === "PERCENT") {
    const v = existing.defaultDiscountValue;
    if (v.lt(1) || v.gt(100)) {
      throw new EducationError("VALIDATION", "百分比折扣必須介乎 1 至 100");
    }
  }
  if (input.revenueAccountCode !== undefined) {
    const account = input.revenueAccountCode?.trim() || "4101";
    if (!/^\d{4}$/.test(account)) {
      throw new EducationError("VALIDATION", "revenueAccountCode 必須為 4 位數字");
    }
    data.revenueAccountCode = account;
  }
  if (input.status !== undefined) {
    data.status = assertStatus(input.status, ACTIVE_INACTIVE_STATUSES, "status");
  }
  return prisma.$transaction(async (tx) => {
    const updated = await tx.course.update({
      where: { id: existing.id },
      data,
      include: { _count: { select: { classes: true, enrollments: true } } },
    });
    await tx.auditLog.create({
      data: {
        companyId: input.companyId,
        userId: input.userId,
        action: "EDUCATION_COURSE_UPDATE",
        entity: "Course",
        entityId: updated.id,
        details: {
          code: updated.code,
          from: {
            name: existing.name,
            description: existing.description,
            status: existing.status,
            fee: existing.fee.toFixed(2),
          },
          to: {
            name: updated.name,
            description: updated.description,
            status: updated.status,
            fee: updated.fee.toFixed(2),
          },
        },
        ip: input.ip ?? null,
      },
    });
    return updated;
  });
}

export async function deleteCourse(input: {
  companyId: string;
  userId: string;
  id: string;
  ip?: string | null;
}) {
  const existing = await prisma.course.findFirst({
    where: { id: input.id, companyId: input.companyId },
    include: { _count: { select: { classes: true, enrollments: true } } },
  });
  if (!existing) throw new EducationError("NOT_FOUND", "找不到課程");
  if (existing._count.classes > 0 || existing._count.enrollments > 0) {
    throw new EducationError(
      "CONFLICT",
      `唔可以刪除：仲有 ${existing._count.classes} 個班別同 ${existing._count.enrollments} 條報讀紀錄，請先清走`,
    );
  }
  await prisma.$transaction(async (tx) => {
    await tx.course.delete({ where: { id: existing.id } });
    await tx.auditLog.create({
      data: {
        companyId: input.companyId,
        userId: input.userId,
        action: "EDUCATION_COURSE_DELETE",
        entity: "Course",
        entityId: existing.id,
        details: { code: existing.code, name: existing.name },
        ip: input.ip ?? null,
      },
    });
  });
  return { id: existing.id };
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

export async function updateCourseClass(input: {
  companyId: string;
  userId: string;
  id: string;
  code?: string | null;
  name?: string;
  tutorId?: string | null;
  room?: string | null;
  capacity?: number | null;
  startDate?: string | null;
  endDate?: string | null;
  status?: string;
  ip?: string | null;
}) {
  const existing = await prisma.courseClass.findFirst({
    where: { id: input.id, companyId: input.companyId },
  });
  if (!existing) throw new EducationError("NOT_FOUND", "找不到班別");
  const data: Prisma.CourseClassUpdateInput = {};
  if (input.code !== undefined) {
    const code = input.code?.trim().toUpperCase();
    if (code && code !== existing.code) {
      const clash = await prisma.courseClass.findUnique({
        where: { companyId_code: { companyId: input.companyId, code } },
      });
      if (clash) throw new EducationError("CONFLICT", `班別編號已存在：${code}`);
      data.code = code;
    }
  }
  if (input.name !== undefined) {
    const name = input.name.trim();
    if (!name) throw new EducationError("VALIDATION", "班別名稱必填");
    data.name = name;
  }
  if (input.tutorId !== undefined) {
    if (input.tutorId) {
      const tutor = await prisma.tutor.findFirst({
        where: { id: input.tutorId, companyId: input.companyId },
        select: { id: true },
      });
      if (!tutor) throw new EducationError("NOT_FOUND", "找不到導師");
    }
    data.tutor = input.tutorId ? { connect: { id: input.tutorId } } : { disconnect: true };
  }
  if (input.room !== undefined) data.room = input.room?.trim() || null;
  if (input.capacity !== undefined) data.capacity = assertPositiveInt(input.capacity, "capacity");
  let startDate = existing.startDate;
  let endDate = existing.endDate;
  if (input.startDate !== undefined) {
    startDate = input.startDate ? parseDate(input.startDate, "startDate") : null;
    data.startDate = startDate;
  }
  if (input.endDate !== undefined) {
    endDate = input.endDate ? parseDate(input.endDate, "endDate") : null;
    data.endDate = endDate;
  }
  if (startDate && endDate && endDate < startDate) {
    throw new EducationError("VALIDATION", "班別結束日期不可早於開始日期");
  }
  if (input.status !== undefined) {
    data.status = assertStatus(input.status, ACTIVE_INACTIVE_STATUSES, "status");
  }
  return prisma.$transaction(async (tx) => {
    const updated = await tx.courseClass.update({
      where: { id: existing.id },
      data,
      include: {
        course: true,
        tutor: true,
        schedules: { orderBy: [{ weekday: "asc" }, { startTime: "asc" }] },
        _count: { select: { enrollments: true } },
      },
    });
    await tx.auditLog.create({
      data: {
        companyId: input.companyId,
        userId: input.userId,
        action: "EDUCATION_CLASS_UPDATE",
        entity: "CourseClass",
        entityId: updated.id,
        details: {
          code: updated.code,
          from: {
            name: existing.name,
            tutorId: existing.tutorId,
            room: existing.room,
            capacity: existing.capacity,
            status: existing.status,
          },
          to: {
            name: updated.name,
            tutorId: updated.tutorId,
            room: updated.room,
            capacity: updated.capacity,
            status: updated.status,
          },
        },
        ip: input.ip ?? null,
      },
    });
    return updated;
  });
}

export async function deleteCourseClass(input: {
  companyId: string;
  userId: string;
  id: string;
  ip?: string | null;
}) {
  const existing = await prisma.courseClass.findFirst({
    where: { id: input.id, companyId: input.companyId },
    include: { _count: { select: { enrollments: true } } },
  });
  if (!existing) throw new EducationError("NOT_FOUND", "找不到班別");
  if (existing._count.enrollments > 0) {
    throw new EducationError(
      "CONFLICT",
      `唔可以刪除：仲有 ${existing._count.enrollments} 條報讀紀錄，請先改班別或刪除報讀紀錄`,
    );
  }
  await prisma.$transaction(async (tx) => {
    await tx.courseClass.delete({ where: { id: existing.id } });
    await tx.auditLog.create({
      data: {
        companyId: input.companyId,
        userId: input.userId,
        action: "EDUCATION_CLASS_DELETE",
        entity: "CourseClass",
        entityId: existing.id,
        details: { code: existing.code, name: existing.name },
        ip: input.ip ?? null,
      },
    });
  });
  return { id: existing.id };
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
// 月曆單日堂：循環堂例外（ScheduleException）＋ 單日落堂（ExtraSession）
//  - 每個日期嘅堂獨立：拖日／改時間／刪除只影響嗰一日
//  - 衝突檢查以「嗰日實際出現嘅堂」為準（循環堂、例外堂、單日落堂）
// ============================================================

const DATE_KEY_RE = /^\d{4}-\d{2}-\d{2}$/;

const calendarClassSelect = {
  id: true,
  name: true,
  status: true,
  startDate: true,
  endDate: true,
  tutorId: true,
  tutor: { select: { name: true } },
} satisfies Prisma.CourseClassSelect;

function parseDateKey(value: string, field: string): Date {
  if (!DATE_KEY_RE.test(value)) {
    throw new EducationError("VALIDATION", `${field} 格式應為 YYYY-MM-DD`);
  }
  const date = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
    throw new EducationError("VALIDATION", `${field} 不是有效日期`);
  }
  return date;
}

function dateKeyOf(value: Date): string {
  return value.toISOString().slice(0, 10);
}

function assertSlotTimes(startTime: string, endTime: string): void {
  if (!TIME_RE.test(startTime) || !TIME_RE.test(endTime)) {
    throw new EducationError("VALIDATION", "時間格式必須為 HH:MM");
  }
  if (endTime <= startTime) {
    throw new EducationError("VALIDATION", "結束時間必須遲過開始時間");
  }
}

function isClassActiveOnDate(
  cls: { status: string | null; startDate: Date | null; endDate: Date | null },
  dateKey: string,
): boolean {
  if (cls.status != null && cls.status.toLowerCase() !== "active") return false;
  if (cls.startDate && dateKey < dateKeyOf(cls.startDate)) return false;
  if (cls.endDate && dateKey > dateKeyOf(cls.endDate)) return false;
  return true;
}

type DayOccupant = {
  key: string;
  classId: string;
  className: string;
  tutorId: string | null;
  tutorName: string | null;
  startTime: string;
  endTime: string;
};

/** 嗰日實際會出現嘅所有堂（用嚟做衝突檢查） */
async function collectDayOccupants(
  tx: Prisma.TransactionClient,
  companyId: string,
  date: Date,
): Promise<DayOccupant[]> {
  const dateKey = dateKeyOf(date);
  const weekday = date.getUTCDay();
  const [schedules, exceptions, extras] = await Promise.all([
    tx.classSchedule.findMany({
      where: { companyId, weekday },
      include: { courseClass: { select: calendarClassSelect } },
    }),
    tx.scheduleException.findMany({
      where: { companyId, OR: [{ originalDate: date }, { newDate: date }] },
      include: {
        schedule: { include: { courseClass: { select: calendarClassSelect } } },
      },
    }),
    tx.extraSession.findMany({
      where: { companyId, date },
      include: { class: { select: calendarClassSelect } },
    }),
  ]);

  const occupants: DayOccupant[] = [];
  const exceptionBySchedule = new Map<string, (typeof exceptions)[number]>();
  for (const ex of exceptions) {
    if (dateKeyOf(ex.originalDate) === dateKey) {
      exceptionBySchedule.set(ex.scheduleId, ex);
    }
  }

  // 循環堂（扣走有例外嘅原定日子）
  for (const s of schedules) {
    const cls = s.courseClass;
    if (!isClassActiveOnDate(cls, dateKey)) continue;
    const ex = exceptionBySchedule.get(s.id);
    if (ex) {
      if (ex.newDate == null) continue; // 嗰日取消
      if (dateKeyOf(ex.newDate) !== dateKey) continue; // 搬走咗
      occupants.push({
        key: `exception:${ex.id}`,
        classId: cls.id,
        className: cls.name,
        tutorId: cls.tutorId,
        tutorName: cls.tutor?.name ?? null,
        startTime: ex.newStartTime ?? s.startTime,
        endTime: ex.newEndTime ?? s.endTime,
      });
    } else {
      occupants.push({
        key: `schedule:${s.id}:${dateKey}`,
        classId: cls.id,
        className: cls.name,
        tutorId: cls.tutorId,
        tutorName: cls.tutor?.name ?? null,
        startTime: s.startTime,
        endTime: s.endTime,
      });
    }
  }

  // 由其他日子搬入嚟嘅例外
  for (const ex of exceptions) {
    if (ex.newDate == null) continue;
    if (dateKeyOf(ex.newDate) !== dateKey) continue;
    if (dateKeyOf(ex.originalDate) === dateKey) continue; // 上面已計
    const s = ex.schedule;
    const cls = s.courseClass;
    occupants.push({
      key: `exception:${ex.id}`,
      classId: cls.id,
      className: cls.name,
      tutorId: cls.tutorId,
      tutorName: cls.tutor?.name ?? null,
      startTime: ex.newStartTime ?? s.startTime,
      endTime: ex.newEndTime ?? s.endTime,
    });
  }

  // 單日落堂
  for (const extra of extras) {
    const cls = extra.class;
    if (!isClassActiveOnDate(cls, dateKey)) continue;
    occupants.push({
      key: `extra:${extra.id}`,
      classId: cls.id,
      className: cls.name,
      tutorId: cls.tutorId,
      tutorName: cls.tutor?.name ?? null,
      startTime: extra.startTime,
      endTime: extra.endTime,
    });
  }
  return occupants;
}

/** 檢查某日某一節有冇同班別／同導師撞時間 */
async function assertDaySlotFree(
  tx: Prisma.TransactionClient,
  args: {
    companyId: string;
    classId: string;
    tutorId: string | null;
    tutorName: string | null;
    date: Date;
    startTime: string;
    endTime: string;
    excludeKeys?: string[];
  },
): Promise<void> {
  const occupants = await collectDayOccupants(tx, args.companyId, args.date);
  const exclude = new Set(args.excludeKeys ?? []);
  const hits = occupants.filter(
    (o) => !exclude.has(o.key) && o.startTime < args.endTime && o.endTime > args.startTime,
  );
  const messages: string[] = [];
  const dateKey = dateKeyOf(args.date);
  const sameClass = hits.find((o) => o.classId === args.classId);
  if (sameClass) {
    messages.push(
      `班別「${sameClass.className}」${dateKey} ${sameClass.startTime}–${sameClass.endTime} 已經有堂`,
    );
  }
  if (args.tutorId) {
    const tutorHit = hits.find((o) => o.classId !== args.classId && o.tutorId === args.tutorId);
    if (tutorHit) {
      messages.push(
        `導師 ${args.tutorName ?? ""} ${dateKey} ${tutorHit.startTime}–${tutorHit.endTime} 已經有堂（${tutorHit.className}）`,
      );
    }
  }
  if (messages.length > 0) {
    throw new EducationError("CONFLICT", `時間撞咗：${messages.join("；")}`);
  }
}

export async function listScheduleExceptions(companyId: string) {
  return prisma.scheduleException.findMany({
    where: { companyId },
    orderBy: [{ originalDate: "asc" }, { createdAt: "asc" }],
  });
}

export async function listExtraSessions(companyId: string) {
  return prisma.extraSession.findMany({
    where: { companyId },
    orderBy: [{ date: "asc" }, { startTime: "asc" }],
  });
}

/**
 * 建立／更新循環堂喺 originalDate 嘅例外：
 *  - newDate = null → 取消嗰日（newDate=null 存入 DB）
 *  - newDate = 另一日 → 只搬嗰日
 *  - newDate = originalDate + 改時間 → 只改嗰日時間
 *  - newDate = originalDate + 原本時間 → 還原（刪走例外）
 */
export async function upsertScheduleException(input: {
  companyId: string;
  userId: string;
  scheduleId: string;
  originalDate: string;
  newDate: string | null;
  newStartTime?: string | null;
  newEndTime?: string | null;
  note?: string | null;
  ip?: string | null;
}) {
  const origDate = parseDateKey(input.originalDate, "originalDate");
  const newDate = input.newDate ? parseDateKey(input.newDate, "newDate") : null;
  return prisma.$transaction(async (tx) => {
    const schedule = await tx.classSchedule.findFirst({
      where: { id: input.scheduleId, companyId: input.companyId },
      include: { courseClass: { select: calendarClassSelect } },
    });
    if (!schedule) throw new EducationError("NOT_FOUND", "找不到課堂時間");
    if (schedule.weekday !== origDate.getUTCDay()) {
      throw new EducationError(
        "VALIDATION",
        `${input.originalDate} 唔係呢個班嘅上堂日（${WEEKDAY_TEXT[schedule.weekday]}）`,
      );
    }
    const cls = schedule.courseClass;
    const tutorName = cls.tutor?.name ?? null;
    const existing = await tx.scheduleException.findUnique({
      where: { scheduleId_originalDate: { scheduleId: schedule.id, originalDate: origDate } },
    });

    let finalStart: string | null = null;
    let finalEnd: string | null = null;
    let finalDateKey: string | null = null;
    if (newDate) {
      finalDateKey = dateKeyOf(newDate);
      const effStart = input.newStartTime ?? schedule.startTime;
      const effEnd = input.newEndTime ?? schedule.endTime;
      assertSlotTimes(effStart, effEnd);
      if (effStart === schedule.startTime && effEnd === schedule.endTime) {
        finalStart = null;
        finalEnd = null;
      } else {
        finalStart = effStart;
        finalEnd = effEnd;
      }
    }

    const note = input.note?.trim() || null;

    // 還原成原本循環堂：同一日 + 原本時間 + 冇備註 → 刪走例外
    if (newDate !== null && finalDateKey === input.originalDate) {
      if (finalStart === null && finalEnd === null && !note) {
        if (existing) {
          await tx.scheduleException.delete({ where: { id: existing.id } });
          await tx.auditLog.create({
            data: {
              companyId: input.companyId,
              userId: input.userId,
              action: "EDUCATION_SCHEDULE_EXCEPTION_DELETE",
              entity: "ScheduleException",
              entityId: existing.id,
              details: {
                classId: cls.id,
                className: cls.name,
                scheduleId: schedule.id,
                originalDate: input.originalDate,
                reason: "restore",
              },
              ip: input.ip ?? null,
            },
          });
        }
        return { exception: null, removed: Boolean(existing) };
      }
      // 同日但改時間：唔使同自己嘅循環堂撞，排除自己
    }

    if (newDate && finalDateKey) {
      const excludeKeys: string[] = [];
      if (existing) excludeKeys.push(`exception:${existing.id}`);
      // 只喺同一日改時間先排除自己嗰節循環堂；搬去另一日就要同嗰日嘅循環堂檢查衝突
      if (finalDateKey === input.originalDate) {
        excludeKeys.push(`schedule:${schedule.id}:${finalDateKey}`);
      }
      await assertDaySlotFree(tx, {
        companyId: input.companyId,
        classId: cls.id,
        tutorId: cls.tutorId,
        tutorName,
        date: newDate,
        startTime: finalStart ?? schedule.startTime,
        endTime: finalEnd ?? schedule.endTime,
        excludeKeys,
      });
    }

    const data = {
      newDate,
      newStartTime: finalStart,
      newEndTime: finalEnd,
      note,
    };
    const saved = existing
      ? await tx.scheduleException.update({ where: { id: existing.id }, data })
      : await tx.scheduleException.create({
          data: {
            companyId: input.companyId,
            scheduleId: schedule.id,
            originalDate: origDate,
            ...data,
          },
        });
    await tx.auditLog.create({
      data: {
        companyId: input.companyId,
        userId: input.userId,
        action: "EDUCATION_SCHEDULE_EXCEPTION_UPSERT",
        entity: "ScheduleException",
        entityId: saved.id,
        details: {
          classId: cls.id,
          className: cls.name,
          scheduleId: schedule.id,
          originalDate: input.originalDate,
          newDate: finalDateKey,
          startTime: newDate ? (finalStart ?? schedule.startTime) : null,
          endTime: newDate ? (finalEnd ?? schedule.endTime) : null,
          cancelled: newDate === null,
        },
        ip: input.ip ?? null,
      },
    });
    return { exception: saved, removed: false };
  });
}

/** 更新已存在嘅例外（搬日子／改時間／取消） */
export async function updateScheduleException(input: {
  companyId: string;
  userId: string;
  id: string;
  newDate: string | null;
  newStartTime?: string | null;
  newEndTime?: string | null;
  note?: string | null;
  ip?: string | null;
}) {
  const newDate = input.newDate ? parseDateKey(input.newDate, "newDate") : null;
  return prisma.$transaction(async (tx) => {
    const existing = await tx.scheduleException.findFirst({
      where: { id: input.id, companyId: input.companyId },
      include: {
        schedule: { include: { courseClass: { select: calendarClassSelect } } },
      },
    });
    if (!existing) throw new EducationError("NOT_FOUND", "找不到呢節例外課堂");
    const schedule = existing.schedule;
    const cls = schedule.courseClass;
    const origKey = dateKeyOf(existing.originalDate);
    const tutorName = cls.tutor?.name ?? null;
    const noteValue =
      input.note !== undefined ? input.note?.trim() || null : existing.note;

    if (newDate === null) {
      await tx.scheduleException.update({
        where: { id: existing.id },
        data: { newDate: null, newStartTime: null, newEndTime: null, note: noteValue },
      });
      await tx.auditLog.create({
        data: {
          companyId: input.companyId,
          userId: input.userId,
          action: "EDUCATION_SCHEDULE_EXCEPTION_UPDATE",
          entity: "ScheduleException",
          entityId: existing.id,
          details: {
            classId: cls.id,
            className: cls.name,
            originalDate: origKey,
            newDate: null,
            cancelled: true,
          },
          ip: input.ip ?? null,
        },
      });
      return { exception: null, removed: false };
    }

    const newKey = dateKeyOf(newDate);
    const effStart = input.newStartTime ?? schedule.startTime;
    const effEnd = input.newEndTime ?? schedule.endTime;
    assertSlotTimes(effStart, effEnd);
    const sameTimes = effStart === schedule.startTime && effEnd === schedule.endTime;

    // 搬返原本日子 + 原本時間 + 冇備註 → 還原循環堂
    if (newKey === origKey && sameTimes && !noteValue) {
      await tx.scheduleException.delete({ where: { id: existing.id } });
      await tx.auditLog.create({
        data: {
          companyId: input.companyId,
          userId: input.userId,
          action: "EDUCATION_SCHEDULE_EXCEPTION_DELETE",
          entity: "ScheduleException",
          entityId: existing.id,
          details: {
            classId: cls.id,
            className: cls.name,
            originalDate: origKey,
            reason: "restore",
          },
          ip: input.ip ?? null,
        },
      });
      return { exception: null, removed: true };
    }

    const excludeKeys = [`exception:${existing.id}`];
    // 搬返原本日子就要排除原本嗰日嘅循環堂（會被呢個例外取代）；搬去其他日子就要檢查衝突
    if (newKey === origKey) excludeKeys.push(`schedule:${schedule.id}:${newKey}`);
    await assertDaySlotFree(tx, {
      companyId: input.companyId,
      classId: cls.id,
      tutorId: cls.tutorId,
      tutorName,
      date: newDate,
      startTime: effStart,
      endTime: effEnd,
      excludeKeys,
    });

    const updated = await tx.scheduleException.update({
      where: { id: existing.id },
      data: {
        newDate,
        newStartTime: sameTimes ? null : effStart,
        newEndTime: sameTimes ? null : effEnd,
        note: noteValue,
      },
    });
    await tx.auditLog.create({
      data: {
        companyId: input.companyId,
        userId: input.userId,
        action: "EDUCATION_SCHEDULE_EXCEPTION_UPDATE",
        entity: "ScheduleException",
        entityId: existing.id,
        details: {
          classId: cls.id,
          className: cls.name,
          scheduleId: schedule.id,
          originalDate: origKey,
          newDate: newKey,
          startTime: effStart,
          endTime: effEnd,
        },
        ip: input.ip ?? null,
      },
    });
    return { exception: updated, removed: false };
  });
}

/**
 * 刪除一節例外堂：
 *  - 搬咗去另一日 → 只取消嗰日（newDate=null，原本嗰日繼續取消）
 *  - 只改過時間 → 刪走例外，還原原本循環堂
 */
export async function removeScheduleException(input: {
  companyId: string;
  userId: string;
  id: string;
  ip?: string | null;
}) {
  return prisma.$transaction(async (tx) => {
    const existing = await tx.scheduleException.findFirst({
      where: { id: input.id, companyId: input.companyId },
      include: {
        schedule: { include: { courseClass: { select: { id: true, name: true } } } },
      },
    });
    if (!existing) throw new EducationError("NOT_FOUND", "找不到呢節例外課堂");
    const origKey = dateKeyOf(existing.originalDate);
    const newKey = existing.newDate ? dateKeyOf(existing.newDate) : null;
    const cls = existing.schedule.courseClass;

    if (newKey !== null && newKey !== origKey) {
      await tx.scheduleException.update({
        where: { id: existing.id },
        data: { newDate: null, newStartTime: null, newEndTime: null },
      });
      await tx.auditLog.create({
        data: {
          companyId: input.companyId,
          userId: input.userId,
          action: "EDUCATION_SCHEDULE_EXCEPTION_UPDATE",
          entity: "ScheduleException",
          entityId: existing.id,
          details: {
            classId: cls.id,
            className: cls.name,
            originalDate: origKey,
            newDate: null,
            cancelled: true,
          },
          ip: input.ip ?? null,
        },
      });
      return { id: existing.id, cancelled: true };
    }

    await tx.scheduleException.delete({ where: { id: existing.id } });
    await tx.auditLog.create({
      data: {
        companyId: input.companyId,
        userId: input.userId,
        action: "EDUCATION_SCHEDULE_EXCEPTION_DELETE",
        entity: "ScheduleException",
        entityId: existing.id,
        details: {
          classId: cls.id,
          className: cls.name,
          originalDate: origKey,
          reason: "delete_exception",
        },
        ip: input.ip ?? null,
      },
    });
    return { id: existing.id, cancelled: false };
  });
}

/** 單日落堂：新增（複製貼上／撳空白位新增） */
export async function createExtraSession(input: {
  companyId: string;
  userId: string;
  classId: string;
  date: string;
  startTime: string;
  endTime: string;
  note?: string | null;
  ip?: string | null;
}) {
  const date = parseDateKey(input.date, "date");
  assertSlotTimes(input.startTime, input.endTime);
  return prisma.$transaction(async (tx) => {
    const cls = await tx.courseClass.findFirst({
      where: { id: input.classId, companyId: input.companyId },
      select: calendarClassSelect,
    });
    if (!cls) throw new EducationError("NOT_FOUND", "找不到班別");
    await assertDaySlotFree(tx, {
      companyId: input.companyId,
      classId: cls.id,
      tutorId: cls.tutorId,
      tutorName: cls.tutor?.name ?? null,
      date,
      startTime: input.startTime,
      endTime: input.endTime,
    });
    const created = await tx.extraSession.create({
      data: {
        companyId: input.companyId,
        classId: cls.id,
        date,
        startTime: input.startTime,
        endTime: input.endTime,
        note: input.note ?? null,
      },
    });
    await tx.auditLog.create({
      data: {
        companyId: input.companyId,
        userId: input.userId,
        action: "EDUCATION_EXTRA_SESSION_CREATE",
        entity: "ExtraSession",
        entityId: created.id,
        details: {
          classId: cls.id,
          className: cls.name,
          date: input.date,
          startTime: input.startTime,
          endTime: input.endTime,
        },
        ip: input.ip ?? null,
      },
    });
    return created;
  });
}

export async function updateExtraSession(input: {
  companyId: string;
  userId: string;
  id: string;
  date: string;
  startTime: string;
  endTime: string;
  note?: string | null;
  ip?: string | null;
}) {
  const date = parseDateKey(input.date, "date");
  assertSlotTimes(input.startTime, input.endTime);
  return prisma.$transaction(async (tx) => {
    const existing = await tx.extraSession.findFirst({
      where: { id: input.id, companyId: input.companyId },
      include: { class: { select: calendarClassSelect } },
    });
    if (!existing) throw new EducationError("NOT_FOUND", "找不到呢節單日落堂");
    const cls = existing.class;
    await assertDaySlotFree(tx, {
      companyId: input.companyId,
      classId: cls.id,
      tutorId: cls.tutorId,
      tutorName: cls.tutor?.name ?? null,
      date,
      startTime: input.startTime,
      endTime: input.endTime,
      excludeKeys: [`extra:${existing.id}`],
    });
    const updated = await tx.extraSession.update({
      where: { id: existing.id },
      data: {
        date,
        startTime: input.startTime,
        endTime: input.endTime,
        ...(input.note !== undefined ? { note: input.note?.trim() || null } : {}),
      },
    });
    await tx.auditLog.create({
      data: {
        companyId: input.companyId,
        userId: input.userId,
        action: "EDUCATION_EXTRA_SESSION_UPDATE",
        entity: "ExtraSession",
        entityId: existing.id,
        details: {
          classId: cls.id,
          className: cls.name,
          from: {
            date: dateKeyOf(existing.date),
            startTime: existing.startTime,
            endTime: existing.endTime,
          },
          to: { date: input.date, startTime: input.startTime, endTime: input.endTime },
        },
        ip: input.ip ?? null,
      },
    });
    return updated;
  });
}

export async function deleteExtraSession(input: {
  companyId: string;
  userId: string;
  id: string;
  ip?: string | null;
}) {
  return prisma.$transaction(async (tx) => {
    const existing = await tx.extraSession.findFirst({
      where: { id: input.id, companyId: input.companyId },
      include: { class: { select: { id: true, name: true } } },
    });
    if (!existing) throw new EducationError("NOT_FOUND", "找不到呢節單日落堂");
    await tx.extraSession.delete({ where: { id: existing.id } });
    await tx.auditLog.create({
      data: {
        companyId: input.companyId,
        userId: input.userId,
        action: "EDUCATION_EXTRA_SESSION_DELETE",
        entity: "ExtraSession",
        entityId: existing.id,
        details: {
          classId: existing.class.id,
          className: existing.class.name,
          date: dateKeyOf(existing.date),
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

const ENROLLMENT_STATUSES = ["ACTIVE", "PAUSED", "COMPLETED", "CANCELLED"] as const;

export async function updateEnrollment(input: {
  companyId: string;
  userId: string;
  id: string;
  fee?: string | number;
  discountType?: EducationDiscountType;
  discountValue?: string | number;
  lessonsPerPeriod?: number | null;
  termName?: string | null;
  billingDay?: number;
  startDate?: string;
  endDate?: string | null;
  classId?: string | null;
  guardianId?: string | null;
  status?: string;
  ip?: string | null;
}) {
  const existing = await prisma.enrollment.findFirst({
    where: { id: input.id, companyId: input.companyId },
  });
  if (!existing) throw new EducationError("NOT_FOUND", "找不到報讀紀錄");

  const data: Prisma.EnrollmentUpdateInput = {};

  if (input.status !== undefined) {
    if (!(ENROLLMENT_STATUSES as readonly string[]).includes(input.status)) {
      throw new EducationError("VALIDATION", `狀態只可以係：${ENROLLMENT_STATUSES.join(" / ")}`);
    }
    data.status = input.status as never;
  }

  if (input.classId !== undefined) {
    if (input.classId) {
      const cls = await prisma.courseClass.findFirst({
        where: { id: input.classId, companyId: input.companyId },
      });
      if (!cls) throw new EducationError("NOT_FOUND", "找不到班別");
      if (cls.courseId !== existing.courseId) {
        throw new EducationError("VALIDATION", "班別不屬於所選課程");
      }
      data.courseClass = { connect: { id: cls.id } };
    } else {
      data.courseClass = { disconnect: true };
    }
  }

  if (input.guardianId !== undefined) {
    if (input.guardianId) {
      const guardian = await prisma.guardian.findFirst({
        where: { id: input.guardianId, companyId: input.companyId },
      });
      if (!guardian) throw new EducationError("NOT_FOUND", "找不到家長");
      const party = await ensureGuardianParty({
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
      data.guardian = { connect: { id: guardian.id } };
      data.party = { connect: { id: party.id } };
    } else {
      data.guardian = { disconnect: true };
    }
  }

  const fee = input.fee !== undefined ? parseAmount(input.fee, "fee") : existing.fee;
  const discountType = input.discountType ?? existing.discountType;
  if (!["NONE", "PERCENT", "FIXED"].includes(discountType)) {
    throw new EducationError("VALIDATION", `不支援折扣類型：${discountType}`);
  }
  const discountValue =
    input.discountValue !== undefined
      ? parseAmount(input.discountValue, "discountValue")
      : existing.discountValue;
  const lessonsPerPeriod =
    input.lessonsPerPeriod !== undefined
      ? assertPositiveInt(input.lessonsPerPeriod, "lessonsPerPeriod")
      : existing.lessonsPerPeriod;
  const feePlan = computeEducationFee({
    planType: existing.planType,
    fee,
    lessonsPerPeriod,
    discountType,
    discountValue,
  });
  if (input.fee !== undefined) data.fee = fee;
  if (input.discountType !== undefined) data.discountType = discountType;
  if (input.discountValue !== undefined) data.discountValue = discountValue;
  if (input.lessonsPerPeriod !== undefined) data.lessonsPerPeriod = lessonsPerPeriod;
  if (input.fee !== undefined || input.discountType !== undefined || input.discountValue !== undefined || input.lessonsPerPeriod !== undefined) {
    data.netFee = new Prisma.Decimal(feePlan.netFee);
  }
  if (input.termName !== undefined) data.termName = input.termName?.trim() || null;
  if (input.billingDay !== undefined) {
    if (!Number.isInteger(input.billingDay) || input.billingDay < 1 || input.billingDay > 28) {
      throw new EducationError("VALIDATION", "billingDay 必須介乎 1 至 28");
    }
    data.billingDay = input.billingDay;
  }
  let startDate = existing.startDate;
  let endDate = existing.endDate;
  if (input.startDate !== undefined) {
    startDate = parseDate(input.startDate, "startDate");
    data.startDate = startDate;
  }
  if (input.endDate !== undefined) {
    endDate = input.endDate ? parseDate(input.endDate, "endDate") : null;
    data.endDate = endDate;
  }
  if (endDate && endDate < startDate) {
    throw new EducationError("VALIDATION", "報讀結束日期不可早於開始日期");
  }

  return prisma.$transaction(async (tx) => {
    const updated = await tx.enrollment.update({
      where: { id: existing.id },
      data,
      include: { student: true, course: true, courseClass: true, guardian: true, party: true },
    });
    await tx.auditLog.create({
      data: {
        companyId: input.companyId,
        userId: input.userId,
        action: "EDUCATION_ENROLLMENT_UPDATE",
        entity: "Enrollment",
        entityId: updated.id,
        details: {
          enrollmentNo: updated.enrollmentNo,
          from: {
            status: existing.status,
            fee: existing.fee.toFixed(2),
            discountType: existing.discountType,
            discountValue: existing.discountValue.toFixed(2),
            netFee: existing.netFee.toFixed(2),
            billingDay: existing.billingDay,
            classId: existing.classId,
            guardianId: existing.guardianId,
          },
          to: {
            status: updated.status,
            fee: updated.fee.toFixed(2),
            discountType: updated.discountType,
            discountValue: updated.discountValue.toFixed(2),
            netFee: updated.netFee.toFixed(2),
            billingDay: updated.billingDay,
            classId: updated.classId,
            guardianId: updated.guardianId,
          },
        },
        ip: input.ip ?? null,
      },
    });
    return updated;
  });
}

export async function deleteEnrollment(input: {
  companyId: string;
  userId: string;
  id: string;
  ip?: string | null;
}) {
  const existing = await prisma.enrollment.findFirst({
    where: { id: input.id, companyId: input.companyId },
    include: {
      _count: { select: { tuitionInvoices: true, attendance: true, makeups: true } },
    },
  });
  if (!existing) throw new EducationError("NOT_FOUND", "找不到報讀紀錄");
  const { tuitionInvoices, attendance, makeups } = existing._count;
  if (tuitionInvoices > 0 || attendance > 0 || makeups > 0) {
    throw new EducationError(
      "CONFLICT",
      `唔可以刪除：仲有 ${tuitionInvoices} 張學費單、${attendance} 條點名同 ${makeups} 條補堂紀錄；可以改狀態做「已取消」`,
    );
  }
  await prisma.$transaction(async (tx) => {
    await tx.enrollment.delete({ where: { id: existing.id } });
    await tx.auditLog.create({
      data: {
        companyId: input.companyId,
        userId: input.userId,
        action: "EDUCATION_ENROLLMENT_DELETE",
        entity: "Enrollment",
        entityId: existing.id,
        details: {
          enrollmentNo: existing.enrollmentNo,
          studentId: existing.studentId,
          courseId: existing.courseId,
        },
        ip: input.ip ?? null,
      },
    });
  });
  return { id: existing.id };
}

// ============================================================
// tuition invoices
// ============================================================

const TUITION_INCLUDE = {
  student: true,
  enrollment: { include: { course: true, courseClass: true, party: true, guardian: true } },
  tradeDocument: { include: { lines: true, party: true } },
  receipts: { where: { status: "CONFIRMED" }, select: { amount: true } },
} as const;

function formatTuitionInvoice(
  row: Prisma.TuitionInvoiceGetPayload<{ include: typeof TUITION_INCLUDE }>,
) {
  const doc = row.tradeDocument;
  const paidAmount = row.receipts.reduce((sum, r) => sum.plus(r.amount), DECIMAL_ZERO);
  const remainingAmount = row.total.minus(paidAmount);
  const overdueStatus =
    row.status === "VOID" || doc?.status === "VOID"
      ? "VOID"
      : paidAmount.gt(0) && paidAmount.gte(row.total)
        ? "PAID"
        : paidAmount.gt(0)
          ? "PARTIAL"
          : row.status === "PAID"
            ? "PAID"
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
    paidAmount: paidAmount.toFixed(2),
    remainingAmount: (remainingAmount.gt(0) ? remainingAmount : DECIMAL_ZERO).toFixed(2),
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
  // 已作廢（VOID）嘅舊單唔會阻礙重新產生；只有「非 VOID」嘅同學費單才視為已存在
  const existing = await prisma.tuitionInvoice.findFirst({
    where: { enrollmentId: enrollment.id, period, status: { not: "VOID" } },
    include: TUITION_INCLUDE,
    orderBy: { createdAt: "desc" },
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
  sourceMimeType?: string | null;
  sourceContent?: Uint8Array | Buffer | null;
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

type ReceiptRow = Prisma.TuitionReceiptGetPayload<{
  include: { student: true; guardian: true; tuitionInvoice: { include: typeof TUITION_INCLUDE }; tradeDocument: true };
}>;

function formatReceipt(row: ReceiptRow) {
  const hasSourceFile = row.sourceContent != null;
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
    sourceSha256: row.sourceSha256,
    sourceMimeType: row.sourceMimeType ?? null,
    hasSourceFile,
    extractedJson: row.extractedJson ?? null,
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
  const status = amount.lte(0)
    ? "NEEDS_REVIEW"
    : matched && (method === "invoice_number" || confidence >= 0.8)
      ? "PENDING"
      : "NEEDS_REVIEW";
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
      sourceMimeType: input.sourceMimeType ?? null,
      sourceContent: input.sourceContent ? new Uint8Array(input.sourceContent) : null,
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
        sourceSha256: input.sourceSha256 ?? null,
        hasSourceFile: Boolean(input.sourceContent),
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

/** 讀取收據原圖／原檔 bytes（租戶隔離） */
export async function getTuitionReceiptFile(input: { companyId: string; receiptId: string }) {
  const row = await prisma.tuitionReceipt.findFirst({
    where: { id: input.receiptId, companyId: input.companyId },
    select: {
      id: true,
      companyId: true,
      sourceFilename: true,
      sourceMimeType: true,
      sourceContent: true,
    },
  });
  if (!row) throw new EducationError("NOT_FOUND", "找不到收據");
  if (!row.sourceContent) throw new EducationError("NOT_FOUND", "呢張收據冇上載原檔");
  return {
    id: row.id,
    filename: row.sourceFilename ?? `${row.id}.bin`,
    mimeType: row.sourceMimeType ?? "application/octet-stream",
    content: Buffer.from(row.sourceContent),
  };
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
  if (invoice.status === "VOID" || invoice.tradeDocument.status === "VOID") {
    throw new EducationError("INVALID_STATUS", "學費單已作廢，不可配對收據");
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
  // 累計已收（其他已確認收據）→ 計算尚欠餘額；唔可以超額收款
  const confirmedAgg = await prisma.tuitionReceipt.aggregate({
    where: {
      companyId: input.companyId,
      tuitionInvoiceId: invoice.id,
      status: "CONFIRMED",
      id: { not: receipt.id },
    },
    _sum: { amount: true },
  });
  const alreadyPaid = confirmedAgg._sum.amount ?? DECIMAL_ZERO;
  const remaining = invoice.total.minus(alreadyPaid);
  if (remaining.lte(0)) {
    throw new EducationError("INVALID_STATUS", "學費單已收足，不可再確認收據");
  }
  if (receipt.amount.gt(remaining)) {
    throw new EducationError(
      "VALIDATION",
      `收據金額超過學費單尚欠餘額（尚欠 $${remaining.toFixed(2)}）`,
    );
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
    // 累計已收 >= 總額 → PAID；否則 PARTIAL
    const paidInFull = alreadyPaid.plus(receipt.amount).gte(invoice.total);
    const updated = await prisma.$transaction(async (tx) => {
      await tx.tuitionInvoice.update({
        where: { id: invoice.id },
        data: { status: paidInFull ? "PAID" : "PARTIAL" },
      });
      // 分期累計到足額時，issueTradeDocument 只比較單張收據金額，唔會自動轉 PAID；呢度補上
      if (paidInFull) {
        await tx.tradeDocument.updateMany({
          where: { id: doc.id, status: { not: "VOID" } },
          data: { status: "PAID" },
        });
      }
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
            invoiceStatus: paidInFull ? "PAID" : "PARTIAL",
            alreadyPaid: alreadyPaid.toFixed(2),
            remainingAfter: invoice.total.minus(alreadyPaid).minus(receipt.amount).toFixed(2),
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
// finance: void invoice / refund receipt / payment link
// ============================================================

/** 由已確認收據累計金額重新計算學費單狀態（ISSUED / PARTIAL / PAID） */
async function computeInvoiceStatusFromReceipts(
  companyId: string,
  invoiceId: string,
  total: Prisma.Decimal,
  excludeReceiptId?: string,
) {
  const agg = await prisma.tuitionReceipt.aggregate({
    where: {
      companyId,
      tuitionInvoiceId: invoiceId,
      status: "CONFIRMED",
      ...(excludeReceiptId ? { id: { not: excludeReceiptId } } : {}),
    },
    _sum: { amount: true },
  });
  const paid = agg._sum.amount ?? DECIMAL_ZERO;
  const status: "ISSUED" | "PARTIAL" | "PAID" =
    paid.lte(0) ? "ISSUED" : paid.gte(total) ? "PAID" : "PARTIAL";
  return { paid, status };
}

/**
 * 作廢學費單：
 *  - 只限冇「已確認入帳」收據嘅學費單（有就先退款／沖銷收據）
 *  - 一併作廢連結 TradeDocument（voidTradeDocument → voidEntry 反向回沖快照，hash 鏈不變）
 *  - 作廢後可以為同一報讀 + 期別重新產生新學費單（generateTuitionInvoice 只擋非 VOID）
 */
export async function voidTuitionInvoice(input: {
  companyId: string;
  userId: string;
  invoiceId: string;
  reason?: string | null;
  ip?: string | null;
}) {
  const invoice = await prisma.tuitionInvoice.findFirst({
    where: { id: input.invoiceId, companyId: input.companyId },
    include: TUITION_INCLUDE,
  });
  if (!invoice) throw new EducationError("NOT_FOUND", "找不到學費單");
  const doc = invoice.tradeDocument;
  if (invoice.status === "VOID" || doc?.status === "VOID") {
    throw new EducationError("INVALID_STATUS", "呢張學費單已經作廢");
  }
  const confirmedCount = await prisma.tuitionReceipt.count({
    where: { companyId: input.companyId, tuitionInvoiceId: invoice.id, status: "CONFIRMED" },
  });
  if (confirmedCount > 0) {
    throw new EducationError(
      "INVALID_STATUS",
      "呢張學費單已有已確認入帳嘅收據，請先「退款（沖銷收據）」再作廢",
    );
  }
  let voidedDocument = false;
  if (doc) {
    try {
      const res = await voidTradeDocument({
        companyId: input.companyId,
        userId: input.userId,
        documentId: doc.id,
        ip: input.ip ?? null,
      });
      voidedDocument = !res.alreadyVoid;
    } catch (error) {
      mapTradeError(error);
    }
  }
  const updated = await prisma.tuitionInvoice.update({
    where: { id: invoice.id },
    data: { status: "VOID" },
    include: TUITION_INCLUDE,
  });
  await prisma.auditLog.create({
    data: {
      companyId: input.companyId,
      userId: input.userId,
      action: "EDUCATION_TUITION_VOID",
      entity: "TuitionInvoice",
      entityId: invoice.id,
      details: {
        docNo: doc?.docNo ?? null,
        period: invoice.period,
        studentName: invoice.student.name,
        total: invoice.total.toFixed(2),
        previousStatus: invoice.status,
        reason: input.reason ?? null,
        voidedTradeDocumentId: doc?.id ?? null,
        voidedJournalEntryId: doc?.journalEntryId ?? null,
      },
      ip: input.ip ?? null,
    },
  });
  return { tuitionInvoice: formatTuitionInvoice(updated), voidedTradeDocument: voidedDocument };
}

/**
 * 退款／沖銷已確認收據：
 *  - 只限 CONFIRMED 收據
 *  - voidTradeDocument 作廢收據文件（voidEntry 反向回沖，hash 鏈不變）
 *  - 收據狀態 → REJECTED（保留金額紀錄；退款原因寫入 extractedJson.refund + audit log）
 *  - 重新計算學費單狀態（ISSUED / PARTIAL / PAID）及發票文件狀態標記
 */
export async function refundTuitionReceipt(input: {
  companyId: string;
  userId: string;
  receiptId: string;
  reason?: string | null;
  ip?: string | null;
}) {
  const receipt = await prisma.tuitionReceipt.findFirst({
    where: { id: input.receiptId, companyId: input.companyId },
    include: RECEIPT_INCLUDE,
  });
  if (!receipt) throw new EducationError("NOT_FOUND", "找不到收據");
  if (receipt.status !== "CONFIRMED") {
    throw new EducationError("INVALID_STATUS", "只有已確認入帳嘅收據可以退款（沖銷）");
  }
  if (!receipt.tradeDocumentId || !receipt.tradeDocument) {
    throw new EducationError("INVALID_STATUS", "收據未建立收據文件，無法退款（沖銷）");
  }
  const receiptDoc = receipt.tradeDocument;
  const receiptDocId = receipt.tradeDocumentId;
  const invoice = receipt.tuitionInvoice;
  const invoiceDoc = invoice?.tradeDocument ?? null;
  let voidedDocument = false;
  if (receiptDoc.status !== "VOID") {
    try {
      const res = await voidTradeDocument({
        companyId: input.companyId,
        userId: input.userId,
        documentId: receiptDocId,
        ip: input.ip ?? null,
      });
      voidedDocument = !res.alreadyVoid;
    } catch (error) {
      mapTradeError(error);
    }
  }
  const { paid, status: invoiceStatus } = invoice
    ? await computeInvoiceStatusFromReceipts(
        input.companyId,
        invoice.id,
        invoice.total,
        receipt.id,
      )
    : { paid: DECIMAL_ZERO, status: "ISSUED" as const };
  const refundInfo = {
    refundedAt: new Date().toISOString(),
    refundedBy: input.userId,
    reason: input.reason ?? null,
    receiptDocNo: receiptDoc.docNo,
    receiptDocStatus: "VOID",
    voidedJournalEntryId: receiptDoc.journalEntryId,
  };
  const prevExtracted = receipt.extractedJson;
  const mergedExtracted: Prisma.InputJsonValue =
    prevExtracted && typeof prevExtracted === "object" && !Array.isArray(prevExtracted)
      ? ({ ...(prevExtracted as Record<string, unknown>), refund: refundInfo } as Prisma.InputJsonValue)
      : prevExtracted == null
        ? ({ refund: refundInfo } as Prisma.InputJsonValue)
        : ({ original: prevExtracted, refund: refundInfo } as Prisma.InputJsonValue);
  const updated = await prisma.$transaction(async (tx) => {
    if (invoice) {
      await tx.tuitionInvoice.update({
        where: { id: invoice.id },
        data: { status: invoiceStatus },
      });
      // 發票文件狀態標記同步（PAID → ISSUED；分錄本身已由 voidEntry 反向回沖）
      if (invoiceDoc && invoiceDoc.status !== "VOID") {
        const nextDocStatus = invoiceStatus === "PAID" ? "PAID" : "ISSUED";
        if (invoiceDoc.status !== nextDocStatus) {
          await tx.tradeDocument.updateMany({
            where: { id: invoiceDoc.id, status: { not: "VOID" } },
            data: { status: nextDocStatus },
          });
        }
      }
    }
    const row = await tx.tuitionReceipt.update({
      where: { id: receipt.id },
      data: { status: "REJECTED", extractedJson: mergedExtracted },
      include: RECEIPT_INCLUDE,
    });
    await tx.auditLog.create({
      data: {
        companyId: input.companyId,
        userId: input.userId,
        action: "EDUCATION_RECEIPT_REFUND",
        entity: "TuitionReceipt",
        entityId: receipt.id,
        details: {
          invoiceDocNo: invoiceDoc?.docNo ?? null,
          receiptDocNo: receiptDoc.docNo,
          amount: receipt.amount.toFixed(2),
          reason: input.reason ?? null,
          voidedTradeDocumentId: receiptDocId,
          voidedJournalEntryId: receiptDoc.journalEntryId,
          invoiceStatusAfter: invoiceStatus,
          invoicePaidAfter: paid.toFixed(2),
        },
        ip: input.ip ?? null,
      },
    });
    return row;
  });
  return {
    receipt: formatReceipt(updated),
    invoiceStatus,
    voidedTradeDocument: voidedDocument,
  };
}

/**
 * 產生 Stripe 付款連結（剩餘未付金額，HKD）。
 * 未設定 STRIPE_SECRET_KEY 時回傳友善錯誤，提示用轉數快／銀行入數後上載收據。
 */
export async function createTuitionPaymentLink(input: {
  companyId: string;
  userId: string;
  invoiceId: string;
  ip?: string | null;
}) {
  const invoice = await prisma.tuitionInvoice.findFirst({
    where: { id: input.invoiceId, companyId: input.companyId },
    include: TUITION_INCLUDE,
  });
  if (!invoice) throw new EducationError("NOT_FOUND", "找不到學費單");
  if (invoice.status === "VOID" || invoice.tradeDocument?.status === "VOID") {
    throw new EducationError("INVALID_STATUS", "學費單已作廢，無法產生付款連結");
  }
  const { paid } = await computeInvoiceStatusFromReceipts(
    input.companyId,
    invoice.id,
    invoice.total,
  );
  const remaining = invoice.total.minus(paid);
  if (remaining.lte(0)) {
    throw new EducationError("INVALID_STATUS", "學費單已付清，毋須產生付款連結");
  }
  const stripe = getStripe();
  if (!stripe) {
    throw new EducationError(
      "VALIDATION",
      "未設定 Stripe 付款（STRIPE_SECRET_KEY），請用轉數快／銀行入數後上載收據",
    );
  }
  const docNo = invoice.tradeDocument?.docNo ?? invoice.id;
  const baseUrl = (process.env.APP_URL || process.env.AUTH_URL || "http://localhost:3000").replace(
    /\/+$/,
    "",
  );
  const amountCents = Math.round(Number(remaining.toFixed(2)) * 100);
  const metadata = {
    companyId: input.companyId,
    tuitionInvoiceId: invoice.id,
    invoiceDocNo: docNo,
  };
  let session: { id: string; url: string | null };
  try {
    session = await stripe.checkout.sessions.create({
      mode: "payment",
      line_items: [
        {
          quantity: 1,
          price_data: {
            currency: "hkd",
            unit_amount: amountCents,
            product_data: {
              name: `學費單 ${docNo} — ${invoice.student.name}`,
              description: `${invoice.period} 學費（尚欠 $${remaining.toFixed(2)}）`,
            },
          },
        },
      ],
      success_url: `${baseUrl}/dashboard/tuition?paid=1`,
      cancel_url: `${baseUrl}/dashboard/tuition`,
      client_reference_id: invoice.id,
      metadata,
      payment_intent_data: { metadata },
    });
  } catch (error) {
    console.error("[education] create payment link failed:", error);
    throw new EducationError("VALIDATION", "建立 Stripe 付款連結失敗，請檢查 Stripe 設定或稍後再試");
  }
  if (!session.url) {
    throw new EducationError("VALIDATION", "Stripe 未回傳付款連結");
  }
  await prisma.auditLog.create({
    data: {
      companyId: input.companyId,
      userId: input.userId,
      action: "EDUCATION_PAYMENT_LINK",
      entity: "TuitionInvoice",
      entityId: invoice.id,
      details: {
        docNo,
        amount: remaining.toFixed(2),
        stripeSessionId: session.id,
        url: session.url,
      },
      ip: input.ip ?? null,
    },
  });
  return {
    url: session.url,
    sessionId: session.id,
    amount: remaining.toFixed(2),
    invoiceId: invoice.id,
    invoiceDocNo: docNo,
  };
}

// ============================================================
// classroom: attendance / make-up
// ============================================================

const ATTENDANCE_STATUSES = ["PRESENT", "ABSENT", "LATE", "LEAVE", "MAKEUP"] as const;

export async function recordAttendance(input: {
  companyId: string;
  userId: string;
  recordedBy?: string | null;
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
  const recordedBy = input.recordedBy?.trim() || input.userId;
  const row = await prisma.attendanceRecord.upsert({
    where: { enrollmentId_sessionDate: { enrollmentId: enrollment.id, sessionDate } },
    update: { status: status as never, remark: input.remark ?? null, recordedBy },
    create: {
      companyId: input.companyId,
      classId: enrollment.classId,
      enrollmentId: enrollment.id,
      studentId: enrollment.studentId,
      sessionDate,
      status: status as never,
      remark: input.remark ?? null,
      recordedBy,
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
