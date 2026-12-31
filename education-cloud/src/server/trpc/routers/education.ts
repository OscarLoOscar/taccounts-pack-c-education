/**
 * Pack C — 教育／課程管理 tRPC router
 *  - 學生／課程／班別／報讀（收費計劃）
 *  - 學費單（重用 TradeDocument + issueTradeDocument → postEntry）
 *  - 學費收據核對（待確認 → 確認入帳）
 *  - 點名／補堂
 */
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { router } from "@/server/trpc/init";
import { admin, authed } from "@/server/trpc/procedures";
import {
  EducationError,
  assignTutorToClass,
  assignTutorToCourse,
  attachTuitionReceiptInvoice,
  computeEnrollmentBalances,
  confirmTuitionReceipt,
  createClassSchedule,
  createCourse,
  createCourseClass,
  createExtraSession,
  createGuardian,
  createParentAccessToken,
  createStudent,
  createTuitionPaymentLink,
  createTuitionReceipt,
  createTutor,
  createTutorAccessToken,
  deleteClassSchedule,
  deleteCourse,
  deleteCourseClass,
  deleteEnrollment,
  deleteExtraSession,
  deleteStudent,
  deleteTutor,
  enrollStudent,
  getAttendanceSummary,
  linkGuardianToStudent,
  listParentAccessTokens,
  listTutorAccessTokens,
  generateOverdueNotifications,
  generateParentStatementPdf,
  generateTimetableMonthPdf,
  generateTimetablePdf,
  generateTuitionInvoice,
  listAttendance,
  listClasses,
  listCourses,
  listEnrollments,
  listExtraSessions,
  listGuardians,
  listMonthLessons,
  listScheduleExceptions,
  listMakeups,
  listNotifications,
  listParties,
  listStudents,
  listTuitionInvoices,
  listTuitionReceipts,
  listTutors,
  recordAttendance,
  refundTuitionReceipt,
  rejectTuitionReceipt,
  removeScheduleException,
  reorderClasses,
  reorderCourses,
  reorderTutors,
  revokeParentAccessToken,
  revokeTutorAccessToken,
  rescheduleMakeup,
  scheduleMakeup,
  sendNotificationNow,
  suggestMakeupSlots,
  setPrimaryGuardian,
  unlinkGuardianFromStudent,
  updateClassSchedule,
  updateCourse,
  updateCourseClass,
  updateEnrollment,
  updateExtraSession,
  upsertLessonTopic,
  updateGuardian,
  updateMakeupStatus,
  updateScheduleException,
  updateStudent,
  updateTutor,
  upsertScheduleException,
  voidTuitionInvoice,
} from "@/server/services/education";
import {
  BOOKING_STATUSES,
  MEMBERSHIP_TIERS,
  createBooking,
  createMembership,
  deleteBooking,
  deleteMembership,
  listBookings,
  listMemberships,
  updateBookingStatus,
  updateMembership,
} from "@/server/services/education-booking";

const DATE = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "日期格式應為 YYYY-MM-DD");
const TIME = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "時間格式必須為 HH:MM");
const WEEKDAY = z.number().int().min(0).max(6);
const PLAN = z.enum(["PER_LESSON", "MONTHLY", "PER_TERM"]);
const DISCOUNT = z.enum(["NONE", "PERCENT", "FIXED"]);
const AMOUNT = z.union([z.string(), z.number()]);

function mapError(e: unknown): never {
  if (e instanceof EducationError) {
    if (e.code === "NOT_FOUND") throw new TRPCError({ code: "NOT_FOUND", message: e.message });
    if (e.code === "FORBIDDEN") throw new TRPCError({ code: "FORBIDDEN", message: e.message });
    if (e.code === "CONFLICT" || e.code === "INVALID_STATUS") {
      throw new TRPCError({ code: "CONFLICT", message: e.message });
    }
    throw new TRPCError({ code: "BAD_REQUEST", message: e.message });
  }
  throw e;
}

function requireCompany(companyId: string | null | undefined): string {
  if (!companyId) throw new TRPCError({ code: "FORBIDDEN", message: "尚未選擇公司" });
  return companyId;
}

export const educationRouter = router({
  student: router({
    list: authed
      .input(z.object({ status: z.string().max(20).optional() }).optional())
      .query(async ({ ctx, input }) => {
        const companyId = requireCompany(ctx.session.activeCompanyId);
        return { students: await listStudents(companyId, input ?? {}) };
      }),
    create: authed
      .input(
        z.object({
          name: z.string().min(1).max(120),
          nameEn: z.string().max(120).nullable().optional(),
          dateOfBirth: DATE.nullable().optional(),
          school: z.string().max(200).nullable().optional(),
          phone: z.string().max(40).nullable().optional(),
          email: z.string().max(200).nullable().optional(),
          notes: z.string().max(2000).nullable().optional(),
          status: z.enum(["active", "inactive", "graduated"]).optional(),
          guardian: z
            .object({
              name: z.string().min(1).max(120),
              phone: z.string().max(40).nullable().optional(),
              whatsappPhone: z.string().max(40).nullable().optional(),
              email: z.string().max(200).nullable().optional(),
              relationship: z.string().max(40).nullable().optional(),
            })
            .nullable()
            .optional(),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        const companyId = requireCompany(ctx.session.activeCompanyId);
        try {
          const student = await createStudent({
            companyId,
            userId: ctx.session.user.id,
            ...input,
            ip: ctx.ip,
          });
          return { student };
        } catch (e) {
          mapError(e);
        }
      }),
    update: authed
      .input(
        z.object({
          id: z.string().min(1),
          name: z.string().min(1).max(120).optional(),
          nameEn: z.string().max(120).nullable().optional(),
          dateOfBirth: DATE.nullable().optional(),
          school: z.string().max(200).nullable().optional(),
          phone: z.string().max(40).nullable().optional(),
          email: z.string().max(200).nullable().optional(),
          notes: z.string().max(2000).nullable().optional(),
          status: z.enum(["active", "inactive", "graduated"]).optional(),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        const companyId = requireCompany(ctx.session.activeCompanyId);
        try {
          const student = await updateStudent({
            companyId,
            userId: ctx.session.user.id,
            ...input,
            ip: ctx.ip,
          });
          return { student };
        } catch (e) {
          mapError(e);
        }
      }),
    delete: authed
      .input(z.object({ id: z.string().min(1) }))
      .mutation(async ({ ctx, input }) => {
        const companyId = requireCompany(ctx.session.activeCompanyId);
        try {
          return await deleteStudent({
            companyId,
            userId: ctx.session.user.id,
            id: input.id,
            ip: ctx.ip,
          });
        } catch (e) {
          mapError(e);
        }
      }),
  }),

  guardian: router({
    list: authed.query(async ({ ctx }) => {
      const companyId = requireCompany(ctx.session.activeCompanyId);
      return { guardians: await listGuardians(companyId) };
    }),
    create: authed
      .input(
        z.object({
          name: z.string().min(1).max(120),
          phone: z.string().max(40).nullable().optional(),
          whatsappPhone: z.string().max(40).nullable().optional(),
          email: z.string().max(200).nullable().optional(),
          relationship: z.string().max(40).nullable().optional(),
          notes: z.string().max(2000).nullable().optional(),
          studentId: z.string().nullable().optional(),
          isPrimary: z.boolean().optional(),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        const companyId = requireCompany(ctx.session.activeCompanyId);
        try {
          const guardian = await createGuardian({
            companyId,
            userId: ctx.session.user.id,
            ...input,
            ip: ctx.ip,
          });
          return { guardian };
        } catch (e) {
          mapError(e);
        }
      }),
    update: authed
      .input(
        z.object({
          id: z.string().min(1),
          name: z.string().min(1).max(120).optional(),
          phone: z.string().max(40).nullable().optional(),
          whatsappPhone: z.string().max(40).nullable().optional(),
          email: z.string().max(200).nullable().optional(),
          relationship: z.string().max(40).nullable().optional(),
          notes: z.string().max(2000).nullable().optional(),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        const companyId = requireCompany(ctx.session.activeCompanyId);
        try {
          const guardian = await updateGuardian({
            companyId,
            userId: ctx.session.user.id,
            ...input,
            ip: ctx.ip,
          });
          return { guardian };
        } catch (e) {
          mapError(e);
        }
      }),
    link: authed
      .input(
        z.object({
          studentId: z.string().min(1),
          guardianId: z.string().min(1),
          relationship: z.string().max(40).nullable().optional(),
          isPrimary: z.boolean().optional(),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        const companyId = requireCompany(ctx.session.activeCompanyId);
        try {
          const link = await linkGuardianToStudent({
            companyId,
            userId: ctx.session.user.id,
            ...input,
            ip: ctx.ip,
          });
          return { link };
        } catch (e) {
          mapError(e);
        }
      }),
    unlink: authed
      .input(z.object({ studentId: z.string().min(1), guardianId: z.string().min(1) }))
      .mutation(async ({ ctx, input }) => {
        const companyId = requireCompany(ctx.session.activeCompanyId);
        try {
          return await unlinkGuardianFromStudent({
            companyId,
            userId: ctx.session.user.id,
            ...input,
            ip: ctx.ip,
          });
        } catch (e) {
          mapError(e);
        }
      }),
    setPrimary: authed
      .input(z.object({ studentId: z.string().min(1), guardianId: z.string().min(1) }))
      .mutation(async ({ ctx, input }) => {
        const companyId = requireCompany(ctx.session.activeCompanyId);
        try {
          return await setPrimaryGuardian({
            companyId,
            userId: ctx.session.user.id,
            ...input,
            ip: ctx.ip,
          });
        } catch (e) {
          mapError(e);
        }
      }),
  }),

  tutor: router({
    list: authed.query(async ({ ctx }) => {
      const companyId = requireCompany(ctx.session.activeCompanyId);
      return { tutors: await listTutors(companyId) };
    }),
    create: authed
      .input(
        z.object({
          name: z.string().min(1).max(120),
          phone: z.string().max(40).nullable().optional(),
          email: z.string().max(200).nullable().optional(),
          speciality: z.string().max(200).nullable().optional(),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        const companyId = requireCompany(ctx.session.activeCompanyId);
        try {
          return { tutor: await createTutor({ companyId, userId: ctx.session.user.id, ...input }) };
        } catch (e) {
          mapError(e);
        }
      }),
    reorder: authed
      .input(z.object({ ids: z.array(z.string().min(1)).min(1).max(2000) }))
      .mutation(async ({ ctx, input }) => {
        const companyId = requireCompany(ctx.session.activeCompanyId);
        try {
          return await reorderTutors({
            companyId,
            userId: ctx.session.user.id,
            ids: input.ids,
            ip: ctx.ip,
          });
        } catch (e) {
          mapError(e);
        }
      }),
    update: authed
      .input(
        z.object({
          id: z.string().min(1),
          name: z.string().min(1).max(120).optional(),
          phone: z.string().max(40).nullable().optional(),
          email: z.string().max(200).nullable().optional(),
          speciality: z.string().max(200).nullable().optional(),
          status: z.enum(["active", "inactive"]).optional(),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        const companyId = requireCompany(ctx.session.activeCompanyId);
        try {
          return {
            tutor: await updateTutor({
              companyId,
              userId: ctx.session.user.id,
              ...input,
              ip: ctx.ip,
            }),
          };
        } catch (e) {
          mapError(e);
        }
      }),
    delete: authed
      .input(z.object({ id: z.string().min(1) }))
      .mutation(async ({ ctx, input }) => {
        const companyId = requireCompany(ctx.session.activeCompanyId);
        try {
          return await deleteTutor({
            companyId,
            userId: ctx.session.user.id,
            id: input.id,
            ip: ctx.ip,
          });
        } catch (e) {
          mapError(e);
        }
      }),
  }),

  course: router({
    list: authed.query(async ({ ctx }) => {
      const companyId = requireCompany(ctx.session.activeCompanyId);
      return { courses: await listCourses(companyId) };
    }),
    create: authed
      .input(
        z.object({
          name: z.string().min(1).max(200),
          code: z.string().max(30).nullable().optional(),
          description: z.string().max(2000).nullable().optional(),
          subject: z.string().max(100).nullable().optional(),
          planType: PLAN.optional(),
          fee: AMOUNT,
          lessonsPerTerm: z.number().int().min(1).max(200).nullable().optional(),
          maxLeavePerTerm: z.number().int().min(0).max(200).nullable().optional(),
          termName: z.string().max(60).nullable().optional(),
          discountType: DISCOUNT.optional(),
          discountValue: AMOUNT.optional(),
          revenueAccountCode: z.string().regex(/^\d{4}$/).nullable().optional(),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        const companyId = requireCompany(ctx.session.activeCompanyId);
        try {
          const course = await createCourse({
            companyId,
            userId: ctx.session.user.id,
            ...input,
            ip: ctx.ip,
          });
          return { course };
        } catch (e) {
          mapError(e);
        }
      }),
    update: authed
      .input(
        z.object({
          id: z.string().min(1),
          name: z.string().min(1).max(200).optional(),
          code: z.string().max(30).nullable().optional(),
          description: z.string().max(2000).nullable().optional(),
          subject: z.string().max(100).nullable().optional(),
          planType: PLAN.optional(),
          fee: AMOUNT.optional(),
          lessonsPerTerm: z.number().int().min(1).max(200).nullable().optional(),
          maxLeavePerTerm: z.number().int().min(0).max(200).nullable().optional(),
          termName: z.string().max(60).nullable().optional(),
          discountType: DISCOUNT.optional(),
          discountValue: AMOUNT.optional(),
          revenueAccountCode: z.string().regex(/^\d{4}$/).nullable().optional(),
          status: z.enum(["active", "inactive"]).optional(),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        const companyId = requireCompany(ctx.session.activeCompanyId);
        try {
          const course = await updateCourse({
            companyId,
            userId: ctx.session.user.id,
            ...input,
            ip: ctx.ip,
          });
          return { course };
        } catch (e) {
          mapError(e);
        }
      }),
    delete: authed
      .input(z.object({ id: z.string().min(1) }))
      .mutation(async ({ ctx, input }) => {
        const companyId = requireCompany(ctx.session.activeCompanyId);
        try {
          return await deleteCourse({
            companyId,
            userId: ctx.session.user.id,
            id: input.id,
            ip: ctx.ip,
          });
        } catch (e) {
          mapError(e);
        }
      }),
    assignTutor: authed
      .input(z.object({ courseId: z.string().min(1), tutorId: z.string().min(1).nullable() }))
      .mutation(async ({ ctx, input }) => {
        const companyId = requireCompany(ctx.session.activeCompanyId);
        try {
          return await assignTutorToCourse({
            companyId,
            userId: ctx.session.user.id,
            courseId: input.courseId,
            tutorId: input.tutorId,
            ip: ctx.ip,
          });
        } catch (e) {
          mapError(e);
        }
      }),
    reorder: authed
      .input(z.object({ ids: z.array(z.string().min(1)).min(1).max(2000) }))
      .mutation(async ({ ctx, input }) => {
        const companyId = requireCompany(ctx.session.activeCompanyId);
        try {
          return await reorderCourses({
            companyId,
            userId: ctx.session.user.id,
            ids: input.ids,
            ip: ctx.ip,
          });
        } catch (e) {
          mapError(e);
        }
      }),
  }),

  class: router({
    list: authed
      .input(z.object({ courseId: z.string().optional() }).optional())
      .query(async ({ ctx, input }) => {
        const companyId = requireCompany(ctx.session.activeCompanyId);
        const [classes, exceptions, extraSessions] = await Promise.all([
          listClasses(companyId, input ?? {}),
          listScheduleExceptions(companyId),
          listExtraSessions(companyId),
        ]);
        return { classes, exceptions, extraSessions };
      }),
    create: authed
      .input(
        z.object({
          courseId: z.string().min(1),
          name: z.string().min(1).max(200),
          code: z.string().max(30).nullable().optional(),
          tutorId: z.string().nullable().optional(),
          room: z.string().max(100).nullable().optional(),
          kind: z.enum(["regular", "practice"]).nullable().optional(),
          capacity: z.number().int().min(1).max(1000).nullable().optional(),
          startDate: DATE.nullable().optional(),
          endDate: DATE.nullable().optional(),
          schedules: z
            .array(
              z.object({
                weekday: z.number().int().min(0).max(6),
                startTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
                endTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
                room: z.string().max(100).nullable().optional(),
              }),
            )
            .max(30)
            .optional(),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        const companyId = requireCompany(ctx.session.activeCompanyId);
        try {
          const courseClass = await createCourseClass({
            companyId,
            userId: ctx.session.user.id,
            ...input,
            ip: ctx.ip,
          });
          return { class: courseClass };
        } catch (e) {
          mapError(e);
        }
      }),
    update: authed
      .input(
        z.object({
          id: z.string().min(1),
          code: z.string().max(30).nullable().optional(),
          name: z.string().min(1).max(200).optional(),
          tutorId: z.string().min(1).nullable().optional(),
          room: z.string().max(100).nullable().optional(),
          kind: z.enum(["regular", "practice"]).nullable().optional(),
          capacity: z.number().int().min(1).max(1000).nullable().optional(),
          startDate: DATE.nullable().optional(),
          endDate: DATE.nullable().optional(),
          status: z.enum(["active", "inactive"]).optional(),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        const companyId = requireCompany(ctx.session.activeCompanyId);
        try {
          const courseClass = await updateCourseClass({
            companyId,
            userId: ctx.session.user.id,
            ...input,
            ip: ctx.ip,
          });
          return { class: courseClass };
        } catch (e) {
          mapError(e);
        }
      }),
    delete: authed
      .input(z.object({ id: z.string().min(1) }))
      .mutation(async ({ ctx, input }) => {
        const companyId = requireCompany(ctx.session.activeCompanyId);
        try {
          return await deleteCourseClass({
            companyId,
            userId: ctx.session.user.id,
            id: input.id,
            ip: ctx.ip,
          });
        } catch (e) {
          mapError(e);
        }
      }),
    assignTutor: authed
      .input(z.object({ classId: z.string().min(1), tutorId: z.string().min(1).nullable() }))
      .mutation(async ({ ctx, input }) => {
        const companyId = requireCompany(ctx.session.activeCompanyId);
        try {
          return {
            class: await assignTutorToClass({
              companyId,
              userId: ctx.session.user.id,
              classId: input.classId,
              tutorId: input.tutorId,
              ip: ctx.ip,
            }),
          };
        } catch (e) {
          mapError(e);
        }
      }),
    reorder: authed
      .input(
        z.object({
          courseId: z.string().min(1),
          ids: z.array(z.string().min(1)).min(1).max(2000),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        const companyId = requireCompany(ctx.session.activeCompanyId);
        try {
          return await reorderClasses({
            companyId,
            userId: ctx.session.user.id,
            courseId: input.courseId,
            ids: input.ids,
            ip: ctx.ip,
          });
        } catch (e) {
          mapError(e);
        }
      }),
  }),

  /** 班別時間表：拖拉改時間／人手設定／新增／刪除 */
  schedule: router({
    update: authed
      .input(
        z.object({
          scheduleId: z.string().min(1),
          weekday: WEEKDAY,
          startTime: TIME,
          endTime: TIME,
          room: z.string().max(100).nullable().optional(),
          tutorId: z.string().min(1).nullable().optional(),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        const companyId = requireCompany(ctx.session.activeCompanyId);
        try {
          const schedule = await updateClassSchedule({
            companyId,
            userId: ctx.session.user.id,
            scheduleId: input.scheduleId,
            weekday: input.weekday,
            startTime: input.startTime,
            endTime: input.endTime,
            room: input.room,
            tutorId: input.tutorId,
            ip: ctx.ip,
          });
          return { schedule };
        } catch (e) {
          mapError(e);
        }
      }),
    create: authed
      .input(
        z.object({
          classId: z.string().min(1),
          weekday: WEEKDAY,
          startTime: TIME,
          endTime: TIME,
          room: z.string().max(100).nullable().optional(),
          tutorId: z.string().min(1).nullable().optional(),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        const companyId = requireCompany(ctx.session.activeCompanyId);
        try {
          const schedule = await createClassSchedule({
            companyId,
            userId: ctx.session.user.id,
            classId: input.classId,
            weekday: input.weekday,
            startTime: input.startTime,
            endTime: input.endTime,
            room: input.room,
            tutorId: input.tutorId,
            ip: ctx.ip,
          });
          return { schedule };
        } catch (e) {
          mapError(e);
        }
      }),
    delete: authed
      .input(z.object({ scheduleId: z.string().min(1) }))
      .mutation(async ({ ctx, input }) => {
        const companyId = requireCompany(ctx.session.activeCompanyId);
        try {
          return await deleteClassSchedule({
            companyId,
            userId: ctx.session.user.id,
            scheduleId: input.scheduleId,
            ip: ctx.ip,
          });
        } catch (e) {
          mapError(e);
        }
      }),
  }),

  lesson: router({
    list: authed
      .input(z.object({ month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/) }))
      .query(async ({ ctx, input }) => {
        const companyId = requireCompany(ctx.session.activeCompanyId);
        try {
          return { lessons: await listMonthLessons(companyId, input.month) };
        } catch (e) {
          mapError(e);
        }
      }),
    upsertTopic: authed
      .input(
        z.object({
          classId: z.string().min(1),
          date: DATE,
          topic: z.string().max(200).nullable(),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        const companyId = requireCompany(ctx.session.activeCompanyId);
        try {
          return await upsertLessonTopic({
            companyId,
            userId: ctx.session.user.id,
            ...input,
            ip: ctx.ip,
          });
        } catch (e) {
          mapError(e);
        }
      }),
  }),

  /** 月曆單日堂：循環堂例外（拖日／改時間／取消）＋ 單日落堂（複製貼上／新增） */
  calendar: router({
    exception: router({
      upsert: authed
        .input(
          z.object({
            scheduleId: z.string().min(1),
            originalDate: DATE,
            newDate: DATE.nullable(),
            newStartTime: TIME.nullable().optional(),
            newEndTime: TIME.nullable().optional(),
            note: z.string().max(200).nullable().optional(),
          }),
        )
        .mutation(async ({ ctx, input }) => {
          const companyId = requireCompany(ctx.session.activeCompanyId);
          try {
            return await upsertScheduleException({
              companyId,
              userId: ctx.session.user.id,
              ...input,
              ip: ctx.ip,
            });
          } catch (e) {
            mapError(e);
          }
        }),
      update: authed
        .input(
          z.object({
            id: z.string().min(1),
            newDate: DATE.nullable(),
            newStartTime: TIME.nullable().optional(),
            newEndTime: TIME.nullable().optional(),
            note: z.string().max(200).nullable().optional(),
          }),
        )
        .mutation(async ({ ctx, input }) => {
          const companyId = requireCompany(ctx.session.activeCompanyId);
          try {
            return await updateScheduleException({
              companyId,
              userId: ctx.session.user.id,
              ...input,
              ip: ctx.ip,
            });
          } catch (e) {
            mapError(e);
          }
        }),
      remove: authed
        .input(z.object({ id: z.string().min(1) }))
        .mutation(async ({ ctx, input }) => {
          const companyId = requireCompany(ctx.session.activeCompanyId);
          try {
            return await removeScheduleException({
              companyId,
              userId: ctx.session.user.id,
              id: input.id,
              ip: ctx.ip,
            });
          } catch (e) {
            mapError(e);
          }
        }),
    }),
    extra: router({
      create: authed
        .input(
          z.object({
            classId: z.string().min(1),
            date: DATE,
            startTime: TIME,
            endTime: TIME,
            note: z.string().max(200).nullable().optional(),
          }),
        )
        .mutation(async ({ ctx, input }) => {
          const companyId = requireCompany(ctx.session.activeCompanyId);
          try {
            return await createExtraSession({
              companyId,
              userId: ctx.session.user.id,
              ...input,
              ip: ctx.ip,
            });
          } catch (e) {
            mapError(e);
          }
        }),
      update: authed
        .input(
          z.object({
            id: z.string().min(1),
            date: DATE,
            startTime: TIME,
            endTime: TIME,
            note: z.string().max(200).nullable().optional(),
          }),
        )
        .mutation(async ({ ctx, input }) => {
          const companyId = requireCompany(ctx.session.activeCompanyId);
          try {
            return await updateExtraSession({
              companyId,
              userId: ctx.session.user.id,
              ...input,
              ip: ctx.ip,
            });
          } catch (e) {
            mapError(e);
          }
        }),
      delete: authed
        .input(z.object({ id: z.string().min(1) }))
        .mutation(async ({ ctx, input }) => {
          const companyId = requireCompany(ctx.session.activeCompanyId);
          try {
            return await deleteExtraSession({
              companyId,
              userId: ctx.session.user.id,
              id: input.id,
              ip: ctx.ip,
            });
          } catch (e) {
            mapError(e);
          }
        }),
    }),
  }),

  enrollment: router({
    list: authed
      .input(
        z
          .object({
            status: z.enum(["ACTIVE", "PAUSED", "COMPLETED", "CANCELLED"]).optional(),
            studentId: z.string().optional(),
          })
          .optional(),
      )
      .query(async ({ ctx, input }) => {
        const companyId = requireCompany(ctx.session.activeCompanyId);
        return { enrollments: await listEnrollments(companyId, input ?? {}) };
      }),
    /** 堂數餘額／扣堂 + 請假配額（全部報讀） */
    balances: authed
      .input(
        z
          .object({
            status: z.enum(["ACTIVE", "PAUSED", "COMPLETED", "CANCELLED"]).optional(),
            studentId: z.string().optional(),
          })
          .optional(),
      )
      .query(async ({ ctx, input }) => {
        const companyId = requireCompany(ctx.session.activeCompanyId);
        return {
          balances: await computeEnrollmentBalances(companyId, {
            status: input?.status,
            studentIds: input?.studentId ? [input.studentId] : undefined,
          }),
        };
      }),
    /** 單一報讀堂數餘額／請假配額 */
    balance: authed
      .input(z.object({ enrollmentId: z.string().min(1) }))
      .query(async ({ ctx, input }) => {
        const companyId = requireCompany(ctx.session.activeCompanyId);
        const [balance] = await computeEnrollmentBalances(companyId, {
          enrollmentId: input.enrollmentId,
        });
        if (!balance) throw new TRPCError({ code: "NOT_FOUND", message: "找不到報讀紀錄" });
        return { balance };
      }),
    create: authed
      .input(
        z.object({
          studentId: z.string().optional(),
          studentRef: z.string().optional(),
          courseId: z.string().optional(),
          courseCode: z.string().optional(),
          classId: z.string().nullable().optional(),
          classCode: z.string().nullable().optional(),
          guardianId: z.string().nullable().optional(),
          planType: PLAN.optional(),
          fee: AMOUNT.optional(),
          discountType: DISCOUNT.optional(),
          discountValue: AMOUNT.optional(),
          lessonsPerPeriod: z.number().int().min(1).max(200).nullable().optional(),
          termName: z.string().max(60).nullable().optional(),
          billingDay: z.number().int().min(1).max(28).optional(),
          startDate: DATE,
          endDate: DATE.nullable().optional(),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        const companyId = requireCompany(ctx.session.activeCompanyId);
        try {
          const enrollment = await enrollStudent({
            companyId,
            userId: ctx.session.user.id,
            ...input,
            ip: ctx.ip,
          });
          return { enrollment };
        } catch (e) {
          mapError(e);
        }
      }),
    update: authed
      .input(
        z.object({
          id: z.string().min(1),
          fee: AMOUNT.optional(),
          discountType: DISCOUNT.optional(),
          discountValue: AMOUNT.optional(),
          lessonsPerPeriod: z.number().int().min(1).max(200).nullable().optional(),
          termName: z.string().max(60).nullable().optional(),
          billingDay: z.number().int().min(1).max(28).optional(),
          startDate: DATE.optional(),
          endDate: DATE.nullable().optional(),
          classId: z.string().min(1).nullable().optional(),
          guardianId: z.string().min(1).nullable().optional(),
          status: z.enum(["ACTIVE", "PAUSED", "COMPLETED", "CANCELLED"]).optional(),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        const companyId = requireCompany(ctx.session.activeCompanyId);
        try {
          const enrollment = await updateEnrollment({
            companyId,
            userId: ctx.session.user.id,
            ...input,
            ip: ctx.ip,
          });
          return { enrollment };
        } catch (e) {
          mapError(e);
        }
      }),
    delete: authed
      .input(z.object({ id: z.string().min(1) }))
      .mutation(async ({ ctx, input }) => {
        const companyId = requireCompany(ctx.session.activeCompanyId);
        try {
          return await deleteEnrollment({
            companyId,
            userId: ctx.session.user.id,
            id: input.id,
            ip: ctx.ip,
          });
        } catch (e) {
          mapError(e);
        }
      }),
  }),

  tuition: router({
    list: authed
      .input(
        z
          .object({
            period: z.string().max(60).optional(),
            status: z.string().max(20).optional(),
            studentId: z.string().optional(),
          })
          .optional(),
      )
      .query(async ({ ctx, input }) => {
        const companyId = requireCompany(ctx.session.activeCompanyId);
        return { invoices: await listTuitionInvoices(companyId, input ?? {}) };
      }),
    generate: authed
      .input(
        z.object({
          enrollmentId: z.string().optional(),
          enrollmentNo: z.string().optional(),
          period: z.string().min(1).max(60),
          issueDate: DATE.optional(),
          dueDate: DATE.nullable().optional(),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        const companyId = requireCompany(ctx.session.activeCompanyId);
        try {
          return await generateTuitionInvoice({
            companyId,
            userId: ctx.session.user.id,
            ...input,
            ip: ctx.ip,
          });
        } catch (e) {
          mapError(e);
        }
      }),
    /** 逾期／過期學費催繳（OWNER/ADMIN）：建立＋寄出學生＋家長通知（7 日內去重） */
    remindOverdue: admin
      .input(z.object({ asOf: DATE.optional() }).optional())
      .mutation(async ({ ctx, input }) => {
        const companyId = requireCompany(ctx.session.activeCompanyId);
        try {
          return await generateOverdueNotifications({
            companyId,
            userId: ctx.session.user.id,
            asOf: input?.asOf ?? null,
            ip: ctx.ip,
          });
        } catch (e) {
          mapError(e);
        }
      }),
    void: authed
      .input(z.object({ invoiceId: z.string().min(1), reason: z.string().max(500).nullable().optional() }))
      .mutation(async ({ ctx, input }) => {
        const companyId = requireCompany(ctx.session.activeCompanyId);
        try {
          return await voidTuitionInvoice({
            companyId,
            userId: ctx.session.user.id,
            invoiceId: input.invoiceId,
            reason: input.reason ?? null,
            ip: ctx.ip,
          });
        } catch (e) {
          mapError(e);
        }
      }),
  }),

  receipt: router({
    list: authed
      .input(z.object({ status: z.string().max(20).optional() }).optional())
      .query(async ({ ctx, input }) => {
        const companyId = requireCompany(ctx.session.activeCompanyId);
        return { receipts: await listTuitionReceipts(companyId, input ?? {}) };
      }),
    create: authed
      .input(
        z.object({
          invoiceDocNo: z.string().max(60).nullable().optional(),
          amount: AMOUNT,
          paymentDate: DATE.nullable().optional(),
          payerName: z.string().max(120).nullable().optional(),
          studentName: z.string().max(120).nullable().optional(),
          bankRef: z.string().max(120).nullable().optional(),
          rawText: z.string().max(5000).nullable().optional(),
          sourceFilename: z.string().max(255).nullable().optional(),
          sourceSha256: z.string().max(64).nullable().optional(),
          extractedJson: z.unknown().optional(),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        const companyId = requireCompany(ctx.session.activeCompanyId);
        try {
          return await createTuitionReceipt({
            companyId,
            userId: ctx.session.user.id,
            ...input,
            ip: ctx.ip,
          });
        } catch (e) {
          mapError(e);
        }
      }),
    attach: authed
      .input(z.object({ id: z.string(), invoiceDocNo: z.string().min(1) }))
      .mutation(async ({ ctx, input }) => {
        const companyId = requireCompany(ctx.session.activeCompanyId);
        try {
          const receipt = await attachTuitionReceiptInvoice({
            companyId,
            userId: ctx.session.user.id,
            receiptId: input.id,
            invoiceDocNo: input.invoiceDocNo,
            ip: ctx.ip,
          });
          return { receipt };
        } catch (e) {
          mapError(e);
        }
      }),
    confirm: authed
      .input(
        z.object({
          id: z.string(),
          bankAccountCode: z.enum(["1101", "1102"]).optional(),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        const companyId = requireCompany(ctx.session.activeCompanyId);
        try {
          return await confirmTuitionReceipt({
            companyId,
            userId: ctx.session.user.id,
            receiptId: input.id,
            bankAccountCode: input.bankAccountCode,
            ip: ctx.ip,
          });
        } catch (e) {
          mapError(e);
        }
      }),
    reject: authed
      .input(z.object({ id: z.string(), reason: z.string().max(500).nullable().optional() }))
      .mutation(async ({ ctx, input }) => {
        const companyId = requireCompany(ctx.session.activeCompanyId);
        try {
          const receipt = await rejectTuitionReceipt({
            companyId,
            userId: ctx.session.user.id,
            receiptId: input.id,
            reason: input.reason ?? null,
            ip: ctx.ip,
          });
          return { receipt };
        } catch (e) {
          mapError(e);
        }
      }),
    refund: authed
      .input(
        z.object({
          receiptId: z.string().min(1),
          reason: z.string().max(500).nullable().optional(),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        const companyId = requireCompany(ctx.session.activeCompanyId);
        try {
          return await refundTuitionReceipt({
            companyId,
            userId: ctx.session.user.id,
            receiptId: input.receiptId,
            reason: input.reason ?? null,
            ip: ctx.ip,
          });
        } catch (e) {
          mapError(e);
        }
      }),
  }),

  payment: router({
    createLink: authed
      .input(z.object({ invoiceId: z.string().min(1) }))
      .mutation(async ({ ctx, input }) => {
        const companyId = requireCompany(ctx.session.activeCompanyId);
        try {
          return await createTuitionPaymentLink({
            companyId,
            userId: ctx.session.user.id,
            invoiceId: input.invoiceId,
            ip: ctx.ip,
          });
        } catch (e) {
          mapError(e);
        }
      }),
  }),

  attendance: router({
    list: authed
      .input(
        z
          .object({
            enrollmentId: z.string().optional(),
            studentId: z.string().optional(),
            sessionDate: DATE.optional(),
          })
          .optional(),
      )
      .query(async ({ ctx, input }) => {
        const companyId = requireCompany(ctx.session.activeCompanyId);
        return { records: await listAttendance(companyId, input ?? {}) };
      }),
    summary: authed
      .input(
        z
          .object({
            from: DATE.optional(),
            to: DATE.optional(),
            classId: z.string().optional(),
            enrollmentId: z.string().optional(),
          })
          .optional(),
      )
      .query(async ({ ctx, input }) => {
        const companyId = requireCompany(ctx.session.activeCompanyId);
        try {
          return await getAttendanceSummary({
            companyId,
            from: input?.from ?? null,
            to: input?.to ?? null,
            classId: input?.classId ?? null,
            enrollmentId: input?.enrollmentId ?? null,
          });
        } catch (e) {
          mapError(e);
        }
      }),
    record: authed
      .input(
        z.object({
          enrollmentId: z.string().optional(),
          enrollmentNo: z.string().optional(),
          sessionDate: DATE,
          status: z.enum(["PRESENT", "ABSENT", "LATE", "LEAVE", "MAKEUP"]),
          remark: z.string().max(500).nullable().optional(),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        const companyId = requireCompany(ctx.session.activeCompanyId);
        try {
          const recorder =
            ctx.session.user.name?.trim() || ctx.session.user.email?.trim() || ctx.session.user.id;
          const record = await recordAttendance({
            companyId,
            userId: ctx.session.user.id,
            recordedBy: recorder,
            ...input,
            ip: ctx.ip,
          });
          return { record };
        } catch (e) {
          mapError(e);
        }
      }),
  }),

  makeup: router({
    list: authed
      .input(z.object({ enrollmentId: z.string().optional() }).optional())
      .query(async ({ ctx, input }) => {
        const companyId = requireCompany(ctx.session.activeCompanyId);
        return { makeups: await listMakeups(companyId, input ?? {}) };
      }),
    suggest: authed
      .input(
        z.object({
          enrollmentId: z.string().min(1),
          originalDate: DATE,
          ignoreMakeupId: z.string().optional(),
        }),
      )
      .query(async ({ ctx, input }) => {
        const companyId = requireCompany(ctx.session.activeCompanyId);
        try {
          return { slots: await suggestMakeupSlots({ companyId, ...input }) };
        } catch (e) {
          mapError(e);
        }
      }),
    schedule: authed
      .input(
        z.object({
          enrollmentId: z.string().optional(),
          enrollmentNo: z.string().optional(),
          originalDate: DATE.nullable().optional(),
          makeupDate: DATE,
          classId: z.string().nullable().optional(),
          remark: z.string().max(500).nullable().optional(),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        const companyId = requireCompany(ctx.session.activeCompanyId);
        try {
          const makeup = await scheduleMakeup({
            companyId,
            userId: ctx.session.user.id,
            ...input,
          });
          return { makeup };
        } catch (e) {
          mapError(e);
        }
      }),
    reschedule: authed
      .input(
        z.object({
          id: z.string().min(1),
          makeupDate: DATE,
          classId: z.string().nullable().optional(),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        const companyId = requireCompany(ctx.session.activeCompanyId);
        try {
          const makeup = await rescheduleMakeup({
            companyId,
            userId: ctx.session.user.id,
            makeupId: input.id,
            makeupDate: input.makeupDate,
            classId: input.classId,
            ip: ctx.ip,
          });
          return { makeup };
        } catch (e) {
          mapError(e);
        }
      }),
    update: authed
      .input(
        z.object({
          id: z.string(),
          status: z.enum(["completed", "cancelled"]),
          recordAttendance: z.boolean().optional(),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        const companyId = requireCompany(ctx.session.activeCompanyId);
        try {
          const makeup = await updateMakeupStatus({
            companyId,
            userId: ctx.session.user.id,
            makeupId: input.id,
            status: input.status,
            recordAttendance: input.recordAttendance === true,
          });
          return { makeup };
        } catch (e) {
          mapError(e);
        }
      }),
  }),

  /** 往來對象（家長／付款人）：用於家長對帳單及貿易文件 */
  party: router({
    list: authed.query(async ({ ctx }) => {
      const companyId = requireCompany(ctx.session.activeCompanyId);
      return { parties: await listParties(companyId) };
    }),
  }),

  /** 家長月結對帳單 PDF */
  statement: router({
    pdf: authed
      .input(z.object({ partyId: z.string().min(1), period: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "期間格式應為 YYYY-MM") }))
      .query(async ({ ctx, input }) => {
        const companyId = requireCompany(ctx.session.activeCompanyId);
        try {
          const result = await generateParentStatementPdf({ companyId, ...input });
          return {
            filename: result.filename,
            sha256: result.sha256,
            sizeBytes: result.sizeBytes,
            pdfBase64: result.buffer.toString("base64"),
          };
        } catch (e) {
          mapError(e);
        }
      }),
  }),

  /** 月曆時間表 PDF（月份月格：星期一至日 × 每週；可選 classId） */
  timetable: router({
    pdf: authed
      .input(
        z
          .object({
            month: z
              .string()
              .regex(/^\d{4}-(0[1-9]|1[0-2])$/, "月份格式應為 YYYY-MM")
              .optional(),
            classId: z.string().optional(),
            title: z.string().max(120).optional(),
          })
          .optional(),
      )
      .query(async ({ ctx, input }) => {
        const companyId = requireCompany(ctx.session.activeCompanyId);
        try {
          const result = await generateTimetableMonthPdf({
            companyId,
            month: input?.month ?? null,
            classId: input?.classId ?? null,
            title: input?.title ?? null,
          });
          return {
            filename: result.filename,
            month: result.month,
            totalLessons: result.totalLessons,
            activeDays: result.activeDays,
            sha256: result.sha256,
            sizeBytes: result.sizeBytes,
            pdfBase64: result.buffer.toString("base64"),
          };
        } catch (e) {
          mapError(e);
        }
      }),
    /** 舊版：班別清單式時間表 PDF（保留向後兼容） */
    listPdf: authed
      .input(z.object({ classId: z.string().optional(), title: z.string().max(120).optional() }).optional())
      .query(async ({ ctx, input }) => {
        const companyId = requireCompany(ctx.session.activeCompanyId);
        try {
          const result = await generateTimetablePdf({
            companyId,
            classId: input?.classId ?? null,
            title: input?.title ?? null,
          });
          return {
            filename: result.filename,
            sha256: result.sha256,
            sizeBytes: result.sizeBytes,
            pdfBase64: result.buffer.toString("base64"),
          };
        } catch (e) {
          mapError(e);
        }
      }),
  }),

  /** 雲端通知 */
  notifications: router({
    list: authed
      .input(
        z
          .object({
            kind: z.string().max(40).optional(),
            status: z.string().max(20).optional(),
            limit: z.number().int().min(1).max(500).optional(),
          })
          .optional(),
      )
      .query(async ({ ctx, input }) => {
        const companyId = requireCompany(ctx.session.activeCompanyId);
        return { notifications: await listNotifications(companyId, input ?? {}) };
      }),
    send: admin
      .input(z.object({ id: z.string().min(1) }))
      .mutation(async ({ ctx, input }) => {
        const companyId = requireCompany(ctx.session.activeCompanyId);
        try {
          return await sendNotificationNow({
            companyId,
            userId: ctx.session.user.id,
            notificationId: input.id,
            ip: ctx.ip,
          });
        } catch (e) {
          mapError(e);
        }
      }),
    retry: admin
      .input(z.object({ id: z.string().min(1) }))
      .mutation(async ({ ctx, input }) => {
        const companyId = requireCompany(ctx.session.activeCompanyId);
        try {
          return await sendNotificationNow({
            companyId,
            userId: ctx.session.user.id,
            notificationId: input.id,
            ip: ctx.ip,
          });
        } catch (e) {
          mapError(e);
        }
      }),
    generateOverdue: admin
      .input(z.object({ asOf: DATE.optional() }).optional())
      .mutation(async ({ ctx, input }) => {
        const companyId = requireCompany(ctx.session.activeCompanyId);
        try {
          return await generateOverdueNotifications({
            companyId,
            userId: ctx.session.user.id,
            asOf: input?.asOf ?? null,
            ip: ctx.ip,
          });
        } catch (e) {
          mapError(e);
        }
      }),
  }),

  /** 課程預約 */
  booking: router({
    list: authed
      .input(
        z
          .object({
            status: z.string().max(20).optional(),
            source: z.string().max(10).optional(),
          })
          .optional(),
      )
      .query(async ({ ctx, input }) => {
        const companyId = requireCompany(ctx.session.activeCompanyId);
        return { bookings: await listBookings(companyId, input ?? {}) };
      }),
    create: authed
      .input(
        z.object({
          studentName: z.string().min(1).max(80),
          phone: z.string().min(1).max(40),
          email: z.string().max(254).nullable().optional(),
          courseId: z.string().nullable().optional(),
          preferredDate: DATE.nullable().optional(),
          preferredTime: TIME.nullable().optional(),
          notes: z.string().max(500).nullable().optional(),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        const companyId = requireCompany(ctx.session.activeCompanyId);
        try {
          return await createBooking({
            companyId,
            userId: ctx.session.user.id,
            ...input,
            email: input.email ?? null,
            courseId: input.courseId ?? null,
            preferredDate: input.preferredDate ?? null,
            preferredTime: input.preferredTime ?? null,
            notes: input.notes ?? null,
            source: "STAFF",
            ip: ctx.ip,
          });
        } catch (e) {
          mapError(e);
        }
      }),
    updateStatus: authed
      .input(z.object({ id: z.string().min(1), status: z.enum(BOOKING_STATUSES) }))
      .mutation(async ({ ctx, input }) => {
        const companyId = requireCompany(ctx.session.activeCompanyId);
        try {
          return await updateBookingStatus({
            companyId,
            userId: ctx.session.user.id,
            id: input.id,
            status: input.status,
            ip: ctx.ip,
          });
        } catch (e) {
          mapError(e);
        }
      }),
    delete: authed
      .input(z.object({ id: z.string().min(1) }))
      .mutation(async ({ ctx, input }) => {
        const companyId = requireCompany(ctx.session.activeCompanyId);
        try {
          return await deleteBooking({
            companyId,
            userId: ctx.session.user.id,
            id: input.id,
            ip: ctx.ip,
          });
        } catch (e) {
          mapError(e);
        }
      }),
  }),

  /** 會員會籍 */
  membership: router({
    list: authed
      .input(z.object({ tier: z.string().max(20).optional() }).optional())
      .query(async ({ ctx, input }) => {
        const companyId = requireCompany(ctx.session.activeCompanyId);
        return { memberships: await listMemberships(companyId, input ?? {}) };
      }),
    create: authed
      .input(
        z.object({
          studentId: z.string().min(1),
          tier: z.enum(MEMBERSHIP_TIERS).optional(),
          points: z.number().int().min(0).max(10_000_000).optional(),
          joinedAt: DATE.nullable().optional(),
          expiresAt: DATE.nullable().optional(),
          notes: z.string().max(500).nullable().optional(),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        const companyId = requireCompany(ctx.session.activeCompanyId);
        try {
          return await createMembership({
            companyId,
            userId: ctx.session.user.id,
            ...input,
            joinedAt: input.joinedAt ?? null,
            expiresAt: input.expiresAt ?? null,
            notes: input.notes ?? null,
            ip: ctx.ip,
          });
        } catch (e) {
          mapError(e);
        }
      }),
    update: authed
      .input(
        z.object({
          id: z.string().min(1),
          tier: z.enum(MEMBERSHIP_TIERS).optional(),
          points: z.number().int().min(0).max(10_000_000).optional(),
          joinedAt: DATE.nullable().optional(),
          expiresAt: DATE.nullable().optional(),
          notes: z.string().max(500).nullable().optional(),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        const companyId = requireCompany(ctx.session.activeCompanyId);
        try {
          const { id, ...patch } = input;
          return await updateMembership({
            companyId,
            userId: ctx.session.user.id,
            id,
            ...patch,
            ip: ctx.ip,
          });
        } catch (e) {
          mapError(e);
        }
      }),
    delete: authed
      .input(z.object({ id: z.string().min(1) }))
      .mutation(async ({ ctx, input }) => {
        const companyId = requireCompany(ctx.session.activeCompanyId);
        try {
          return await deleteMembership({
            companyId,
            userId: ctx.session.user.id,
            id: input.id,
            ip: ctx.ip,
          });
        } catch (e) {
          mapError(e);
        }
      }),
  }),

  /** 家長 Portal 連結（token 只回傳一次，DB 只存 SHA-256） */
  parentToken: router({
    list: authed
      .input(z.object({ guardianId: z.string().optional() }).optional())
      .query(async ({ ctx, input }) => {
        const companyId = requireCompany(ctx.session.activeCompanyId);
        return {
          tokens: await listParentAccessTokens({
            companyId,
            guardianId: input?.guardianId,
          }),
        };
      }),
    create: authed
      .input(
        z.object({
          guardianId: z.string().min(1),
          label: z.string().max(120).nullable().optional(),
          expiresInDays: z.number().int().min(1).max(3650).nullable().optional(),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        const companyId = requireCompany(ctx.session.activeCompanyId);
        try {
          const token = await createParentAccessToken({
            companyId,
            userId: ctx.session.user.id,
            ...input,
          });
          return { token };
        } catch (e) {
          mapError(e);
        }
      }),
    revoke: authed
      .input(z.object({ tokenId: z.string().min(1) }))
      .mutation(async ({ ctx, input }) => {
        const companyId = requireCompany(ctx.session.activeCompanyId);
        try {
          const token = await revokeParentAccessToken({
            companyId,
            userId: ctx.session.user.id,
            tokenId: input.tokenId,
          });
          return { token };
        } catch (e) {
          mapError(e);
        }
      }),
  }),

  /** 導師 App 連結（token 只回傳一次，DB 只存 SHA-256） */
  tutorToken: router({
    list: authed
      .input(z.object({ tutorId: z.string().optional() }).optional())
      .query(async ({ ctx, input }) => {
        const companyId = requireCompany(ctx.session.activeCompanyId);
        return {
          tokens: await listTutorAccessTokens({ companyId, tutorId: input?.tutorId }),
        };
      }),
    create: authed
      .input(
        z.object({
          tutorId: z.string().min(1),
          label: z.string().max(120).nullable().optional(),
          expiresInDays: z.number().int().min(1).max(3650).nullable().optional(),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        const companyId = requireCompany(ctx.session.activeCompanyId);
        try {
          const token = await createTutorAccessToken({
            companyId,
            userId: ctx.session.user.id,
            ...input,
          });
          return { token };
        } catch (e) {
          mapError(e);
        }
      }),
    revoke: authed
      .input(z.object({ tokenId: z.string().min(1) }))
      .mutation(async ({ ctx, input }) => {
        const companyId = requireCompany(ctx.session.activeCompanyId);
        try {
          const token = await revokeTutorAccessToken({
            companyId,
            userId: ctx.session.user.id,
            tokenId: input.tokenId,
          });
          return { token };
        } catch (e) {
          mapError(e);
        }
      }),
  }),
});
