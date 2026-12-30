/**
 * Pack C — 課程預約（CourseBooking）＋ 會員（Membership）服務
 *  - 所有查詢／寫入一律帶 companyId（多租戶鐵律）
 *  - 編號：預約 BK-YYYY-####；會員 MEM-####
 *  - 關鍵操作寫 audit_log
 */
import { Prisma } from "@/generated/prisma/client";
import type { BookingStatus, MembershipTier } from "@/generated/prisma/client";
import { prisma } from "@/server/db";
import { EducationError } from "@/server/services/education";

export const BOOKING_STATUSES = ["PENDING", "CONFIRMED", "CANCELLED", "COMPLETED"] as const;
export const MEMBERSHIP_TIERS = ["BASIC", "SILVER", "GOLD"] as const;

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE_RE = /^[0-9+\-\s()]{3,40}$/;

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

function cleanText(value: string | null | undefined, max: number): string | null {
  const trimmed = (value ?? "").trim();
  if (!trimmed) return null;
  if (trimmed.length > max) {
    throw new EducationError("VALIDATION", `輸入內容太長（最多 ${max} 字）`);
  }
  return trimmed;
}

// ============================================================
// 課程預約
// ============================================================

const BOOKING_INCLUDE = {
  course: { select: { id: true, code: true, name: true } },
} as const;

type BookingRow = Prisma.CourseBookingGetPayload<{ include: typeof BOOKING_INCLUDE }>;

function formatBooking(row: BookingRow) {
  return {
    id: row.id,
    bookingNo: row.bookingNo,
    studentName: row.studentName,
    phone: row.phone,
    email: row.email,
    courseId: row.courseId,
    courseCode: row.course?.code ?? null,
    courseName: row.course?.name ?? null,
    preferredDate: formatDate(row.preferredDate),
    preferredTime: row.preferredTime,
    status: row.status as BookingStatus,
    source: row.source,
    notes: row.notes,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}
export type BookingView = ReturnType<typeof formatBooking>;

async function nextBookingNo(companyId: string, now: Date = new Date()): Promise<string> {
  const year = now.getUTCFullYear();
  const prefix = `BK-${year}-`;
  const rows = await prisma.courseBooking.findMany({
    where: { companyId, bookingNo: { startsWith: prefix } },
    select: { bookingNo: true },
  });
  let max = 0;
  for (const row of rows) {
    const n = Number(row.bookingNo.slice(prefix.length));
    if (Number.isInteger(n) && n > max) max = n;
  }
  return `${prefix}${String(max + 1).padStart(4, "0")}`;
}

export async function listBookings(
  companyId: string,
  options: { status?: string | null; source?: string | null } = {},
) {
  const status =
    options.status && (BOOKING_STATUSES as readonly string[]).includes(options.status)
      ? (options.status as BookingStatus)
      : undefined;
  const source = options.source === "STAFF" || options.source === "WEB" ? options.source : undefined;
  const rows = await prisma.courseBooking.findMany({
    where: {
      companyId,
      ...(status ? { status } : {}),
      ...(source ? { source } : {}),
    },
    include: BOOKING_INCLUDE,
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: 500,
  });
  return rows.map(formatBooking);
}

export type CreateBookingInput = {
  companyId: string;
  userId?: string | null;
  studentName: string;
  phone: string;
  email?: string | null;
  courseId?: string | null;
  preferredDate?: string | null;
  preferredTime?: string | null;
  notes?: string | null;
  source?: "STAFF" | "WEB";
  ip?: string | null;
};

export async function createBooking(input: CreateBookingInput) {
  const studentName = cleanText(input.studentName, 80);
  if (!studentName) throw new EducationError("VALIDATION", "請填學生姓名");
  const phone = cleanText(input.phone, 40);
  if (!phone) throw new EducationError("VALIDATION", "請填聯絡電話");
  if (!PHONE_RE.test(phone)) throw new EducationError("VALIDATION", "電話格式不正確");
  const email = cleanText(input.email, 254);
  if (email && !EMAIL_RE.test(email)) throw new EducationError("VALIDATION", "Email 格式不正確");
  const notes = cleanText(input.notes, 500);
  let preferredDate: Date | null = null;
  if (input.preferredDate?.trim()) {
    preferredDate = parseDate(input.preferredDate.trim(), "preferredDate");
  }
  let preferredTime: string | null = null;
  if (input.preferredTime?.trim()) {
    const t = input.preferredTime.trim();
    if (!TIME_RE.test(t)) throw new EducationError("VALIDATION", "時間格式必須為 HH:MM");
    preferredTime = t;
  }
  let courseId: string | null = null;
  if (input.courseId) {
    const course = await prisma.course.findFirst({
      where: { id: input.courseId, companyId: input.companyId },
      select: { id: true },
    });
    if (!course) throw new EducationError("NOT_FOUND", "找不到課程");
    courseId = course.id;
  }
  const source = input.source === "WEB" ? "WEB" : "STAFF";

  // 編號碰撞重試（同一公司同時建立）
  let created: BookingRow | null = null;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const bookingNo = await nextBookingNo(input.companyId);
    try {
      created = await prisma.courseBooking.create({
        data: {
          companyId: input.companyId,
          bookingNo,
          studentName,
          phone,
          email,
          courseId,
          preferredDate,
          preferredTime,
          status: "PENDING",
          source,
          notes,
        },
        include: BOOKING_INCLUDE,
      });
      break;
    } catch (e) {
      if (
        e instanceof Prisma.PrismaClientKnownRequestError &&
        e.code === "P2002" &&
        attempt < 4
      ) {
        continue;
      }
      throw e;
    }
  }
  if (!created) throw new EducationError("CONFLICT", "預約編號產生失敗，請再試一次");

  await prisma.auditLog.create({
    data: {
      companyId: input.companyId,
      userId: input.userId ?? null,
      action: "EDUCATION_BOOKING_CREATE",
      entity: "CourseBooking",
      entityId: created.id,
      details: {
        bookingNo: created.bookingNo,
        studentName: created.studentName,
        source: created.source,
        courseId: created.courseId,
      },
      ip: input.ip ?? null,
    },
  });
  return { booking: formatBooking(created) };
}

/** 公開網上預約：用公司代碼（不須登入）建立 WEB 預約 */
export async function createPublicBooking(input: {
  companyCode: string;
  studentName: string;
  phone: string;
  email?: string | null;
  courseId?: string | null;
  preferredDate?: string | null;
  preferredTime?: string | null;
  notes?: string | null;
  ip?: string | null;
}) {
  const code = input.companyCode.trim().toUpperCase();
  if (!code) throw new EducationError("NOT_FOUND", "找不到中心代碼");
  const company = await prisma.company.findUnique({
    where: { code },
    select: { id: true, name: true, code: true },
  });
  if (!company) throw new EducationError("NOT_FOUND", "找不到中心代碼");
  const result = await createBooking({
    companyId: company.id,
    userId: null,
    studentName: input.studentName,
    phone: input.phone,
    email: input.email,
    courseId: input.courseId ?? null,
    preferredDate: input.preferredDate ?? null,
    preferredTime: input.preferredTime ?? null,
    notes: input.notes ?? null,
    source: "WEB",
    ip: input.ip ?? null,
  });
  return { company: { name: company.name, code: company.code }, booking: result.booking };
}

/** 公開預約頁用：只回傳公司名稱＋生效中課程（不洩漏其他資料） */
export async function getPublicBookingInfo(companyCode: string) {
  const code = (companyCode ?? "").trim().toUpperCase();
  if (!code) return null;
  const company = await prisma.company.findUnique({
    where: { code },
    select: { id: true, name: true, code: true },
  });
  if (!company) return null;
  const courses = await prisma.course.findMany({
    where: { companyId: company.id, status: "active" },
    select: { id: true, code: true, name: true },
    orderBy: [{ sortOrder: "asc" }, { code: "asc" }],
  });
  return { company: { name: company.name, code: company.code }, courses };
}

export async function updateBookingStatus(input: {
  companyId: string;
  userId: string;
  id: string;
  status: (typeof BOOKING_STATUSES)[number];
  ip?: string | null;
}) {
  if (!(BOOKING_STATUSES as readonly string[]).includes(input.status)) {
    throw new EducationError("VALIDATION", "預約狀態不正確");
  }
  const existing = await prisma.courseBooking.findFirst({
    where: { id: input.id, companyId: input.companyId },
  });
  if (!existing) throw new EducationError("NOT_FOUND", "找不到預約");
  const updated = await prisma.courseBooking.update({
    where: { id: existing.id },
    data: { status: input.status },
    include: BOOKING_INCLUDE,
  });
  await prisma.auditLog.create({
    data: {
      companyId: input.companyId,
      userId: input.userId,
      action: "EDUCATION_BOOKING_STATUS",
      entity: "CourseBooking",
      entityId: updated.id,
      details: { bookingNo: updated.bookingNo, from: existing.status, to: updated.status },
      ip: input.ip ?? null,
    },
  });
  return { booking: formatBooking(updated) };
}

export async function deleteBooking(input: {
  companyId: string;
  userId: string;
  id: string;
  ip?: string | null;
}) {
  const existing = await prisma.courseBooking.findFirst({
    where: { id: input.id, companyId: input.companyId },
  });
  if (!existing) throw new EducationError("NOT_FOUND", "找不到預約");
  await prisma.courseBooking.delete({ where: { id: existing.id } });
  await prisma.auditLog.create({
    data: {
      companyId: input.companyId,
      userId: input.userId,
      action: "EDUCATION_BOOKING_DELETE",
      entity: "CourseBooking",
      entityId: existing.id,
      details: { bookingNo: existing.bookingNo, studentName: existing.studentName },
      ip: input.ip ?? null,
    },
  });
  return { deleted: true, id: existing.id };
}

// ============================================================
// 會員
// ============================================================

const MEMBERSHIP_INCLUDE = {
  student: { select: { id: true, studentNo: true, name: true, email: true, phone: true, status: true } },
} as const;

type MembershipRow = Prisma.MembershipGetPayload<{ include: typeof MEMBERSHIP_INCLUDE }>;

function formatMembership(row: MembershipRow) {
  return {
    id: row.id,
    memberNo: row.memberNo,
    studentId: row.studentId,
    studentNo: row.student.studentNo,
    studentName: row.student.name,
    studentEmail: row.student.email,
    studentPhone: row.student.phone,
    tier: row.tier as MembershipTier,
    points: row.points,
    joinedAt: formatDate(row.joinedAt),
    expiresAt: formatDate(row.expiresAt),
    notes: row.notes,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}
export type MembershipView = ReturnType<typeof formatMembership>;

async function nextMemberNo(companyId: string): Promise<string> {
  const prefix = "MEM-";
  const rows = await prisma.membership.findMany({
    where: { companyId, memberNo: { startsWith: prefix } },
    select: { memberNo: true },
  });
  let max = 0;
  for (const row of rows) {
    const n = Number(row.memberNo.slice(prefix.length));
    if (Number.isInteger(n) && n > max) max = n;
  }
  return `${prefix}${String(max + 1).padStart(4, "0")}`;
}

function validateTier(tier: string | undefined): MembershipTier | undefined {
  if (tier === undefined) return undefined;
  if (!(MEMBERSHIP_TIERS as readonly string[]).includes(tier)) {
    throw new EducationError("VALIDATION", "會員等級不正確（BASIC / SILVER / GOLD）");
  }
  return tier as MembershipTier;
}

function validatePoints(points: number | undefined): number | undefined {
  if (points === undefined) return undefined;
  if (!Number.isInteger(points) || points < 0 || points > 10_000_000) {
    throw new EducationError("VALIDATION", "積分必須為 0 或以上嘅整數");
  }
  return points;
}

export async function listMemberships(
  companyId: string,
  options: { tier?: string | null } = {},
) {
  const tier = validateTier(options.tier ?? undefined);
  const rows = await prisma.membership.findMany({
    where: { companyId, ...(tier ? { tier } : {}) },
    include: MEMBERSHIP_INCLUDE,
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: 500,
  });
  return rows.map(formatMembership);
}

export async function createMembership(input: {
  companyId: string;
  userId: string;
  studentId: string;
  tier?: (typeof MEMBERSHIP_TIERS)[number];
  points?: number;
  joinedAt?: string | null;
  expiresAt?: string | null;
  notes?: string | null;
  ip?: string | null;
}) {
  const student = await prisma.student.findFirst({
    where: { id: input.studentId, companyId: input.companyId },
    select: { id: true, name: true },
  });
  if (!student) throw new EducationError("NOT_FOUND", "找不到學生");
  const existing = await prisma.membership.findFirst({
    where: { companyId: input.companyId, studentId: student.id },
    include: MEMBERSHIP_INCLUDE,
  });
  if (existing) {
    throw new EducationError(
      "CONFLICT",
      `呢位學生已有會員會籍（${existing.memberNo}），請直接編輯`,
    );
  }
  const tier = validateTier(input.tier ?? "BASIC") ?? "BASIC";
  const points = validatePoints(input.points ?? 0) ?? 0;
  const joinedAt = input.joinedAt?.trim()
    ? parseDate(input.joinedAt.trim(), "joinedAt")
    : new Date(new Date().toISOString().slice(0, 10) + "T00:00:00.000Z");
  const expiresAt = input.expiresAt?.trim()
    ? parseDate(input.expiresAt.trim(), "expiresAt")
    : null;
  if (expiresAt && expiresAt.getTime() < joinedAt.getTime()) {
    throw new EducationError("VALIDATION", "到期日唔可以早過入會日期");
  }
  const notes = cleanText(input.notes, 500);

  let created: MembershipRow | null = null;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const memberNo = await nextMemberNo(input.companyId);
    try {
      created = await prisma.membership.create({
        data: {
          companyId: input.companyId,
          studentId: student.id,
          memberNo,
          tier,
          points,
          joinedAt,
          expiresAt,
          notes,
        },
        include: MEMBERSHIP_INCLUDE,
      });
      break;
    } catch (e) {
      if (
        e instanceof Prisma.PrismaClientKnownRequestError &&
        e.code === "P2002" &&
        attempt < 4
      ) {
        continue;
      }
      throw e;
    }
  }
  if (!created) throw new EducationError("CONFLICT", "會員編號產生失敗，請再試一次");

  await prisma.auditLog.create({
    data: {
      companyId: input.companyId,
      userId: input.userId,
      action: "EDUCATION_MEMBERSHIP_CREATE",
      entity: "Membership",
      entityId: created.id,
      details: {
        memberNo: created.memberNo,
        studentId: student.id,
        studentName: student.name,
        tier: created.tier,
        points: created.points,
      },
      ip: input.ip ?? null,
    },
  });
  return { membership: formatMembership(created) };
}

export async function updateMembership(input: {
  companyId: string;
  userId: string;
  id: string;
  tier?: (typeof MEMBERSHIP_TIERS)[number];
  points?: number;
  joinedAt?: string | null;
  expiresAt?: string | null;
  notes?: string | null;
  ip?: string | null;
}) {
  const existing = await prisma.membership.findFirst({
    where: { id: input.id, companyId: input.companyId },
    include: MEMBERSHIP_INCLUDE,
  });
  if (!existing) throw new EducationError("NOT_FOUND", "找不到會員會籍");
  const tier = validateTier(input.tier);
  const points = validatePoints(input.points);
  const joinedAt = input.joinedAt?.trim()
    ? parseDate(input.joinedAt.trim(), "joinedAt")
    : undefined;
  const expiresAt = input.expiresAt?.trim()
    ? parseDate(input.expiresAt.trim(), "expiresAt")
    : input.expiresAt === null
      ? null
      : undefined;
  const newJoined = joinedAt ?? existing.joinedAt;
  const newExpires = expiresAt === undefined ? existing.expiresAt : expiresAt;
  if (newExpires && newExpires.getTime() < newJoined.getTime()) {
    throw new EducationError("VALIDATION", "到期日唔可以早過入會日期");
  }
  const notes =
    input.notes === undefined ? undefined : (cleanText(input.notes, 500) ?? null);
  const updated = await prisma.membership.update({
    where: { id: existing.id },
    data: {
      ...(tier !== undefined ? { tier } : {}),
      ...(points !== undefined ? { points } : {}),
      ...(joinedAt !== undefined ? { joinedAt } : {}),
      ...(expiresAt !== undefined ? { expiresAt } : {}),
      ...(notes !== undefined ? { notes } : {}),
    },
    include: MEMBERSHIP_INCLUDE,
  });
  await prisma.auditLog.create({
    data: {
      companyId: input.companyId,
      userId: input.userId,
      action: "EDUCATION_MEMBERSHIP_UPDATE",
      entity: "Membership",
      entityId: updated.id,
      details: {
        memberNo: updated.memberNo,
        before: { tier: existing.tier, points: existing.points },
        after: { tier: updated.tier, points: updated.points },
      },
      ip: input.ip ?? null,
    },
  });
  return { membership: formatMembership(updated) };
}

export async function deleteMembership(input: {
  companyId: string;
  userId: string;
  id: string;
  ip?: string | null;
}) {
  const existing = await prisma.membership.findFirst({
    where: { id: input.id, companyId: input.companyId },
    include: MEMBERSHIP_INCLUDE,
  });
  if (!existing) throw new EducationError("NOT_FOUND", "找不到會員會籍");
  await prisma.membership.delete({ where: { id: existing.id } });
  await prisma.auditLog.create({
    data: {
      companyId: input.companyId,
      userId: input.userId,
      action: "EDUCATION_MEMBERSHIP_DELETE",
      entity: "Membership",
      entityId: existing.id,
      details: {
        memberNo: existing.memberNo,
        studentId: existing.studentId,
        studentName: existing.student.name,
      },
      ip: input.ip ?? null,
    },
  });
  return { deleted: true, id: existing.id };
}
