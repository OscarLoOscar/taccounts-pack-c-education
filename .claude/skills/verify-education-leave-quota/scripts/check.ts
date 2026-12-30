/**
 * Formal check: leave-quota enforcement depends ONLY on the attendance period
 * that contains the recorded sessionDate (not wall-clock "today").
 *
 * Runs the REAL service `recordAttendance` (src/server/services/education.ts)
 * against a throwaway PostgreSQL database created by run.sh.
 * Bounded exhaustive enumeration over: plan (MONTHLY / PER_TERM / PER_LESSON),
 * maxLeavePerTerm (null, 0, 1, 2), existing LEAVE fixtures in previous/current
 * month (0..min(quota,2) each), target LEAVE date in prev/cur/next month.
 *
 * Property:
 *   For a LEAVE request on date d, let P(d) be the attendance period containing d
 *   (MONTHLY: the calendar month of d in UTC; PER_TERM / PER_LESSON: enrollment
 *   startDate..endDate inclusive). Let used(d) = number of existing LEAVE records
 *   in P(d). Then:
 *     (P1) request is accepted  <=>  quota === null OR used(d) < quota
 *     (P2) after an accepted request, leaves in P(d) <= quota (when quota !== null)
 *
 * Exit 0 = PASS (no violation), exit 1 = violations found (or crash).
 */
import fs from "node:fs";
import path from "node:path";
import { execSync } from "node:child_process";

function dateKey(d: Date): string {
  return d.toISOString().slice(0, 10);
}
function utcDate(y: number, m0: number, day: number): Date {
  return new Date(Date.UTC(y, m0, day));
}
function monthOf(d: Date): { y: number; m0: number } {
  return { y: d.getUTCFullYear(), m0: d.getUTCMonth() };
}
function dayInMonth(base: Date, offsetMonths: number, day: number): Date {
  const { y, m0 } = monthOf(base);
  return new Date(Date.UTC(y, m0 + offsetMonths, day));
}
function lastDayOfMonth(base: Date, offsetMonths: number): Date {
  const { y, m0 } = monthOf(base);
  return new Date(Date.UTC(y, m0 + offsetMonths + 1, 0));
}
function firstDayOfMonth(base: Date, offsetMonths: number): Date {
  const { y, m0 } = monthOf(base);
  return new Date(Date.UTC(y, m0 + offsetMonths, 1));
}

type Plan = "MONTHLY" | "PER_TERM" | "PER_LESSON";
type Violation = {
  kind: "WRONG_DECISION" | "OVER_QUOTA_AFTER_ALLOW" | "UNEXPECTED_ERROR";
  plan: Plan;
  quota: number | null;
  existingLeaves: string[];
  targetDate: string;
  expected: "allow" | "reject";
  actual: "allow" | "reject" | "error";
  detail: string;
  usedInTargetPeriod: number;
};

async function main() {
  const today = new Date();
  const prismaMod = await import(path.resolve(process.cwd(), "src/server/db.ts"));
  const prisma = prismaMod.prisma;
  const edu = await import(path.resolve(process.cwd(), "src/server/services/education.ts"));
  const companyMod = await import(path.resolve(process.cwd(), "src/server/company.ts"));

  const user = await prisma.user.create({
    data: { email: `verify-${Date.now()}@verify.test`, name: "Verifier", passwordHash: "x", emailVerified: new Date() },
  });
  const company = await prisma.$transaction((tx: any) =>
    companyMod.createCompanyWithChart(tx, { name: "Verify Edu", code: `V${String(Date.now()).slice(-6)}` }),
  );
  const companyId: string = company.id;
  const userId: string = user.id;

  const student = await edu.createStudent({
    companyId,
    userId,
    name: "Verify Student",
    guardian: { name: "Verify Guardian", phone: "90000000" },
  });
  const studentId: string = (student as any).student?.id ?? (student as any).id;

  const plans: Plan[] = ["MONTHLY", "PER_TERM", "PER_LESSON"];
  const quotas: Array<number | null> = [null, 0, 1, 2];
  const TARGET_DAY = 20; // distinct from fixture days 7/10/14/17
  const PREV_FIXTURE_DAYS = [10, 17];
  const CUR_FIXTURE_DAYS = [7, 14];

  const violations: Violation[] = [];
  let cases = 0;

  for (const plan of plans) {
    for (const quota of quotas) {
      const course = await edu.createCourse({
        companyId,
        userId,
        name: `Verify ${plan} q=${String(quota)}`,
        fee: "1000",
        planType: plan,
      });
      await prisma.course.update({ where: { id: course.id }, data: { maxLeavePerTerm: quota } });

      const maxK = quota === null ? 2 : Math.min(quota, 2);
      for (let kPrev = 0; kPrev <= maxK; kPrev++) {
        for (let kCur = 0; kCur <= maxK; kCur++) {
          for (const targetOffset of [-1, 0, 1] as const) {
            cases++;
            // Fresh enrollment isolates this case's fixture leaves.
            const enr: any = await edu.enrollStudent({
              companyId,
              userId,
              studentId,
              courseId: course.id,
              planType: plan,
              startDate: dateKey(firstDayOfMonth(today, -1)),
              endDate: plan === "PER_LESSON" ? undefined : dateKey(lastDayOfMonth(today, 0)),
            });
            const enrollment: any = enr.enrollment ?? enr;
            const enrollmentId: string = enrollment.id;
            const startDate: Date = firstDayOfMonth(today, -1);
            const endDateInclusive: Date | null = plan === "PER_LESSON" ? null : lastDayOfMonth(today, 0);

            const fixtureDates: string[] = [
              ...PREV_FIXTURE_DAYS.slice(0, kPrev).map((d) => dateKey(dayInMonth(today, -1, d))),
              ...CUR_FIXTURE_DAYS.slice(0, kCur).map((d) => dateKey(dayInMonth(today, 0, d))),
            ];
            for (const ds of fixtureDates) {
              await prisma.attendanceRecord.create({
                data: {
                  companyId,
                  enrollmentId,
                  studentId,
                  sessionDate: new Date(`${ds}T00:00:00.000Z`),
                  status: "LEAVE",
                  recordedBy: "verify-fixture",
                },
              });
            }

            const targetDate = dayInMonth(today, targetOffset, TARGET_DAY);
            const targetKey = dateKey(targetDate);

            // Independent contract model for the attendance period containing targetDate.
            let pFrom: Date;
            let pTo: Date | null;
            if (plan === "MONTHLY") {
              pFrom = firstDayOfMonth(targetDate, 0);
              pTo = firstDayOfMonth(targetDate, 1);
            } else {
              pFrom = startDate;
              pTo = endDateInclusive ? new Date(endDateInclusive.getTime() + 86_400_000) : null;
            }
            const inPeriod = (ds: string): boolean => {
              const t = new Date(`${ds}T00:00:00.000Z`).getTime();
              return t >= pFrom.getTime() && (pTo === null || t < pTo.getTime());
            };
            const usedInTargetPeriod = fixtureDates.filter(inPeriod).length;
            const expectedAllow = quota === null || usedInTargetPeriod < quota;
            const expected: "allow" | "reject" = expectedAllow ? "allow" : "reject";

            let actual: "allow" | "reject" | "error" = "allow";
            let detail = "";
            try {
              await edu.recordAttendance({
                companyId,
                userId,
                enrollmentId,
                sessionDate: targetKey,
                status: "LEAVE",
              });
            } catch (e: any) {
              const message = String(e?.message ?? e);
              if (e?.name === "EducationError" || /請假|上限/.test(message) || e?.code === "VALIDATION") {
                actual = "reject";
                detail = message;
              } else {
                actual = "error";
                detail = message;
              }
            }

            if (actual === "error") {
              violations.push({
                kind: "UNEXPECTED_ERROR",
                plan,
                quota,
                existingLeaves: fixtureDates,
                targetDate: targetKey,
                expected,
                actual,
                detail,
                usedInTargetPeriod,
              });
              continue;
            }
            if ((actual === "allow") !== expectedAllow) {
              violations.push({
                kind: "WRONG_DECISION",
                plan,
                quota,
                existingLeaves: fixtureDates,
                targetDate: targetKey,
                expected,
                actual,
                detail,
                usedInTargetPeriod,
              });
              continue;
            }
            if (actual === "allow" && quota !== null) {
              const rows = await prisma.attendanceRecord.findMany({
                where: { companyId, enrollmentId, status: "LEAVE" },
                select: { sessionDate: true },
              });
              const usedAfter = rows.filter((r: any) => inPeriod(dateKey(r.sessionDate))).length;
              if (usedAfter > quota) {
                violations.push({
                  kind: "OVER_QUOTA_AFTER_ALLOW",
                  plan,
                  quota,
                  existingLeaves: fixtureDates,
                  targetDate: targetKey,
                  expected,
                  actual,
                  detail: `period now has ${usedAfter} LEAVE records (quota ${quota})`,
                  usedInTargetPeriod,
                });
              }
            }
          }
        }
      }
    }
  }

  let gitCommit = "unknown";
  try {
    gitCommit = execSync("git rev-parse HEAD", { cwd: process.cwd(), encoding: "utf8" }).trim();
  } catch {
    /* ignore */
  }
  const evidenceDir = process.env.EVIDENCE_DIR || "/tmp/education-formal-verify";
  fs.mkdirSync(evidenceDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const evidencePath = path.join(evidenceDir, `leave-quota-${stamp}.json`);
  const latestPath = path.join(evidenceDir, "leave-quota-latest.json");
  const result = {
    check: "education-leave-quota",
    checkedAt: new Date().toISOString(),
    gitCommit,
    today: dateKey(today),
    bounds: {
      plans,
      quotas,
      fixtureMonths: "prev/current (relative to today, UTC)",
      targetMonths: "prev/current/next",
      maxLeavesSeededPerMonth: 2,
      cases,
    },
    property: "LEAVE accepted <=> quota === null OR leaves in period(sessionDate) < quota; after allow, leaves in period(sessionDate) <= quota",
    violations,
    verdict: violations.length === 0 ? "PASS" : "FAIL",
  };
  fs.writeFileSync(evidencePath, JSON.stringify(result, null, 2));
  fs.writeFileSync(latestPath, JSON.stringify(result, null, 2));

  console.log(`cases checked: ${cases}`);
  if (violations.length === 0) {
    console.log("RESULT: PASS — leave-quota enforcement matched the contract in every generated case.");
  } else {
    console.log(`RESULT: FAIL — ${violations.length} violation(s)`);
    const byKind: Record<string, number> = {};
    for (const v of violations) byKind[`${v.kind}|${v.plan}|${String(v.quota)}`] = (byKind[`${v.kind}|${v.plan}|${String(v.quota)}`] ?? 0) + 1;
    console.log("breakdown:", JSON.stringify(byKind));
    for (const v of violations.slice(0, 8)) {
      console.log(
        `- ${v.kind} | plan=${v.plan} quota=${String(v.quota)} existing=[${v.existingLeaves.join(", ")}] target=${v.targetDate} expected=${v.expected} actual=${v.actual} usedInTargetPeriod=${v.usedInTargetPeriod}` +
          (v.detail ? ` :: ${v.detail}` : ""),
      );
    }
    if (violations.length > 8) console.log(`... and ${violations.length - 8} more (see evidence JSON)`);
  }
  console.log(`evidence: ${evidencePath}`);
  await prisma.$disconnect();
  process.exit(violations.length === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error("verification crashed:", e);
  process.exit(2);
});
