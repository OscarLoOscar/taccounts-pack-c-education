import fs from 'node:fs';
import type { Command } from 'commander';
import { paths } from '../config.ts';
import { formatCents, parseHKDToCents } from '../lib/money.ts';
import { todayISO } from '../lib/dates.ts';
import { withCompany, withCompanyAsync } from '../services/company-context.ts';
import {
  addClassSchedule,
  createClass,
  createCourse,
  createStudent,
  createTutor,
  describeClassSchedule,
  describeFeePlan,
  DISCOUNT_TYPES,
  enrollStudent,
  linkGuardianToStudent,
  listClasses,
  listCourses,
  listEnrollments,
  listStudents,
  listStudentGuardians,
  listTutors,
  PLAN_TYPES,
  resolveClass,
  resolveCourse,
  resolveStudent,
  setEnrollmentStatus,
  setStudentStatus,
  updateEnrollmentFeePlan,
  type DiscountType,
  type PlanType,
} from '../services/education.ts';
import {
  generateTuitionInvoice,
  getTuitionInvoice,
  listTuitionInvoices,
  runTuitionBilling,
  tuitionSummary,
} from '../services/tuition.ts';
import {
  attachTuitionReceiptInvoice,
  confirmTuitionReceipt,
  ingestTuitionReceipt,
  listTuitionReceipts,
  rejectTuitionReceipt,
} from '../services/education-receipts.ts';
import {
  buildOverdueReminderMessage,
  listNotifications,
  markNotificationSent,
  overdueTuition,
  queueOverdueReminders,
} from '../services/education-reminders.ts';
import {
  attendanceSummary,
  buildClassReminderMessage,
  cancelMakeup,
  completeMakeup,
  listAttendance,
  listMakeups,
  queueClassReminders,
  queueTuitionInvoiceNotification,
  queueTuitionReceiptNotification,
  recordAttendance,
  recordLeave,
  rollCall,
  scheduleMakeup,
} from '../services/education-classroom.ts';
import {
  renderParentStatementPdf,
  renderTimetablePdf,
  renderTuitionInvoicePdf,
} from '../pdf/education.ts';
import { closePdfRenderer } from '../pdf/render.ts';
import { closeTesseract } from '../ocr/tesseract.ts';

function collect(value: string, previous: string[] = []): string[] {
  return [...previous, value];
}

function parsePlanType(value: string | undefined): PlanType | undefined {
  if (!value) return undefined;
  if (!PLAN_TYPES.includes(value as PlanType)) {
    throw new Error(`Unsupported plan: ${value} (per_lesson|monthly|per_term)`);
  }
  return value as PlanType;
}

function parseDiscountType(value: string | undefined): DiscountType | undefined {
  if (!value) return undefined;
  if (!DISCOUNT_TYPES.includes(value as DiscountType)) {
    throw new Error(`Unsupported discount type: ${value} (none|percent|fixed)`);
  }
  return value as DiscountType;
}

function parseDiscountValue(
  type: string | undefined,
  value: string | undefined,
): number | undefined {
  if (value === undefined) return undefined;
  const resolvedType = parseDiscountType(type) ?? 'none';
  if (resolvedType === 'fixed') return parseHKDToCents(value);
  return Number(value);
}

function parseWeekday(value: string | number): number {
  const text = String(value ?? '').trim();
  const map: Record<string, number> = {
    日: 0, 天: 0, 星期日: 0, 星期天: 0, 週日: 0, 周日: 0,
    一: 1, 星期一: 1, 週一: 1, 周一: 1,
    二: 2, 星期二: 2, 週二: 2, 周二: 2,
    三: 3, 星期三: 3, 週三: 3, 周三: 3,
    四: 4, 星期四: 4, 週四: 4, 周四: 4,
    五: 5, 星期五: 5, 週五: 5, 周五: 5,
    六: 6, 星期六: 6, 週六: 6, 周六: 6,
  };
  if (text in map) return map[text]!;
  return Number(text);
}

export function parseScheduleSpec(spec: string): Array<{
  weekday: number;
  startTime: string;
  endTime: string;
}> {
  return String(spec ?? '')
    .split(/[,，]/)
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const match = part.match(/^(\S+)\s+(\d{1,2}:\d{2})\s*[-~]\s*(\d{1,2}:\d{2})$/);
      if (!match) {
        throw new Error(
          `Invalid schedule "${part}" (expected "1 16:00-17:00" or "三 16:00-17:00").`,
        );
      }
      return {
        weekday: parseWeekday(match[1]!),
        startTime: match[2]!,
        endTime: match[3]!,
      };
    });
}

function printJson(value: unknown, json?: boolean): boolean {
  if (!json) return false;
  console.log(JSON.stringify(value, null, 2));
  return true;
}

type CompanyOptions = { company: string; json?: boolean };

export function registerEducation(program: Command): void {
  const education = program
    .command('education')
    .description('教育／課程管理：學生、家長、課程、班別、報讀、學費單、收據核對、點名');

  // ── students ──────────────────────────────────────────────────────────
  const student = education.command('student').description('學生主檔');

  student
    .command('add')
    .description('新增學生（可同時新增主要家長及 Connection Party）')
    .requiredOption('--company <code>')
    .requiredOption('--name <name>')
    .option('--name-en <name>')
    .option('--dob <YYYY-MM-DD>')
    .option('--school <school>')
    .option('--phone <phone>')
    .option('--email <email>')
    .option('--notes <notes>')
    .option('--guardian-name <name>')
    .option('--guardian-phone <phone>')
    .option('--guardian-email <email>')
    .option('--relationship <relationship>', 'e.g. 母親／父親')
    .option('--json', 'Output JSON')
    .action((options: CompanyOptions & Record<string, string | undefined>) => {
      withCompany(paths, options.company, ({ db }) => {
        const result = createStudent(db, {
          name: options.name!,
          nameEn: options.nameEn,
          dateOfBirth: options.dob,
          school: options.school,
          phone: options.phone,
          email: options.email,
          notes: options.notes,
          guardian: options.guardianName
            ? {
                name: options.guardianName,
                phone: options.guardianPhone,
                whatsappPhone: options.guardianPhone,
                email: options.guardianEmail,
                relationship: options.relationship,
              }
            : undefined,
        });
        if (
          printJson(
            {
              student: result.student,
              guardian: result.guardian,
              guardians: listStudentGuardians(db, result.student.id),
            },
            options.json,
          )
        ) return;
        console.log(
          `Student ${result.student.student_no} ${result.student.name}${result.guardian ? ` (guardian: ${result.guardian.name} ${result.guardian.whatsapp_phone ?? ''})` : ''}`,
        );
      });
    });

  student
    .command('list')
    .description('學生清單')
    .requiredOption('--company <code>')
    .option('--status <status>')
    .option('--json')
    .action((options: CompanyOptions & { status?: string }) => {
      withCompany(paths, options.company, ({ db }) => {
        const students = listStudents(db, { status: options.status });
        if (printJson({ students }, options.json)) return;
        if (!students.length) {
          console.log('No students.');
          return;
        }
        for (const row of students) {
          console.log(
            `${row.student_no}\t${row.name}\t${row.status}\t${row.guardian_name ?? '-'}\t${row.guardian_whatsapp ?? '-'}`,
          );
        }
      });
    });

  student
    .command('show')
    .description('學生資料')
    .requiredOption('--company <code>')
    .requiredOption('--student <ref>')
    .option('--json')
    .action((options: CompanyOptions & { student: string }) => {
      withCompany(paths, options.company, ({ db }) => {
        const row = resolveStudent(db, options.student);
        const guardians = listStudentGuardians(db, row.id);
        const enrollments = listEnrollments(db, { studentRef: row.id });
        if (printJson({ student: row, guardians, enrollments }, options.json)) return;
        console.log(`${row.student_no} ${row.name} [${row.status}]`);
        for (const link of guardians) {
          console.log(
            `  Guardian: ${link.guardian.name} ${link.guardian.whatsapp_phone ?? link.guardian.phone ?? '-'}${link.is_primary ? ' (primary)' : ''}`,
          );
        }
        for (const enrollment of enrollments) {
          console.log(
            `  Enrollment: ${enrollment.enrollment_no} ${enrollment.course_name}${enrollment.class_name ? ` / ${enrollment.class_name}` : ''} [${enrollment.status}] ${formatCents(enrollment.net_fee_cents)}`,
          );
        }
      });
    });

  student
    .command('status')
    .description('更新學生狀態')
    .requiredOption('--company <code>')
    .requiredOption('--student <ref>')
    .requiredOption('--status <status>', 'active|inactive|graduated')
    .option('--json')
    .action((options: CompanyOptions & { student: string; status: string }) => {
      withCompany(paths, options.company, ({ db }) => {
        const row = setStudentStatus(
          db,
          options.student,
          options.status as 'active' | 'inactive' | 'graduated',
        );
        if (printJson({ student: row }, options.json)) return;
        console.log(`Student ${row.student_no} ${row.name} → ${row.status}`);
      });
    });

  // ── guardians ─────────────────────────────────────────────────────────
  const guardian = education.command('guardian').description('家長／監護人');

  guardian
    .command('link')
    .description('連結家長與學生（建立／重用 Customer Party）')
    .requiredOption('--company <code>')
    .requiredOption('--student <ref>')
    .requiredOption('--guardian <ref>')
    .option('--relationship <relationship>')
    .option('--primary', 'Set as primary guardian')
    .option('--json')
    .action(
      (
        options: CompanyOptions & {
          student: string;
          guardian: string;
          relationship?: string;
          primary?: boolean;
        },
      ) => {
        withCompany(paths, options.company, ({ db }) => {
          const student = resolveStudent(db, options.student);
          const link = linkGuardianToStudent(db, {
            studentId: student.id,
            guardianId: options.guardian,
            relationship: options.relationship,
            isPrimary: options.primary === true,
          });
          if (printJson({ link }, options.json)) return;
          console.log(
            `Linked ${link.guardian.name} → ${student.student_no} ${student.name}${link.is_primary ? ' (primary)' : ''}`,
          );
        });
      },
    );

  // ── tutors ────────────────────────────────────────────────────────────
  const tutor = education.command('tutor').description('導師');

  tutor
    .command('add')
    .description('新增導師')
    .requiredOption('--company <code>')
    .requiredOption('--name <name>')
    .option('--phone <phone>')
    .option('--email <email>')
    .option('--speciality <text>')
    .option('--json')
    .action(
      (
        options: CompanyOptions & {
          name: string;
          phone?: string;
          email?: string;
          speciality?: string;
        },
      ) => {
        withCompany(paths, options.company, ({ db }) => {
          const row = createTutor(db, options);
          if (printJson({ tutor: row }, options.json)) return;
          console.log(`Tutor ${row.tutor_no} ${row.name}`);
        });
      },
    );

  tutor
    .command('list')
    .description('導師清單')
    .requiredOption('--company <code>')
    .option('--json')
    .action((options: CompanyOptions) => {
      withCompany(paths, options.company, ({ db }) => {
        const tutors = listTutors(db);
        if (printJson({ tutors }, options.json)) return;
        for (const row of tutors) console.log(`${row.tutor_no}\t${row.name}\t${row.phone ?? '-'}`);
      });
    });

  // ── courses ───────────────────────────────────────────────────────────
  const course = education.command('course').description('課程');

  course
    .command('add')
    .description('新增課程（收費計劃：每堂／每月／每期）')
    .requiredOption('--company <code>')
    .requiredOption('--name <name>')
    .requiredOption('--fee <hkd>', 'Fee per lesson / month / term in HKD')
    .option('--code <code>')
    .option('--plan <plan>', 'per_lesson|monthly|per_term', 'monthly')
    .option('--lessons-per-term <n>')
    .option('--term-name <name>')
    .option('--discount-type <type>', 'none|percent|fixed', 'none')
    .option('--discount-value <value>', 'percent (1-100) or HKD amount for fixed')
    .option('--account <code>', 'Revenue account code', '4100')
    .option('--description <text>')
    .option('--subject <text>')
    .option('--json')
    .action(
      (
        options: CompanyOptions & {
          name: string;
          fee: string;
          code?: string;
          plan: string;
          lessonsPerTerm?: string;
          termName?: string;
          discountType: string;
          discountValue?: string;
          account: string;
          description?: string;
          subject?: string;
        },
      ) => {
        withCompany(paths, options.company, ({ db }) => {
          const discountType = parseDiscountType(options.discountType);
          const row = createCourse(db, {
            name: options.name,
            code: options.code,
            description: options.description,
            subject: options.subject,
            planType: parsePlanType(options.plan),
            feeCents: parseHKDToCents(options.fee),
            lessonsPerTerm: options.lessonsPerTerm
              ? Number(options.lessonsPerTerm)
              : null,
            termName: options.termName,
            discountType,
            discountValue: parseDiscountValue(
              options.discountType,
              options.discountValue,
            ),
            revenueAccountCode: options.account,
          });
          if (printJson({ course: row }, options.json)) return;
          console.log(
            `Course ${row.code} ${row.name} — ${describeFeePlan({
              plan_type: row.plan_type,
              fee_cents: row.fee_cents,
              discount_type: row.default_discount_type,
              discount_value: row.default_discount_value,
              lessons_per_period: row.lessons_per_term,
              term_name: row.term_name,
            })}`,
          );
        });
      },
    );

  course
    .command('list')
    .description('課程清單')
    .requiredOption('--company <code>')
    .option('--status <status>')
    .option('--json')
    .action((options: CompanyOptions & { status?: string }) => {
      withCompany(paths, options.company, ({ db }) => {
        const courses = listCourses(db, { status: options.status });
        if (printJson({ courses }, options.json)) return;
        for (const row of courses) {
          console.log(
            `${row.code}\t${row.name}\t${describeFeePlan({
              plan_type: row.plan_type,
              fee_cents: row.fee_cents,
              discount_type: row.default_discount_type,
              discount_value: row.default_discount_value,
              lessons_per_period: row.lessons_per_term,
              term_name: row.term_name,
            })}\t${row.class_count} classes`,
          );
        }
      });
    });

  // ── classes ───────────────────────────────────────────────────────────
  const klass = education.command('class').description('班別及時間表');

  klass
    .command('add')
    .description('新增班別（可同時設定時間表）')
    .requiredOption('--company <code>')
    .requiredOption('--course <ref>')
    .requiredOption('--name <name>')
    .option('--code <code>')
    .option('--tutor <ref>')
    .option('--room <room>')
    .option('--capacity <n>')
    .option('--start <YYYY-MM-DD>')
    .option('--end <YYYY-MM-DD>')
    .option('--weekday <day>', '0-6 or 日一二三四五六')
    .option('--start-time <HH:MM>')
    .option('--end-time <HH:MM>')
    .option('--schedule <spec>', 'e.g. "1 16:00-17:00,3 16:00-17:00"')
    .option('--json')
    .action(
      (
        options: CompanyOptions & {
          course: string;
          name: string;
          code?: string;
          tutor?: string;
          room?: string;
          capacity?: string;
          start?: string;
          end?: string;
          weekday?: string;
          startTime?: string;
          endTime?: string;
          schedule?: string;
        },
      ) => {
        withCompany(paths, options.company, ({ db }) => {
          const schedules = options.schedule
            ? parseScheduleSpec(options.schedule)
            : options.weekday && options.startTime && options.endTime
              ? [
                  {
                    weekday: parseWeekday(options.weekday),
                    startTime: options.startTime,
                    endTime: options.endTime,
                  },
                ]
              : [];
          const row = createClass(db, {
            courseRef: options.course,
            name: options.name,
            code: options.code,
            tutorRef: options.tutor,
            room: options.room,
            capacity: options.capacity ? Number(options.capacity) : null,
            startDate: options.start,
            endDate: options.end,
            schedules,
          });
          if (printJson({ class: row }, options.json)) return;
          console.log(
            `Class ${row.code} ${row.name} (${row.course_name}) — ${describeClassSchedule(row.schedules)}`,
          );
        });
      },
    );

  klass
    .command('list')
    .description('班別清單')
    .requiredOption('--company <code>')
    .option('--course <ref>')
    .option('--status <status>')
    .option('--json')
    .action(
      (options: CompanyOptions & { course?: string; status?: string }) => {
        withCompany(paths, options.company, ({ db }) => {
          const classes = listClasses(db, {
            courseRef: options.course,
            status: options.status,
          });
          if (printJson({ classes }, options.json)) return;
          for (const row of classes) {
            console.log(
              `${row.code}\t${row.name}\t${row.course_name}\t${row.tutor_name ?? '-'}\t${describeClassSchedule(row.schedules)}`,
            );
          }
        });
      },
    );

  klass
    .command('show')
    .description('班別詳情')
    .requiredOption('--company <code>')
    .requiredOption('--class <ref>')
    .option('--json')
    .action((options: CompanyOptions & { class: string }) => {
      withCompany(paths, options.company, ({ db }) => {
        const row = resolveClass(db, options.class);
        if (printJson({ class: row }, options.json)) return;
        console.log(`${row.code} ${row.name} — ${row.course_name} / ${row.tutor_name ?? '-'}`);
        console.log(`Schedule: ${describeClassSchedule(row.schedules)}`);
      });
    });

  klass
    .command('schedule')
    .description('加班別時間表')
    .requiredOption('--company <code>')
    .requiredOption('--class <ref>')
    .requiredOption('--weekday <day>')
    .requiredOption('--start-time <HH:MM>')
    .requiredOption('--end-time <HH:MM>')
    .option('--json')
    .action(
      (
        options: CompanyOptions & {
          class: string;
          weekday: string;
          startTime: string;
          endTime: string;
        },
      ) => {
        withCompany(paths, options.company, ({ db }) => {
          const row = addClassSchedule(db, {
            classRef: options.class,
            weekday: parseWeekday(options.weekday),
            startTime: options.startTime,
            endTime: options.endTime,
          });
          if (printJson({ schedule: row }, options.json)) return;
          console.log(`Schedule added: weekday ${row.weekday} ${row.start_time}-${row.end_time}`);
        });
      },
    );

  // ── enrollments ───────────────────────────────────────────────────────
  const enrollment = education.command('enrollment').description('報讀及收費計劃');

  education
    .command('enroll')
    .description('學生報讀課程／班別（設定收費計劃及折扣）')
    .requiredOption('--company <code>')
    .requiredOption('--student <ref>')
    .requiredOption('--course <ref>')
    .option('--class <ref>')
    .option('--guardian <ref>')
    .option('--plan <plan>', 'per_lesson|monthly|per_term')
    .option('--fee <hkd>', 'Override fee')
    .option('--discount-type <type>', 'none|percent|fixed')
    .option('--discount-value <value>')
    .option('--lessons <n>', 'Lessons per period (per_lesson plan)')
    .option('--term-name <name>')
    .option('--billing-day <1-28>')
    .option('--start <YYYY-MM-DD>')
    .option('--end <YYYY-MM-DD>')
    .option('--json')
    .action(
      (
        options: CompanyOptions & {
          student: string;
          course: string;
          class?: string;
          guardian?: string;
          plan?: string;
          fee?: string;
          discountType?: string;
          discountValue?: string;
          lessons?: string;
          termName?: string;
          billingDay?: string;
          start?: string;
          end?: string;
        },
      ) => {
        withCompany(paths, options.company, ({ db }) => {
          const row = enrollStudent(db, {
            studentRef: options.student,
            courseRef: options.course,
            classRef: options.class,
            guardianRef: options.guardian,
            planType: parsePlanType(options.plan),
            feeCents: options.fee ? parseHKDToCents(options.fee) : undefined,
            discountType: parseDiscountType(options.discountType),
            discountValue: parseDiscountValue(
              options.discountType,
              options.discountValue,
            ),
            lessonsPerPeriod: options.lessons ? Number(options.lessons) : undefined,
            termName: options.termName,
            billingDay: options.billingDay ? Number(options.billingDay) : undefined,
            startDate: options.start,
            endDate: options.end,
          });
          if (printJson({ enrollment: row }, options.json)) return;
          console.log(
            `Enrollment ${row.enrollment_no} ${row.student_name} → ${row.course_name}${row.class_name ? ` / ${row.class_name}` : ''} — ${describeFeePlan(row)} — net ${formatCents(row.net_fee_cents)}`,
          );
        });
      },
    );

  enrollment
    .command('list')
    .description('報讀清單')
    .requiredOption('--company <code>')
    .option('--status <status>')
    .option('--student <ref>')
    .option('--course <ref>')
    .option('--class <ref>')
    .option('--json')
    .action(
      (
        options: CompanyOptions & {
          status?: string;
          student?: string;
          course?: string;
          class?: string;
        },
      ) => {
        withCompany(paths, options.company, ({ db }) => {
          const enrollments = listEnrollments(db, {
            status: options.status,
            studentRef: options.student,
            courseRef: options.course,
            classRef: options.class,
          });
          if (printJson({ enrollments }, options.json)) return;
          for (const row of enrollments) {
            console.log(
              `${row.enrollment_no}\t${row.student_no} ${row.student_name}\t${row.course_code} ${row.course_name}\t${row.class_name ?? '-'}\t${row.status}\t${formatCents(row.net_fee_cents)}`,
            );
          }
        });
      },
    );

  enrollment
    .command('status')
    .description('更新報讀狀態')
    .requiredOption('--company <code>')
    .requiredOption('--id <ref>')
    .requiredOption('--status <status>', 'active|paused|completed|cancelled')
    .option('--json')
    .action(
      (
        options: CompanyOptions & {
          id: string;
          status: 'active' | 'paused' | 'completed' | 'cancelled';
        },
      ) => {
        withCompany(paths, options.company, ({ db }) => {
          const row = setEnrollmentStatus(db, options.id, options.status);
          if (printJson({ enrollment: row }, options.json)) return;
          console.log(`Enrollment ${row.enrollment_no} → ${row.status}`);
        });
      },
    );

  enrollment
    .command('fee')
    .description('更新收費計劃（費用／折扣）')
    .requiredOption('--company <code>')
    .requiredOption('--id <ref>')
    .option('--fee <hkd>')
    .option('--discount-type <type>')
    .option('--discount-value <value>')
    .option('--lessons <n>')
    .option('--json')
    .action(
      (
        options: CompanyOptions & {
          id: string;
          fee?: string;
          discountType?: string;
          discountValue?: string;
          lessons?: string;
        },
      ) => {
        withCompany(paths, options.company, ({ db }) => {
          const row = updateEnrollmentFeePlan(db, {
            enrollmentRef: options.id,
            feeCents: options.fee ? parseHKDToCents(options.fee) : undefined,
            discountType: parseDiscountType(options.discountType),
            discountValue: parseDiscountValue(
              options.discountType,
              options.discountValue,
            ),
            lessonsPerPeriod: options.lessons ? Number(options.lessons) : undefined,
          });
          if (printJson({ enrollment: row }, options.json)) return;
          console.log(
            `Enrollment ${row.enrollment_no} — ${describeFeePlan(row)} — net ${formatCents(row.net_fee_cents)}`,
          );
        });
      },
    );

  // ── tuition ───────────────────────────────────────────────────────────
  const tuition = education.command('tuition').description('學費單自動化');

  tuition
    .command('generate')
    .description('產生學費單（指定報讀或按月／按期自動出單）')
    .requiredOption('--company <code>')
    .requiredOption('--period <period>', 'YYYY-MM or term name')
    .option('--enrollment <ref>')
    .option('--issue-date <YYYY-MM-DD>')
    .option('--due-date <YYYY-MM-DD>')
    .option('--pdf', 'Generate tuition invoice PDF')
    .option('--json')
    .action(
      async (
        options: CompanyOptions & {
          period: string;
          enrollment?: string;
          issueDate?: string;
          dueDate?: string;
          pdf?: boolean;
        },
      ) => {
        try {
          await withCompanyAsync(paths, options.company, async ({ db, company }) => {
            if (options.enrollment) {
              const result = generateTuitionInvoice(db, {
                enrollmentRef: options.enrollment,
                period: options.period,
                issueDate: options.issueDate,
                dueDate: options.dueDate,
              });
              const pdfOutput = options.pdf
                ? await renderTuitionInvoicePdf(
                    { root: paths.root, db, company },
                    result.tuitionInvoice.id,
                  )
                : null;
              if (
                printJson(
                  {
                    ...result,
                    pdfPath: pdfOutput?.pdfPath ?? null,
                  },
                  options.json,
                )
              ) return;
              console.log(
                `${result.created ? 'Created' : 'Exists'} tuition invoice ${result.tuitionInvoice.invoice_number} (${formatCents(result.tuitionInvoice.total_cents)})${pdfOutput ? ` PDF: ${pdfOutput.pdfPath}` : ''}`,
              );
              return;
            }
            const run = runTuitionBilling(db, {
              period: options.period,
              issueDate: options.issueDate,
              dueDate: options.dueDate,
            });
            const pdfPaths: Array<{ id: string; pdf: string }> = [];
            if (options.pdf) {
              for (const row of run.created) {
                const artifact = await renderTuitionInvoicePdf(
                  { root: paths.root, db, company },
                  row.id,
                );
                pdfPaths.push({ id: row.invoice_number ?? row.id, pdf: artifact.pdfPath });
              }
            }
            if (printJson({ ...run, pdfPaths }, options.json)) return;
            console.log(
              `Tuition billing ${run.period}: created ${run.created.length}, existing ${run.existing.length}, skipped ${run.skipped.length}, errors ${run.errors.length}`,
            );
            for (const row of run.created) {
              console.log(`  + ${row.student_no} ${row.student_name} ${row.invoice_number} ${formatCents(row.total_cents)}`);
            }
            for (const err of run.errors) {
              console.log(`  ! ${err.enrollment_no} ${err.student_name}: ${err.error}`);
            }
            for (const pdf of pdfPaths) console.log(`  PDF ${pdf.id}: ${pdf.pdf}`);
          });
        } finally {
          if (options.pdf) await closePdfRenderer();
        }
      },
    );

  tuition
    .command('list')
    .description('學費單清單')
    .requiredOption('--company <code>')
    .option('--period <period>')
    .option('--status <status>')
    .option('--student <ref>')
    .option('--enrollment <ref>')
    .option('--json')
    .action(
      (
        options: CompanyOptions & {
          period?: string;
          status?: string;
          student?: string;
          enrollment?: string;
        },
      ) => {
        withCompany(paths, options.company, ({ db }) => {
          const invoices = listTuitionInvoices(db, {
            period: options.period,
            status: options.status,
            studentRef: options.student,
            enrollmentRef: options.enrollment,
          });
          const summary = tuitionSummary(db, { period: options.period });
          if (printJson({ invoices, summary }, options.json)) return;
          if (!invoices.length) {
            console.log('No tuition invoices.');
            return;
          }
          for (const row of invoices) {
            console.log(
              `${row.invoice_number ?? '(pending)'}\t${row.period}\t${row.student_no} ${row.student_name}\t${row.course_name}\t${row.status}\t${formatCents(row.total_cents)}\tbal ${formatCents(row.balance_cents)}`,
            );
          }
          console.log(
            `Summary: ${summary.count} invoices, billed ${formatCents(summary.totalBilledCents)}, outstanding ${formatCents(summary.totalOutstandingCents)}`,
          );
        });
      },
    );

  tuition
    .command('show')
    .description('學費單詳情')
    .requiredOption('--company <code>')
    .requiredOption('--ref <id-or-invoice-number>')
    .option('--pdf')
    .option('--json')
    .action(
      async (
        options: CompanyOptions & { ref: string; pdf?: boolean },
      ) => {
        try {
          await withCompanyAsync(paths, options.company, async ({ db, company }) => {
            const row = getTuitionInvoice(db, options.ref);
            const artifact = options.pdf
              ? await renderTuitionInvoicePdf(
                  { root: paths.root, db, company },
                  row.id,
                )
              : null;
            if (printJson({ tuitionInvoice: row, pdfPath: artifact?.pdfPath ?? null }, options.json)) return;
            console.log(`${row.invoice_number ?? '-'} ${row.student_name} ${row.course_name} ${row.period} [${row.status}] ${formatCents(row.total_cents)} (balance ${formatCents(row.balance_cents)})`);
            if (artifact) console.log(`PDF: ${artifact.pdfPath}`);
          });
        } finally {
          if (options.pdf) await closePdfRenderer();
        }
      },
    );

  // ── receipts (tuition receipt matching) ───────────────────────────────
  const receipt = education.command('receipt').description('學費收據核對');

  receipt
    .command('ingest')
    .description('OCR 入數紙／收據並配對學生／學費單（待確認）')
    .requiredOption('--company <code>')
    .option('--file <path>', 'Receipt image / PDF')
    .option('--ocr-json <path>', 'Pre-extracted OCR JSON (offline/testing)')
    .option('--amount <hkd>')
    .option('--payer <name>')
    .option('--date <YYYY-MM-DD>')
    .option('--reference <bank-ref>')
    .option('--student <name>')
    .option('--invoice <invoice-number>', 'Force match to this invoice')
    .option('--json')
    .action(
      async (
        options: CompanyOptions & {
          file?: string;
          ocrJson?: string;
          amount?: string;
          payer?: string;
          date?: string;
          reference?: string;
          student?: string;
          invoice?: string;
        },
      ) => {
        try {
          await withCompanyAsync(paths, options.company, async ({ db }) => {
            const ocrJson = options.ocrJson
              ? (JSON.parse(fs.readFileSync(options.ocrJson, 'utf8')) as Record<string, unknown>)
              : options.amount || options.payer
                ? {
                    amount_cents: options.amount
                      ? parseHKDToCents(options.amount)
                      : 0,
                    payment_date: options.date ?? todayISO(),
                    payer: options.payer ?? options.student ?? null,
                    bank_reference: options.reference ?? null,
                    student_name: options.student ?? null,
                    invoice_number: options.invoice ?? null,
                  }
                : undefined;
            const result = await ingestTuitionReceipt({
              db,
              imagePath: options.file,
              ocrJson,
              invoiceNumberOverride: options.invoice,
            });
            if (printJson(result, options.json)) return;
            console.log(`Receipt ${result.receipt.id} [${result.receipt.status}] ${result.message}`);
            console.log(
              `Amount ${formatCents(result.receipt.amount_cents)} · date ${result.receipt.payment_date ?? '-'} · payer ${result.receipt.payer_name ?? '-'} · invoice ${result.receipt.invoice_number ?? '-'} · method ${result.match.method} (${result.match.confidence})`,
            );
          });
        } finally {
          await closeTesseract();
        }
      },
    );

  receipt
    .command('cloud-ingest')
    .description('OCR 收據並寫入 cloud Postgres（自動對單／入帳）')
    .requiredOption('--file <path>', 'Receipt image / PDF')
    .option('--ocr-json <path>', 'Pre-extracted OCR JSON (offline/testing)')
    .option('--json')
    .action(async (options: { file: string; ocrJson?: string; json?: boolean }) => {
      try {
        const { cloudSubmitReceipt } = await import(
          '../bridge/router/lib/cloud-education.ts'
        );
        let extraction: {
          amount_cents?: number;
          payment_date?: string | null;
          payer?: string | null;
          student_name?: string | null;
          bank_reference?: string | null;
          invoice_number?: string | null;
        };
        let visionText: string | null = null;
        if (options.ocrJson) {
          extraction = JSON.parse(fs.readFileSync(options.ocrJson, 'utf8')) as typeof extraction;
        } else {
          const { ocrReceiptWithModels } = await import('../ocr/ollama.ts');
          const ocr = await ocrReceiptWithModels(options.file);
          extraction = ocr.extraction;
          visionText = ocr.visionText ?? null;
        }
        const result = await cloudSubmitReceipt({
          imagePath: options.file,
          extraction: {
            amount_cents: extraction.amount_cents ?? 0,
            payment_date: extraction.payment_date ?? null,
            payer: extraction.payer ?? null,
            student_name: extraction.student_name ?? null,
            bank_reference: extraction.bank_reference ?? null,
            invoice_number: extraction.invoice_number ?? null,
            raw_text: visionText,
          },
          visionText,
        });
        if (printJson(result, options.json)) return;
        const receipt = (result.receipt ?? {}) as { id?: string; status?: string };
        console.log(`Cloud receipt ${receipt.id} [${receipt.status}]`);
      } finally {
        await closeTesseract();
      }
    });

  receipt
    .command('list')
    .description('收據核對清單')
    .requiredOption('--company <code>')
    .option('--status <status>')
    .option('--json')
    .action((options: CompanyOptions & { status?: string }) => {
      withCompany(paths, options.company, ({ db }) => {
        const receipts = listTuitionReceipts(db, { status: options.status });
        if (printJson({ receipts }, options.json)) return;
        for (const row of receipts) {
          console.log(
            `${row.id}\t${row.status}\t${formatCents(row.amount_cents)}\t${row.payment_date ?? '-'}\t${row.payer_name ?? '-'}\t${row.invoice_number ?? '-'}`,
          );
        }
      });
    });

  receipt
    .command('attach')
    .description('人手配對收據至學費單')
    .requiredOption('--company <code>')
    .requiredOption('--id <id>')
    .requiredOption('--invoice <invoice-number>')
    .option('--json')
    .action((options: CompanyOptions & { id: string; invoice: string }) => {
      withCompany(paths, options.company, ({ db }) => {
        const row = attachTuitionReceiptInvoice(db, {
          receiptId: options.id,
          invoiceRef: options.invoice,
        });
        if (printJson({ receipt: row }, options.json)) return;
        console.log(`Receipt ${row.id} matched to ${row.invoice_number} [${row.status}]`);
      });
    });

  receipt
    .command('confirm')
    .description('確認收據：入帳（Dr Bank / Cr AR）＋收據 PDF')
    .requiredOption('--company <code>')
    .requiredOption('--id <id>')
    .option('--pdf', 'Generate receipt PDF')
    .option('--notify', 'Queue WhatsApp receipt notification')
    .option('--json')
    .action(
      async (
        options: CompanyOptions & { id: string; pdf?: boolean; notify?: boolean },
      ) => {
        try {
          await withCompanyAsync(paths, options.company, async ({ db, company }) => {
            const result = await confirmTuitionReceipt({
              db,
              receiptId: options.id,
              pdfContext: options.pdf
                ? { root: paths.root, db, company }
                : undefined,
            });
            const notification = options.notify
              ? queueTuitionReceiptNotification(db, { receiptId: options.id })
              : null;
            if (
              printJson(
                {
                  ...result,
                  notification: notification?.notification ?? null,
                },
                options.json,
              )
            ) return;
            console.log(
              `Receipt confirmed: ${result.receipt.id} → payment ${result.paymentNumber} (${result.invoiceNumber})`,
            );
            if (result.receiptPdfPath) console.log(`Receipt PDF: ${result.receiptPdfPath}`);
            if (result.pdfError) console.log(`PDF failed: ${result.pdfError}`);
            if (notification?.created) {
              console.log(`WhatsApp notification queued: ${notification.notification.id}`);
            }
          });
        } finally {
          if (options.pdf) await closePdfRenderer();
        }
      },
    );

  receipt
    .command('reject')
    .description('拒絕收據（不入帳）')
    .requiredOption('--company <code>')
    .requiredOption('--id <id>')
    .option('--reason <text>')
    .option('--json')
    .action(
      (options: CompanyOptions & { id: string; reason?: string }) => {
        withCompany(paths, options.company, ({ db }) => {
          const row = rejectTuitionReceipt(db, {
            receiptId: options.id,
            reason: options.reason,
          });
          if (printJson({ receipt: row }, options.json)) return;
          console.log(`Receipt ${row.id} rejected`);
        });
      },
    );

  // ── reminders & notifications ─────────────────────────────────────────
  const reminder = education.command('reminder').description('催繳及家長通知');

  reminder
    .command('due')
    .description('未交學費清單')
    .requiredOption('--company <code>')
    .option('--as-of <YYYY-MM-DD>')
    .option('--json')
    .action((options: CompanyOptions & { asOf?: string }) => {
      withCompany(paths, options.company, ({ db }) => {
        const rows = overdueTuition(db, { asOf: options.asOf });
        if (printJson({ overdue: rows }, options.json)) return;
        if (!rows.length) {
          console.log('No overdue tuition.');
          return;
        }
        for (const row of rows) {
          console.log(
            `${row.invoice_number}\t${row.student_no} ${row.student_name}\t${row.course_name}\t${row.due_date}\t${row.days_overdue}d\t${formatCents(row.balance_cents)}\t${row.recipient_phone ?? '-'}`,
          );
        }
      });
    });

  reminder
    .command('queue')
    .description('排隊未交學費 WhatsApp 提醒（重複不會再發）')
    .requiredOption('--company <code>')
    .option('--as-of <YYYY-MM-DD>')
    .option('--json')
    .action((options: CompanyOptions & { asOf?: string }) => {
      withCompany(paths, options.company, ({ db }) => {
        const result = queueOverdueReminders(db, { asOf: options.asOf });
        if (printJson(result, options.json)) return;
        console.log(
          `Overdue ${result.overdue.length}: queued ${result.created.length}, already queued ${result.skipped}`,
        );
      });
    });

  reminder
    .command('message')
    .description('未交學費提醒文字')
    .requiredOption('--company <code>')
    .option('--as-of <YYYY-MM-DD>')
    .option('--json')
    .action((options: CompanyOptions & { asOf?: string }) => {
      withCompany(paths, options.company, ({ db }) => {
        const rows = overdueTuition(db, { asOf: options.asOf });
        const messages = rows.map((row) => ({
          invoiceNumber: row.invoice_number,
          student: row.student_name,
          recipient: row.recipient_phone,
          message: buildOverdueReminderMessage(row),
        }));
        if (printJson({ messages }, options.json)) return;
        for (const item of messages) {
          console.log(`--- ${item.invoiceNumber} ${item.student} → ${item.recipient ?? '-'}`);
          console.log(item.message);
        }
      });
    });

  reminder
    .command('invoice')
    .description('排隊學費單 WhatsApp 通知')
    .requiredOption('--company <code>')
    .requiredOption('--id <tuition-invoice-id-or-number>')
    .option('--json')
    .action((options: CompanyOptions & { id: string }) => {
      withCompany(paths, options.company, ({ db }) => {
        const tuition = getTuitionInvoice(db, options.id);
        const result = queueTuitionInvoiceNotification(db, {
          tuitionInvoiceId: tuition.id,
        });
        if (printJson(result, options.json)) return;
        console.log(
          `${result.created ? 'Queued' : 'Exists'}: ${result.notification.id} → ${result.notification.recipient_phone ?? '-'}`,
        );
      });
    });

  const notification = education
    .command('notification')
    .description('家長通知 outbox');

  notification
    .command('list')
    .description('通知清單')
    .requiredOption('--company <code>')
    .option('--status <status>')
    .option('--kind <kind>')
    .option('--json')
    .action(
      (options: CompanyOptions & { status?: string; kind?: string }) => {
        withCompany(paths, options.company, ({ db }) => {
          const notifications = listNotifications(db, {
            status: options.status,
            kind: options.kind,
          });
          if (printJson({ notifications }, options.json)) return;
          for (const row of notifications) {
            console.log(
              `${row.id}\t${row.kind}\t${row.status}\t${row.recipient_phone ?? '-'}\t${row.reference ?? '-'}`,
            );
          }
        });
      },
    );

  notification
    .command('sent')
    .description('標記通知已發送')
    .requiredOption('--company <code>')
    .requiredOption('--id <id>')
    .option('--json')
    .action((options: CompanyOptions & { id: string }) => {
      withCompany(paths, options.company, ({ db }) => {
        const row = markNotificationSent(db, options.id);
        if (printJson({ notification: row }, options.json)) return;
        console.log(`Notification ${row.id} → ${row.status}`);
      });
    });

  // ── statements & timetable PDF ────────────────────────────────────────
  const statement = education.command('statement').description('家長月結對帳單 PDF');

  statement
    .command('parent')
    .description('家長月結對帳單 PDF（學生／家長／Party）')
    .requiredOption('--company <code>')
    .requiredOption('--party <student-or-guardian-or-party-ref>')
    .requiredOption('--month <YYYY-MM>')
    .option('--out <path>')
    .option('--json')
    .action(
      async (
        options: CompanyOptions & {
          party: string;
          month: string;
          out?: string;
        },
      ) => {
        try {
          await withCompanyAsync(paths, options.company, async ({ db, company }) => {
            const artifact = await renderParentStatementPdf(
              { root: paths.root, db, company },
              { partyRef: options.party, month: options.month },
              options.out,
            );
            if (printJson({
              pdfPath: artifact.pdfPath,
              htmlPath: artifact.htmlPath,
              jsonPath: artifact.jsonPath,
              sha256: artifact.sha256,
            }, options.json)) return;
            console.log(
              `Parent statement ${options.month}: ${artifact.statement.party.name} — closing ${formatCents(artifact.statement.closingBalanceCents)}`,
            );
            console.log(`PDF: ${artifact.pdfPath}`);
          });
        } finally {
          await closePdfRenderer();
        }
      },
    );

  const timetable = education.command('timetable').description('班別時間表 PDF');

  timetable
    .command('pdf')
    .description('時間表 PDF（全部／班別／學生）')
    .requiredOption('--company <code>')
    .option('--class <ref>')
    .option('--student <ref>')
    .option('--out <path>')
    .option('--json')
    .action(
      async (
        options: CompanyOptions & { class?: string; student?: string; out?: string },
      ) => {
        try {
          await withCompanyAsync(paths, options.company, async ({ db, company }) => {
            const artifact = await renderTimetablePdf(
              { root: paths.root, db, company },
              { classRef: options.class, studentRef: options.student },
              options.out,
            );
            if (printJson(artifact, options.json)) return;
            console.log(`${artifact.title} — ${artifact.entries.length} entries`);
            console.log(`PDF: ${artifact.pdfPath}`);
          });
        } finally {
          await closePdfRenderer();
        }
      },
    );

  // ── classroom ─────────────────────────────────────────────────────────
  const attendance = education.command('attendance').description('點名／出席');

  attendance
    .command('mark')
    .description('記錄學生出席')
    .requiredOption('--company <code>')
    .requiredOption('--enrollment <ref>')
    .requiredOption('--date <YYYY-MM-DD>')
    .requiredOption('--status <status>', 'present|absent|late|leave|makeup')
    .option('--remark <text>')
    .option('--json')
    .action(
      (
        options: CompanyOptions & {
          enrollment: string;
          date: string;
          status: string;
          remark?: string;
        },
      ) => {
        withCompany(paths, options.company, ({ db }) => {
          const row = recordAttendance(db, {
            enrollmentRef: options.enrollment,
            sessionDate: options.date,
            status: options.status,
            remark: options.remark,
          });
          if (printJson({ attendance: row }, options.json)) return;
          console.log(`Attendance ${row.session_date} → ${row.status}`);
        });
      },
    );

  attendance
    .command('roll')
    .description('班別點名（--entry "學生:狀態" 可重複）')
    .requiredOption('--company <code>')
    .requiredOption('--class <ref>')
    .requiredOption('--date <YYYY-MM-DD>')
    .option('--entry <student:status>', 'Repeatable, e.g. "S001:present"', collect, [])
    .option('--json')
    .action(
      (
        options: CompanyOptions & {
          class: string;
          date: string;
          entry: string[];
        },
      ) => {
        if (!options.entry.length) {
          throw new Error('Provide at least one --entry "student:status".');
        }
        const entries = options.entry.map((spec) => {
          const match = spec.match(/^(.+):(present|absent|late|leave|makeup)$/i);
          if (!match) {
            throw new Error(
              `Invalid --entry "${spec}" (expected "student:present").`,
            );
          }
          return { studentRef: match[1]!, status: match[2]!.toLowerCase() };
        });
        withCompany(paths, options.company, ({ db }) => {
          const result = rollCall(db, {
            classRef: options.class,
            sessionDate: options.date,
            entries,
          });
          if (printJson(result, options.json)) return;
          console.log(
            `Roll-call ${result.klass.code} ${result.sessionDate}: ${result.records.map((r) => `${r.student_id.slice(0, 8)}=${r.status}`).join(', ')}`,
          );
        });
      },
    );

  attendance
    .command('list')
    .description('出席紀錄')
    .requiredOption('--company <code>')
    .option('--class <ref>')
    .option('--student <ref>')
    .option('--enrollment <ref>')
    .option('--date <YYYY-MM-DD>')
    .option('--from <YYYY-MM-DD>')
    .option('--to <YYYY-MM-DD>')
    .option('--json')
    .action(
      (
        options: CompanyOptions & {
          class?: string;
          student?: string;
          enrollment?: string;
          date?: string;
          from?: string;
          to?: string;
        },
      ) => {
        withCompany(paths, options.company, ({ db }) => {
          const rows = listAttendance(db, {
            classRef: options.class,
            studentRef: options.student,
            enrollmentRef: options.enrollment,
            date: options.date,
            from: options.from,
            to: options.to,
          });
          if (printJson({ attendance: rows }, options.json)) return;
          for (const row of rows) {
            console.log(
              `${row.session_date}\t${row.student_no} ${row.student_name}\t${row.class_name ?? '-'}\t${row.status}${row.remark ? `\t${row.remark}` : ''}`,
            );
          }
        });
      },
    );

  attendance
    .command('summary')
    .description('出席統計')
    .requiredOption('--company <code>')
    .option('--student <ref>')
    .option('--enrollment <ref>')
    .option('--class <ref>')
    .option('--from <YYYY-MM-DD>')
    .option('--to <YYYY-MM-DD>')
    .option('--json')
    .action(
      (
        options: CompanyOptions & {
          student?: string;
          enrollment?: string;
          class?: string;
          from?: string;
          to?: string;
        },
      ) => {
        withCompany(paths, options.company, ({ db }) => {
          const summary = attendanceSummary(db, {
            studentRef: options.student,
            enrollmentRef: options.enrollment,
            classRef: options.class,
            from: options.from,
            to: options.to,
          });
          if (printJson({ summary }, options.json)) return;
          console.log(
            `Attendance: ${summary.present} present, ${summary.late} late, ${summary.absent} absent, ${summary.leave} leave, ${summary.makeup} makeup — rate ${(summary.attendanceRate * 100).toFixed(1)}%`,
          );
        });
      },
    );

  const leave = education.command('leave').description('請假');

  leave
    .command('record')
    .description('記錄請假')
    .requiredOption('--company <code>')
    .requiredOption('--enrollment <ref>')
    .requiredOption('--date <YYYY-MM-DD>')
    .option('--reason <text>')
    .option('--json')
    .action(
      (
        options: CompanyOptions & {
          enrollment: string;
          date: string;
          reason?: string;
        },
      ) => {
        withCompany(paths, options.company, ({ db }) => {
          const row = recordLeave(db, {
            enrollmentRef: options.enrollment,
            sessionDate: options.date,
            reason: options.reason,
          });
          if (printJson({ attendance: row }, options.json)) return;
          console.log(`Leave recorded: ${row.session_date} ${row.remark ?? ''}`);
        });
      },
    );

  const makeup = education.command('makeup').description('補堂');

  makeup
    .command('schedule')
    .description('安排補堂')
    .requiredOption('--company <code>')
    .requiredOption('--enrollment <ref>')
    .requiredOption('--original <YYYY-MM-DD>')
    .requiredOption('--makeup <YYYY-MM-DD>')
    .option('--class <ref>')
    .option('--remark <text>')
    .option('--json')
    .action(
      (
        options: CompanyOptions & {
          enrollment: string;
          original: string;
          makeup: string;
          class?: string;
          remark?: string;
        },
      ) => {
        withCompany(paths, options.company, ({ db }) => {
          const row = scheduleMakeup(db, {
            enrollmentRef: options.enrollment,
            originalDate: options.original,
            makeupDate: options.makeup,
            classRef: options.class,
            remark: options.remark,
          });
          if (printJson({ makeup: row }, options.json)) return;
          console.log(
            `Make-up ${row.id} ${row.student_name} ${row.original_date} → ${row.makeup_date} [${row.status}]`,
          );
        });
      },
    );

  makeup
    .command('complete')
    .description('完成補堂（更新出席）')
    .requiredOption('--company <code>')
    .requiredOption('--id <id>')
    .option('--no-attendance', 'Skip recording attendance')
    .option('--json')
    .action(
      (options: CompanyOptions & { id: string; attendance?: boolean }) => {
        withCompany(paths, options.company, ({ db }) => {
          const row = completeMakeup(db, {
            makeupId: options.id,
            recordAttendance: options.attendance !== false,
          });
          if (printJson({ makeup: row }, options.json)) return;
          console.log(`Make-up ${row.id} → ${row.status}`);
        });
      },
    );

  makeup
    .command('cancel')
    .description('取消補堂')
    .requiredOption('--company <code>')
    .requiredOption('--id <id>')
    .option('--json')
    .action((options: CompanyOptions & { id: string }) => {
      withCompany(paths, options.company, ({ db }) => {
        const row = cancelMakeup(db, { makeupId: options.id });
        if (printJson({ makeup: row }, options.json)) return;
        console.log(`Make-up ${row.id} → ${row.status}`);
      });
    });

  makeup
    .command('list')
    .description('補堂清單')
    .requiredOption('--company <code>')
    .option('--enrollment <ref>')
    .option('--student <ref>')
    .option('--status <status>')
    .option('--json')
    .action(
      (
        options: CompanyOptions & {
          enrollment?: string;
          student?: string;
          status?: string;
        },
      ) => {
        withCompany(paths, options.company, ({ db }) => {
          const rows = listMakeups(db, {
            enrollmentRef: options.enrollment,
            studentRef: options.student,
            status: options.status,
          });
          if (printJson({ makeups: rows }, options.json)) return;
          for (const row of rows) {
            console.log(
              `${row.id}\t${row.student_no} ${row.student_name}\t${row.original_date ?? '-'} → ${row.makeup_date}\t${row.status}`,
            );
          }
        });
      },
    );

  education
    .command('remind-class')
    .description('排隊班別上堂 WhatsApp 提醒（--queue 寫入 outbox；否則只顯示文字）')
    .requiredOption('--company <code>')
    .requiredOption('--class <ref>')
    .requiredOption('--date <YYYY-MM-DD>')
    .option('--queue', 'Write notifications to the outbox')
    .option('--json')
    .action(
      (
        options: CompanyOptions & {
          class: string;
          date: string;
          queue?: boolean;
        },
      ) => {
        withCompany(paths, options.company, ({ db }) => {
          if (options.queue) {
            const result = queueClassReminders(db, {
              classRef: options.class,
              sessionDate: options.date,
            });
            if (printJson(result, options.json)) return;
            console.log(
              `Class reminders ${result.klass.code} ${result.sessionDate}: queued ${result.created.length}, skipped ${result.skipped}`,
            );
            return;
          }
          const klass = resolveClass(db, options.class);
          const enrollments = listEnrollments(db, {
            classRef: klass.id,
            status: 'active',
          });
          if (printJson({ class: klass, count: enrollments.length }, options.json)) return;
          console.log(`Class ${klass.code} ${klass.name} — ${enrollments.length} active enrollments`);
          for (const enrollment of enrollments) {
            console.log(`--- ${enrollment.student_name}`);
            console.log(
              buildClassReminderMessage(db, {
                enrollmentRef: enrollment.id,
                sessionDate: options.date,
              }),
            );
          }
        });
      },
    );
}
